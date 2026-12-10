// Layered render of a picture clip for the export: fit, look, chroma key, mask, opacity and transform produce a
// full-canvas RGBA layer, which is then composited over a base picture (the project background for main-track
// clips, the video so far for overlay clips). The preview in src/features/preview/components/Preview.jsx follows the same order.
//
// The numbers (defaults, chroma mapping) mirror src/features/preview/visual.js; tests/unit/editor/test-layers.mjs checks they stay equal.

const { mayHaveAlpha, pictureScale, resampleAlpha } = require('../media/quality.cjs');

const DEFAULT_TRANSFORM = { scale: 1, scaleX: 1, scaleY: 1, uniform: true, x: 0, y: 0, rot: 0 };
const DEFAULT_CHROMA = { on: false, color: '#00ff00', intensity: 20, feather: 20, spill: 0 };
const DEFAULT_CROP = { l: 0, t: 0, r: 0, b: 0 };

// Crop fractions of the source picture (mirrors cropOf in src/features/preview/visual.js, clamped the same way).
function cropOf(clip) {
  const c = { ...DEFAULT_CROP, ...(clip.crop || {}) };
  for (const k of ['l', 't', 'r', 'b']) c[k] = Math.min(0.9, Math.max(0, Number(c[k]) || 0));
  if (c.l + c.r > 0.95) { const s = 0.95 / (c.l + c.r); c.l *= s; c.r *= s; }
  if (c.t + c.b > 0.95) { const s = 0.95 / (c.t + c.b); c.t *= s; c.b *= s; }
  return c;
}
const hasCrop = (clip) => { const c = cropOf(clip); return c.l > 0 || c.t > 0 || c.r > 0 || c.b > 0; };
const hasCustomMask = (clip) => !!(clip.customMask && Array.isArray(clip.customMask.strokes) && clip.customMask.strokes.length > 0);
const BLEND_FF = {
  multiply: 'multiply', screen: 'screen', overlay: 'overlay', softlight: 'softlight', hardlight: 'hardlight',
  darken: 'darken', lighten: 'lighten', dodge: 'dodge', burn: 'burn', difference: 'difference', exclusion: 'exclusion', add: 'addition',
};

const even = (n) => Math.max(2, Math.round(n / 2) * 2);

function chromaParams(c) {
  return {
    similarity: 0.02 + (c.intensity / 100) * 0.4,
    blend: 0.01 + (c.feather / 100) * 0.3,
    spill: Math.min(1, Math.max(0, c.spill / 100)),
  };
}

// Piecewise-linear curve [[t, v], ...] as an FFmpeg expression of the time variable `v`:
// v0 + sum of slope * (clip(t, a, b) - a) over the segments. One point is a constant.
const fine = (n) => Number(n).toFixed(5);
function curveExpr(pts, _num, v = 't') {
  const num = fine;
  let e = num(pts[0][1]);
  for (let i = 1; i < pts.length; i++) {
    const [a, va] = pts[i - 1];
    const [b, vb] = pts[i];
    if (b - a <= 1e-6 || vb === va) continue;
    const k = (vb - va) / (b - a);
    e += `${k < 0 ? '-' : '+'}${num(Math.abs(k))}*(clip(${v},${num(a)},${num(b)})-${num(a)})`;
  }
  return e;
}
const moving = (pts) => pts && pts.length > 1;

// The curves of a clip shortened to start `from` seconds later (the frames of a transition).
function shiftCurves(curves, from) {
  if (!curves || from <= 0) return curves;
  const at = (pts) => {
    if (pts.length === 1 || from <= pts[0][0]) return pts[0][1];
    for (let i = 1; i < pts.length; i++) {
      const [a, va] = pts[i - 1];
      const [b, vb] = pts[i];
      if (from <= b) return va + ((vb - va) * (from - a)) / (b - a);
    }
    return pts[pts.length - 1][1];
  };
  const out = {};
  for (const [k, pts] of Object.entries(curves)) {
    const rest = pts.filter(([t]) => t > from + 1e-6).map(([t, v]) => [t - from, v]);
    out[k] = [[0, at(pts)], ...rest];
  }
  return out;
}

