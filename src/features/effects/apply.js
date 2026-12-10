import {isPluginEffect,pluginEffectSource} from '../plugins/effectRegistry.js';
// Which animated effects act at a moment, shared by the player and the export.
// Effects come from two places:
//   - on a clip (clip.effects): they last the whole clip, their time T starts with the clip;
//   - on the Effects track (project.effectClips: { id, fx, start, duration }): free objects you move and trim;
//     they act on every picture under them, their time T starts with the effect.
// The Effects panel offers the same tiles for both places, including the six classic effects of
// src/features/effects/effects.js (blur, grain, vignette, pixel, mirror, flipv). All use
// the same shader forms on clips and on the Effects track, including full strength.
// This keeps preview and export identical and preserves effect order in a stack.
// (Before this map existed, a classic effect on the Effects track rendered NOTHING anywhere:
// freeOn collected the clip, then both pass builders discarded it as neither pixel nor overlay.)
import { mosaicExpr, OVERLAY_EFFECTS, PIXEL_EFFECTS } from './catalog.js';
import { clipEffectTime, freeLen, isOverlayEffect, videoLayout } from "../../state/store.js";
import { gradeExpr, hasGrade } from './grade.js';
import { getLut, lutOn } from './lut.js';
import { filterExpr, filterFxLook, hasFilter, isFilterFx, lutFilterRef } from './filters.js';

// The grade's shader source is built from its numbers; the same grade (every frame of a graded
// clip) reuses the text. Bounded like filterExpr's memo.
const gradeMemo = new Map();
function gradeSource(grade) {
  const key = JSON.stringify(grade);
  let expr = gradeMemo.get(key);
  if (expr === undefined) {
    expr = gradeExpr(grade);
    if (gradeMemo.size >= 256) gradeMemo.delete(gradeMemo.keys().next().value);
    gradeMemo.set(key, expr);
  }
  return expr;
}

const PIXEL = Object.fromEntries(PIXEL_EFFECTS.map((e) => [e.id, e]));
const catalogPass = (id, region, k, T) => {
  const effect = PIXEL[id];
  return { expr: fxWrap(effect.expr, region, k), T, ...(effect.spatial ? { spatial: true } : {}) };
};
const OVERLAY = Object.fromEntries(OVERLAY_EFFECTS.map((e) => [e.id, e.draw]));
export const isPixel = (id) => !!PIXEL[id];
export const isOverlay = isOverlayEffect;

// Shader forms of the classic effects, for Effects-track use (strengths mirror the per-clip
// export filters in electron/media/ffmpeg.cjs: boxblur, noise alls=18, iw/24 mosaic, vignette).
const TRACK_CLASSIC = {
  blur: `st(0, H*0.012); (S(X, Y)*2 + S(X+ld(0), Y) + S(X-ld(0), Y) + S(X, Y+ld(0)) + S(X, Y-ld(0)) + S(X+ld(0), Y+ld(0)) + S(X-ld(0), Y-ld(0)) + S(X+ld(0), Y-ld(0)) + S(X-ld(0), Y+ld(0)))/10`,
  grain: `S(X, Y) + (hash(X*1.37 + Y*2.11 + floor(T*24)*7.7) - 0.5)*36`,
  pixel: mosaicExpr(24),
  vignette: `st(0, hypot(X - W/2, Y - H/2)/(0.72*hypot(W, H))); S(X, Y) * (1 - 0.6*smooth(0.4, 1.0, ld(0)))`,
  mirror: `S(W - 1 - X, Y)`,
  flipv: `S(X, H - 1 - Y)`,
};
export const isClassic = (id) => !!TRACK_CLASSIC[id];
const classicPass = (id, region, strength, T) => ({
  expr: fxWrap(TRACK_CLASSIC[id], region, strength), T,
  ...(id === 'mirror' || id === 'flipv' || id === 'pixel' ? { spatial: true } : {}),
});
// Effects that end up baked into a clip's frames by the export's effects pass.
export const isShaderFx = (id) => isPixel(id) || isClassic(id) || isFilterFx(id) || isPluginEffect(id);

