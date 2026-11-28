// Unit checks for the track magnet logic in src/state/store.js. Usage: node tests/unit/editor/test-magnet.mjs
import assert from 'node:assert/strict';
import { historyReducer, normalizeProject, videoLayout } from "../../../src/state/store.js";

const mk = (id, len) => ({ id, mediaId: 'm', in: 0, out: len, speed: 1 });
const layout = (p) => videoLayout(p.videoClips).map((l) => `${l.clip.gap ? 'GAP' : l.clip.id}@${l.start}-${l.end}`).join(' ');
const audio = (p) => p.audioClips.map((c) => `${c.id}@${c.start}(${c.out - c.in})`).join(' ');
const fresh = () => ({
  past: [],
  present: {
    ...normalizeProject({}),
    media: [{ id: 'm', type: 'video', duration: 20 }],
    videoClips: [mk('a', 4), mk('b', 4), mk('c', 4)],
    audioClips: [
      { id: 'x', mediaId: 'm', start: 0, in: 0, out: 2 },
      { id: 'y', mediaId: 'm', start: 3, in: 0, out: 2 },
      { id: 'z', mediaId: 'm', start: 6, in: 0, out: 2 },
    ],
    textClips: [
      { id: 't1', text: 'a', start: 0, duration: 2 },
      { id: 't2', text: 'b', start: 3, duration: 2 },
    ],
  },
  future: [],
});
const run = (st, ...actions) => actions.reduce(historyReducer, st);

// Main track, magnet on: deleting closes the gap.
let st = run(fresh(), { type: 'delete', track: 'video', id: 'b' });
assert.equal(layout(st.present), 'a@0-4 c@4-8');

// Magnet off: deleting leaves a gap, and deleting the gap closes it again.
st = run(fresh(), { type: 'setMagnet', track: 'video', on: false }, { type: 'delete', track: 'video', id: 'b' });
assert.equal(layout(st.present), 'a@0-4 GAP@4-8 c@8-12');
st = run(st, { type: 'delete', track: 'video', id: st.present.videoClips[1].id });
assert.equal(layout(st.present), 'a@0-4 c@4-8');

// Magnet off: trimming the right edge keeps later clips in place; repeated moves do not accumulate.
st = run(fresh(), { type: 'setMagnet', track: 'video', on: false }, { type: 'beginGesture' },
  { type: 'trimClip', track: 'video', id: 'a', edge: 'right', delta: 1 },
  { type: 'trimClip', track: 'video', id: 'a', edge: 'right', delta: 1.5 });
assert.equal(layout(st.present), 'a@0-2.5 GAP@2.5-4 b@4-8 c@8-12');
// ...and dragging it back out uses up the gap but never pushes b.
st = run(st, { type: 'endGesture' }, { type: 'beginGesture' }, { type: 'trimClip', track: 'video', id: 'a', edge: 'right', delta: -9 });
assert.equal(layout(st.present), 'a@0-4 b@4-8 c@8-12');

// Left edge with magnet off leaves a gap before the clip.
st = run(fresh(), { type: 'setMagnet', track: 'video', on: false }, { type: 'beginGesture' },
  { type: 'trimClip', track: 'video', id: 'b', edge: 'left', delta: 1 });
assert.equal(layout(st.present), 'a@0-4 GAP@4-5 b@5-8 c@8-12');

// Turning the magnet back on closes all gaps.
st = run(st, { type: 'endGesture' }, { type: 'setMagnet', track: 'video', on: true });
assert.equal(layout(st.present), 'a@0-4 b@4-7 c@7-11');

// Audio magnet on (default): delete ripples; trim ripples; later clips never move before the edit.
st = run(fresh(), { type: 'delete', track: 'audio', id: 'y' });
assert.equal(audio(st.present), 'x@0(2) z@4(2)');
st = run(fresh(), { type: 'beginGesture' }, { type: 'trimClip', track: 'audio', id: 'x', edge: 'right', delta: 1 });
assert.equal(audio(st.present), 'x@0(1) y@2(2) z@5(2)');
st = run(fresh(), { type: 'beginGesture' }, { type: 'trimClip', track: 'audio', id: 'y', edge: 'left', delta: 0.5 });
assert.equal(audio(st.present), 'x@0(2) y@3(1.5) z@5.5(2)');

// Audio magnet off: deleting does not move anything.
st = run(fresh(), { type: 'setMagnet', track: 'audio', on: false }, { type: 'delete', track: 'audio', id: 'y' });
assert.equal(audio(st.present), 'x@0(2) z@6(2)');

// Text magnet is off by default (captions keep their timing); turning it on ripples.
st = run(fresh(), { type: 'delete', track: 'text', id: 't1' });
assert.equal(st.present.textClips.map((c) => `${c.id}@${c.start}`).join(' '), 't2@3');
st = run(fresh(), { type: 'setMagnet', track: 'text', on: true }, { type: 'delete', track: 'text', id: 't1' });
assert.equal(st.present.textClips.map((c) => `${c.id}@${c.start}`).join(' '), 't2@1');

