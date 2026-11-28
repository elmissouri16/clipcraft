import { clipLen, projectDuration, videoLayout, renderable } from "../../state/store.js";
import { resolveStyle } from '../text/style.js';

const visualClip = (clip, project) => {
  const { volume, muted, fadeIn, fadeOut, fadeInOffset, fadeOutOffset, audioFx, enhance, volumeKeys, ...visual } = clip;
  const m = project.media?.find(media => media.id === clip.mediaId);
  return JSON.stringify({ ...visual, source: m && { path: m.path, width: m.width, height: m.height, rotation: m.rotation, mtime: m.mtime, size: m.size } });
};
function regions(project) {
  return [
    ...videoLayout(project.videoClips || []).map(row => ({ key: `video:${row.clip.id}`, start: row.start, end: row.end, clip: row.clip })),
    ...(project.overlayClips || []).map(clip => ({ key: `overlay:${clip.id}`, start: clip.start, end: clip.start + clipLen(clip), clip })),
    ...['textClips', 'effectClips'].flatMap(track => (project[track] || []).map(clip => ({ key: `${track}:${clip.id}`, start: clip.start, end: clip.start + clip.duration, clip }))),
  ];
}
// Requirements refer to affected intervals, rather than accepting any frame at
// the latest revision. Removed/moved clips also require checking the old area.
export function changedVisualRegions(before, after) {
  before=renderable(before);after=renderable(after);
  const old = new Map(regions(before).map(region => [region.key, region]));
  const next = new Map(regions(after).map(region => [region.key, region]));
  const videoMedia = new Set(after.media.filter(media => media.type === 'video').map(media => media.id));
  const layers = p => {
    const occupied=new Set([...(p.videoClips.length?['video:0']:[]),...(p.overlayClips||[]).map(c=>`overlay:${c.layer??0}`),...(p.textClips||[]).map(c=>`text:${c.layer??0}`),...(p.effectClips?.length?['effect:0']:[])]);
    return Object.entries(p.layerState||{}).filter(([key])=>occupied.has(key));
  };
  const globalChange = ['width', 'height', 'background', 'fps'].some(key => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
    || JSON.stringify(layers(before)) !== JSON.stringify(layers(after));
  const duration = projectDuration(after), fps = after.fps || 30, requirements = [];
  for (const key of new Set([...old.keys(), ...next.keys()])) {
    const a = old.get(key), b = next.get(key);
    if (!globalChange && a && b && a.start === b.start && a.end === b.end && visualClip(a.clip, before) === visualClip(b.clip, after)) continue;
    for (const region of [a, b].filter(Boolean)) {
      let start = Math.max(0, region.start), end = Math.min(duration, region.end);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
      if (region === b && region.key.startsWith('textClips:') && !region.clip.caption) {
        // The entrance alone can hide a collision that appears once the title settles.
        const { animIn, animOut } = resolveStyle(region.clip);
        const settledStart = Math.max(start, region.start + (animIn.id === 'none' ? 0 : animIn.dur));
        const settledEnd = Math.min(end, region.end - (animOut.id === 'none' ? 0 : animOut.dur));
        if (Math.ceil(settledStart * fps) / fps < settledEnd) {
          start = settledStart;
          end = settledEnd;
        }
      }
      // Camera or subject motion can be baked into a source video without editor keyframes.
      const picture = region.key.startsWith('video:') && videoMedia.has(region.clip.mediaId);
      const spans = (picture || region.clip.keyframes || region.clip.anim) && end - start > 1 / fps * 3
        ? [[start, start + (end - start) / 3], [start + (end - start) / 3, start + (end - start) * 2 / 3], [start + (end - start) * 2 / 3, end]] : [[start, end]];
      for (const [from, to] of spans) {
        const time = Math.min((Math.ceil(to * fps) - 1) / fps, Math.max(Math.ceil(from * fps) / fps, Math.round((from + to) / 2 * fps) / fps));
        if (time >= from && time < to) requirements.push({ start: from, end: to, time });
      }
    }
  }
  if (globalChange && !requirements.length && duration > 0) requirements.push({ start: 0, end: duration, time: 0 });
  return [...new Map(requirements.map(region => [`${region.start}:${region.end}`, region])).values()].map(region => ({ ...region, checked: false }));
}
// A revision can change for audio or library operations. Preserve reviewed
// intervals unless their composition actually changed since the last check.
export function updateVisualRequirements(initial, before, after, previous) {
  const dirty = changedVisualRegions(before, after);
  return changedVisualRegions(initial, after).map(region => ({ ...region,
    checked: previous.some(old => old.checked && old.start === region.start && old.end === region.end && old.time === region.time)
      && !dirty.some(change => change.start < region.end && change.end > region.start),
  }));
}
export function markVisualCoverage(requirements, frames = []) {
  for (const requirement of requirements) if (frames.some(frame => ['timeline', 'rendered'].includes(frame.source) && Number.isFinite(frame.time_sec) && frame.time_sec >= requirement.start && frame.time_sec < requirement.end)) requirement.checked = true;
}
const FRAMES_PER_SHEET = 6;
const SHEETS_PER_REVIEW = 4;
const MAX_REVIEW_IMAGES = 6;

export function nextVisualSamples(requirements, limit = FRAMES_PER_SHEET * SHEETS_PER_REVIEW) {
  return [...new Set(requirements.filter(region => !region.checked).map(region => region.time))].slice(0, limit);
}

// Keep the same requested timestamps and per-sheet resolution. The attachment
// limit also applies when sheet composition falls back to individual frames.
export async function captureVisualReview(times, inspect, revision, checkCurrent) {
  const frames = [], review_images = [];
  for (let offset = 0; offset < times.length && review_images.length < MAX_REVIEW_IMAGES; offset += FRAMES_PER_SHEET) {
    const result = await inspect(times.slice(offset, offset + FRAMES_PER_SHEET));
    checkCurrent?.();
    if (result.error) return result;
    if (result.revision !== revision) return { error: 'The project changed during visual verification.' };
    if (!result.frames?.length) return { error: 'Frame inspection returned no samples.' };
    if (result.sheet_id) {
      const cells = result.sheet_cells;
      const captured = new Set(result.frames.map(frame => frame.id));
      if (cells?.length !== captured.size || new Set(cells.map(cell => cell.id)).size !== captured.size || cells.some(cell => !captured.has(cell.id))) {
        return { error: 'Contact sheet cells did not match the captured frames.' };
      }
      review_images.push({ id: result.sheet_id, cells });
      frames.push(...result.frames);
    } else {
      const attached = result.frames.slice(0, MAX_REVIEW_IMAGES - review_images.length);
      review_images.push(...attached.map(({ id }) => ({ id })));
      frames.push(...attached);
    }
  }
  return { revision, frames, review_images };
}