// ---- Effect regions ----
// An effect instance may carry a region: { x, y, w, h, feather, shape, invert } in normalized
// frame coordinates (x/y = top-left, w/h = size, feather = soft edge as a fraction of the frame
// height, shape 'rect' | 'ellipse'). The region is applied as mix(original, effected, mask):
// the effect's own expression runs unchanged and its result is blended with the untouched
// picture by the mask, so it works for EVERY shader effect in the catalog (and the classic
// effects' shader forms) — never inside the individual effects themselves.
// The mask is stored in register 9 (the compilers provide r0..r9; effects use at most 0..8).
const fnum = (n) => {
  const v = Math.round((Number(n) || 0) * 10000) / 10000;
  return Object.is(v, -0) ? '0' : String(v);
};
export function regionMaskExpr(region) {
  const x = fnum(region.x), y = fnum(region.y);
  const fPx = `max(${fnum(Math.max(0, region.feather || 0))}*H, 1)`;
  let dOut;
  if (region.shape === 'ellipse') {
    // q = elliptical distance (1 on the edge); dOut approximates the pixel distance outside it.
    dOut = `(hypot((X - W*${fnum((Number(region.x) || 0) + (Number(region.w) || 0) / 2)})/max(W*${fnum((Number(region.w) || 0) / 2)}, 1), (Y - H*${fnum((Number(region.y) || 0) + (Number(region.h) || 0) / 2)})/max(H*${fnum((Number(region.h) || 0) / 2)}, 1)) - 1) * min(max(W*${fnum((Number(region.w) || 0) / 2)}, 1), max(H*${fnum((Number(region.h) || 0) / 2)}, 1))`;
  } else {
    dOut = `max(max(W*${x} - X, X - W*${fnum((Number(region.x) || 0) + (Number(region.w) || 0))}), max(H*${y} - Y, Y - H*${fnum((Number(region.y) || 0) + (Number(region.h) || 0))}))`;
  }
  const m = `clip(0.5 - (${dOut})/(${fPx}), 0, 1)`;
  return region.invert ? `(1 - ${m})` : m;
}
// Wrap an effect expression so it only lands inside the region (identity when region is null).
export function regionWrap(expr, region) {
  if(expr?.kind==='glsl')return {...expr,region:region??null};
  if (!region) return expr;
  const i = expr.lastIndexOf(';');
  const head = i >= 0 ? expr.slice(0, i + 1) : '';
  const tail = i >= 0 ? expr.slice(i + 1) : expr;
  return `${head} st(9, ${regionMaskExpr(region)}); S(X, Y)*(1 - ld(9)) + (${tail})*ld(9)`;
}

// ---- Effect strength ----
// Every effect instance carries an optional strength (0..1, absent = 1 = the effect as
// authored). For shader effects the strength is a mix with the untouched picture — the same
// mechanism as a region, with the mask scaled by the strength — so it works uniformly for
// the whole catalog (whose expressions take no parameters) in the preview and the export
// alike (both run pixelPasses). A strength of 0 removes the pass entirely.
export function fxWrap(expr, region, k) {
  const s = k == null ? 1 : k;
  if(expr?.kind==='glsl')return {...expr,region:region??null,strength:s};
  if (s >= 1) return regionWrap(expr, region);
  const i = expr.lastIndexOf(';');
  const head = i >= 0 ? expr.slice(0, i + 1) : '';
  const tail = i >= 0 ? expr.slice(i + 1) : expr;
  if (!region) return `${head} S(X, Y)*(1 - ${fnum(s)}) + (${tail})*${fnum(s)}`;
  return `${head} st(9, (${regionMaskExpr(region)}) * ${fnum(s)}); S(X, Y)*(1 - ld(9)) + (${tail})*ld(9)`;
}

// All classic effects use the shared shader path. CSS/FFmpeg approximations
// previously skipped grain/pixel in preview and changed blur, grain and vignette.
export const classicViaShader = (_clip, id) => isClassic(id);

const freeOn = (project, t) => (project.effectClips || []).filter((e) => !e.disabled && t >= e.start && t < e.start + e.duration);

