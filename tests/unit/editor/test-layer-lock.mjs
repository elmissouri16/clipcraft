// Lock enforcement (Stage B): a locked layer refuses edits at the DISPATCH layer — every
// action that would touch its clips comes back with the state unchanged — while edits to
// other layers, layer-state toggles themselves, and undo all keep working.
import { emptyProject, historyReducer, layerStateOf, lockedMediaUse, uid } from "../../../src/state/store.js";

const fails = [];
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) fails.push(msg); };

const media = [
  { id: 'm1', path: '/x/a.mp4', type: 'video', duration: 10, width: 720, height: 1280, hasAudio: true },
  { id: 'm2', path: '/x/music.wav', type: 'audio', duration: 10, hasAudio: true },
];
const base = () => ({
  ...emptyProject(), media,
  videoClips: [{ id: 'v1', mediaId: 'm1', in: 0, out: 6, speed: 1, volume: 1, muted: false, filter: 'none', adjust: {}, effects: [], transition: null }],
  overlayClips: [{ id: 'o1', mediaId: 'm1', start: 0, in: 0, out: 3, speed: 1, volume: 1, muted: false, filter: 'none', adjust: {}, effects: ['mirror'], layer: 0 }],
  audioClips: [{ id: 'a1', mediaId: 'm2', start: 0, in: 0, out: 5, volume: 1, layer: 0 },
    { id: 'a2', mediaId: 'm2', start: 6, in: 0, out: 3, volume: 1, layer: 1 }],
  layers: { audio: 2 },
});
const run = (state, actions) => actions.reduce((s, a) => historyReducer(s, a), state);
const lock = (track, layer) => ({ type: 'setLayerState', track, layer, patch: { locked: true } });
const state = (p) => ({ past: [], present: p, future: [] });

{
  const p = base();
  Object.assign(p.videoClips[0], { linkId: 'pair', muted: true, out: 5 });
  Object.assign(p.audioClips[0], { linkId: 'pair', linkOff: 0, linkInOff: 0 });
  for (const [track, id, locked] of [['video','v1','audio'], ['audio','a1','video']]) {
    const s = run(state(p), [lock(locked, 0)]);
    ok(run(s, [{ type:'delete', track, id }]) === s, 'deleting a partner cannot unlink locked ' + locked);
    ok(run(s, [{ type:'update', track, id, patch:{linkId:undefined} }]) === s, 'unlink cannot rewrite locked ' + locked);
    ok(run(s, [{ type:'update', track, id, patch:{volume:.25} }]) !== s, 'an independent mix edit is allowed on ' + track);
  }
}

// Every edit aimed at the locked audio layer 0 is refused; layer 1 stays editable.
{
  let s = run(state(base()), [lock('audio', 0)]);
  const attempts = [
    ['update', { type: 'update', track: 'audio', id: 'a1', patch: { volume: 0.2 } }],
    ['updateMany', { type: 'updateMany', updates: [{ track: 'audio', id: 'a1', patch: { start: 2 } }] }],
    ['updateMany onto a locked destination', { type: 'updateMany', updates: [
      { track: 'video', id: 'v1', patch: { volume: .25 } },
      { track: 'audio', id: 'a2', patch: { layer: 0 } },
    ] }],
    ['delete', { type: 'delete', track: 'audio', id: 'a1' }],
    ['duplicate', { type: 'duplicate', track: 'audio', id: 'a1', newId: uid() }],
    ['split', { type: 'split', track: 'audio', id: 'a1', t: 2, newId: uid() }],
    ['trimClip', { type: 'trimClip', track: 'audio', id: 'a1', edge: 'right', delta: 1 }],
    ['paste onto it', { type: 'paste', track: 'audio', clip: { id: 'x', mediaId: 'm2', start: 0, in: 0, out: 2, layer: 0 }, at: 1, newId: uid() }],
    ['deleteLayer', { type: 'deleteLayer', track: 'audio', layer: 0 }],
    ['insertAudioClip onto it', { type: 'insertAudioClip', clip: { id: uid(), mediaId: 'm2', start: 0, in: 0, out: 2, layer: 0 } }],
  ];
  for (const [name, action] of attempts) {
    const before = s.present;
    s = run(s, [action]);
    ok(s.present === before, `${name} on a locked layer changed nothing`);
  }
  const before = s.present;
  s = run(s, [{ type: 'update', track: 'audio', id: 'a2', patch: { volume: 0.3 } }]);
  ok(s.present !== before && s.present.audioClips.find((c) => c.id === 'a2').volume === 0.3, 'the unlocked layer 1 still edits');
  s = run(s, [{ type: 'split', track: 'audio', id: 'a2', t: 7, newId: uid() }]);
  ok(s.present.audioClips.length === 3, 'split still works on the unlocked layer');
}

