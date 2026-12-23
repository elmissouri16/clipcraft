import { clipLen, videoLayout } from '../../state/store.js';

const FREE = ['textClips', 'overlayClips', 'audioClips', 'effectClips'];
const lengthOf = (clip) => clip.duration ?? clipLen(clip);
const near = (a, b) => Math.abs(a - b) < 1e-6;
const EDITS = new Set(['delete', 'moveVideo', 'update', 'duplicate', 'moveToMain', 'moveToOverlay', 'addToTimeline', 'applyMediaImport']);

// What an agent's edit of the Main track did to everything timed against it, so the model can report it
// and look at content that now plays over other footage. Adds to `earlier` (steps of one operation).
export function followedContent(before, after, action, earlier) {
  if (before.videoClips === after.videoClips || !EDITS.has(action.type)) return earlier;
  const out = { moved: earlier?.moved || 0, removed: [...(earlier?.removed_clip_ids || [])], shortened: [...(earlier?.shortened_clip_ids || [])], check: [...(earlier?.check_clip_ids || [])] };
  const old = videoLayout(before.videoClips), now = new Map(videoLayout(after.videoClips).map((row) => [row.clip.id, row]));
  for (const key of FREE) {
    const next = new Map((after[key] || []).map((clip) => [clip.id, clip]));
    for (const clip of before[key] || []) {
      if (clip.id === action.id) continue;
      const kept = next.get(clip.id);
      if (!kept) { out.removed.push(clip.id); continue; }
      if (lengthOf(kept) < lengthOf(clip) - 1e-6) out.shortened.push(clip.id);
      if (!near(kept.start, clip.start)) { out.moved++; continue; }
      // Unmoved although the shot it opened on is gone or elsewhere: it now plays over other footage.
      const shot = !kept.linkId && old.find((row) => !row.clip.gap && clip.start >= row.start - 1e-6 && clip.start < row.end - 1e-6);
      if (shot && clip.start > 1e-6 && (!now.has(shot.clip.id) || !near(now.get(shot.clip.id).start, shot.start))) out.check.push(clip.id);
    }
  }
  if (!out.moved && !out.removed.length && !out.shortened.length && !out.check.length) return earlier;
  const list = (ids) => [...new Set(ids)].slice(0, 40);
  return { moved: out.moved,
    ...(out.removed.length ? { removed_clip_ids: list(out.removed) } : {}),
    ...(out.shortened.length ? { shortened_clip_ids: list(out.shortened) } : {}),
    ...(out.check.length ? { check_clip_ids: list(out.check), check_note: 'These started in a shot that was removed or moved and stayed in place. Move or delete them if they no longer fit the picture.' } : {}) };
}