// Shader passes for a picture clip that starts at clipStart on the timeline, lt seconds into it: [{ expr, T }].
// The clip's color grade (Adjust) comes first, then its effects, then the free effects over it.
export function pixelPasses(project, clip, clipStart, lt) {
  const list = [];
  const clipTime = clipEffectTime(clip, lt);
  const effectTime = clip.customTime ? (clip.in || 0) + clipTime * (clip.speed || 1) : clipTime;
  // The filter first, then the LUT, then the Adjust settings on top of them.
  // A filter is one look: one of ours (an expression) or a LUT ("lut:<file>"), at the filter intensity.
  if (lutFilterRef(clip)) {
    const l = getLut(lutFilterRef(clip));
    if (l) list.push({ lut: l, K: (clip.filterIntensity ?? 100) / 100 });
  } else {
    const look = hasFilter(clip) ? filterExpr(clip) : null;
    if (look) list.push({ expr: look, T: clipTime });
  }
  const lut = lutOn(clip.grade?.lut) ? getLut(clip.grade.lut.ref) : null;
  if (lut) list.push({ lut, K: (clip.grade.lut.intensity ?? 100) / 100 });
  const grade = hasGrade(clip) ? gradeSource(clip.grade) : null;
  if (grade) list.push({ expr: grade, T: clipTime });
  for (const id of clip.effects || []) {
    const k = clip.fxStrength?.[id];
    if (k === 0) continue;
    if (isPluginEffect(id)) { const source=pluginEffectSource(id,clip.pluginEffects?.[id]);if(source)list.push({expr:fxWrap(source,clip.fxRegions?.[id],k),T:effectTime}); }
    else if (isPixel(id)) list.push(catalogPass(id, clip.fxRegions?.[id], k, clipTime));
    else if (classicViaShader(clip, id)) list.push(classicPass(id, clip.fxRegions?.[id], k, clipTime));
  }
  const t = clipStart + lt;
  for (const e of freeOn(project, t)) {
    const k = e.strength;
    if (k === 0) continue;
    const T = clipEffectTime(e, t - e.start);
    if (isPluginEffect(e.fx)) { const source=pluginEffectSource(e.fx,e.pluginEffect);if(source)list.push({expr:fxWrap(source,e.region,k),T}); }
    else if (isPixel(e.fx)) list.push(catalogPass(e.fx, e.region, k, T));
    else if (isClassic(e.fx)) list.push(classicPass(e.fx, e.region, k, T));
    else if (isFilterFx(e.fx)) {
      // A filter look on the Effects track: the same look expression a clip filter uses, at the
      // layer's strength as intensity (filterExpr bakes it in), inside the layer's region if any.
      const look = { filter: filterFxLook(e.fx), filterIntensity: (k == null ? 1 : k) * 100 };
      const ref = lutFilterRef(look);
      if (ref) { const l = getLut(ref); if (l) list.push({ lut: l, K: k == null ? 1 : k }); }
      else { const expr = filterExpr(look); if (expr) list.push({ expr: regionWrap(expr, e.region), T }); }
    }
  }
  return list;
}

// True when some pixel effect touches the clip's time range (it then needs the effects pass at export).
export function clipHasPixelFx(project, clip, clipStart, len) {
  if (hasFilter(clip) || hasGrade(clip) || lutOn(clip.grade?.lut) || (clip.effects || []).some((id) => clip.fxStrength?.[id] !== 0 && (isPixel(id) || classicViaShader(clip, id) || (isPluginEffect(id) && !clip.pluginEffects?.[id]?.disabled)))) return true;
  return (project.effectClips || []).some((e) => !e.disabled && !e.pluginEffect?.disabled && e.strength !== 0 && isShaderFx(e.fx) && e.start < clipStart + len && e.start + e.duration > clipStart);
}

// Quantized local intervals needing shader work. Static per-clip looks cover
// the whole clip; effects-track objects cover only their actual overlap.
export function pixelEffectRanges(project, clip, clipStart, len, fps) {
  if (clipHasPixelFx({ ...project, effectClips: [] }, clip, clipStart, len)) return [[0, len]];
  const ranges = (project.effectClips || []).filter(e => !e.disabled && !e.pluginEffect?.disabled && e.strength !== 0 && isShaderFx(e.fx))
    .map(e => [Math.max(0, Math.floor((e.start - clipStart) * fps + 1e-7) / fps),
      Math.min(len, Math.ceil((e.start + e.duration - clipStart) * fps - 1e-7) / fps)])
    .filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range[0] <= last[1] + 1e-7) last[1] = Math.max(last[1], range[1]);
    else merged.push([...range]);
  }
  return merged;
}