// Main track lock: trims, reorders, cuts and effect changes are refused.
{
  let s = run(state(base()), [lock('video', 0), { type: 'update', track: 'overlay', id: 'o1', patch: { effects: ['mirror', 'grain'] } }]);
  const attempts = [
    ['update (volume)', { type: 'update', track: 'video', id: 'v1', patch: { volume: 0.1 } }],
    ['trimClip', { type: 'trimClip', track: 'video', id: 'v1', edge: 'left', delta: 1 }],
    ['moveVideo', { type: 'moveVideo', id: 'v1', toIndex: 0 }],
    ['cutRanges', { type: 'cutRanges', ranges: [{ start: 1, end: 2 }] }],
    ['moveToOverlay', { type: 'moveToOverlay', id: 'v1', at: 0 }],
    ['split', { type: 'split', track: 'video', id: 'v1', t: 3, newId: uid() }],
    ['addToTimeline (video)', { type: 'addToTimeline', mediaId: 'm1', clipId: uid() }],
  ];
  for (const [name, action] of attempts) {
    const before = s.present;
    s = run(s, [action]);
    ok(s.present === before, `${name} on the locked main track changed nothing`);
  }
  // Removing an effect FROM a clip on the locked overlay-adjacent path: the effect belongs
  // to overlay clip o1 — its layer is unlocked here, but the main track lock must not leak.
  const before = s.present;
  s = run(s, [{ type: 'removeEffect', id: 'overlay|o1|grain' }]);
  ok(s.present !== before, 'removeEffect on an unlocked clip still works while Main is locked');
}

// Effect removal and edits follow the OWNING clip's layer lock.
{
  let s = run(state(base()), [lock('overlay', 0)]);
  const before = s.present;
  s = run(s, [{ type: 'removeEffect', id: 'overlay|o1|mirror' }]);
  ok(s.present === before, 'removeEffect refused: the owning clip is on a locked layer');
  s = run(s, [{ type: 'update', track: 'overlay', id: 'o1', patch: { opacity: 0.5 } }]);
  ok(s.present === before, 'update refused on the locked overlay layer');
}

// Captions land on text layer 0: locking it refuses caption generation.
{
  let s = run(state(base()), [lock('text', 0)]);
  const before = s.present;
  s = run(s, [{ type: 'setCaptions', style: {}, segments: [{ id: 'c1', text: 'x', start: 0, end: 1, words: [] }] }]);
  ok(s.present === before, 'setCaptions refused while the text layer is locked');
}

// Undo is never blocked by a lock, and the lock itself survives the undo.
{
  let s = run(state(base()), [{ type: 'update', track: 'audio', id: 'a1', patch: { volume: 0.4 } }]);
  s = run(s, [lock('audio', 0)]);
  s = run(s, [{ type: 'undo' }]);
  ok(s.present.audioClips.find((c) => c.id === 'a1').volume === 1, 'undo restored the pre-edit project despite the lock');
  ok(layerStateOf(s.present, 'audio', 0).locked === true, 'the lock itself was not undone');
}

