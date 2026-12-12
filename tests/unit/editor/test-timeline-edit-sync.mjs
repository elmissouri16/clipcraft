// Edits keep everything that belongs together in time together:
// - audio magnet: deleting or trimming a clip on an audio layer leaves Detach-audio sound (which
//   follows its picture) where it is, instead of refusing the whole edit; deleting a picture/sound
//   pair removes both in either order;
// - a trim drag on a linked pair follows the pointer on both sides, move after move;
// - split, trims and a magnet-off delete next to a transition keep its overlap: no later clip moves;
// - Reverse mirrors source-time data, keeps a linked partner in place, and un-reversing a cut piece
//   restores only that piece's part of the original;
// - a range cut removes the same timeline span from a picture and its offset linked mic; a cut inside a
//   transition overlap is refused with nothing changed.
// Usage: node tests/unit/editor/test-timeline-edit-sync.mjs
import assert from 'node:assert/strict';
import { clipEffectTime, cutRanges, historyReducer, linkPairBatch, newGap, normalizeProject, trimActions, videoLayout } from '../../../src/state/store.js';
import { audioGain } from '../../../src/features/audio/fades.js';
import { KEY_EASINGS, stateAt } from '../../../src/features/timeline/anim.js';
import { forwardWindow, reverseEase, reverseUpdates, unreverseUpdates } from '../../../src/features/timeline/reverse.js';
import { pinOffsetAt } from '../../../src/features/timeline/track.js';