function isLayered(clip, motion) {
  if (motion) return true;
  const t = { ...DEFAULT_TRANSFORM, ...(clip.transform || {}) };
  const sx = t.uniform ? t.scale : t.scale * t.scaleX;
  const sy = t.uniform ? t.scale : t.scale * t.scaleY;
  const chroma = { ...DEFAULT_CHROMA, ...(clip.chroma || {}) };
  return sx !== 1 || sy !== 1 || t.x !== 0 || t.y !== 0 || t.rot !== 0
    || (clip.mask && clip.mask.type && clip.mask.type !== 'none')
    || chroma.on || (clip.opacity !== undefined && clip.opacity < 1) || (clip.blend && clip.blend !== 'normal')
    || hasCrop(clip) || hasCustomMask(clip);
}

// Preserve source samples that become visible after a punch-in. Both the fitted picture
// and its frame-space mask use this raster. Placement always finishes on the output canvas.
function layerRasterSize(clip, media, W, H, motion) {
  const t = { ...DEFAULT_TRANSFORM, ...clip.transform };
  const zoom = motion?.s?.reduce((max, point) => Math.max(max, point[1]), 0) ?? t.scale;
  const magnification = zoom * (t.uniform ? 1 : Math.max(t.scaleX, t.scaleY));
  const c = cropOf(clip);
  const mw = media.width || W, mh = media.height || H;
  const nativeScale = Math.max(mw * (1 - c.l - c.r) / W, mh * (1 - c.t - c.b) / H);
  const factor = Math.max(1, Math.min(magnification, nativeScale));
  return { rw: even(W * factor), rh: even(H * factor) };
}

