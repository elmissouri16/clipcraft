// Clip menu actions: move between main and overlay, extract audio, paste, deactivate. Usage: node tests/unit/editor/test-clipmenu.mjs
import assert from 'node:assert/strict';
import { historyReducer, normalizeProject, pickAttributes, renderable, videoLayout } from "../../../src/state/store.js";

const run = (st, ...actions) => actions.reduce(historyReducer, st);
const mk = (id, mediaId, len) => ({ id, mediaId, in: 0, out: len, speed: 1, volume: 1, muted: false, transition: null });
const fresh = () => ({
  past: [],
  present: {
    ...normalizeProject({}),
    media: [{ id: 'v', type: 'video', duration: 10, hasAudio: true }, { id: 's', type: 'video', duration: 10, hasAudio: false }],
    videoClips: [mk('a', 'v', 2), mk('b', 'v', 3), mk('c', 's', 1)],
  },
  future: [],
});
const main = (p) => videoLayout(p.videoClips).map((l) => `${l.clip.gap ? 'GAP' : l.clip.id}@${l.start}`).join(' ');

// Main -> overlay closes up the main track (magnet on), the clip keeps its look and lands at `at`.
let st = run(fresh(), { type: 'update', track: 'video', id: 'b', patch: { filter: 'bw' } }, { type: 'moveToOverlay', id: 'b', at: 1.5 });
assert.equal(main(st.present), 'a@0 c@2');
assert.deepEqual(st.present.overlayClips.map((c) => [c.id, c.start, c.filter]), [['b', 1.5, 'bw']]);
// ... and back to the main track at index 1, in one undo step each.
st = run(st, { type: 'moveToMain', id: 'b', index: 1 });
assert.equal(main(st.present), 'a@0 b@2 c@5');
assert.equal(st.present.overlayClips.length, 0);
assert.equal('start' in st.present.videoClips[1], false);
st = run(st, { type: 'undo' });
assert.equal(st.present.overlayClips.length, 1);

// Magnet off: moving away leaves a gap.
st = run(fresh(), { type: 'setMagnet', track: 'video', on: false }, { type: 'moveToOverlay', id: 'a', at: 0 });
assert.equal(main(st.present), 'GAP@0 b@2 c@5');

// Extract audio: an audio clip at the clip's timeline position, the clip muted; never for silent media or twice.
st = run(fresh(), { type: 'extractAudio', track: 'video', id: 'b', newId: 'x' });
assert.deepEqual(st.present.audioClips.map((c) => [c.id, c.start, c.in, c.out]), [['x', 2, 0, 3]]);
assert.equal(st.present.videoClips[1].muted, true);
const again = run(st, { type: 'extractAudio', track: 'video', id: 'b', newId: 'y' });
assert.equal(again.present.audioClips.length, 1);
assert.equal(run(fresh(), { type: 'extractAudio', track: 'video', id: 'c', newId: 'z' }).present.audioClips.length, 0);

// Paste: main clips go where the time falls, free clips start there.
st = run(fresh(), { type: 'paste', track: 'video', clip: mk('a', 'v', 2), at: 2.4, newId: 'p1' });
assert.equal(main(st.present), 'a@0 p1@2 b@4 c@7');
st = run(st, { type: 'paste', track: 'overlay', clip: { ...mk('q', 'v', 2), start: 9 }, at: 1, newId: 'p2' });
assert.deepEqual(st.present.overlayClips.map((c) => [c.id, c.start]), [['p2', 1]]);

// Deactivated: a main clip plays as a gap, others are left out.
st = run(fresh(), { type: 'update', track: 'video', id: 'b', patch: { disabled: true } });
const r = renderable(st.present);
assert.equal(main(r), 'a@0 GAP@2 c@5');
const plain = fresh().present;
assert.equal(renderable(plain), plain, 'nothing deactivated: same object');

assert.deepEqual(pickAttributes({ id: 'k', filter: 'bw', transform: { scale: 2 }, in: 3 }), { filter: 'bw', transform: { scale: 2 } });
// Pasting a look onto a different recording must retain that recording's own sound.
const enhanced = { on: true, strength: 'strong', path: 'first-speaker.wav', from: 0, to: 2 };
const attributes = pickAttributes({ filter: 'bw', volume: 0.8, speed: 1.5, enhance: enhanced });
assert.deepEqual(attributes, { filter: 'bw', speed: 1.5, volume: 0.8 });
const otherVoice = { ...enhanced, path: 'second-speaker.wav' };
const pasted = run(fresh(),
  { type: 'update', track: 'video', id: 'b', patch: { enhance: otherVoice } },
  { type: 'update', track: 'video', id: 'b', patch: attributes },
  { type: 'update', track: 'video', id: 'a', patch: attributes });
assert.deepEqual(pasted.present.videoClips[1].enhance, otherVoice);
assert.equal(pasted.present.videoClips[0].enhance, undefined);
console.log('CLIP MENU OK');

const { clipAudioMix, audioGain } = await import('../../../src/features/audio/fades.js');
const originalMix = {in:2,out:6,speed:2,volume:.5,fadeIn:1,fadeOut:1,fadeInOffset:.25,fadeOutOffset:.1,
  volumeKeys:[{t:1,v:.25},{t:4,v:.75},{t:10,v:1}],audioFx:{highpass:80},enhance:{on:true,path:'voice.wav',from:2,to:6}};
const detachedMix = {...clipAudioMix(originalMix,true),in:0,out:4,speed:2};
for (const at of [0,.25,.5,1,1.5,2]) assert.ok(Math.abs(audioGain(originalMix,at,2)-audioGain(detachedMix,at,2))<1e-9);
assert.deepEqual(detachedMix.audioFx,originalMix.audioFx);
assert.deepEqual(detachedMix.enhance,{...originalMix.enhance,from:0,to:4});
assert.equal(clipAudioMix({...originalMix,out:5},true).enhance,undefined);
assert.deepEqual(clipAudioMix(originalMix).volumeKeys,originalMix.volumeKeys);