// Placement check: an overlay drop whose target layer is full gets bumped by placeLayers —
// never onto a LOCKED layer: the bump skips it and opens a new layer instead.
{
  const p = base();
  p.overlayClips = [{ id: 'o9', mediaId: 'm1', start: 0, in: 0, out: 6, speed: 1, volume: 1, muted: false, filter: 'none', adjust: {}, effects: [], layer: 0 }];
  p.layers = { overlay: 2, audio: 2 };
  let s = run(state(p), [lock('overlay', 1)]);
  // Layer 0 is occupied 0..6, so a clip dropped at t=1 on layer 0 can only fit on layer 1.
  const bumped = run(s, [{ type: 'addOverlayClip', mediaId: 'm1', clipId: 'oNew', at: 1, layer: 0 }]);
  ok(bumped.present.overlayClips.some((c) => c.id === 'oNew' && c.layer === 2) && !bumped.present.overlayClips.some((c) => c.layer === 1),
    'add bumped past the locked layer lands on a new layer');
  s = run(s, [{ type: 'setLayerState', track: 'overlay', layer: 1, patch: { locked: false } },
    { type: 'addOverlayClip', mediaId: 'm1', clipId: 'oNew', at: 1, layer: 0 }]);
  ok(s.present.overlayClips.some((c) => c.id === 'oNew' && c.layer === 1), 'the same add lands on layer 1 once unlocked');
}

// removeMedia deletes every clip that uses the item, so it answers to the same lock as a
// delete: ANY use on a locked layer refuses the whole removal at dispatch; unlocked-only
// usage removes exactly as before.
{
  // Mixed usage: m2 is used by a1 (audio layer 0, unlocked) and a2 (audio layer 1, locked).
  let s = run(state(base()), [lock('audio', 1)]);
  const before = s.present;
  s = run(s, [{ type: 'removeMedia', id: 'm2' }]);
  ok(s.present === before, 'removeMedia refused: one of the item\'s clips is on a locked layer (mixed usage)');
  ok(s.present.media.some((m) => m.id === 'm2') && s.present.audioClips.length === 2, 'media and both clips untouched after the refusal');
  const use = lockedMediaUse(s.present, 'm2');
  ok(use && use.track === 'audio' && use.layer === 1, 'lockedMediaUse names the blocking use (audio layer 1)');
  // Unlock and the same removal goes through, taking both clips with it.
  s = run(s, [{ type: 'setLayerState', track: 'audio', layer: 1, patch: { locked: false } },
    { type: 'removeMedia', id: 'm2' }]);
  ok(!s.present.media.some((m) => m.id === 'm2') && s.present.audioClips.length === 0, 'removeMedia proceeds once unlocked; the clips go with the item');
}
{
  // Solely-locked usage: m1's overlay clip o1 sits on overlay layer 0.
  let s = run(state(base()), [lock('overlay', 0)]);
  const before = s.present;
  s = run(s, [{ type: 'removeMedia', id: 'm1' }]);
  ok(s.present === before, 'removeMedia refused: a use sits on the locked overlay layer');
  const use = lockedMediaUse(s.present, 'm1');
  ok(use && use.track === 'overlay' && use.layer === 0, 'lockedMediaUse names the overlay use');
  ok(lockedMediaUse(s.present, 'unused-id') === null, 'lockedMediaUse is null for an unused item');
}
{
  // Unlocked-only usage is unaffected by an unrelated layer's lock.
  let s = run(state(base()), [lock('audio', 0)]);
  s = run(s, [{ type: 'removeMedia', id: 'm1' }]);
  ok(!s.present.media.some((m) => m.id === 'm1') && s.present.videoClips.length === 0 && s.present.overlayClips.length === 0,
    'removeMedia of unlocked-only media proceeds while an unrelated layer is locked');
  ok(s.present.audioClips.length === 2, 'other media\'s clips are untouched');
}

console.log(fails.length ? `\n${fails.length} FAILURE(S)` : '\nALL PASS');
process.exit(fails.length ? 1 : 0);
