// Motion tracking, renderer side: the tracked path stored on a clip (clip.track, produced by
// electron/media/track.cjs) and the pin that ties a follower clip to it (clip.pin = { to: <clip id> }).
// A split source adds its new ID to pin.continuations. A split follower stores a timeline-relative
// pin.anchorOffset so it still measures movement from the original start.
//
// Representation: the SOURCE clip keeps the path — { box, fps, points: [{ t, x, y, c }] } with t in the
// clip's SOURCE seconds and x/y the target's center in fractions of the MEDIA frame (the same time base
// clip.keyframes use, so trims and speed changes keep the path on the same picture). The FOLLOWER keeps
// only the reference. Nothing is baked into the follower's keyframes: the offset is evaluated live here,
// from the same functions in the preview and in the export's curve sampling, so the two cannot drift —
// and the follower's own keyframes stay exactly as the user made them. Deleting the source clip (or its
// track) resolves the pin to "no offset" here, and the store strips the reference on delete, so a pin
// can never dangle.
//
// The offset at timeline time T is path(sourceTime(T)) - path(sourceTime(followerStart)): the follower
// keeps whatever position it had when it started, then travels with the target. Path deltas are in media
// fractions; each position passes through the source's crop, mirroring and live
// transform before taking the stage-space delta. A reframed subject can therefore
// remain stationary while a label attached to it also remains stationary.
import { videoLayout, clipLen, clipEffectTime, freeLen } from "../../state/store.js";
import { stateAt, hasMotion, MOTION_TOLERANCE } from './anim.js';

export const CLIP_LISTS = [
  ['video', 'videoClips'],
  ['overlay', 'overlayClips'],
  ['text', 'textClips'],
  ['audio', 'audioClips'],
];

export function findClipAnywhere(project, id) {
  for (const [track, key] of CLIP_LISTS) {
    const clip = (project[key] || []).find((c) => c.id === id);
    if (clip) return { track, clip };
  }
  return null;
}

// Every clip that carries a usable track (for the pin menus).
export function trackedClips(project) {
  const out = [];
  for (const [track, key] of CLIP_LISTS) {
    for (const clip of project[key] || []) {
      if (clip.track && Array.isArray(clip.track.points) && clip.track.points.length) out.push({ track, clip });
    }
  }
  return out;
}

// Where a clip starts on the timeline (the main track's starts come from its layout).
export function clipStartTl(project, track, clip) {
  if (track === 'video') {
    const item = videoLayout(project.videoClips).find((l) => l.clip.id === clip.id);
    return item ? item.start : 0;
  }
  return clip.start || 0;
}

export function clipLenTl(track, clip) {
  if (track === 'video') return clipLen(clip);
  if (track === 'overlay' || track === 'audio') return freeLen(track, clip);
  return clip.duration || 0;
}

// The tracked position (media-frame fractions) at a source time: linear between points, clamped at the ends.
export function trackAt(track, srcT, { confidence = false } = {}) {
  const pts = track.points;
  if (!pts.length) return null;
  const sample = (a, b = a, k = 0) => ({
    x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k,
    ...(confidence ? { c: k === 1 ? b.c : k === 0 ? a.c : Math.min(a.c, b.c) } : {}),
  });
  if (srcT <= pts[0].t) return sample(pts[0]);
  const last = pts[pts.length - 1];
  if (srcT >= last.t) return sample(last);
  let lo = 0, hi = pts.length - 1;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (pts[mid].t < srcT) lo = mid;
    else hi = mid;
  }
  const a = pts[lo], b = pts[hi];
  return sample(a, b, (srcT - a.t) / (b.t - a.t || 1));
}

// How much of the frame the source media's fitted picture occupies (width / height fractions): path
// deltas scale by this on their way from media fractions to frame fractions. The implementation
// lives in src/features/preview/pictureGeometry.js — the single source of truth for displayed-picture geometry,
// shared with the crop overlay, the transform box and the colour sampler.
import { fitFactors, pictureGeometry, sourceToStage } from "../preview/pictureGeometry.js";
export { fitFactors };

const srcTimeAt = (clip, startTl, tlT) => (clip.in || 0) + (tlT - startTl) * (clip.speed || 1);
const clamp01 = (v) => Math.min(1, Math.max(0, v));

