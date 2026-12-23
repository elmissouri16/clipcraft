// Random edits through the real reducer, from fixed seeds: after every step the project must stay valid,
// reopen unchanged from its saved form, keep linked sound with its picture and never overlap clips on a
// layer; Undo and Redo must restore it exactly. Agent edits (followMain) run the same sequences.
// Usage: node tests/unit/editor/test-random-edits.mjs [seeds] [first seed]
import assert from 'node:assert/strict';
import { emptyProject, historyReducer, normalizeProject, validateProject, videoLayout, clipLen, freeLen, exportDuration, findLinkPartner, layerCount, preparePlayheadTrim } from '../../../src/state/store.js';

const SEEDS = +process.argv[2] || 500, FIRST = +process.argv[3] || 1, STEPS = 45;
const LISTS = { video: 'videoClips', overlay: 'overlayClips', text: 'textClips', audio: 'audioClips', effect: 'effectClips' }, LANES = ['overlay', 'text', 'audio'];
const MEDIA = [{ id: 'm1', name: 'a.mp4', path: '/a', type: 'video', duration: 40, width: 1920, height: 1080, hasAudio: true }, { id: 'm2', name: 'b.mp4', path: '/b', type: 'video', duration: 8.37, width: 1080, height: 1920, hasAudio: false },
  { id: 'im', name: 'c.jpg', path: '/c', type: 'image', width: 800, height: 600 }, { id: 'au', name: 'd.mp3', path: '/d', type: 'audio', duration: 65.4 }];
const random = (seed) => () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const plain = (value) => JSON.parse(JSON.stringify(value));

function verify(p) {
  validateProject(p);
  const ids = new Set(), media = new Map(p.media.map((m) => [m.id, m]));
  for (const [track, key] of Object.entries(LISTS)) for (const c of p[key]) {
    const len = track === 'video' ? clipLen(c) : freeLen(track, c), m = media.get(c.mediaId), name = `${track} clip ${c.id}`;
    assert.ok(!ids.has(c.id), `${name} has a unique id`); ids.add(c.id);
    assert.ok(len > 0, `${name} has a length`);
    if (track !== 'video') assert.ok(c.start >= 0, `${name} starts at ${c.start}`);
    if (m && m.type !== 'image') assert.ok(c.in > -1e-6 && c.out < m.duration + 1e-3, `${name} plays ${c.in} to ${c.out} of ${m.duration}`);
    for (const w of c.words || []) assert.ok(w.start >= -1e-3 && w.end >= w.start && w.end <= len + 0.05, `${name} keeps its words inside`);
  }
  for (const track of LANES) {
    const rows = Map.groupBy(p[LISTS[track]], (c) => c.layer || 0);
    for (const [layer, row] of rows) {
      assert.ok(layer < layerCount(p, track), `${track} layer ${layer} exists`);
      row.sort((a, b) => a.start - b.start).forEach((c, i) => assert.ok(!i || c.start >= row[i - 1].start + freeLen(track, row[i - 1]) - 1e-3, `${track} clips ${row[i - 1]?.id} and ${c.id} overlap`));
    }
  }
  const starts = new Map(videoLayout(p.videoClips).map((row) => [row.clip.id, row.start]));
  for (const sound of p.audioClips) { const pair = sound.linkId && findLinkPartner(p, sound); if (pair) {
    const start = pair.track === 'video' ? starts.get(pair.clip.id) : pair.clip.start;
    assert.ok(Math.abs(sound.start - Math.max(0, start + (sound.linkOff || 0))) < 0.02, `linked sound ${sound.id} stays with its picture`);
  } }
  assert.ok(Number.isFinite(exportDuration(p)));
  const reopened = normalizeProject(plain(p));
  for (const key of Object.values(LISTS)) assert.deepEqual(plain(reopened[key]), plain(p[key]), `${key} reopen unchanged`);
}

