// Recording failures are reported, never swallowed. A screen-recording chunk that cannot be written (full disk)
// stops the writing but not the chain: finish still runs, so the part already on disk is converted and added,
// and the error comes back with it. The voice-over saver reports a rejected save; the main process keeps or
// removes the recording it could not convert. Usage: node tests/unit/recording/test-recording-failures.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

class FakeRecorder {
  static isTypeSupported() { return true; }
  constructor() { this.state = 'inactive'; }
  start() { this.state = 'recording'; }
  stop() { this.state = 'inactive'; setTimeout(() => this.onstop?.(), 0); }
  emit(bytes) { this.ondataavailable?.({ data: { size: bytes.length, arrayBuffer: async () => bytes.buffer } }); }
}
globalThis.MediaRecorder = FakeRecorder;
globalThis.window = globalThis;
const written = [], calls = [];
let failAt = 2;
globalThis.api = {
  screenBegin: async () => 'rec1',
  screenChunk: async (id, bytes) => { calls.push('chunk'); if (written.length === failAt) throw new Error('ENOSPC: no space left on device, write'); written.push(bytes[0]); },
  screenFinish: async (id) => { calls.push(`finish ${id}`); return { path: '/Videos/ClipCraft/Screen recording.mp4', duration: 2 }; },
  screenDiscard: async () => {},
};
const { fileRecorder } = await import('../../../src/features/recording/useScreenRecorder.js');
const recorder = fileRecorder({}, 'screen', 8e6);
recorder.start();
for (let i = 0; i < 5; i++) recorder.mr.emit(new Uint8Array([i]));
const item = await recorder.finish();
assert.deepEqual(written, [0, 1], 'the chunks before the failure are on disk');
assert.equal(calls.filter((c) => c === 'chunk').length, 3, 'nothing is written after the failed chunk (the file stays a clean prefix)');
assert.ok(calls.includes('finish rec1'), 'finish still runs, so the partial recording is converted');
assert.equal(item.path, '/Videos/ClipCraft/Screen recording.mp4');
assert.match(item.writeError, /ENOSPC/, 'the write error comes back with the kept recording');

// A recording without write errors is returned as it is.
written.length = 0; calls.length = 0; failAt = Infinity;
const clean = fileRecorder({}, 'camera', 8e6);
clean.start(); clean.mr.emit(new Uint8Array([7])); clean.mr.emit(new Uint8Array([8]));
assert.deepEqual(await clean.finish(), { path: '/Videos/ClipCraft/Screen recording.mp4', duration: 2 });
assert.deepEqual(written, [7, 8]);

// The hook shows the partial-save message; the voice-over saver catches a rejected save; the main process never
// leaves a failed voice-over conversion unanswered (source checks: these need the app to run).
const screenHook = readFileSync(new URL('../../../src/features/recording/useScreenRecorder.js', import.meta.url), 'utf8');
assert.match(screenHook, /record\.part_of_recording_not_saved/);
const voice = readFileSync(new URL('../../../src/features/recording/useRecorder.js', import.meta.url), 'utf8');
assert.match(voice, /try \{\s*const buf = await new Blob\(chunks\)\.arrayBuffer\(\);[\s\S]*\} catch \(e\) \{\s*setError\(t\('record\.could_not_save_voiceover'/);
const main = readFileSync(new URL('../../../electron/main.cjs', import.meta.url), 'utf8');
assert.match(main, /await toM4a\(webm, m4a\);\s*\} catch \(e\) \{[\s\S]*main\.recording_was_empty[\s\S]*main\.original_was_kept/);
for (const lang of ['en', 'fr', 'es', 'ar']) {
  const dict = JSON.parse(readFileSync(new URL(`../../../shared/i18n/${lang}.json`, import.meta.url), 'utf8'));
  for (const key of ['record.part_of_recording_not_saved', 'record.could_not_save_voiceover', 'main.recording_was_empty']) assert.ok(dict[key], `${lang} ${key}`);
}
console.log('recording failures: partial screen recordings are finished and reported; voice-over save errors are shown');


// Inserting into the middle of a shot keeps its source windows, detached audio
// and ripple-enabled tracks aligned. Library and camera changes share one Undo.
const { emptyProject, historyReducer, videoLayout, newGap } = await import('../../../src/state/store.js');
const pic = { type: 'video', duration: 60, width: 320, height: 180, hasAudio: true };
const screen = { ...pic, id: 'screen', duration: 3 };
const camera = { ...pic, id: 'cam', duration: 3.1, hasAudio: false };
const action = { type: 'insertRecording', screen, camera, at: 25, clipId: 'rec', camId: 'bubble',
  cameraPatch: { mask: { type: 'circle', w: 0.2, h: 0.2 }, transform: { scale: 1, x: 0.3, y: 0.2 } } };
const base = { ...emptyProject(), media: [{ ...pic, id: 'original' }],
  videoClips: [{ id: 'shot', mediaId: 'original', in: 0, out: 60, speed: 1, linkId: 'linked' }],
  audioClips: [{ id: 'mic', mediaId: 'original', in: 0, out: 60, start: 0.5, linkOff: 0.5, linkId: 'linked' }],
  textClips: [{ id: 'title', start: 32, duration: 1 }], layerState: { 'text:0': { ripple: true } } };
const history = present => ({ past: [], present, future: [] });
const placed = historyReducer(history(base), action);
assert.deepEqual(videoLayout(placed.present.videoClips).map(r => [r.clip.mediaId, r.start, r.clip.in, r.clip.out]),
  [['original', 0, 0, 25], ['screen', 25, 0, 3], ['original', 28, 25, 60]]);
assert.deepEqual(placed.present.audioClips.map(c => [c.start, c.in, c.out]), [[0.5, 0, 25], [28.5, 25, 60]]);
assert.equal(placed.present.videoClips[2].linkId, placed.present.audioClips[1].linkId);
assert.equal(placed.present.textClips[0].start, 35);
assert.equal(placed.present.overlayClips[0].start, 25);
assert.deepEqual(placed.present.overlayClips[0].mask, action.cameraPatch.mask);
assert.deepEqual(placed.present.overlayClips[0].transform, action.cameraPatch.transform);
assert.equal(placed.past.length, 1);
const restored = historyReducer(placed, { type: 'undo' });
assert.deepEqual(restored.present, base);
assert.deepEqual(historyReducer(restored, { type: 'redo' }).present, placed.present);
for (const layer of ['video:0', 'overlay:0', 'audio:0']) {
  const locked = history({ ...base, layerState: { [layer]: { locked: true } } });
  assert.equal(historyReducer(locked, action), locked, 'a locked recording or linked track refuses the entire edit');
}
for (const [p, at] of [[emptyProject(), 6], [{ ...emptyProject(), videoClips: [newGap('gap', 10)] }, 4],
  [base, 0], [base, 60]]) {
  const state = historyReducer(history(p), { ...action, at, camera: null });
  assert.equal(videoLayout(state.present.videoClips).find(r => r.clip.id === 'rec')?.start, at);
}
console.log('screen recording: exact placement, linked audio, ripple, camera, locks and a single Undo/Redo');