// o: { clip, media: { width, height }, W, H, fps, len, tag, srcLabel, maskIdx, decoIdx, customMaskIdx }
//   srcLabel: label (without brackets) of the trimmed, speed-adjusted picture stream at its native size.
//   maskIdx: index of a looped mask PNG input (the same frame size as the project), or null.
//   customMaskIdx: index of a looped custom-removal PNG input (grayscale keep-map in SOURCE geometry), or null.
// h: { lookFilters(clip, w, h) -> [filter], num, hex } from ffmpeg.cjs.
// Returns { filters: [string], out: label } where `out` is a W x H RGBA stream, transparent outside the picture.
// Order inside the layer: crop (source geometry) -> fit + look + chroma -> custom mask (alpha
// multiplies, so removals union) -> pad to the frame -> shape mask -> deco -> opacity -> transform.
// The preview applies the same order (src/features/preview/components/Preview.jsx drawKeyed + layerStyle).
function buildLayer(o, h) {
  const { clip, media, W, H, fps, len, tag, srcLabel, maskIdx } = o;
  const t = { ...DEFAULT_TRANSFORM, ...(clip.transform || {}) };
  const chroma = { ...DEFAULT_CHROMA, ...(clip.chroma || {}) };
  const filters = [];

  // Fit the picture inside the frame (the frame itself is padded later so the mask and the transform see the whole frame).
  // Crop first: the surviving region of the source BECOMES the picture — it is contain-fitted
  // at a uniform scale (fw x fh from the SURVIVING region's size), then the transform applies.
  // It is never stretched to the uncropped fit box: that squashed the picture whenever a crop
  // cut more on one axis than the other. The preview fits the same region the same way
  // (Preview.jsx drawKeyed + src/features/preview/pictureGeometry.js keptFitFactors).
  const mw = media.width || W;
  const mh = media.height || H;
  const crop = cropOf(clip);
  const cropped = hasCrop(clip);
  const kw = 1 - crop.l - crop.r;
  const kh = 1 - crop.t - crop.b;
  const { rw, rh } = layerRasterSize(clip, media, W, H, o.motion);
  const k = Math.min(rw / (mw * kw), rh / (mh * kh));
  const fw = even(mw * kw * k);
  const fh = even(mh * kh * k);
  const cropFilter = cropped
    ? `crop=w='iw*${h.num(1 - crop.l - crop.r)}':h='ih*${h.num(1 - crop.t - crop.b)}':x='iw*${h.num(crop.l)}':y='ih*${h.num(crop.t)}'`
    : null;
  const source = clip.videoOverride ? { ...media, hasAlpha: true } : media;
  const fit = pictureScale(source, fw, fh, mw * kw, mh * kh);
  // A png_pipe PNG has one picture. Fit its pixels once, then let time-dependent
  // looks, masks and motion consume the full timeline. APNG and rendered FX can vary.
  const fitStill = media.type === 'image' && media.container === 'png_pipe' && media.vcodec === 'png'
    && !clip.videoOverride && o.frameCount > 1 && mayHaveAlpha(source) && (mw * kw !== fw || mh * kh !== fh);
  const chain = [...(fitStill ? ['trim=end_frame=1'] : []), ...(cropFilter ? [cropFilter] : []), fit,
    ...(fitStill ? [`tpad=stop_mode=clone:stop=${o.frameCount - 1}`] : []), 'setsar=1', ...h.lookFilters(clip, fw, fh)];
  if (chroma.on) {
    const p = chromaParams(chroma);
    // h.hex admits only a hex colour (a project file is not trusted to name a filter value).
    const color = h.hex(chroma.color, DEFAULT_CHROMA.color);
    const n = parseInt(color.slice(2), 16), r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    const keyU = ((-38 * r - 74 * g + 112 * b + 128) >> 8) + 128;
    const keyV = ((112 * r - 94 * g - 18 * b + 128) >> 8) + 128;
    const match = `round(255*clip((hypot(x-${keyU},y-${keyV})/${255 * Math.SQRT2}-${h.num(p.similarity)})/${h.num(p.blend)},0,1))`;
    // Match the preview's per-pixel BT.601 chroma distance. lut2 computes
    // the 256x256 distance table once. Keep source RGB and alpha separately.
    filters.push(
      `[${srcLabel}]${chain.join(',')},format=rgba,split=3[ckpic${tag}][cksrc${tag}][ckbase${tag}]`,
      `[ckbase${tag}]alphaextract[ckalpha${tag}]`,
      `[cksrc${tag}]scale=out_color_matrix=bt601:out_range=tv,format=yuv444p,extractplanes=u+v[cku${tag}][ckv${tag}]`,
      `[cku${tag}][ckv${tag}]lut2=c0='${match}'[ckmatte${tag}]`,
      `[ckalpha${tag}][ckmatte${tag}]blend=all_mode=multiply:shortest=1[ckout${tag}]`,
    );
    let picture = `ckpic${tag}`;
    if (p.spill > 0) {
      // Lower just the key's dominant channel towards the mean of the other
      // two. Darken keeps pixels below that mean at their original color.
      const channel = g >= r && g >= b ? 'g' : b >= r ? 'b' : 'r';
      const mix = ['r', 'g', 'b'].map(c => `${channel}${c}=${h.num(c === channel ? 1 - p.spill : p.spill / 2)}`).join(':');
      filters.push(
        `[${picture}]format=gbrp,split[ckorig${tag}][ckmix${tag}]`,
        `[ckmix${tag}]colorchannelmixer=${mix}[cklimit${tag}]`,
        `[ckorig${tag}][cklimit${tag}]blend=all_mode=darken:shortest=1[ckrgb${tag}]`,
      );
      picture = `ckrgb${tag}`;
    }
    filters.push(`[${picture}][ckout${tag}]alphamerge[fit${tag}]`);
  } else filters.push(`[${srcLabel}]${chain.join(',')},format=rgba[fit${tag}]`);
  const pad = `pad=${rw}:${rh}:(ow-iw)/2:(oh-ih)/2:color=black@0`;
  let cur = `fr${tag}`;
  if (o.customMaskIdx !== null && o.customMaskIdx !== undefined) {
    // Custom removal: the painted keep-map (source geometry, so the same crop + fit) MULTIPLIES
    // the alpha the picture already has — painted removals union with chroma.
    filters.push(
      `[fit${tag}]split[a${tag}][b${tag}]`,
      `[b${tag}]alphaextract[pa${tag}]`,
      `[${o.customMaskIdx}:v]${cropFilter ? `${cropFilter},` : ''}scale=${fw}:${fh},format=gray[cmg${tag}]`,
      `[pa${tag}][cmg${tag}]blend=all_mode=multiply:shortest=1[ma${tag}]`,
      `[a${tag}][ma${tag}]alphamerge[cmk${tag}]`,
    );
    filters.push(`[cmk${tag}]${pad}[${cur}]`);
  } else filters.push(`[fit${tag}]${pad}[${cur}]`);

  const frameScale = rw === W && rh === H ? '' : `scale=${rw}:${rh},`;
  // Mask: the alpha of the mask picture multiplies the alpha the picture already has (from the chroma key).
  if (maskIdx !== null && maskIdx !== undefined) {
    filters.push(
      `[${cur}]split[a${tag}][b${tag}]`,
      `[b${tag}]alphaextract[pa${tag}]`,
      `[${maskIdx}:v]${frameScale}alphaextract[mg${tag}]`,
      `[pa${tag}][mg${tag}]blend=all_mode=multiply:shortest=1[ma${tag}]`,
      `[a${tag}][ma${tag}]alphamerge[mk${tag}]`,
    );
    cur = `mk${tag}`;
  }
  // The mask's outline / glow on top (a picture the size of the frame, in the same place as the mask).
  if (o.decoIdx !== null && o.decoIdx !== undefined) {
    filters.push(`[${o.decoIdx}:v]${frameScale}format=rgba[dc${tag}]`, `[${cur}][dc${tag}]overlay=format=auto:shortest=1,format=rgba[dk${tag}]`);
    cur = `dk${tag}`;
  }

  const transparent = mayHaveAlpha(source) || fw !== rw || fh !== rh || chroma.on || maskIdx != null || o.customMaskIdx != null;
  const resample = spatial => transparent ? resampleAlpha(spatial) : spatial;
  if (o.motion) return { filters: [...filters, ...animatedPlace(o, h, t, cur, rw, rh, resample)], out: `L${tag}` };

  // Opacity, then scale / rotate the whole frame and place it around the canvas center.
  const post = [];
  if (clip.opacity !== undefined && clip.opacity < 1) post.push(`colorchannelmixer=aa=${h.num(Math.max(0, clip.opacity))}`);
  const sx = t.uniform ? t.scale : t.scale * t.scaleX;
  const sy = t.uniform ? t.scale : t.scale * t.scaleY;
  const moved = sx !== 1 || sy !== 1 || t.x !== 0 || t.y !== 0 || t.rot !== 0;
  const placedW = Math.max(2, Math.floor(W * sx / 2) * 2);
  const placedH = Math.max(2, Math.floor(H * sy / 2) * 2);
  const spatial = [];
  if (rw !== placedW || rh !== placedH) spatial.push(`scale=${placedW}:${placedH}`);
  if (t.rot !== 0) {
    const rad = h.num((t.rot * Math.PI) / 180);
    spatial.push(`rotate=a=${rad}:ow=rotw(${rad}):oh=roth(${rad}):c=none`);
  }
  if (spatial.length) post.push(resample(spatial.join(',')));
  if (post.length) {
    filters.push(`[${cur}]${post.join(',')}[xf${tag}]`);
    cur = `xf${tag}`;
  }
  if (!moved) return { filters, out: cur };

  filters.push(
    `color=c=black@0:s=${W}x${H}:r=${fps}:d=${h.num(len)},format=rgba[cv${tag}]`,
    `[cv${tag}][${cur}]overlay=x='(W-w)/2+${h.num(t.x * W)}':y='(H-h)/2+${h.num(t.y * H)}':format=auto:shortest=1[L${tag}]`,
  );
  return { filters, out: `L${tag}` };
}