// Stage (project-frame) fractions <-> media-frame fractions, through the same fit the picture uses:
// the tracking pick works in what the user sees; the path is stored in media fractions. (Assumes the
// clip is shown plainly fitted — its own transform/crop are not part of the pick mapping.)
export function stageToMedia(project, media, sx, sy) {
  const { fx, fy } = fitFactors(project, media);
  return { x: clamp01((sx - (1 - fx) / 2) / (fx || 1)), y: clamp01((sy - (1 - fy) / 2) / (fy || 1)) };
}
export function mediaToStage(project, media, p) {
  const { fx, fy } = fitFactors(project, media);
  return { x: (1 - fx) / 2 + p.x * fx, y: (1 - fy) / 2 + p.y * fy };
}

function clipStarts(project) {
  let mainLayout;
  return (track, clip) => {
    if (track !== 'video') return clip.start || 0;
    mainLayout ??= videoLayout(project.videoClips);
    return mainLayout.find(row => row.clip.id === clip.id)?.start ?? 0;
  };
}

export function pinStageSampler(project, pin, startAt = clipStarts(project)) {
  const sources = pinTargets(pin).map(id => findClipAnywhere(project, id)).filter(src => src?.clip.track?.points?.length)
    .map(src => {
      const start = startAt(src.track, src.clip);
      return { clip: src.clip, start, authoredStart: start + (src.clip.renderHandles?.before || 0) };
    }).sort((a, b) => a.authoredStart - b.authoredStart);
  if (!sources.length) return null;
  return time => {
    const { clip, start } = sources.findLast(src => src.authoredStart <= time + 1e-9) || sources[0];
    const media = clip.mediaId && (project.media || []).find(m => m.id === clip.mediaId);
    const point = trackAt(clip.track, srcTimeAt(clip, start, time));
    const len = clipLen(clip);
    const transform = stateAt(clip, Math.max(0, Math.min(len, time - start)), len).transform;
    return sourceToStage(pictureGeometry(project, media, clip, transform), point.x, point.y);
  };
}

// The pin offset (project-frame fractions) a follower gets at timeline time tlT.
export function pinOffsetAt(project, fRef, tlT) {
  const pin = fRef?.clip?.pin;
  const startAt = clipStarts(project);
  const stageAt = pinStageSampler(project, pin, startAt);
  if (!stageAt) return { dx: 0, dy: 0 };
  // Source handles only extend the blend. Anchor tracking at the authored start.
  const anchorOffset = Number.isFinite(pin.anchorOffset) ? pin.anchorOffset : 0;
  const fStart = startAt(fRef.track, fRef.clip) + (fRef.clip.renderHandles?.before || 0) + anchorOffset;
  const anchor = Number.isFinite(pin.anchorPosition?.x) && Number.isFinite(pin.anchorPosition?.y)
    ? pin.anchorPosition : stageAt(fStart);
  const now = stageAt(tlT);
  return { dx: now.x - anchor.x, dy: now.y - anchor.y };
}

export const hasPin = (clip) => !!(clip && clip.pin && clip.pin.to);

export function pinTargets(pin) {
  return pin?.to ? [pin.to, ...(Array.isArray(pin.continuations) ? pin.continuations : [])] : [];
}

export function withPinTargets(pin, targets) {
  const [to, ...continuations] = new Set(targets);
  if (!to) return undefined;
  const { continuations: previous, ...rest } = pin;
  return { ...rest, to, ...(continuations.length ? { continuations } : {}) };
}

// stateAt with the pin offset applied (the follower's own animation/keyframes first, the track on top).
export function stateAtPinned(project, fRef, lt, len) {
  const clip = fRef.clip;
  const base = stateAt(clip, lt, len);
  if (!hasPin(clip)) return base;
  const startTl = clipStartTl(project, fRef.track, clip);
  const off = pinOffsetAt(project, fRef, startTl + lt);
  if (!off.dx && !off.dy) return base;
  return {
    transform: { ...base.transform, x: base.transform.x + off.dx, y: base.transform.y + off.dy },
    opacity: base.opacity,
  };
}

// The still uses the source clip's look, with motion and clip-local shader time held at the captured frame.
export function frozenAppearance(project, track, clip, localTime, length) {
  const look = {};
  for (const key of ['crop', 'chroma', 'mask', 'customMask', 'blend', 'filter', 'filterIntensity', 'adjust', 'grade',
    'effects', 'pluginEffects', 'fxRegions', 'fxStrength']) {
    if (clip[key] !== undefined) look[key] = clip[key];
  }
  return { ...look, ...stateAtPinned(project, { track, clip }, localTime, length), frozenEffectTime: clipEffectTime(clip, localTime) };
}

