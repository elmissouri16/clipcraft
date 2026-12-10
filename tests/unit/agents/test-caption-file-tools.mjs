import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { emptyProject, normalizeProject, historyReducer, videoLayout } from '../../../src/state/store.js';
import { createToolRunner } from '../../../src/features/agent/tools.js';
import { subtitleTimestamp } from '../../../src/features/agent/captionTools.js';
const require = createRequire(import.meta.url), { runEditorFileJob } = require('../../../electron/agents/editorFiles.cjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipcraft-caption-tools-'));
const localMedia = path.join(dir, 'clip1.mp4');fs.writeFileSync(localMedia, 'fixture');
let state, mediaId = 0, active = true;
const reset = () => { active = true;state = { past: [], future: [], present: normalizeProject({ ...emptyProject(), id: 'caption-file-tools',
  media: [{ id: 'vsrc', type: 'video', path: '/existing.mp4', name: 'Original', duration: 6, width: 640, height: 360 }],
  videoClips: [{ id: 'v', mediaId: 'vsrc', in: 0, out: 6 }], magnet: { text: true },
  textClips: [{ id: 'c1', caption: true, text: 'Hello there', start: 1, duration: 1, word_timing: 'measured', words: [
    { text: 'Hello', start: 0, end: .4, timing: 'measured' }, { text: 'there', start: .5, end: 1, timing: 'measured' }] },
    { id: 'c2', caption: true, text: 'Next sentence', start: 2.2, duration: 1 },
    { id: 'title', text: 'Keep this title', start: 4, duration: 1 }],
}) }; };
reset();
const options = { outputDir: dir, signal: new AbortController().signal,
  probeAll: async files => files.map(file => ({ path: file, name: path.basename(file), type: 'video', duration: 3, width: 640, height: 360 })),
};
const runner = createToolRunner({ requestId: 'caption-files', getProject: () => state.present, settle: async () => {}, editActive: () => active,
  dispatch: action => { state = historyReducer(state, action); },
  addProbed: item => { const m = { ...item, id: 'imported-' + mediaId++ };state = historyReducer(state, { type: 'addMedia', items: [m] });return m; },
  api: { agentFileJob: async req => { assert.equal(req.requestId, 'caption-files');return runEditorFileJob(req, options); } },
});
const run = async (name, args) => { const r = await runner.run(name, args);assert.ok(!r.error, `${name}: ${r.error}`);return r; };
const blocked = async (name, args, pattern) => { const before = JSON.stringify(state.present);const r = await runner.run(name, args);assert.match(r.error || '', pattern);assert.equal(JSON.stringify(state.present), before); };

const cueRange = { start_sec: 1, end_sec: 2.2 };
state.present = normalizeProject({ ...state.present, layers: { ...state.present.layers, text: 2 },
  layerState: { 'text:1': { locked: true } }, textClips: [
    { ...state.present.textClips[0], stroke: { width: 2, color: '#ffffff' } },
    { id: 'inside', caption: true, text: 'Inside', start: 2, duration: .3, stroke: { width: 9, color: '#eeeeee' } },
    { ...state.present.textClips[1], layer: 1 }, state.present.textClips[2],
  ] });
const beforeStyle = state.present;
const styled = await run('edit_text', { clip_id: 'captions', range: cueRange, x: .22, y: .31, stroke_color: '#000000' });
assert.equal(styled.captions, 2);
assert.deepEqual(styled.range, cueRange);
for (const [index, clip] of beforeStyle.textClips.entries()) {
  assert.deepEqual(state.present.textClips[index], index < 2 ? { ...clip, x: .22, y: .31, stroke: { ...clip.stroke, color: '#000000' } } : clip);
}
assert.equal(state.past.length, 1);
state = historyReducer(state, { type: 'undo' });
assert.deepEqual(state.present.textClips, beforeStyle.textClips);
const captionContent = ({ text, start, duration, words, word_timing }) => ({ text, start, duration, words, word_timing });
await run('edit_text', { clip_id: 'captions', range: cueRange, template_id: 'label-subscribe' });
assert.equal(state.present.textClips[0].template, 'label-subscribe');
assert.deepEqual(state.present.textClips.map(captionContent), beforeStyle.textClips.map(captionContent));
await blocked('edit_text', { clip_id: 'captions', range: { start_sec: 1, end_sec: 3 }, y: .2 }, /locked/);
await blocked('edit_text', { clip_id: 'captions', range: { start_sec: 3, end_sec: 4 }, y: .2 }, /No caption starts/);
await blocked('edit_text', { clip_id: 'captions', range: { start_sec: 2, end_sec: 2 }, y: .2 }, /later end_sec/);
await blocked('edit_text', { clip_id: 'captions', range: cueRange, duration_sec: 3 }, /only the look/);
await blocked('edit_text', { clip_id: 'title', range: cueRange, y: .2 }, /only with clip_id/);
reset();