const R = (st, ...as) => as.reduce((s, a) => historyReducer(s, a), st);
const start = (p) => ({ past: [], present: p, future: [] });
const close = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg}: ${a} vs ${b}`);
const media = [{ id: 'm', type: 'video', duration: 60, hasAudio: true }, { id: 's', type: 'audio', duration: 10 }];

for (const magnet of [false, true]) {
  const source = { id: 'shot', mediaId: 'm', in: 0, out: .04 };
  const p = { ...normalizeProject({}), media: [{ ...media[0], duration: .04 }],
    videoClips: [source], audioClips: [{ ...source, id: 'mic', start: 1 }],
    overlayClips: [{ ...source, id: 'overlay', start: 1 }],
    textClips: [{ id: 'title', text: 'Flash', start: 1, duration: .04 }],
    effectClips: [{ id: 'fx', fx: 'fx_rain', start: 1, duration: .04 }],
    magnet: { video: magnet, audio: magnet, overlay: magnet, text: magnet, effect: magnet } };
  for (const track of ['video', 'audio', 'overlay', 'text', 'effect']) {
    const key = track + 'Clips', id = p[key][0].id;
    const trim = (edge, delta) => ({ type: 'trimClip', id, track, edge, delta });
    const h = start(p);
    for (const edge of ['left', 'right']) {
      assert.equal(R(h, trim(edge, .01)), h, track + ' short clip stays unchanged');
      assert.equal(R(h, trim(edge, -Infinity)), h);
    }
    if (p[key][0].mediaId) assert.equal(R(h, trim('right', -.01)), h, track + ' at EOF');
    const extended = R(start({ ...p, media }), trim('right', -.01)).present[key][0];
    close(extended.out ?? extended.duration, .05, track + ' extends by just the requested amount');
  }
  const gap = start({ ...p, videoClips: [newGap('gap', 1 / 60), source] });
  assert.equal(R(gap, { type: 'trimClip', id: 'gap', track: 'video', edge: 'right', delta: .01 }), gap);
}

{ // At 60 fps, the last six frames are exactly the minimum editable length.
  const p = { ...normalizeProject({}), fps: 60, media, videoClips: [{ id: 'v', mediaId: 'm', in: 0, out: 1.2 }],
    textClips: [{ id: 'title', text: 'Flash', start: 0, duration: 1.2 }],
    effectClips: [{ id: 'fx', fx: 'fx_rain', start: 0, duration: 1.2 }] };
  for (const track of ['video', 'text', 'effect']) {
    const split = { type: 'split', track, id: p[track + 'Clips'][0].id, t: 1.1, newId: 'right' };
    assert.equal(R(start(p), split).present[track + 'Clips'].length, 2);
    for (const side of ['left', 'right']) {
      assert.equal(trimActions(p, { ...split, side }).length, 1, track + ' exact boundary');
      for (const t of [1.101, NaN]) {
        assert.equal(R(start(p), { ...split, t }).present, p);
        assert.deepEqual(trimActions(p, { ...split, t, side }), []);
      }
    }
  }
}

{ // A gap shorter than 20 ms is still a whole frame at 60 fps.
  const frame = 1 / 60;
  const a = { id: 'a', mediaId: 'm', in: 0, out: 2 };
  const b = { ...a, id: 'b', in: 4, out: 8, speed: 2 };
  const c = { ...a, id: 'c', linkId: 'lc' };
  const p = { ...normalizeProject({}), fps: 60, media, magnet: { video: false }, videoClips: [a, b, c],
    audioClips: [{ ...c, id: 'mic', start: 4, linkOff: 0, linkInOff: 0 }],
    textClips: [{ id: 'title', text: 'Cut', start: 4, duration: 1 }] };
  for (const edge of ['left', 'right']) {
    const action = { type: 'trimClip', track: 'video', id: 'b', edge, delta: frame };
    const result = R(start(p), { type: 'beginGesture' }, action, { type: 'endGesture' });
    const layout = videoLayout(result.present.videoClips);
    close(layout.find(row => row.clip.id === 'b').start, edge === 'left' ? 2 + frame : 2, 'trimmed start');
    close(layout.at(-1).start, 4, 'next shot keeps its start');
    close(result.present.audioClips[0].start, 4, 'linked mic stays aligned with title');
    assert.deepEqual(R(result, { type: 'undo' }).present, p);
    const restored = R(result, { ...action, delta: -frame }).present;
    assert.equal(restored.videoClips.length, 3);
    close(videoLayout(restored.videoClips).at(-1).start, 4, 'extending consumes exactly one frame');
  }
  const gap = { ...p, videoClips: [a, newGap('space', 2), c] };
  const cut = cutRanges(gap, [{ start: 2 + frame, end: 4 }], { ripple: true });
  close(videoLayout(cut.videoClips).at(-1).start, 2 + frame, 'cut keeps the frame of remaining space');
  close(cut.textClips[0].start, cut.audioClips[0].start, 'sound and caption use the same clock');
  const short = { ...p, videoClips: [a, newGap('tail', 1)], audioClips: [], textClips: [] };
  const trimmed = R(start(short), { type: 'trimClip', track: 'video', id: 'a', edge: 'right', delta: frame });
  close(videoLayout(trimmed.present.videoClips).at(-1).end, 3, 'an authored final gap survives an earlier trim');
}

{ // A retained transition can fill the entire short piece. Extending that
  // piece must not wake up the next fade and shift its shot earlier.
  const p = { ...normalizeProject({}), magnet: { video: false }, media, videoClips: [
    { id: 'a', mediaId: 'm', in: 0, out: 2 }, newGap('space', 2),
    { id: 'b', mediaId: 'm', in: 1, out: 2, transition: { type: 'fade', duration: 2, timelineOverlap: 2 } },
    { id: 'c', mediaId: 'm', in: 3, out: 6, transition: { type: 'fade', duration: 0.5 } },
  ] };
  const result = R(start(p), { type: 'trimClip', track: 'video', id: 'b', edge: 'left', delta: -0.25 });
  const [, , b, c] = videoLayout(result.present.videoClips);
  close(b.start, 2.75, 'the short clip grows toward the gap');
  close(b.trans, 1, 'its original overlap is retained');
  close(c.start, 4, 'the next fade stays at its effective overlap');
}

{ // C1: audio magnet ripple and linked sound.
  const p = { ...normalizeProject({}), media,
    videoClips: [{ id: 'A', mediaId: 'm', in: 0, out: 5, speed: 1 }, { id: 'B', mediaId: 'm', in: 10, out: 15, speed: 1, muted: true, linkId: 'L' }],
    audioClips: [{ id: 'X', mediaId: 's', start: 0, in: 0, out: 3, speed: 1, volume: 1 }, { id: 'Y', mediaId: 'm', start: 5, in: 10, out: 15, speed: 1, linkId: 'L', linkOff: 0, linkInOff: 0, volume: 1 },
      { id: 'Z', mediaId: 's', start: 3, in: 0, out: 1, speed: 1, volume: 1 }],
    textClips: [] };
  const del = R(start(p), { type: 'delete', track: 'audio', id: 'X' });
  assert.notEqual(del.present, p, 'deleting a sound before linked audio is applied');
  const at = (st, id) => st.present.audioClips.find((c) => c.id === id)?.start;
  assert.equal(at(del, 'Y'), 5, 'the linked sound stays under its picture');
  assert.equal(at(del, 'Z'), 0, 'an unlinked sound after it ripples');
  const trim = R(start(p), { type: 'beginGesture' }, { type: 'trimClip', track: 'audio', id: 'X', edge: 'right', delta: 1 }, { type: 'endGesture' });
  assert.equal(at(trim, 'Y'), 5);assert.equal(at(trim, 'Z'), 2);assert.equal(trim.past.length, 1, 'the trim is applied');
  // Two main clips with their detached sound back to back; delete one pair, in both selection orders.
  const q = { ...normalizeProject({}), media,
    videoClips: [{ id: 'A', mediaId: 'm', in: 0, out: 5, speed: 1, muted: true, linkId: 'LA' }, { id: 'B', mediaId: 'm', in: 10, out: 15, speed: 1, muted: true, linkId: 'LB' }],
    audioClips: [{ id: 'YA', mediaId: 'm', start: 0, in: 0, out: 5, speed: 1, linkId: 'LA', linkOff: 0, linkInOff: 0, volume: 1 }, { id: 'YB', mediaId: 'm', start: 5, in: 10, out: 15, speed: 1, linkId: 'LB', linkOff: 0, linkInOff: 0, volume: 1 }],
    textClips: [] };
  for (const order of [[['audio', 'YA'], ['video', 'A']], [['video', 'A'], ['audio', 'YA']]]) {
    const st = R(start(q), { type: 'beginGesture', group: true }, ...order.map(([track, id]) => ({ type: 'delete', track, id })), { type: 'endGesture', group: true });
    assert.deepEqual(st.present.videoClips.map((c) => c.id), ['B'], `order ${order.map((o) => o[1])}: the picture is gone`);
    assert.deepEqual(st.present.audioClips.map((c) => [c.id, c.start, c.linkId]), [['YB', 0, 'LB']], `order ${order.map((o) => o[1])}: the sound is gone and the other pair follows its picture`);
  }
}

{ // C2: trim drags on a linked pair, picture on the main track and on an overlay.
  for (const overlay of [false, true]) for (const track of overlay ? ['audio', 'overlay'] : ['audio', 'video']) {
    const pic = { id: 'b', mediaId: 'm', in: 5, out: 10, speed: 1, linkId: 'L', muted: true };
    const p = { ...normalizeProject({}), media, magnet: { video: true, overlay: true, audio: true, text: false },
      videoClips: [{ id: 'a', mediaId: 'm', in: 0, out: 4, speed: 1 }, ...(overlay ? [] : [pic])], overlayClips: overlay ? [{ ...pic, start: 4 }] : [],
      audioClips: [{ id: 'au', mediaId: 'm', start: 4, in: 5, out: 10, speed: 1, linkId: 'L', linkOff: 0, linkInOff: 0, volume: 1 }], textClips: [] };
    let st = R(start(p), { type: 'beginGesture' });
    for (const d of [0.5, 1, 1.5, 2, 1]) {
      st = R(st, { type: 'trimClip', track, id: track === 'audio' ? 'au' : 'b', edge: 'right', delta: d });
      const b = [...st.present.videoClips, ...st.present.overlayClips].find((c) => c.id === 'b'), au = st.present.audioClips[0];
      assert.deepEqual([b.out, au.out], [10 - d, 10 - d], `${overlay ? 'overlay' : 'main'} picture, dragging the ${track} edge to ${d}`);
    }
  }
}

{ // C3: edits next to a transition keep its overlap.
  const p = { ...normalizeProject({}), media: [{ id: 'm', type: 'video', duration: 60 }], magnet: { video: false, overlay: false, audio: true, text: false },
    videoClips: [{ id: 'A', mediaId: 'm', in: 0, out: 5, speed: 1 }, { id: 'B', mediaId: 'm', in: 10, out: 15, speed: 1, transition: { type: 'fade', duration: 1 } },
      { id: 'C', mediaId: 'm', in: 20, out: 25, speed: 1, transition: { type: 'fade', duration: 2.4 } }, { id: 'D', mediaId: 'm', in: 30, out: 33, speed: 1 }],
    textClips: [], audioClips: [] };
  const spans = (q) => Object.fromEntries(videoLayout(q.videoClips).filter((l) => !l.clip.gap).map((l) => [l.clip.id, [l.start, l.end]]));
  const before = spans(p);
  const same = (q, ids, msg) => ids.forEach((id) => { close(spans(q)[id][0], before[id][0], `${msg}: ${id} start`); close(spans(q)[id][1], before[id][1], `${msg}: ${id} end`); });
  same(R(start(p), { type: 'split', track: 'video', id: 'B', t: before.B[0] + 1.5, newId: 'B2' }).present, ['A', 'C', 'D'], 'split after the fade');
  same(R(start(p), { type: 'split', track: 'video', id: 'C', t: before.C[0] + 3.5, newId: 'C2' }).present, ['A', 'B', 'D'], 'split near the next clip');
  assert.equal(R(start(p), { type: 'split', track: 'video', id: 'B', t: before.B[0] + 0.5, newId: 'B2' }).present, p, 'a split inside the fade is refused');
  for (const [id, edge, delta, keep] of [['C', 'right', 2, ['A', 'B']], ['B', 'right', 3, ['A']], ['B', 'left', 0.5, ['A', 'C', 'D']], ['C', 'left', 2.5, ['A', 'B', 'D']], ['D', 'left', 0.5, ['A', 'B', 'C']]]) {
    const q = R(start(p), { type: 'trimClip', track: 'video', id, edge, delta }).present;
    assert.notEqual(q, p, `trim ${id} ${edge} applies`);
    same(q, keep, `trim ${id} ${edge} by ${delta}`);
    close(spans(q)[id][edge === 'left' ? 1 : 0], before[id][edge === 'left' ? 1 : 0], `trim ${id} ${edge}: the far edge stays`);
  }
  const short = R(start(p), { type: 'trimClip', track: 'video', id: 'C', edge: 'right', delta: 4.5 }).present;
  assert.ok(spans(short).C[1] - spans(short).C[0] >= 2.4 - 1e-9, 'a trim stops at the overlap of the transition at the far edge');
  const deleted = R(start(p), { type: 'delete', track: 'video', id: 'B' });
  same(deleted.present, ['A', 'C', 'D'], 'delete leaving a gap');
  // The fade into C already occupies the end of B's gap. Dragging either
  // neighbor into it can use the open space, not the fade.
  for (const [id, edge] of [['A', 'right'], ['C', 'left']]) {
    const extend = { type: 'trimClip', track: 'video', id, edge, delta: -10 };
    const filled = R(deleted, extend);
    const at = spans(filled.present);
    close(at.A[1], at.C[0], 'extension stops at the opposite picture');
    close(at.C[1], before.C[1], 'the far edge survives extension into a partially occupied gap');
    same(filled.present, ['D'], 'extension past the transition');
    close(videoLayout(filled.present.videoClips).find(row => row.clip.id === 'C').trans, 2.4, 'the fade survives');
    assert.equal(R(filled, extend), filled, 'an extension with no headroom adds no undo step');
  }
}

{ // C4/B2: Reverse with a linked sound, then a piece of a reversed clip back to the original.
  assert.equal(reverseEase('easeIn'), 'easeOut');assert.equal(reverseEase('smooth'), 'smooth');assert.equal(reverseEase(reverseEase('overshoot')), 'overshoot');
  const p = { ...normalizeProject({}), media: [{ id: 'm', type: 'video', duration: 60, hasAudio: true }],
    videoClips: [{ id: 'v', mediaId: 'm', in: 30, out: 40, speed: 1, muted: true, linkId: 'L', keyframes: { scale: [{ t: 31, v: 1 }, { t: 35, v: 2, e: 'easeIn' }] },
      track: { fps: 30, points: [{ t: 30, x: .1, y: .1 }, { t: 40, x: .9, y: .9 }] }, volumeKeys: [{ t: 0, v: 1 }, { t: 35, v: .5 }, { t: 50, v: 1 }] }],
    audioClips: [{ id: 'au', mediaId: 'm', start: 0, in: 30, out: 40, speed: 1, linkId: 'L', linkOff: 0, linkInOff: 0, volume: 1 }], textClips: [] };
  const rev = { id: 'r', type: 'video', duration: 10, hasAudio: true };
  let st = R(start(p), { type: 'addMedia', items: [rev] }, { type: 'updateMany', updates: reverseUpdates(p, 'video', p.videoClips[0], rev) });
  let v = st.present.videoClips[0], au = st.present.audioClips[0];
  assert.deepEqual([v.mediaId, v.in, v.out], ['r', 0, 10]);
  assert.deepEqual(v.keyframes.scale, [{ t: 5, v: 2 }, { t: 9, v: 1, e: 'easeOut' }], 'keyframes mirror (t -> out - t) with their segment ease played backwards');
  assert.deepEqual(v.track.points.map((q) => q.t), [0, 10]);
  assert.ok(v.volumeKeys.every((k) => k.t >= 0) && Math.abs(v.volumeKeys.find((k) => k.t === 5).v - .5) < 1e-9, 'volume keys mirror inside the window');
  assert.deepEqual([au.mediaId, au.in, au.out, au.start], ['m', 30, 40, 0], 'the linked sound keeps its source window');
  st = R(st, { type: 'updateMany', updates: unreverseUpdates(st.present, 'video', v) });
  v = st.present.videoClips[0];au = st.present.audioClips[0];
  assert.deepEqual([v.mediaId, v.in, v.out, v.reversed], ['m', 30, 40, null]);
  assert.deepEqual(v.keyframes, p.videoClips[0].keyframes);assert.deepEqual(v.volumeKeys, p.videoClips[0].volumeKeys);
  assert.deepEqual([au.in, au.out, au.linkInOff], [30, 40, 0]);
  // A cut piece of a reversed clip: R plays original 10..20 backwards; the piece plays R 0..2 = original 18..20.
  const piece = { id: 'k', mediaId: 'r', in: 0, out: 2, speed: 1, reversed: { mediaId: 'm', in: 10, out: 20 }, keyframes: { x: [{ t: 1, v: .3 }] } };
  assert.deepEqual(forwardWindow(piece), { mediaId: 'm', in: 18, out: 20 });
  const q = { ...normalizeProject({}), media: p.media, videoClips: [piece], textClips: [], audioClips: [] };
  const back = R(start(q), { type: 'updateMany', updates: unreverseUpdates(q, 'video', piece) }).present.videoClips[0];
  assert.deepEqual([back.mediaId, back.in, back.out, back.keyframes.x[0].t], ['m', 18, 20, 19], 'only the piece comes back, with its own keyframes');
}

{ // B1: a picture and its separately recorded mic, placed 0.8 s later (linkOff).
  const p = { ...normalizeProject({}), media: [{ id: 'cam', type: 'video', duration: 20, hasAudio: true }, { id: 'mic', type: 'audio', duration: 25, hasAudio: true }],
    videoClips: [{ id: 'v', mediaId: 'cam', in: 0, out: 12, speed: 1, muted: true, linkId: 'L' }],
    audioClips: [{ id: 'a', mediaId: 'mic', in: 0, out: 12, start: 0.8, speed: 1, linkId: 'L', linkOff: 0.8, linkInOff: 0 }], textClips: [] };
  const q = cutRanges(p, [{ start: 2.8, end: 3.2 }], { ripple: true });
  const mic = q.audioClips.map((c) => [c.in, c.out, c.start]);
  assert.equal(mic.length, 2);
  close(mic[0][1], 2.0, 'the mic loses what plays at timeline 2.8 (source 2.0)');close(mic[1][0], 2.4, 'up to timeline 3.2 (source 2.4)');close(mic[1][2], 2.8, 'its rest follows the cut');
  const pic = videoLayout(q.videoClips).map((l) => [l.clip.in, l.clip.out]);
  close(pic[0][1], 2.8, 'the picture loses the same timeline span');close(pic[1][0], 3.2, 'the picture resumes after it');
  // A cut that does not touch the pair keeps the link.
  const late = cutRanges({ ...p, videoClips: [{ id: 'w', mediaId: 'cam', in: 0, out: 4, speed: 1 }, ...p.videoClips], audioClips: [{ ...p.audioClips[0], start: 4.8 }] }, [{ start: 1, end: 2 }], { ripple: true });
  assert.equal(late.audioClips[0].linkId, 'L');close(late.audioClips[0].start, 3.8, 'the linked mic shifts with its picture');
}

{ // B3: a cut with both ends inside a transition overlap is refused, nothing changed.
  const p = { ...normalizeProject({}), media: [{ id: 'A', type: 'video', duration: 30 }, { id: 'B', type: 'video', duration: 30 }],
    videoClips: [{ id: 'a', mediaId: 'A', in: 0, out: 10, speed: 1 }, { id: 'b', mediaId: 'B', in: 0, out: 11, speed: 1, transition: { type: 'fade', duration: 1 } }],
    textClips: [{ id: 't', text: 'B line', start: 12, duration: 2 }], audioClips: [] };
  assert.equal(cutRanges(p, [{ start: 9.2, end: 9.8 }], { ripple: true }), p);
  const st = R(start(p), { type: 'cutRanges', ranges: [{ start: 9.2, end: 9.8 }], ripple: true });
  assert.equal(st.present, p, 'the refused cut leaves the project as it was');
  const ok = cutRanges(p, [{ start: 9.5, end: 12 }], { ripple: true });
  assert.notEqual(ok, p, 'a cut from inside the overlap to after it still applies');
  close(videoLayout(ok.videoClips).at(-1).end, 20 - 2.5, 'and removes exactly its span');close(ok.textClips[0].start, 12 - 2.5, 'captions move by the same span');
}

{ // A Link-created offset is preserved when splitting from either side.
  const p = { ...normalizeProject({}), media,
    videoClips: [{ id: 'v', mediaId: 'm', in: 20, out: 30, speed: 1 }],
    audioClips: [{ id: 'a', mediaId: 's', start: 2, in: 0, out: 10, speed: 1 }] };
  const linked = R(start(p), linkPairBatch(p, { track: 'video', id: 'v' }, { track: 'audio', id: 'a' }, 'pair'));
  for (const [track, id, time, cut] of [['video', 'v', 1, 1], ['video', 'v', 5, 5], ['audio', 'a', 7, 5]]) {
    const result = R(linked, { type: 'split', track, id, t: time, newId: 'right' });
    const { videoClips, audioClips } = result.present;
    assert.deepEqual(videoClips.map(c => [c.in, c.out]), [[20, 20 + cut], [20 + cut, 30]]);
    assert.deepEqual(audioClips.map(c => [c.start, c.in, c.out, c.linkOff, c.linkInOff]),
      [[2, 0, cut, 2, -20], [2 + cut, cut, 10, 2, -20]]);
    assert.deepEqual(audioClips.map(c => c.linkId), videoClips.map(c => c.linkId));
    assert.notEqual(audioClips[0].linkId, audioClips[1].linkId);
    assert.deepEqual(R(result, { type: 'undo' }).present, linked.present);
  }
  const locked = R(linked, { type: 'setLayerState', track: 'audio', layer: 0, patch: { locked: true } });
  assert.equal(R(locked, { type: 'split', track: 'video', id: 'v', t: 1, newId: 'right' }), locked);
  assert.deepEqual(trimActions(locked.present, { track: 'video', id: 'v', t: 1, side: 'left', newId: 'right' }), []);
}

{ // A retained fade after a split uses up most of the left piece.
  const p = { ...normalizeProject({}), media,
    videoClips: [{ id: 'a', mediaId: 'm', in: 0, out: 10 },
      { id: 'b', mediaId: 'm', in: 10, out: 20, transition: { type: 'fade', duration: 2 } }] };
  const { present } = R(start(p), { type: 'split', track: 'video', id: 'b', t: 10.1, newId: 'right' },
    { type: 'update', track: 'video', id: 'right', patch: { transition: { type: 'fade', duration: 2 } } });
  const [a, left, right] = videoLayout(present.videoClips);
  assert.equal(left.trans, 2, 'keep the first transition');
  assert.equal(right.start, a.end, 'the second transition starts as the first ends');
  close(right.trans, 0.1, 'only the unoccupied part of the middle clip can overlap');
}

{ // Q/W trim both members without moving independent audio.
  const p = normalizeProject({ media,
    videoClips: [{ id: 'v', mediaId: 'm', in: 20, out: 30 }],
    audioClips: [
      { id: 'a', mediaId: 's', start: 2, in: 0, out: 10 },
      { id: 'music', mediaId: 's', start: 12, in: 0, out: 2, layer: 0 },
    ] });
  const linked = R(start(p), linkPairBatch(p, { track: 'video', id: 'v' }, { track: 'audio', id: 'a' }, 'pair'));
  for (const [track, id, t] of [['video', 'v', 4], ['audio', 'a', 6]]) {
    for (const side of ['left', 'right']) {
      const actions = trimActions(linked.present, { track, id, t, side, newId: 'trimmed' });
      assert.equal(actions.length, 1, 'the trim commits both members in one action');
      const trimmed = R(linked, ...actions);
      const picture = trimmed.present.videoClips[0], sound = trimmed.present.audioClips.find(c => c.id !== 'music');
      assert.equal(trimmed.present.audioClips.length, 2);
      assert.deepEqual([picture.in, picture.out], side === 'left' ? [24, 30] : [20, 24]);
      assert.deepEqual([sound.start, sound.in, sound.out, sound.linkId],
        [2, side === 'left' ? 4 : 0, side === 'left' ? 10 : 4, picture.linkId]);
      assert.equal(trimmed.present.audioClips.find(c => c.id === 'music').start, 12);
      assert.deepEqual(R(trimmed, { type: 'undo' }).present, linked.present);
    }
  }
}

{ // Q leaves the following edit in place and keeps pins on the surviving tracked shot.
  const p = normalizeProject({ media, magnet: { video: false },
    videoClips: [
      { id: 'a', mediaId: 'm', in: 0, out: 10 },
      { id: 'v', mediaId: 'm', in: 0, out: 10, transition: { type: 'fade', duration: 2 },
        track: { points: [{ t: 0, x: 0.1, y: 0.5 }, { t: 10, x: 0.9, y: 0.5 }] } },
      { id: 'c', mediaId: 'm', in: 0, out: 10 },
    ],
    textClips: [{ id: 'title', start: 12, duration: 1, text: 'Tracked', pin: { to: 'v' } }],
    audioClips: [{ id: 'a-mic', mediaId: 's', in: 0, out: 10, start: 8.5 }],
  });
  const linked = R(start(p), linkPairBatch(p, { track: 'video', id: 'v' }, { track: 'audio', id: 'a-mic' }, 'pair'));
  for (const t of [10, 10.01, 11]) {
    for (const [track, id, offset] of [['video', 'v', 0], ['audio', 'a-mic', 0.5]]) {
      const q = R(linked, ...trimActions(linked.present, { track, id, t: t + offset, side: 'left', newId: 'retained' }));
      const [, ...rest] = videoLayout(q.present.videoClips).filter(row => !row.clip.gap);
      const [retained, following] = rest;
      close(retained.start, t, 'the retained shot starts at the requested cut');
      close(following.start, 18, 'the following shot does not ripple');
      close(q.present.audioClips[0].start, t + 0.5, 'the linked audio keeps its timeline offset');
      assert.equal(q.present.textClips[0].pin.to, retained.clip.id);
      assert.deepEqual(retained.clip.track, p.videoClips[1].track);
      assert.deepEqual(R(q, { type: 'undo' }).present, linked.present);
    }
  }
}

{ // Opening a project on the old clock brings its linked sound onto the new one.
  const legacy = { ...normalizeProject({}), media, videoClips: [
    { id: 'a', mediaId: 'm', in: 0, out: 10 },
    { id: 'b', mediaId: 'm', in: 0, out: 2.1, transition: { type: 'fade', duration: 2, timelineOverlap: 2 } },
    { id: 'c', mediaId: 'm', in: 0, out: 7.9, transition: { type: 'fade', duration: 2 }, linkId: 'pair' },
  ], audioClips: [
    { id: 'mic', mediaId: 's', start: 9.55, in: 0, out: 7.9, linkId: 'pair', linkOff: 0.5, layer: 0 },
    { id: 'music', mediaId: 's', start: 0, in: 0, out: 5, layer: 1 },
  ] };
  const loaded = R(start(normalizeProject({})), { type: 'load', project: legacy }).present;
  assert.equal(videoLayout(loaded.videoClips)[2].start, 10);
  assert.equal(loaded.audioClips[0].start, 10.5);
  assert.deepEqual(loaded.audioClips[1], legacy.audioClips[1]);
  assert.deepEqual(R(start(legacy), { type: 'load', project: structuredClone(loaded) }).present.audioClips, loaded.audioClips);
  const drifted = { ...legacy, audioClips: [{ ...legacy.audioClips[0], start: 8 }, legacy.audioClips[1]] };
  assert.equal(normalizeProject(drifted).audioClips[0].start, 8, 'unrelated legacy drift is left alone');
}
{ // Trim caption time without stretching measured words into the new duration.
  const words = [{ text: 'Hello', start: 0.25, end: 0.75 }, { text: 'world', start: 1, end: 1.5 }];
  const cue = { id: 'cue', start: 3, duration: 3, layer: 0, caption: true, word_timing: 'measured', text: 'Hello\nworld', words };
  const p = normalizeProject({ textClips: [cue, { id: 'next', start: 7, duration: 1, layer: 0, text: 'Next' }] });
  const trim = (edge, delta) => ({ type: 'trimClip', track: 'text', id: 'cue', edge, delta });
  const [w] = trimActions(p, { track: 'text', id: 'cue', t: 5, side: 'right', newId: 'trimmed' });
  assert.ok(w, 'W can remove a silent tail');
  const right = R(start(p), w);
  assert.deepEqual(right.present.textClips[0], { ...cue, duration: 2 });
  assert.deepEqual(R(right, { type: 'undo' }).present, p);
  const drag = R(start(p), { type: 'beginGesture' }, trim('right', 1.75), trim('right', 1), { type: 'endGesture' });
  assert.deepEqual(drag.present.textClips[0], { ...cue, duration: 2 }, 'moving a held handle back restores original measured timing');
  assert.equal(drag.past.length, 1);
  const [q] = trimActions(p, { track: 'text', id: 'cue', t: 3.125, side: 'left', newId: 'trimmed' });
  const left = R(start(p), q).present.textClips[0];
  assert.deepEqual([left.id, left.start, left.duration, left.text, left.word_timing], ['trimmed', 3.125, 2.875, cue.text, 'measured']);
  assert.deepEqual(left.words.map(word => [left.start + word.start, left.start + word.end]),
    words.map(word => [cue.start + word.start, cue.start + word.end]));
  const ripple = R(start(p), { type: 'setMagnet', track: 'text', on: true }, w).present;
  assert.deepEqual([ripple.textClips[0].words, ripple.textClips[1].start], [words, 6]);
  assert.equal(R(start(p), trim('right', 2.8)).present, p, 'dragging past every measured word leaves the cue intact');
}

{ // Combo presets keep their original timing through repeated splits and project reloads.
  const clip = { id: 'zoom', mediaId: 'm', in: 10, out: 26, speed: 2, anim: { combo: { type: 'kenburns' } } };
  const p = normalizeProject({ media, videoClips: [clip] });
  const sliced = R(start(p),
    { type: 'split', track: 'video', id: 'zoom', t: 4, newId: 'middle' },
    { type: 'split', track: 'video', id: 'middle', t: 6, newId: 'last' });
  const reloaded = R(sliced, { type: 'load', project: JSON.parse(JSON.stringify(sliced.present)) }).present;
  const pieces = videoLayout(reloaded.videoClips);
  assert.deepEqual(pieces.map(({ start, end }) => [start, end]), [[0, 4], [4, 6], [6, 8]]);
  for (const { clip: part, start, end } of pieces) {
    for (const t of [start, (start + end) / 2, end]) {
      close(stateAt(part, t - start, end - start).transform.scale, stateAt(clip, t, 8).transform.scale, `original zoom at ${t}s`);
    }
  }
}

{ // In/Out presets preserve their fitted duration even if the cut lands inside the preset.
  const clip = { id: 'fade', mediaId: 'm', in: 0, out: 8,
    anim: { in: { type: 'fade_in', duration: 7 }, out: { type: 'fade_out', duration: 7 } } };
  const p = normalizeProject({ media, videoClips: [clip] });
  const split = R(start(p),
    { type: 'split', track: 'video', id: 'fade', t: 2, newId: 'middle' },
    { type: 'split', track: 'video', id: 'middle', t: 6, newId: 'last' });
  const saved = R(split, { type: 'load', project: JSON.parse(JSON.stringify(split.present)) }).present;
  for (const { clip: part, start, end } of videoLayout(saved.videoClips)) {
    for (const t of [start, (start + end) / 2, end]) {
      close(stateAt(part, t - start, end - start).opacity, stateAt(clip, t, 8).opacity, `original fade at ${t}s`);
    }
  }
}

{ // Splitting either end of a motion pin preserves the tracked position across the cut.
  const source = { id: 'source', mediaId: 'm', in: 0, out: 8,
    track: { points: [{ t: 0, x: 0.5, y: 0.5 }, { t: 8, x: 0.5, y: 0.5 }] },
    keyframes: { x: [{ t: 0, v: 0 }, { t: 8, v: 0.4, e: 'linear' }] } };
  const follower = { id: 'follower', mediaId: 'm', start: 2, in: 0, out: 6, pin: { to: source.id } };
  const p = normalizeProject({ media, videoClips: [source], overlayClips: [follower] });
  const offset = (project, clip, t) => pinOffsetAt(project, { track: 'overlay', clip }, t).dx;
  const afterSourceSplit = R(start(p),
    { type: 'split', track: 'video', id: 'source', t: 4, newId: 'middle' },
    { type: 'split', track: 'video', id: 'middle', t: 6, newId: 'last' });
  const split = R(afterSourceSplit, { type: 'split', track: 'overlay', id: 'follower', t: 5, newId: 'follow-tail' });
  const q = R(split, { type: 'load', project: JSON.parse(JSON.stringify(split.present)) }).present;
  const [head, tail] = q.overlayClips;
  assert.deepEqual(head.pin, { to: 'source', continuations: ['middle', 'last'] });
  for (const t of [2, 3, 4, 4.75, 5, 5.5, 6, 7, 8]) {
    close(offset(q, t < 5 ? head : tail, t), offset(p, follower, t), `original follower position at ${t}s`);
  }
  const updated = R(split, { type: 'update', track: 'video', id: 'last', patch: { keyframes: { x: [{ t: 6, v: 0.6 }] } } }).present;
  close(offset(updated, updated.overlayClips[1], 7), 0.5, 'the follower sees edits to the last tracked piece');
  const deleted = R(split, { type: 'delete', track: 'video', id: 'source' }, { type: 'delete', track: 'video', id: 'last' });
  assert.deepEqual(deleted.present.overlayClips[1].pin, { to: 'middle', anchorOffset: -3 });
  assert.equal(R(deleted, { type: 'delete', track: 'video', id: 'middle' }).present.overlayClips[1].pin, undefined);

  for (const range of [{ start: 3, end: 5 }, { start: 1, end: 3 }]) {
    const cut = cutRanges(afterSourceSplit.present, [range], { ripple: true });
    const reloaded = R(start(cut), { type: 'load', project: JSON.parse(JSON.stringify(cut)) }).present;
    const retained = reloaded.overlayClips.at(-1);
    for (const t of [4.25, 5, 5.75]) {
      const originalTime = t + range.end - range.start;
      close(offset(reloaded, retained, t), offset(p, follower, originalTime), `tracking source frame ${originalTime}s after removing ${range.start}–${range.end}s`);
    }
  }
}

{ // Dragging either audio edge preserves the gain on the retained source window.
  const clip = { id: 'mic', mediaId: 's', start: 1, in: 0, out: 7, fadeIn: 4, fadeOut: 3 };
  const p = normalizeProject({ media, audioClips: [clip], magnet: { audio: false } });
  const trim = (edge, delta) => ({ type: 'trimClip', track: 'audio', id: 'mic', edge, delta });
  const dragged = R(start(p), { type: 'beginGesture' }, trim('left', 4.5), trim('left', 2), { type: 'endGesture' });
  const retained = dragged.present.audioClips[0];
  assert.deepEqual([retained.start, retained.in, retained.out], [3, 2, 7]);
  close(audioGain(retained, 1, 5), audioGain(clip, 3, 7), 'left drag keeps the fade in');
  assert.deepEqual(R(dragged, { type: 'undo' }).present, p);
  const right = R(start(p), trim('right', 1)).present.audioClips[0];
  close(audioGain(right, 5, 6), audioGain(clip, 5, 7), 'right drag keeps the fade out');
}

{
  const m = { id: 'm', type: 'video', duration: 20 }, reversed = { ...m, id: 'r', duration: 6 };
  const original = { id: 'c', mediaId: m.id, in: 3, out: 9, keyframes: { x: [
    { t: 3, v: .1 }, { t: 5, v: .8 }, { t: 9, v: .4 },
  ] }, volumeKeys: [{ t: 0, v: .2 }, { t: 12, v: .8 }] };
  const p = normalizeProject({ media: [m, reversed], videoClips: [original] });
  for (const ease of ['in', 'out', 'inout', 'spring', 'back', 'continuous', 'snapIn', 'overshoot']) {
    const clip = { ...original, keyframes: { x: original.keyframes.x.map((k, i) => i ? { ...k, e: ease } : k) } };
    const r = { ...clip, ...reverseUpdates(p, 'video', clip, reversed).at(-1).patch };
    for (const t of [0, .3, 1.5, 2.8, 4, 5.7, 6]) {
      assert.ok(Math.abs(stateAt(clip, t, 6).transform.x - stateAt(r, 6 - t, 6).transform.x) < 1e-5, 'mirrored ' + ease);
    }
    const saved = JSON.parse(JSON.stringify(r));
    const back = unreverseUpdates(p, 'video', saved).at(-1).patch;
    assert.deepEqual(back.keyframes, clip.keyframes);
    assert.deepEqual(back.volumeKeys, clip.volumeKeys);
  }
  const rev = { ...original, ...reverseUpdates(p, 'video', original, reversed).at(-1).patch };
  const edited = { ...rev, keyframes: { x: [{ t: 2, v: .7 }] }, track: { points: [{ t: 1, x: .2, y: .3 }] }, volumeKeys: [] };
  const back = unreverseUpdates(p, 'video', edited).at(-1).patch;
  assert.deepEqual(back.keyframes.x, [{ t: 7, v: .7 }]);
  assert.deepEqual(back.track.points, [{ t: 8, x: .2, y: .3 }]);
  assert.deepEqual(back.volumeKeys, []);
  const gain = unreverseUpdates(p, 'video', { ...rev, volumeKeys: [{ t: 2, v: .9 }] }).at(-1).patch;
  assert.ok(gain.volumeKeys.some(k => k.t === 7 && k.v === .9));
  // The previous renderer flattened 'in' on reverse. Its unchanged full-window save still restores the original ease.
  const oldOriginal = { keyframes: { x: [{ t: 3, v: .1 }, { t: 9, v: .4, e: 'in' }] } };
  const oldSave = { ...rev, reversed: { mediaId: 'm', in: 3, out: 9, original: oldOriginal },
    keyframes: { x: [{ t: 0, v: .4 }, { t: 6, v: .1 }] } };
  assert.deepEqual(unreverseUpdates(p, 'video', oldSave).at(-1).patch.keyframes, oldOriginal.keyframes);
}

for (const track of ['video', 'overlay']) for (const magnet of [false, true]) {
  const clip = { id: 'clip', mediaId: 'm', in: 1, out: 13, speed: 2,
    effects: ['grain'], anim: { in: { type: 'fade_in', duration: 2 } } };
  const p = normalizeProject({ media, magnet: { [track]: magnet },
    videoClips: track === 'video' ? [clip] : [], overlayClips: track === 'overlay' ? [{ ...clip, start: 0 }] : [] });
  const apply = delta => R(start(p), { type: 'trimClip', track, id: clip.id, edge: 'left', delta })
    .present[track === 'video' ? 'videoClips' : 'overlayClips'].find(c => c.id === 'clip');
  for (const head of [.5, 2.5]) {
    const kept = apply(head);
    for (const t of [0, .25, 1]) {
      close(stateAt(kept, t, 6 - head).opacity, stateAt(clip, head + t, 6).opacity, 'trim preserves fade phase');
      close(clipEffectTime(kept, t), clipEffectTime(clip, head + t), 'trim preserves clip effect clock');
    }
  }
}

// A later handle gesture can expose the original authored edges again after a save.
for (const anim of [{ in: { type: 'fade_in', duration: 1 }, out: { type: 'fade_out', duration: 1 } },
  { combo: { type: 'kenburns' } }]) {
  const picture = { id: 'pic', mediaId: 'm', start: 3, in: 4, out: 16, speed: 2, anim,
    effects: ['grain'], effectTimeOffset: .4, pin: { to: 'tracker', anchorOffset: .3 } };
  const tracker = { id: 'tracker', mediaId: 'm', in: 0, out: 20, track: { points: [
    { t: 0, x: .2, y: .3 }, { t: 20, x: .6, y: .4 },
  ] } };
  const original = normalizeProject({ media, videoClips: [tracker], overlayClips: [picture], magnet: { overlay: false } });
  const trim = (p, edge, delta) => R(start(p), { type: 'trimClip', track: 'overlay', id: 'pic', edge, delta }).present;
  const partial = trim(trim(original, 'left', 2), 'right', 1.5);
  const reload = normalizeProject(JSON.parse(JSON.stringify(partial)));
  const headExposed = trim(reload, 'left', -1.75);
  const endExposed = trim(trim(headExposed, 'right', -1.5), 'left', -.25);
  for (const p of [headExposed, endExposed]) {
    const c = p.overlayClips[0], offset = (c.in - picture.in) / picture.speed;
    const length = (c.out - c.in) / c.speed;
    for (const t of [0, .25, length / 2, length - .25, length]) {
      const actual = stateAt(c, t, length), expected = stateAt(picture, t + offset, 6);
      close(actual.opacity, expected.opacity, 're-exposed fade');
      close(actual.transform.scale, expected.transform.scale, 're-exposed combo');
      close(clipEffectTime(c, t), clipEffectTime(picture, t + offset), 're-exposed effect');
      close(c.start + c.pin.anchorOffset, picture.start + picture.pin.anchorOffset, 're-exposed anchor');
    }
  }
  assert.deepEqual(endExposed.overlayClips[0].anim, picture.anim);
  assert.equal(endExposed.overlayClips[0].handleTiming, undefined);
  const changed = R(start(partial), { type: 'update', track: 'overlay', id: 'pic', patch: {
    anim: { in: { type: 'zoom_in', duration: 2 } }, effectTimeOffset: 9, pin: { to: 'tracker', anchorOffset: 1 },
  } }).present;
  const authoredAgain = trim(changed, 'left', -1).overlayClips[0];
  assert.deepEqual(authoredAgain.anim, { in: { type: 'zoom_in', duration: 2 } });
  assert.equal(authoredAgain.effectTimeOffset, 9);
  assert.equal(authoredAgain.pin.anchorOffset, 1);
  const extended = trim(original, 'right', -.5).overlayClips[0];
  assert.deepEqual(extended.anim, picture.anim, 'first outward trim uses the longer authored duration');
  assert.equal(extended.handleTiming, undefined);
}
assert.ok(!KEY_EASINGS.includes('reverseSpring') && !KEY_EASINGS.includes('reverseBack'));

{
  const clip = { id: 'sound', mediaId: 's', start: 0, in: 0, out: 8, speed: 2, fadeIn: .5, fadeOut: 1 };
  const p = { ...normalizeProject({}), media, audioClips: [clip] };
  const trim = (edge, delta) => ({ type: 'trimClip', track: 'audio', id: clip.id, edge, delta });
  const hidden = R(start(p), trim('left', .75), trim('right', 1.25)).present;
  assert.deepEqual([hidden.audioClips[0].fadeIn, hidden.audioClips[0].fadeOut], [0, 0]);
  const saved = start(normalizeProject(JSON.parse(JSON.stringify(hidden))));
  const restored = R(saved, trim('right', -1.25), trim('left', -.75)).present.audioClips[0];
  for (const t of [0, .25, 1, 3.75, 4]) close(audioGain(restored, t, 4), audioGain(clip, t, 4), 'restored fade');
  const changed = R(saved, { type: 'update', track: 'audio', id: clip.id, patch: { fadeIn: 0 } },
    trim('left', -.75), trim('right', -1.25)).present.audioClips[0];
  assert.equal(changed.fadeIn, 0);
  assert.equal(changed.fadeOut, 1);
}
console.log('timeline edit sync OK');
