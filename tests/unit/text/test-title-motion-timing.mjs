import assert from 'node:assert/strict';
import { historyReducer, normalizeProject, cutRanges } from '../../../src/state/store.js';
import { createTextFrameState } from '../../../src/features/text/frameState.js';
import { titleMotionTime } from '../../../src/features/text/style.js';

const title = { id: 'title', start: 0, duration: 4, text: 'Title', animIn: { id: 'fade', dur: .8 },
  animOut: { id: 'fade', dur: .8 }, animLoop: { id: 'float', speed: 1 } };
const project = { ...normalizeProject({}), videoClips: [{ id: 'bed', gap: true, in: 0, out: 4 }], textClips: [title] };
const apply = (present, action) => historyReducer({ present, past: [], future: [] }, action).present;
const split = (p, id, t, newId) => apply(p, { type: 'split', track: 'text', id, t, newId });
let p = split(project, 'title', 2, 'middle');
p = split(p, 'middle', 2.5, 'right');
for (const piece of p.textClips) {
  for (const local of [0, piece.duration / 2, piece.duration]) {
    assert.deepEqual(titleMotionTime(piece, local), titleMotionTime(title, piece.start + local));
  }
}
const reloaded = normalizeProject(JSON.parse(JSON.stringify(p)));
assert.deepEqual(reloaded.textClips, p.textClips);
const trim = (p, edge, delta) => apply(p, { type: 'trimClip', track: 'text', id: 'right', edge, delta });
const shorter = trim(reloaded, 'left', .25);
const shortened = shorter.textClips[2];
assert.equal(shortened.start, 2.75);
assert.deepEqual(titleMotionTime(shortened, .125), titleMotionTime(title, 2.875));
assert.deepEqual(titleMotionTime(trim(shorter, 'left', -.25).textClips[2], 0), titleMotionTime(title, 2.5));

const edited = apply(p, { type: 'update', track: 'text', id: 'middle', patch: { animIn: { id: 'pop', dur: .5 } } });
assert.equal(titleMotionTime(edited.textClips[1], 0).entrance, 0);
assert.equal(titleMotionTime(edited.textClips[1], 0).loop, 2);
const cut = cutRanges(project, [{ start: 1, end: 2 }], { ripple: true });
assert.deepEqual(cut.textClips.map(c => c.start), [0, 1]);
assert.deepEqual(titleMotionTime(cut.textClips[1], .25), titleMotionTime(title, 2.25));

// The exporter may cache a static frame only when neither retained fade is active.
const noLoop = { ...project, textClips: [{ ...title, animLoop: { id: 'none' } }] };
const frame = createTextFrameState(split(noLoop, 'title', .3, 'tail'));
assert.notEqual(frame(.31).key, frame(.4).key);
assert.equal(frame(1.5).key, frame(1.6).key);
assert.notEqual(frame(3.4).key, frame(3.5).key);
console.log('Title animation clocks stay continuous through split, cut, trim and save/reload.');