assert.equal(subtitleTimestamp(59.9999), '00:01:00,000');
assert.equal(runner.mutates('export_subtitles'), false);assert.equal(runner.requiresSuccess('export_subtitles'), true);
const corrected = await run('edit_caption_words', { clip_id: 'c1', replacements: [{ word_index: 1, text: 'world' }] });
assert.equal(corrected.preserved_timing, true);
assert.deepEqual(state.present.textClips[0].words, [
  { text: 'Hello', start: 0, end: .4, timing: 'measured' },
  { text: 'world', start: .5, end: 1, timing: 'measured' },
]);
await blocked('edit_caption_words', { clip_id: 'c1', replacements: [{ word_index: 5, text: 'bad' }] }, /word_index/);
await run('edit_text', { clip_id: 'c1', text: 'Hello there' });
assert.equal(state.present.textClips[0].words[1].start, .5, 'ordinary text-only corrections also preserve the neighboring timestamps');
await run('edit_caption_words', { clip_id: 'c1', words: [{ text: 'Hello', start_sec: 1.1, end_sec: 1.5 }, { text: 'there', start_sec: 1.55, end_sec: 1.95 }] });
let c = state.present.textClips.find(c => c.id === 'c1');
assert.equal(c.start, 1);assert.equal(c.duration, 1);assert.equal(c.word_timing, 'edited');
assert.ok(Math.abs(c.words[0].start - .1) < 1e-8);
await blocked('edit_caption_words', { clip_id: 'c1', words: [{ text: 'outside', start_sec: 0, end_sec: 1 }] }, /inside/);
await blocked('caption_tools', { action: 'split', clip_id: 'c1', time_sec: 1.3 }, /timed word/);
const split = await run('caption_tools', { action: 'split', clip_id: 'c1', time_sec: 1.5 });
assert.deepEqual(split.clip_ids.map(id => state.present.textClips.find(c => c.id === id).text), ['Hello', 'there']);
await run('caption_tools', { action: 'merge', clip_ids: split.clip_ids });
c = state.present.textClips.find(c => c.id === 'c1');assert.equal(c.text, 'Hello there');assert.equal(c.duration, 1);
assert.ok(Math.abs(c.words[1].start - .55) < 1e-8);
assert.equal(state.present.textClips.find(c => c.id === 'title').start, 4, 'caption merge ignores the Text ripple magnet');
await blocked('caption_tools', { action: 'split', clip_id: 'c2', time_sec: 2.7 }, /word_index/);
const untimed = await run('caption_tools', { action: 'split', clip_id: 'c2', time_sec: 2.7, word_index: 1 });
assert.deepEqual(untimed.clip_ids.map(id => state.present.textClips.find(c => c.id === id).text), ['Next', 'sentence']);