// Opacity and placement that change over time (animations, keyframes). o.motion holds the curves of
// src/features/timeline/anim.js motionCurves: s (uniform scale), x, y (fractions of the frame), r (degrees), o (opacity), in local
// seconds. A static non-uniform scale comes first, then the rotation, then the (animated) uniform scale, so the
// result matches the preview's CSS translate / rotate / scale. The bundled FFmpeg
// cannot change colorchannelmixer's aa through runtime commands. Evaluate alpha
// per frame instead, multiplying the existing alpha so masks/chroma survive.
function animatedPlace(o, h, t, cur, rw, rh, resample) {
  const { W, H, fps, len, tag, motion: mo } = o;
  const num = h.num;
  const opacity = [];
  if (moving(mo.o)) {
    // The curve is uniform across a row. Cache it at X=0 in each worker's
    // expression state rather than evaluating every segment for every pixel.
    opacity.push(`geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*if(eq(X,0),st(0,clip(${curveExpr(mo.o, num, 'T')},0,1)),ld(0))'`);
  } else if (mo.o[0][1] < 1) opacity.push(`colorchannelmixer=aa=${num(Math.max(0, mo.o[0][1]))}`);
  const chain = [];
  // Slow full-frame zooms need fractional sampling. Resizing to integer (even)
  // dimensions and placing with overlay's integer x/y makes them hold then jump.
  // Perspective maps this fixed canvas directly, without changing its size.
  // A transparent sampling border keeps perspective's edge extension transparent
  // when the image shrinks or moves off canvas. Without it, rejecting even one
  // 100% scale key sent the entire zoom back to integer-sized resizing.
  if (subpixelZoom(mo, t)) {
    // perspective increments its input count before evaluating the corners;
    // frame 1 is timeline time zero, just like the preview and the other filters.
    const clock = `(in-1)/${fps}`;
    const s = `(${curveExpr(mo.s, num, clock)})`;
    const x = `(${curveExpr(mo.x, num, clock)})`;
    const y = `(${curveExpr(mo.y, num, clock)})`;
    // Reduce a larger source with an antialiasing scaler before taking a fractional sample.
    // The small residual transform compensates for rounding the working surface to whole
    // pixels; the perspective filter always sees the same padded size and a continuous clock.
    const sampledSize = (canvas, raster, scale) => `min(${raster},max(2,ceil(${canvas}*(${scale})/2)*2))`;
    let sampleW = String(W), sampleH = String(H);
    if (rw !== W || rh !== H) {
      const scale = curveExpr(mo.s, num, 't');
      chain.push(`scale=w='${sampledSize(W, rw, scale)}':h='${sampledSize(H, rh, scale)}':eval=frame:flags=lanczos`);
      sampleW = sampledSize(W, rw, s);
      sampleH = sampledSize(H, rh, s);
    }
    const sx = edge => `W/2+(${edge}-W/2-${x}*${W})*(${sampleW}/${W})/${s}`;
    const sy = edge => `H/2+(${edge}-H/2-${y}*${H})*(${sampleH}/${H})/${s}`;
    chain.push(`pad=${rw + 4}:${rh + 4}:(ow-iw)/2:(oh-ih)/2:color=black@0:eval=frame`, 'format=gbrap', `perspective=x0='${sx('0')}':y0='${sy('0')}':x1='${sx('W')}':y1='${sy('0')}':x2='${sx('0')}':y2='${sy('H')}':x3='${sx('W')}':y3='${sy('H')}':sense=source:eval=frame:interpolation=cubic`, `crop=${W}:${H}:(iw-ow)/2:(ih-oh)/2`, 'format=rgba');
    return [`[${cur}]${[...opacity, resample(chain.join(','))].join(',')}[L${tag}]`];
  }
  if (!t.uniform && (t.scaleX !== 1 || t.scaleY !== 1)) {
    chain.push(`scale=w='max(2,trunc(iw*${num(t.scaleX)}/2)*2)':h='max(2,trunc(ih*${num(t.scaleY)}/2)*2)'`);
  }
  if (moving(mo.r) || mo.r[0][1] !== 0) {
    const a = `(${curveExpr(mo.r, num)})*PI/180`;
    // A fixed square that holds the frame at any angle; transparent around it.
    chain.push(`rotate=a='${a}':ow='ceil(hypot(iw,ih)/2)*2':oh=ow:c=black@0`);
  }
  if (moving(mo.s)) {
    const s = curveExpr(mo.s, num);
    chain.push(`scale=w='max(2,trunc(iw*(${s})*${W}/${rw}/2)*2)':h='max(2,trunc(ih*(${s})*${H}/${rh}/2)*2)':eval=frame`);
  } else if (mo.s[0][1] !== 1 || rw !== W || rh !== H) {
    chain.push(`scale=w='max(2,trunc(iw*${num(mo.s[0][1])}*${W}/${rw}/2)*2)':h='max(2,trunc(ih*${num(mo.s[0][1])}*${H}/${rh}/2)*2)'`);
  }
  const filters = [];
  let src = cur;
  if (chain.length || opacity.length) {
    if (chain.length) opacity.push(resample(chain.join(',')));
    filters.push(`[${cur}]${opacity.join(',')}[xf${tag}]`);
    src = `xf${tag}`;
  }
  const x = `(W-w)/2+(${curveExpr(mo.x, num)})*${W}`;
  const y = `(H-h)/2+(${curveExpr(mo.y, num)})*${H}`;
  filters.push(
    `color=c=black@0:s=${W}x${H}:r=${fps}:d=${num(len)},format=rgba[cv${tag}]`,
    `[cv${tag}][${src}]overlay=x='${x}':y='${y}':eval=frame:format=auto:shortest=1[L${tag}]`,
  );
  return filters;
}