function edit(p, r, id) {
  const pick = (list) => list[Math.floor(r() * list.length)], num = (lo, hi) => Math.round((lo + r() * (hi - lo)) * 1000) / 1000;
  const total = exportDuration(p) || 5, track = pick(Object.keys(LISTS)), c = pick(p[LISTS[track]]), at = num(0, total + 2), v = pick(p.videoClips.filter((x) => !x.gap)), lane = pick(LANES), row = () => Math.floor(r() * layerCount(p, lane));
  switch (pick(['add', 'add', 'overlay', 'text', 'audio', 'effect', 'delete', 'split', 'split', 'playheadTrim', 'move', 'toOverlay', 'toMain', 'duplicate', 'cut', 'cut', 'speed', 'transition', 'trim', 'trim', 'start', 'layer', 'magnet', 'captions', 'detach', 'extract', 'copyLayer', 'moveLayer', 'deleteLayer', 'keys', 'paste', 'undo', 'redo'])) {
    case 'add': return { type: 'addToTimeline', mediaId: pick(['m1', 'm2', 'im']), clipId: id(), ...(r() < 0.4 ? { index: Math.floor(r() * (p.videoClips.length + 1)) } : {}) };
    case 'overlay': return { type: 'addOverlayClip', mediaId: pick(['m1', 'm2', 'im']), clipId: id(), at };
    case 'text': return { type: 'addText', clipId: id(), at, patch: { text: 'Hi' } };
    case 'audio': return { type: 'addToTimeline', mediaId: 'au', clipId: id(), at };
    case 'effect': return { type: 'addEffectClip', fx: 'blur', at, clipId: id() };
    case 'delete': return c && { type: 'delete', track, id: c.id };
    case 'split': return c && { type: 'split', track, id: c.id, t: at, newId: id() };
    case 'playheadTrim': return c && preparePlayheadTrim(p, { track, id: c.id, t: at, side: pick(['left', 'right']), newId: id() })?.action;
    case 'move': return v && { type: 'moveVideo', id: v.id, toIndex: Math.floor(r() * p.videoClips.length) };
    case 'toOverlay': return v && { type: 'moveToOverlay', id: v.id, at };
    case 'toMain': { const o = pick(p.overlayClips); return o && { type: 'moveToMain', id: o.id, index: Math.floor(r() * (p.videoClips.length + 1)) }; }
    case 'duplicate': return c && { type: 'duplicate', track, id: c.id, newId: id() };
    case 'cut': { const start = num(0, total), end = start + num(0.05, 3); return { type: 'cutRanges', ranges: [{ start, end }, ...(r() < 0.3 ? [{ start: end + 0.5, end: end + 1.1 }] : [])], ripple: r() < 0.7 }; }
    case 'speed': return v && { type: 'retimeVideo', id: v.id, speed: pick([0.25, 0.5, 1, 1.5, 2, 4]) };
    case 'transition': return v && { type: 'retimeTransition', id: v.id, transition: r() < 0.3 ? null : { type: 'fade', duration: num(0.1, 2) } };
    case 'trim': return c && { type: 'trimClip', track, id: c.id, edge: pick(['left', 'right']), delta: num(-3, 3) };
    case 'start': return c && track !== 'video' && { type: 'update', track, id: c.id, patch: { start: at } };
    case 'layer': return { type: 'addLayer', track: lane };
    case 'magnet': return { type: 'setMagnet', track, on: r() < 0.5 };
    case 'captions': return { type: 'setCaptions', segments: [0, 2, 4, 6, 8].map((start) => ({ id: id(), text: 'one two three', start, end: start + 1.7, words: ['one', 'two', 'three'].map((text, i) => ({ text, start: start + i * 0.5, end: start + i * 0.5 + 0.4 })) })) };
    case 'detach': { if (!v || v.mediaId !== 'm1' || v.linkId) return null; const linkId = id(), start = videoLayout(p.videoClips).find((x) => x.clip.id === v.id).start;
      return { type: 'batch', actions: [{ type: 'insertAudioClip', clip: { id: id(), mediaId: 'm1', start, in: v.in, out: v.out, speed: v.speed || 1, volume: 1, fadeIn: 0, fadeOut: 0, linkId, linkOff: 0 } }, { type: 'update', track: 'video', id: v.id, patch: { linkId, muted: true } }] }; }
    case 'extract': return v && { type: 'extractAudio', track: 'video', id: v.id, newId: id() };
    case 'copyLayer': return { type: 'duplicateLayer', track: lane, layer: row(), newIds: p[LISTS[lane]].map(id) };
    case 'moveLayer': return { type: 'moveLayer', track: lane, from: row(), to: row() };
    case 'deleteLayer': return r() < 0.3 && { type: 'deleteLayer', track: lane, layer: row() };
    case 'keys': return v && { type: 'update', track: 'video', id: v.id, patch: { keyframes: { scale: [{ t: v.in + 0.2, v: 1 }, { t: v.in + 1, v: 1.3 }] } } };
    case 'paste': return c && !c.gap && { type: 'paste', track, clip: structuredClone(c), newId: id(), at };
    default: return r() < 0.5 ? { type: 'undo' } : { type: 'redo' };
  }
}

let applied = 0;
// manual: layers stay put; together: the project's "clips move together" switch; agent: an agent's edit.
for (const mode of ['manual', 'together', 'agent']) for (let seed = FIRST; seed < FIRST + SEEDS; seed++) {
  const r = random(seed); let count = 0, action;
  let state = historyReducer({ past: [], present: null, future: [] }, { type: 'load', project: normalizeProject({ ...emptyProject(), followMain: mode === 'together', fps: [24, 30, 60][seed % 3], media: structuredClone(MEDIA) }) });
  for (let step = 0; step < STEPS; step++) try {
    action = edit(state.present, r, () => `n${count++}`);
    if (!action) continue;
    const history = ['undo', 'redo'].includes(action.type);
    if (mode === 'agent' && !history && action.type !== 'batch') action.followMain = true;
    const next = historyReducer(state, action);
    if (next.present !== state.present) {
      applied++; verify(next.present);
      if (!history) {
        const undone = historyReducer(next, { type: 'undo' });
        assert.deepEqual(undone.present, state.present, 'Undo restores the project'); assert.deepEqual(historyReducer(undone, { type: 'redo' }).present, next.present, 'Redo restores the edit');
      }
    }
    state = next;
  } catch (error) { error.message = `seed ${seed}, step ${step}, ${mode} edits: ${JSON.stringify(action)}\n${error.message}`; throw error; }
}
assert.ok(applied > SEEDS * STEPS, 'most random edits change the project');
console.log(`random edits ok (${applied} edits over ${SEEDS * 3} sequences)`);
