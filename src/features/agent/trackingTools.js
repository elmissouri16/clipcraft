import { clipLen, clipLayer, isLayerLocked, videoLayout } from '../../state/store.js';
import { fitFactors } from '../preview/pictureGeometry.js';
import { DEFAULT_TRANSFORM } from '../preview/visual.js';

const S = { type: 'STRING' }, N = { type: 'NUMBER' }, B = { type: 'BOOLEAN' };
export const TRACKING_DECLARATIONS = [
  { name: 'track_subject', description: 'Track a textured patch picked on the raw START frame. Give normalized source coordinates, optional patch box, and subject_bounds (x/y top-left, w/h) to keep the whole subject visible in a fill crop. Reframe defaults true and replaces framing animation. Use reframe false to measure only. Weak paths need explicit allow_low_confidence.',
    parameters: { type: 'OBJECT', properties: { clip_id: S, frame_id: S, pick: { type: 'OBJECT', properties: { x: N, y: N }, required: ['x', 'y'] }, box: { type: 'OBJECT', properties: { w: N, h: N }, required: ['w', 'h'] }, subject_bounds: { type: 'OBJECT', properties: { x: N, y: N, w: N, h: N }, required: ['x', 'y', 'w', 'h'] }, reframe: B, smoothing_sec: N, allow_low_confidence: B }, required: ['clip_id', 'frame_id', 'pick'] } },
  { name: 'pin_to_subject', description: 'Attach an overlay/text clip to an existing tracked source clip, keeping its initial position and adding the subject’s motion. target_clip_id must have a track_subject path covering the follower interval. Omit target_clip_id to detach. Rejects cycles and pinned sources.',
    parameters: { type: 'OBJECT', properties: { clip_id: S, target_clip_id: S }, required: ['clip_id'] } },
];
const finite = n => typeof n === 'number' && Number.isFinite(n);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export function trackingQuality(points, from, to) {
  let weak = 0, weighted = 0, min = 1;
  for (let i = 0; i < points.length; i++) {
    const p = points[i], dt = Math.max(0, Math.min(to, points[i + 1]?.t ?? to) - Math.max(from, p.t));
    weighted += p.c * dt;weak += p.c < .35 ? dt : 0;min = Math.min(min, p.c);
  }
  return { mean: weighted / (to - from), minimum: min, weak_fraction: weak / (to - from) };
}
// A zero-phase low-pass removes tracker jitter without a persistent following
// delay. Time-based weights preserve irregularly sampled/simplified paths.
export function smoothTrack(points, seconds) {
  if (!(seconds > 0) || points.length < 3) return points.map(p => ({ ...p }));
  const out = points.map(p => ({ ...p }));
  for (let i = 1; i < out.length; i++) {
    const k = 1 - Math.exp(-(out[i].t - out[i - 1].t) / seconds);
    for (const axis of ['x', 'y']) out[i][axis] = out[i - 1][axis] + k * (out[i][axis] - out[i - 1][axis]);
  }
  for (let i = out.length - 2; i >= 0; i--) {
    const k = 1 - Math.exp(-(out[i + 1].t - out[i].t) / seconds);
    for (const axis of ['x', 'y']) out[i][axis] = out[i + 1][axis] + k * (out[i][axis] - out[i + 1][axis]);
  }
  return out;
}
export function subjectFraming(project, media, clip, points, subject, desired = points) {
  const { fx, fy } = fitFactors(project, media), scale = Math.max(1 / fx, 1 / fy);
  const keyframes = { ...(clip.keyframes || {}) };
  for (const key of ['scale', 'x', 'y', 'rot']) delete keyframes[key];
  for (const [axis, factor, mirror] of [['x', fx, 'mirror'], ['y', fy, 'flipv']]) {
    const extent = factor * scale, room = Math.max(0, (extent - 1) / 2);
    const flip = clip.effects?.includes(mirror);
    const center = point => {
      const value = point[axis] + (subject ? subject[axis === 'x' ? 'dx' : 'dy'] : 0);
      return flip ? 1 - value : value;
    };
    const radius = subject ? subject[axis === 'x' ? 'w' : 'h'] / 2 : 0;
    const keys = [];
    for (let i = 0; i < points.length; i++) {
      const point = points[i], at = center(point);
      let low = -room, high = room;
      if (subject) {
        if (at - radius < -1e-7 || at + radius > 1 + 1e-7) return { outsideAt: point.t };
        low = Math.max(low, (0.5 - at + radius) * extent - .5);
        high = Math.min(high, (0.5 - at - radius) * extent + .5);
        if (low > high + 1e-7) return { outsideAt: point.t };
        // Prefer a small margin where possible without exposing the canvas.
        const padding = Math.min(.025, Math.max(0, (high - low) / 2));
        low += padding; high -= padding;
      }
      keys.push({ t: point.t, v: clamp((.5 - center(desired[i])) * extent, low, high) });
    }
    keyframes[axis] = keys;
  }
  return { crop: { l: 0, t: 0, r: 0, b: 0 }, transform: { ...DEFAULT_TRANSFORM, scale }, keyframes, anim: undefined };
}
// evidenceId: the identity frames were presented under when it is not the request id (an outside agent's session).
export function createTrackingTools({ project, dispatch, after, findClip, api, requestId, evidenceId }) {
  const startOf = f => f.track === 'video' ? videoLayout(project().videoClips).find(row => row.clip.id === f.clip.id).start : f.clip.start;
  const unlocked = f => { if (isLayerLocked(project(), f.track, clipLayer(f.track, f.clip))) throw Error('The selected clip is on a locked layer.'); };
  return {
    async track_subject({ clip_id, frame_id, pick, box = { w: .08, h: .12 }, subject_bounds, reframe = true, smoothing_sec = .2, allow_low_confidence = false }) {
      const p = project(), f = findClip(clip_id), m = f && p.media.find(m => m.id === f.clip.mediaId);
      if (!f || !['video', 'overlay'].includes(f.track) || f.clip.gap || m?.type !== 'video') throw Error('Choose a main or overlay video clip.');
      unlocked(f);
      if (f.clip.pin) throw Error('Detach this clip’s pin before tracking/reframing it.');
      if (typeof frame_id !== 'string' || !frame_id || !pick || ![pick.x, pick.y].every(n => finite(n) && n >= 0 && n <= 1)) throw Error('Use an inspected raw starting frame and a normalized source point.');
      if (![box.w, box.h].every(n => finite(n) && n >= .01 && n <= .5)) throw Error('Tracking box w/h must be from .01 to .5.');
      let subject;
      if (subject_bounds) {
        const { x, y, w, h } = subject_bounds;
        if (![x, y, w, h].every(finite) || x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 1 || y + h > 1 ||
            pick.x < x || pick.x > x + w || pick.y < y || pick.y > y + h) {
          throw Error('Use normalized subject_bounds inside the raw frame with the tracking pick inside the bounds.');
        }
        subject = { dx: x + w / 2 - pick.x, dy: y + h / 2 - pick.y, w, h };
      }
      if (!finite(smoothing_sec) || smoothing_sec < 0 || smoothing_sec > 2 || typeof reframe !== 'boolean' || typeof allow_low_confidence !== 'boolean') throw Error('Use smoothing_sec 0–2 and boolean reframe/allow_low_confidence.');
      if (!api.agentMediaJob) throw Error('Restart ClipCraft to load tracking jobs.');
      const c = f.clip, start = startOf(f);
      const timelineAt = at => Number((start + (at - c.in) / (c.speed || 1)).toFixed(6));
      const failure = (code, explanation, at = c.in, tracked) => {
        const source_sec = clamp(finite(at) ? at : c.in, c.in, c.out);
        const timeline_sec = timelineAt(source_sec);
        return { error: `${explanation} Check timeline ${timeline_sec}s (source ${Number(source_sec.toFixed(6))}s). Inspect the raw clip at ${timelineAt(c.in)}s and pick a clearer patch for a retry. If needed, track a shorter segment from its own start.`,
          tracking_failure: { code, clip_id, source_range: { start_sec: c.in, end_sec: c.out },
            timeline_range: { start_sec: timelineAt(c.in), end_sec: timelineAt(c.out) }, affected_at: { source_sec, timeline_sec },
            ...(tracked ? { tracked_source_range: tracked } : {}),
            retry_inspection: { source: 'clip', clip_id, times_sec: [start] } } };
      };
      const result = await api.agentMediaJob({ requestId, ...(evidenceId ? { evidenceId } : {}), action: 'track', item: m, from: c.in, to: c.out, frame_ids: [frame_id], pick, box });
      if (result?.canceled) return { error: result.error || 'Tracking stopped.', canceled: true };
      if (result?.error) return failure('tracking_job_failed', result.error);
      const points = result?.points;
      if (!Array.isArray(points) || !points.length || points.length > 20000) return failure('invalid_path', 'The tracker did not return a usable path.');
      const invalid = points.findIndex((point, index) => !point || ![point.t, point.x, point.y, point.c].every(finite) ||
        point.t < c.in - .001 || point.t > c.out || [point.x, point.y, point.c].some(value => value < 0 || value > 1) ||
        index > 0 && point.t <= points[index - 1].t);
      if (invalid >= 0) return failure('invalid_sample', 'The tracker returned an invalid sample.', points[invalid]?.t);
      const tracked = { start_sec: points[0].t, end_sec: points.at(-1).t };
      if (Math.abs(tracked.start_sec - c.in) > .05) return failure('missing_start', 'Tracking did not cover the start of this clip.', c.in, tracked);
      if (tracked.end_sec < c.out - .15) {
        const next = tracked.end_sec + 1 / (result.fps || 30);
        return failure('incomplete_path', `Tracking ended at source ${tracked.end_sec}s before the clip ended.`, next, tracked);
      }
      const quality = trackingQuality(points, c.in, c.out);
      if (quality.weak_fraction > .35 && !allow_low_confidence) {
        const weakAt = points.find(point => point.c < .35).t;
        return failure('low_confidence', `Tracking lost the target for ${Math.round(quality.weak_fraction * 100)}% of the source range.`, weakAt, tracked);
      }
      const track = { box, pick, fps: result.fps, points, quality, method: 'template', ...(subject ? { subject } : {}) };
      const framing = reframe ? subjectFraming(p, m, c, points, subject, smoothTrack(points, smoothing_sec * (c.speed || 1))) : {};
      if (framing.outsideAt !== undefined) return failure('subject_cannot_fill', 'The subject bounds cannot fit within a full-canvas crop. Choose a shorter range, wider framing or different footage.', framing.outsideAt, tracked);
      const patch = { track, ...framing };
      dispatch({ type: 'update', track: f.track, id: clip_id, patch });
      return after({ clip_id, reframed: reframe, tracking: { points: points.length, source_start_sec: c.in, source_end_sec: c.out, confidence: quality, cached: !!result.cached },
        ...(quality.weak_fraction > 0 ? { warning: 'Some source intervals have weak matches; review actual playback for subject loss.' } : {}) });
    },
    async pin_to_subject({ clip_id, target_clip_id }) {
      const f = findClip(clip_id);
      if (!f || !['overlay', 'text'].includes(f.track)) throw Error('Choose an overlay or text follower.');
      unlocked(f);
      if (!target_clip_id) { dispatch({ type: 'update', track: f.track, id: clip_id, patch: { pin: undefined } });return after({ clip_id, pinned: false }); }
      const target = findClip(target_clip_id);
      if (!target || target.clip.id === clip_id || !['video', 'overlay'].includes(target.track) || !target.clip.track?.points?.length || target.clip.pin) throw Error('Choose a different, unpinned picture source with a tracked path.');
      const start = startOf(f), end = start + (f.track === 'text' ? f.clip.duration : clipLen(f.clip)), sourceStart = startOf(target), sourceEnd = sourceStart + clipLen(target.clip);
      if (start < sourceStart || end > sourceEnd + .001) throw Error('The tracked source must cover the entire follower interval.');
      dispatch({ type: 'update', track: f.track, id: clip_id, patch: { pin: { to: target_clip_id } } });
      return after({ clip_id, pinned: true, target_clip_id });
    },
  };
}
