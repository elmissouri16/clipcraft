// Manual edits of Main carry titles, captions, overlays and sound along in new projects
// (project.followMain), undo as one step, and never remove or shorten the user's own work.
// Usage: node tests/unit/editor/test-follow-main-default.mjs
import assert from 'node:assert/strict';
import { emptyProject, historyReducer, layerFollowsMain, normalizeProject } from '../../../src/state/store.js';

const run = (state, ...actions) => actions.reduce(historyReducer, state);
const cue = (id, start, duration = 1) => ({ id, start, duration, text: 'one two', caption: true, layer: 1,
  words: [{ text: 'one', start: 0, end: duration / 2 }, { text: 'two', start: duration / 2, end: duration }] });
function fresh(extra = {}) {
  const project = { ...emptyProject(),
    media: [{ id: 'm', name: 'a.mp4', path: '/a', type: 'video', duration: 60, width: 1920, height: 1080, hasAudio: true },
      { id: 'song', name: 's.mp3', path: '/s', type: 'audio', duration: 120, hasAudio: true }],
    videoClips: [{ id: 'a', mediaId: 'm', in: 0, out: 4 }, { id: 'b', mediaId: 'm', in: 10, out: 14 }, { id: 'c', mediaId: 'm', in: 20, out: 24 }],
    textClips: [{ id: 'intro', text: 'Intro', start: 1, duration: 1, layer: 0 }, { id: 'titleC', text: 'C', start: 9, duration: 2, layer: 0 }, cue('capA', 2), cue('capB', 5), cue('capC', 9)],
    audioClips: [{ id: 'bed', mediaId: 'song', start: 0, in: 0, out: 12 }],
    overlayClips: [{ id: 'pip', mediaId: 'm', start: 5, in: 30, out: 32, layer: 0 }], ...extra };
  return run({ past: [], present: project, future: [] }, { type: 'load', project });
}
const starts = (state) => Object.fromEntries(['textClips', 'audioClips', 'overlayClips'].flatMap((key) => state.present[key].map((c) => [c.id, Math.round(c.start * 1000) / 1000])));

// New projects follow; a file saved before the switch existed keeps its behaviour; the choice is saved.
assert.equal(emptyProject().followMain, true);
const { followMain, ...older } = emptyProject();
assert.equal(normalizeProject(older).followMain, false);
assert.equal(normalizeProject({ ...older, followMain: true }).followMain, true);

// Delete the first shot: what plays over later shots moves with them, the captions of the removed words go,
// the title and the music the user placed stay, and one Undo brings everything back.
let st = fresh(), before = st.present;
let after = run(st, { type: 'delete', track: 'video', id: 'a' });
assert.deepEqual(starts(after), { intro: 1, titleC: 5, capB: 1, capC: 5, bed: 0, pip: 1 });
assert.equal(after.present.audioClips[0].out, 12, 'music is never shortened by a manual edit');
assert.equal(after.past.length, 1);
assert.deepEqual(run(after, { type: 'undo' }).present, before);

// Reorder: titles go with their shot, the music bed stays under the whole video.
after = run(st, { type: 'moveVideo', id: 'c', index: 0 });
assert.deepEqual(starts(after), { intro: 5, titleC: 1, capA: 6, capB: 9, capC: 1, bed: 0, pip: 9 });
after = run(st, { type: 'moveVideo', id: 'a', index: 2 });
assert.equal(starts(after).bed, 0, 'moving the opening shot does not leave the opening silent');

// A shot put in front of the first one.
after = run(st, { type: 'addToTimeline', mediaId: 'm', clipId: 'new', index: 0 });
assert.equal(starts(after).bed, 0);
assert.ok(starts(after).capA > 60 && starts(after).intro > 60);

// A trim drag: captions cut by the handle come back when the same drag goes back.
const drag = (delta) => ({ type: 'trimClip', track: 'video', id: 'a', edge: 'right', delta });
after = run(st, { type: 'beginGesture' }, drag(3), drag(0.5), { type: 'endGesture' });
assert.deepEqual(starts(after), { intro: 1, titleC: 8.5, capA: 2, capB: 4.5, capC: 8.5, bed: 0, pip: 4.5 });
assert.deepEqual(run(after, { type: 'undo' }).present, before);

// The edit is never refused because two titles meet: the second gets its own layer.
st = fresh({ textClips: [{ id: 'one', text: '1', start: 1, duration: 2, layer: 0 }, { id: 'two', text: '2', start: 5.5, duration: 2, layer: 0 }] });
after = run(st, { type: 'delete', track: 'video', id: 'a' });
assert.deepEqual([after.present.videoClips.length, starts(after).two], [2, 1.5]);
assert.notEqual(after.present.textClips[0].layer, after.present.textClips[1].layer);

// Switched off, nothing moves. The switch is not an edit: no Undo step, and Undo keeps it.
st = fresh();
let off = run(st, { type: 'setFollowMain', on: false });
assert.equal(off.past.length, 0);
after = run(off, { type: 'delete', track: 'video', id: 'a' });
assert.deepEqual([starts(after).titleC, starts(after).capA], [9, 2]);
assert.equal(run(after, { type: 'undo' }).present.followMain, false);
after = run(st, { type: 'delete', track: 'video', id: 'a' }, { type: 'setFollowMain', on: false }, { type: 'undo' });
assert.equal(after.present.followMain, false);

// One layer can opt out, survives a lock toggle, and the project switch speaks for every layer again.
const layer = (patch) => ({ type: 'setLayerState', track: 'text', layer: 0, patch });
let one = run(st, layer({ ripple: false }), layer({ locked: true }), layer({ locked: false }));
assert.deepEqual([layerFollowsMain(one.present, 'text', 0), layerFollowsMain(one.present, 'text', 1)], [false, true]);
after = run(one, { type: 'delete', track: 'video', id: 'a' });
assert.deepEqual([starts(after).titleC, starts(after).capC], [9, 5]);
one = run(st, layer({ locked: true }));
assert.equal(layerFollowsMain(one.present, 'text', 0), true, 'locking a layer does not change whether it follows');
one = run(st, layer({ ripple: false }), { type: 'setFollowMain', on: true });
assert.deepEqual(one.present.layerState, {});

// An agent batch times its own pieces.
after = run(st, { type: 'batch', followMain: false, actions: [{ type: 'delete', track: 'video', id: 'a' }] });
assert.equal(starts(after).titleC, 9);
console.log('manual Main edits: titles, captions, overlays and music follow by default and undo in one step');