function subpixelZoom(mo, transform) {
  if (!transform.uniform || !moving(mo.s) || mo.r.some(([, r]) => Math.abs(r) > 1e-8)) return false;
  return mo.s.every(([, s]) => Number.isFinite(s) && s > 0);
}

// Composites a layer over a base picture; rgb keeps a stack in RGBA, otherwise ends with yuv420p.
// Normal blending is a plain overlay; the other modes
// blend the layer with the base and fade that result in through the layer's alpha.
// The RGB -> YUV step uses the BT.709 matrix explicitly: the export tags its files BT.709 (see ffmpeg.cjs), but
// swscale's default RGB -> YUV matrix is BT.601, which shifted every blended colour on decode (worst in
// difference mode, which amplifies small shifts). tests/unit/effects/test-compositing.cjs proves the parity.
// scale chooses the conversion matrix, but the bundled FFmpeg does not attach
// that choice to the resulting frame. Mark it as well: the next overlay converts
// back to RGB and otherwise assumes BT.601, compounding the error per layer.
const TO_YUV709 = 'scale=in_range=pc:out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=colorspace=bt709:range=limited';
function composite({ base, layer, blend, tag, out, rgb = false, active }) {
  const mode = typeof blend === 'string' && Object.hasOwn(BLEND_FF, blend) ? BLEND_FF[blend] : undefined;
  // Keep the overlay stack in RGB: even correctly tagged 8-bit round trips
  // quantize and crush shadows when a project has many transparent layers.
  const finish = rgb ? 'format=rgba,setparams=colorspace=gbr:range=full' : TO_YUV709;
  const enabled = active ? `:enable='gte(t,${fine(active[0])})*lt(t,${fine(active[1])})'` : '';
  // Timed free-track layers cannot shorten the underlying composition when a
  // decoder/tempo conversion ends just before its nominal final frame.
  const end = active ? ':eof_action=pass:repeatlast=0' : ':shortest=1';
  if (!mode) return [`[${base}][${layer}]overlay=format=auto${end}${enabled},${finish}[${out}]`];
  return [
    `[${layer}]split[l1${tag}][l2${tag}]`,
    `[l2${tag}]alphaextract[la${tag}]`,
    `[l1${tag}]format=gbrp[lc${tag}]`,
    `[${base}]format=gbrp,split[b1${tag}][b2${tag}]`,
    `[b1${tag}][lc${tag}]blend=all_mode=${mode}${end}${enabled}[bl${tag}]`,
    `[b2${tag}][bl${tag}][la${tag}]maskedmerge${active ? `=enable='gte(t,${fine(active[0])})*lt(t,${fine(active[1])})'` : ''},${finish}[${out}]`,
  ];
}

module.exports = { layerRasterSize, TO_YUV709, buildLayer, composite, isLayered, curveExpr, shiftCurves, chromaParams, cropOf, hasCrop, DEFAULT_TRANSFORM, DEFAULT_CHROMA, DEFAULT_CROP, BLEND_FF };
