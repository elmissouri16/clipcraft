// Random calls to CraftAI's timeline tools, from fixed seeds, with music that ends inside or runs past the video.
// Whatever the arguments, a call must answer (never throw or leak an internal error), an edit it reports as
// failed must have changed nothing, its numbers must be finite and the project must stay valid.
// Usage: node tests/unit/agents/test-random-tool-calls.mjs [seeds] [first seed]
import assert from 'node:assert/strict';
import { TOOL_DECLARATIONS, createToolRunner, validateEditorCall } from '../../../src/features/agent/tools.js';
import { newValidationIssues, validateAgentProject } from '../../../src/features/agent/validation.js';
import { emptyProject, exportDuration, historyReducer, normalizeProject, validateProject } from '../../../src/state/store.js';

const SEEDS = +process.argv[2] || 120, FIRST = +process.argv[3] || 1, STEPS = 30;
const random = (seed) => () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const NAMES = ['edit_caption_words', 'caption_tools', 'set_audio_role', 'set_audio_effects', 'set_volume_envelope', 'duck_audio', 'pin_to_subject', 'remove_fillers', 'remove_retakes', 'move_along_path',
  'cut_range', 'keep_ranges', 'add_captions', 'add_text', 'edit_text', 'delete_clip', 'split_at', 'set_speed', 'set_volume', 'set_filter', 'set_effects', 'add_transition', 'set_aspect_ratio', 'zoom',
  'set_transform', 'add_keyframes', 'set_animation', 'add_media', 'add_effect', 'move_clip', 'trim_clip', 'clip_tools', 'set_color', 'set_compositing', 'set_project', 'layer_tools', 'edit_timeline', 'undo', 'get_project'];
const STEP_TOOLS = ['add_text', 'trim_clip', 'delete_clip', 'cut_range', 'split_at', 'set_speed', 'move_clip'];
const tools = NAMES.map((name) => { const found = TOOL_DECLARATIONS.find((d) => d.name === name); assert.ok(found, `${name} is declared`); return found; });
const MEDIA = [{ id: 'm1', name: 'a.mp4', path: '/a', type: 'video', duration: 40, width: 1920, height: 1080, hasAudio: true, fps: 30 }, { id: 'm2', name: 'b.mp4', path: '/b', type: 'video', duration: 8.37, width: 1080, height: 1920, hasAudio: false, fps: 25 },
  { id: 'im', name: 'c.jpg', path: '/c', type: 'image', width: 800, height: 600 }, { id: 'au', name: 'd.mp3', path: '/d', type: 'audio', duration: 65.4 }];
const SPOKEN = ['one two um three', 'four. five six uh', 'seven eight nine ten'].map((text, k) => ({ start: k * 7, end: k * 7 + 4, text, word_timing: 'measured',
  words: text.split(' ').map((word, i) => ({ text: word, start: k * 7 + i, end: k * 7 + i + 0.7 })) }));
const VALUES = { style_id: ['cap-classic', 'cap-karaoke'], template_id: ['headline', 'x'], type: ['fade', 'wipeleft', 'none'], property: ['scale', 'x', 'y', 'opacity', 'rotation', 'volume'], easing: ['linear', 'inout'], filter_id: ['cinematic', 'none'],
  ratio: ['9:16', '16:9', '1:1'], style: ['smooth', 'punch'], fit: ['fill', 'fit'], in: ['fade', 'none'], out: ['fade', 'none'], align: ['left', 'center'], blend: ['screen', 'normal'], effect_id: ['blur', 'fx_invert'],
  action: ['duplicate', 'extract_audio', 'to_overlay', 'to_main', 'mute', 'unmute', 'free'], color: ['#ff0000', 'red'], engine: ['local'], language: ['en'] };
const badNumber = (v) => typeof v === 'number' ? !Number.isFinite(v) : !!v && typeof v === 'object' && Object.values(v).some(badNumber);