reset();
const text = '1\n00:00:00,500 --> 00:00:01,500\nمرحبا\n\n2\n00:00:02,500 --> 00:00:03,000\nSecond cue\n';
const srt = path.join(dir, 'input.srt');fs.writeFileSync(srt, text);
let imported = await run('caption_tools', { action: 'import_srt', file_path: srt });
assert.equal(imported.imported_cues, 2);
assert.equal(state.present.textClips.find(c => c.source === 'srt').layer, 1, 'overlapping cues use a free layer');
assert.ok(state.present.textClips.some(c => c.id === 'title'));
const destination = path.join(dir, 'output.srt');
const output = await run('export_subtitles', { source: 'srt', file_path: destination });
assert.equal(output.cues, 2);assert.equal(output.artifact.type, 'subtitles');
assert.equal(fs.readFileSync(destination, 'utf8'), text, 'actual SRT file preserves cue timing and Unicode text');
await blocked('export_subtitles', { source: 'srt', file_path: destination }, /already exists/);
await blocked('caption_tools', { action: 'import_srt', srt_text: text + '\ninvalid block' }, /Invalid subtitle blocks/);
await blocked('caption_tools', { action: 'import_srt', srt_text: '1\n00:00:08,000 --> 00:00:09,000\nToo late' }, /beyond/);
await run('caption_tools', { action: 'import_srt', srt_text: text, replace_source: 'all' });
assert.equal(state.present.textClips.filter(c => c.caption).length, 2);
assert.equal(state.present.textClips.find(c => c.id === 'title').start, 4);
await run('layer_tools', { track: 'text', action: 'update', layer: 0, locked: true });
await blocked('caption_tools', { action: 'import_srt', srt_text: text, replace_source: 'all' }, /locked/);

reset();
const listed = await run('list_local_media', { paths: [dir] });
assert.equal(listed.entries.length, 1);assert.equal(listed.entries[0].name, 'clip1.mp4');
imported = await run('import_media', { paths: [localMedia] });assert.equal(imported.media.length, 1);
assert.equal(state.present.videoClips.length, 1, 'library import does not insert an unwanted clip');
await run('import_media', { paths: [localMedia], as: 'main' });
assert.equal(state.present.videoClips.length, 2);assert.equal(state.present.media.length, 2, 'repeat import reuses existing media IDs');
assert.equal(videoLayout(state.present.videoClips).at(-1).end, 9);
await blocked('import_media', { paths: [localMedia], as: 'audio' }, /choose audio files/);

const localModel = path.join(dir, 'sample.GLB');
const gltf = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{}] }));
const size = Math.ceil(gltf.length / 4) * 4;
const glb = Buffer.alloc(20 + size, 0x20);
glb.write('glTF');
glb.writeUInt32LE(2, 4);
glb.writeUInt32LE(glb.length, 8);
glb.writeUInt32LE(size, 12);
glb.write('JSON', 16);
gltf.copy(glb, 20);
fs.writeFileSync(localModel, glb);
const malformed = path.join(dir, 'broken.glb');
fs.writeFileSync(malformed, 'not a GLB');
const modelList = await run('list_local_media', { paths: [localModel] });
assert.equal(modelList.entries[0].type, 'model');
await blocked('import_media', { paths: [malformed] }, /GLB/);
await blocked('import_media', { paths: [localModel, localMedia], as: 'overlay' }, /as library/);
const added = await run('import_media', { paths: [localModel], as: 'library' });
const model = added.media[0];
assert.equal(model.type, 'model', 'GLBs use the model validator instead of the video probe');
assert.equal(model.model_id, model.media_id);
assert.deepEqual(model.animations, []);
assert.equal(added.clips.length, 0);
const duplicate = await run('import_media', { paths: [localModel] });
assert.equal(duplicate.media[0].model_id, model.model_id, 'repeat local GLB imports preserve the model ID');
await blocked('add_media', { media_id: model.model_id }, /3D scene/);

reset();
const sound = path.join(dir, 'voice.wav');
fs.writeFileSync(sound, 'fixture');
options.probeAll = async files => files.map(file => ({
  path: file, name: path.basename(file), type: path.extname(file) === '.wav' ? 'audio' : 'video', duration: 2, width: 640, height: 360,
}));
await run('layer_tools', { track: 'video', action: 'update', layer: 0, locked: true });
const mixed = { paths: [sound, localMedia], as: 'main' };
await blocked('import_media', mixed, /locked/);
await blocked('import_media', mixed, /locked/);
await run('layer_tools', { track: 'video', action: 'update', layer: 0, locked: false });
const beforeImport = state.present;
const both = await run('import_media', mixed);
assert.deepEqual(both.clips.map(c => c.track), ['audio', 'video']);
assert.equal(state.present.media.length, beforeImport.media.length + 2);
state = historyReducer(state, { type: 'undo' });
assert.deepEqual(state.present, beforeImport);

active = false;await blocked('import_media', { paths: [localMedia], as: 'main' }, /outside|no longer/);
console.log('Word timing, caption split/merge, real subtitle I/O and local import tools passed; evidence: ' + dir);