// Particle / light layers are drawn, not shaded, so a region cannot mix them — instead the
// layer is drawn on a scratch canvas and masked with the region shape (the feather blurs the
// mask edge), then composited. Without a region the draw goes straight to the frame as before.
let scratch = null;
function drawRegioned(ctx, W, H, region, draw) {
  if (!region) { draw(ctx); return; }
  try {
    if (!scratch || scratch.width !== W || scratch.height !== H) scratch = new OffscreenCanvas(W, H);
    const sctx = scratch.getContext('2d');
    sctx.setTransform(1, 0, 0, 1, 0, 0);
    sctx.globalCompositeOperation = 'source-over';
    sctx.globalAlpha = 1;
    sctx.filter = 'none';
    sctx.clearRect(0, 0, W, H);
    draw(sctx);
    // Build the region mask on its own canvas (white = keep), its edge blurred by the feather.
    const maskCv = drawRegioned.mask || (drawRegioned.mask = new OffscreenCanvas(W, H));
    if (maskCv.width !== W || maskCv.height !== H) { maskCv.width = W; maskCv.height = H; }
    const mctx = maskCv.getContext('2d');
    mctx.setTransform(1, 0, 0, 1, 0, 0);
    mctx.globalCompositeOperation = 'source-over';
    mctx.filter = 'none';
    mctx.clearRect(0, 0, W, H);
    const featherPx = Math.max(0, region.feather || 0) * H;
    if (featherPx > 0.5) mctx.filter = `blur(${featherPx.toFixed(1)}px)`;
    mctx.fillStyle = '#ffffff';
    mctx.beginPath();
    if (region.shape === 'ellipse') mctx.ellipse(W * (region.x + region.w / 2), H * (region.y + region.h / 2), (W * region.w) / 2, (H * region.h) / 2, 0, 0, Math.PI * 2);
    else mctx.rect(W * region.x, H * region.y, W * region.w, H * region.h);
    mctx.fill();
    mctx.filter = 'none';
    if (region.invert) {
      // Invert the mask: start from full white and punch the region out of it.
      const inv = drawRegioned.inv || (drawRegioned.inv = new OffscreenCanvas(W, H));
      if (inv.width !== W || inv.height !== H) { inv.width = W; inv.height = H; }
      const ictx = inv.getContext('2d');
      ictx.setTransform(1, 0, 0, 1, 0, 0);
      ictx.globalCompositeOperation = 'source-over';
      ictx.clearRect(0, 0, W, H);
      ictx.fillStyle = '#ffffff';
      ictx.fillRect(0, 0, W, H);
      ictx.globalCompositeOperation = 'destination-out';
      ictx.drawImage(maskCv, 0, 0);
      mctx.clearRect(0, 0, W, H);
      mctx.globalCompositeOperation = 'source-over';
      mctx.drawImage(inv, 0, 0);
    }
    sctx.globalCompositeOperation = 'destination-in';
    sctx.drawImage(maskCv, 0, 0);
    sctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(scratch, 0, 0);
  } catch {
    draw(ctx); // no scratch canvas available: fall back to the unmasked draw
  }
}

// Particle / light layers drawn over the frame at time t (project pixels W x H).
// An instance's strength is the layer's opacity while it is drawn (the scratch-canvas
// region path composites through the same context, so the alpha lands there too).
function drawStrength(ctx, k, draw) {
  if (k == null || k >= 1 || k === 0) { if (k !== 0) draw(ctx); return; }
  ctx.save();
  ctx.globalAlpha = k;
  try { draw(ctx); } finally { ctx.restore(); }
}
export function drawOverlayPasses(ctx, project, t, W, H) {
  const drawClip = (clip, start) => {
    const localTime = clipEffectTime(clip, t - start);
    for (const id of clip.effects || []) if (OVERLAY[id]) {
      drawStrength(ctx, clip.fxStrength?.[id], (c1) => drawRegioned(c1, W, H, clip.fxRegions?.[id], (c2) => OVERLAY[id](c2, W, H, localTime)));
    }
  };
  for (const l of videoLayout(project.videoClips)) {
    if (l.clip.gap || t < l.start || t >= l.end) continue;
    drawClip(l.clip, l.start);
  }
  for (const c of project.overlayClips || []) {
    if (t < c.start || t >= c.start + freeLen('overlay', c)) continue;
    drawClip(c, c.start);
  }
  for (const e of freeOn(project, t)) if (OVERLAY[e.fx]) drawStrength(ctx, e.strength, (c1) => drawRegioned(c1, W, H, e.region, (c2) => OVERLAY[e.fx](c2, W, H, clipEffectTime(e, t - e.start))));
}

// Time ranges with a particle / light layer, so the export knows which frames to draw.
export function overlayRanges(project) {
  const has = (c) => (c.effects || []).some(isOverlay);
  return [
    ...videoLayout(project.videoClips).filter((l) => !l.clip.gap && has(l.clip)).map((l) => [l.start, l.end]),
    ...(project.overlayClips || []).filter(has).map((c) => [c.start, c.start + freeLen('overlay', c)]),
    ...(project.effectClips || []).filter((e) => !e.disabled && isOverlay(e.fx)).map((e) => [e.start, e.start + e.duration]),
  ];
}