// ---- Export curves ----
// The same sampling src/features/timeline/anim.js motionCurves does (same frame grid, rounding and simplification), but
// through stateAtPinned, so a pinned clip's curves carry its own motion plus the track's. Unpinned clips
// produce exactly the curves motionData would.
const TOL = MOTION_TOLERANCE;
function simplify(pts, tol) {
  if (pts.length <= 2) return pts;
  const out = [pts[0]];
  let a = 0;
  while (a < pts.length - 1) {
    let b = a + 1;
    while (b + 1 < pts.length) {
      const c = b + 1;
      const [ta, va] = pts[a];
      const [tc, vc] = pts[c];
      let ok = true;
      for (let i = a + 1; i < c && ok; i++) {
        const [ti, vi] = pts[i];
        if (Math.abs(va + ((vc - va) * (ti - ta)) / (tc - ta) - vi) > tol) ok = false;
      }
      if (!ok) break;
      b = c;
    }
    out.push(pts[b]);
    a = b;
  }
  return out;
}
const round5 = (v) => Math.round(v * 1e5) / 1e5;

export function motionCurvesPinned(project, fRef, len, fps) {
  const n = Math.max(1, Math.ceil(len * fps));
  const raw = { s: [], x: [], y: [], r: [], o: [] };
  for (let i = 0; i <= n; i++) {
    const lt = Math.min(len, i / fps);
    const m = stateAtPinned(project, fRef, lt, len);
    raw.s.push([lt, m.transform.scale]);
    raw.x.push([lt, m.transform.x]);
    raw.y.push([lt, m.transform.y]);
    raw.r.push([lt, m.transform.rot]);
    raw.o.push([lt, m.opacity]);
  }
  const out = {};
  for (const k of Object.keys(raw)) {
    const pts = raw[k].map(([t, v]) => [round5(t), round5(v)]);
    const flat = pts.every(([, v]) => Math.abs(v - pts[0][1]) <= TOL[k] / 4);
    out[k] = flat ? [pts[0]] : simplify(pts, TOL[k]);
  }
  return out;
}

// Drop-in replacement for anim.js motionData: identical for unpinned clips; pinned video/overlay clips
// are included even without keyframes of their own, with the track folded into their x/y curves.
export function motionDataPinned(project) {
  const out = {};
  const fps = project.fps || 30;
  for (const c of project.videoClips) {
    if (c.gap || (!hasMotion(c) && !hasPin(c))) continue;
    out[c.id] = motionCurvesPinned(project, { track: 'video', clip: c }, (c.out - c.in) / (c.speed || 1), fps);
  }
  for (const c of project.overlayClips || []) {
    if (!hasMotion(c) && !hasPin(c)) continue;
    out[c.id] = motionCurvesPinned(project, { track: 'overlay', clip: c }, (c.out - c.in) / (c.speed || 1), fps);
  }
  return out;
}

function mapPins(project, update) {
  let changed = false;
  const lists = {};
  for (const [, key] of CLIP_LISTS) {
    lists[key] = (project[key] || []).map((c) => {
      if (!hasPin(c)) return c;
      const next = update(c.pin);
      if (next === c.pin) return c;
      changed = true;
      const { pin, ...rest } = c;
      return next ? { ...rest, pin: next } : rest;
    });
  }
  return changed ? { ...project, ...lists } : project;
}

// Discard missing segments. A pin stays attached while any of its source remains.
export function cleanPins(project, removedIds = new Set()) {
  return mapPins(project, pin => {
    const targets = pinTargets(pin);
    const remaining = targets.filter(id => !removedIds.has(id) && findClipAnywhere(project, id)?.clip.track?.points?.length);
    return remaining.length === targets.length ? pin : withPinTargets(pin, remaining);
  });
}

export function followSplitPins(project, leftId, rightId) {
  return mapPins(project, pin => {
    const targets = pinTargets(pin);
    const index = targets.indexOf(leftId);
    if (index < 0) return pin;
    targets.splice(index + 1, 0, rightId);
    return withPinTargets(pin, targets);
  });
}