let calls = 0, edits = 0;
for (const music of [30, 65]) for (let seed = FIRST; seed < FIRST + SEEDS; seed++) {
  const r = random(seed), pick = (list) => list[Math.floor(r() * list.length)], num = (lo, hi) => Math.round((lo + r() * (hi - lo)) * 100) / 100;
  let state = historyReducer({ past: [], present: null, future: [] }, { type: 'load', project: normalizeProject({ ...emptyProject(), media: structuredClone(MEDIA) }) });
  for (const action of [{ type: 'addToTimeline', mediaId: 'm1', clipId: 'v1' }, { type: 'addToTimeline', mediaId: 'm2', clipId: 'v2' }, { type: 'addToTimeline', mediaId: 'au', clipId: 'a1', at: 0 },
    { type: 'update', track: 'audio', id: 'a1', patch: { in: 0, out: music } }, { type: 'addText', clipId: 't1', at: 1, patch: { text: 'Hello' } }]) state = historyReducer(state, action);
  const opening = state.past.length, project = () => state.present;
  const runner = createToolRunner({ getProject: project, dispatch: (action) => { state = historyReducer(state, action); }, settle: async () => {}, api: { runCaptions: async () => ({ ok: true, segments: structuredClone(SPOKEN) }) },
    requestId: 'r', chatImageIds: [], undoOwn: () => { if (state.past.length <= opening) return false; state = historyReducer(state, { type: 'undo' }); return true; } });
  const clips = () => ['videoClips', 'overlayClips', 'textClips', 'audioClips', 'effectClips'].flatMap((key) => project()[key].map((c) => c.id));
  const make = (key, schema) => {
    if (['expected_revision', 'retry_of'].includes(key)) return undefined;
    if (schema.enum) return pick(schema.enum);
    if (/clip_ids?$/.test(key) && schema.type === 'STRING') return r() < 0.03 ? 'missing' : pick(clips());
    if (key === 'media_id') return pick(MEDIA).id;
    if (VALUES[key] && schema.type === 'STRING') return pick(VALUES[key]);
    if (schema.type === 'OBJECT') {
      const out = {};
      for (const [name, value] of Object.entries(schema.properties || {})) if ((schema.required || []).includes(name) || r() < 0.3) { const made = make(name, value); if (made !== undefined) out[name] = made; }
      if (out.end_sec <= out.start_sec) out.end_sec = out.start_sec + num(0.1, 3);
      return out;
    }
    if (schema.type === 'ARRAY') return Array.from({ length: 1 + Math.floor(r() * 3) }, () => make(key, schema.items || { type: 'STRING' }));
    if (schema.type === 'BOOLEAN') return r() < 0.5;
    if (schema.type === 'INTEGER') return Math.floor(r() * 4);
    if (schema.type !== 'NUMBER') return key.includes('color') ? '#00ff88' : pick(['hello world', 'مرحبا']);
    return /_sec$/.test(key) ? num(r() < 0.04 ? -1 : 0, (exportDuration(project()) || 5) + 1) : /scale|speed/.test(key) ? num(0.25, 3) : /volume/.test(key) ? num(0, 2) : key === 'fps' ? pick([24, 30, 60]) : key === 'resolution' ? 1080 : num(0, /crop/.test(key) ? 40 : 1);
  };
  for (let step = 0; step < STEPS; step++) {
    const tool = pick(tools);
    const args = tool.name === 'edit_timeline' ? { expected_revision: (await runner.run('get_project', {})).revision, steps: Array.from({ length: 1 + Math.floor(r() * 3) }, () => { const name = pick(STEP_TOOLS); return { tool: name, args: make('', tools.find((d) => d.name === name).parameters) }; }) }
      : make('', tool.parameters?.type ? tool.parameters : { type: 'OBJECT', properties: {} });
    if (validateEditorCall({ name: tool.name, args }, tools)) continue;
    const before = project(), where = `seed ${seed}, music ${music}, step ${step}: ${tool.name} ${JSON.stringify(args)}`;
    const result = await runner.run(tool.name, args), changed = JSON.stringify(project()) !== JSON.stringify(before);
    calls++; if (changed) edits++;
    assert.ok(result && typeof result === 'object', where);
    if (result.error) {
      assert.doesNotMatch(result.error, /Cannot read|undefined|is not a function|not iterable|NaN|Infinity|\[object/, where);
      assert.ok(!changed, `${where}\nreported "${result.error}" but changed the project`);
    } else if (typeof result.changed === 'boolean') assert.equal(result.changed, changed, where);
    assert.ok(!badNumber(result), `${where}\nreturned a number that is not finite`);
    validateProject(project());
    if (changed && tool.name !== 'undo') assert.deepEqual(newValidationIssues(validateAgentProject(before), validateAgentProject(project()), project()), [], where);
  }
}
assert.ok(edits > SEEDS * 10, `most sequences edit the project (${edits})`);
console.log(`random tool calls ok (${calls} calls, ${edits} edits)`);