// Undo restores a delete in one step.
st = run(fresh(), { type: 'delete', track: 'audio', id: 'y' }, { type: 'undo' });
assert.equal(audio(st.present), 'x@0(2) y@3(2) z@6(2)');

// Both Main handles ripple on the same clock. An opted-in layer follows the
// downstream shot through repeated absolute gesture deltas.
for (const edge of ['left', 'right']) {
  const start = fresh();
  start.present.textClips = [{ id: 'cue', text: 'shot B', start: 4.5, duration: 1 }];
  const flag = { type: 'setLayerState', track: 'text', layer: 0, patch: { ripple: true } };
  const drag = delta => ({ type: 'trimClip', track: 'video', id: 'a', edge, delta });
  const opted = run(start, flag, { type: 'beginGesture' }, drag(0.5), drag(1), { type: 'endGesture' });
  assert.equal(layout(opted.present), 'a@0-3 b@3-7 c@7-11');
  assert.equal(opted.present.textClips[0].start, 3.5);
  assert.equal(run(opted, { type: 'undo' }).present.textClips[0].start, 4.5);
  assert.equal(run(start, drag(1)).present.textClips[0].start, 4.5);
}

// Trimming from the left preserves timing relative to retained source frames.
const nested = fresh();
nested.present.textClips = [{ id: 'cue', text: 'shot A', start: 2, duration: 1 }];
const sync = { type: 'setLayerState', track: 'text', layer: 0, patch: { ripple: true } };
const trimHead = { type: 'trimAtPlayhead', track: 'video', id: 'a', t: 1, side: 'left', newId: 'a-rest' };
assert.equal(run(nested, sync, trimHead).present.textClips[0].start, 1);
assert.equal(run(nested, sync, { type: 'trimClip', track: 'video', id: 'a', edge: 'left', delta: 1 }).present.textClips[0].start, 1);

// If a ripple would collide with a cue whose source frames were removed,
// the entire shortcut is refused as one edit.
nested.present.textClips.unshift({ id: 'lead', text: 'lead', start: 0.5, duration: 0.75 });
const withCollision = run(nested, sync);
assert.equal(run(withCollision, trimHead), withCollision);

const mixedAudio = fresh();
mixedAudio.present.videoClips[1].linkId = 'pair';
mixedAudio.present.audioClips = [
  { ...mk('mic', 4), start: 4, layer: 0, linkId: 'pair' },
  { ...mk('music', 2), start: 8, layer: 0 },
];
const synced = run(mixedAudio, { ...sync, track: 'audio' },
  { type: 'trimClip', track: 'video', id: 'a', edge: 'right', delta: 1 });
assert.equal(layout(synced.present), 'a@0-3 b@3-7 c@7-11');
assert.deepEqual(synced.present.audioClips.map(c => [c.id, c.start, c.layer]), [['mic', 3, 0], ['music', 7, 0]]);

const duplicated = run(nested, sync, { type: 'duplicate', track: 'video', id: 'a', newId: 'a-copy' });
assert.equal(layout(duplicated.present), 'a@0-4 a-copy@4-8 b@8-12 c@12-16');
assert.deepEqual(duplicated.present.textClips, nested.present.textClips);
const withCueOnB = fresh();
withCueOnB.present.textClips = [{ ...nested.present.textClips[1], start: 4.5 }];
assert.equal(run(withCueOnB, sync, { type: 'duplicate', track: 'video', id: 'a', newId: 'a-copy' })
  .present.textClips[0].start, 8.5);

// Removing a source used by multiple Main shots follows the same clock as
// deleting those shots. All references are removed together in one Undo step.
const library = fresh();
library.present.media = [...library.present.media, { id: 'source', type: 'video', duration: 20 }];
library.present.videoClips.splice(1, 1, { ...mk('b', 4), mediaId: 'source' },
  { ...mk('b2', 4), mediaId: 'source', transition: { type: 'fade', duration: 1 } });
library.present.textClips = [{ id: 'title', text: 'shot C', start: 11.5, duration: 1 }];
const remove = { type: 'removeMedia', id: 'source' };
const stayed = run(library, sync, { type: 'setMagnet', track: 'video', on: false }, remove);
assert.equal(layout(stayed.present), 'a@0-4 GAP@4-11 c@11-15');
assert.equal(stayed.present.textClips[0].start, 11.5);
const closed = run(library, sync, remove);
assert.equal(layout(closed.present), 'a@0-4 c@4-8');
assert.equal(closed.present.textClips[0].start, 4.5);
assert.equal(closed.present.media.some(item => item.id === 'source'), false);
assert.deepEqual(run(closed, { type: 'undo' }).present, run(library, sync).present);
const occupied = { ...library, present: { ...library.present,
  textClips: [...library.present.textClips, { id: 'fixed', text: 'shot B', start: 4.5, duration: 1, layer: 0 }] } };
const blocked = run(occupied, sync);
assert.equal(run(blocked, remove), blocked, 'a ripple collision refuses the entire source removal');

// Old project files get default magnets.
// R1 (2026-11-01): the sticker magnet toggle was removed with the Stickers feature.
assert.deepEqual(normalizeProject({ videoClips: [] }).magnet, { video: true, overlay: false, audio: true, text: false });

console.log('MAGNET OK');
