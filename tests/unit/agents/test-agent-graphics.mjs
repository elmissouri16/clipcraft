// CraftAI motion graphics tools (src/features/agent/graphicsTools.js) against the real reducer, with
// the sandbox render stubbed: a graphic becomes transparent media (export file + transparent preview
// copy at every playback quality, so no opaque copy replaces it) placed as an overlay; an empty
// timeline is padded; frames come back as one contact sheet; edit_graphic merges inputs, re-points
// the clip and drops the old render; errors from the component reach the agent unchanged.
// Usage: node tests/unit/agents/test-agent-graphics.mjs
import assert from 'node:assert/strict';
import { emptyProject, historyReducer, exportDuration, previewPathFor } from '../../../src/state/store.js';
import { createToolRunner, TOOL_DECLARATIONS } from '../../../src/features/agent/tools.js';
import { TOOL_GROUPS } from '../../../src/features/agent/toolCatalog.js';
import { graphicsGuide, GRAPHICS_EXAMPLES } from '../../../src/features/agent/graphicsGuide.js';
import { resolveGraphicFonts, bundledGraphicFamilies } from '../../../src/features/graphics/graphicFonts.js';
import { designWarnings } from '../../../src/features/agent/graphicsTools.js';
import { activeGraphicMedia, swapGraphicActions, restoredGraphicAction, graphicOutdated } from '../../../src/features/graphics/graphicMedia.js';
import { mediaTreeCounts, mediaTreeFilter } from '../../../src/features/library/assetsLib.js';
import { graphicInputDefaults, graphicInputField, graphicInputError } from '../../../src/features/graphics/graphicInputs.js';
import { graphicDataError, graphicDataType } from '../../../src/features/graphics/graphicData.js';

const checks = [];
const check = async (name, fn) => { await fn(); checks.push(name); };
const renders = [];
let state = { past: [], future: [], present: { ...emptyProject(), width: 1080, height: 1920, fps: 30 } };
const api = {
  agentRenderGraphic: async (req) => {
    renders.push(req);
    if (/BROKEN/.test(req.code)) return { ok: false, error: 'Frame 0: inputs.data is undefined (component line 4, column 18)' };
    const n = renders.length;
    return { ok: true, key: `k${n}`, file: `/cache/k${n}/graphic.mov`, preview: `/cache/k${n}/preview.webm`, width: req.width, height: req.height, fps: req.fps,
      frames: Math.round(req.duration_sec * req.fps), duration_sec: req.duration_sec, cached: false, stats: { total_ms: 900 },
      media: { type: 'video', duration: req.duration_sec, width: req.width, height: req.height, vcodec: 'qtrle', pixFmt: 'argb', hdr: false, hasAudio: false },
      frames: [{ id: `f${n}a` }, { id: `f${n}b` }, { id: `f${n}c` }] };
  },
  agentFrameSheet: async ({ frame_ids }) => ({ id: `sheet-${frame_ids.join('-')}`, cells: frame_ids.map((id, i) => ({ id, cell: i + 1 })) }),
};
const ctx = { getProject: () => state.present, dispatch: (a) => { state = historyReducer(state, a); }, api, settle: async () => {}, requestId: 'graphics-test' };
const run = (name, args) => createToolRunner(ctx).run(name, args);

await check('graphics tools are declared in their own group, and the guide answers', () => {
  for (const t of ['graphics_guide', 'add_graphic', 'edit_graphic']) assert.ok(TOOL_DECLARATIONS.some((d) => d.name === t) && TOOL_GROUPS.graphics.includes(t), t);
  assert.match(graphicsGuide('toolkit').text, /export default function render/);
  assert.match(graphicsGuide('chart').code, /kit\.spring/); assert.ok(graphicsGuide('nope').error);
  for (const [name, code] of Object.entries(GRAPHICS_EXAMPLES)) assert.match(code, /export default function render/, name);
});

let clipId, firstMedia;
await check('add_graphic renders, registers transparent media and places it over an empty timeline', async () => {
  const r = await run('add_graphic', { code: GRAPHICS_EXAMPLES.chart, inputs: { title: 'US states' }, duration_sec: 6, start_sec: 0, name: 'Population chart' });
  assert.ok(r.ok, JSON.stringify(r));
  const p = state.present, clip = p.overlayClips.find((c) => c.id === r.clip_id), m = p.media.find((x) => x.id === r.media_id);
  clipId = clip.id; firstMedia = m.id;
  assert.equal(m.path, '/cache/k1/graphic.mov'); assert.equal(m.graphic.inputs.title, 'US states'); assert.equal(m.graphic.key, 'k1');
  for (const q of ['full', 'high', 'medium', 'low']) assert.equal(previewPathFor(m, q), '/cache/k1/preview.webm', `preview plays the transparent copy at ${q}`);
  assert.equal(clip.start, 0); assert.equal(clip.out - clip.in, 6);
  assert.ok(Math.abs(exportDuration(p) - 6) < 1e-6, 'the empty main track is padded to cover the graphic');
  assert.equal(r.sheet_id, 'sheet-f1a-f1b-f1c'); assert.equal(r.frames.length, 3);
  assert.equal(renders[0].width, 1080); assert.equal(renders[0].fps, 30); assert.equal(renders[0].duration_sec, 6);
});

await check('edit_graphic merges inputs, keeps the clip and drops the unused render', async () => {
  await run('add_keyframes', { clip_id: clipId, property: 'opacity', keyframes: [{ time_sec: 5, value: 1 }, { time_sec: 6, value: 0, easing: 'out' }] });
  const r = await run('edit_graphic', { clip_id: clipId, inputs: { accent: '#4fc3f7' } });
  assert.ok(r.ok, JSON.stringify(r));
  const p = state.present, clip = p.overlayClips.find((c) => c.id === clipId), m = p.media.find((x) => x.id === clip.mediaId);
  assert.deepEqual(m.graphic.inputs, { title: 'US states', accent: '#4fc3f7' }, 'inputs are merged');
  assert.equal(renders.at(-1).code, GRAPHICS_EXAMPLES.chart, 'the code is kept');
  assert.ok(!p.media.some((x) => x.id === firstMedia), 'the old render left the library');
  assert.equal(clip.keyframes.opacity.length, 2, 'keyframes stay');
  const longer = await run('edit_graphic', { clip_id: clipId, duration_sec: 8 });
  assert.ok(longer.ok); assert.equal(state.present.overlayClips.find((c) => c.id === clipId).out, 8);
  assert.ok(exportDuration(state.present) >= 8 - 1e-6);
});

await check('component errors reach the agent; bad arguments are refused before rendering', async () => {
  const before = renders.length;
  assert.match((await run('add_graphic', { code: 'export default function render(){ BROKEN }', duration_sec: 2 })).error, /component line 4/);
  assert.match((await run('add_graphic', { code: GRAPHICS_EXAMPLES.chart, duration_sec: 90 })).error, /duration_sec/);
  assert.match((await run('add_graphic', { code: '', duration_sec: 2 })).error, /code/);
  assert.match((await run('edit_graphic', { clip_id: 'nope' })).error, /not a graphic/);
  assert.equal(renders.length, before + 1, 'only the valid-looking request rendered');
});

await check('editing a retimed graphic keeps the source window, later source frames and other placements', async () => {
  const before = state;
  try {
    const clip = state.present.overlayClips.find(c => c.id === clipId);
    const original = state.present.media.find(m => m.id === clip.mediaId);
    const shared = { id: 'custom-use', mediaId: original.id, trackId: 'custom-video', start: 4, duration: 2 };
    state = { ...state, present: { ...state.present, customClips: [shared],
      overlayClips: [{ ...clip, in: 1, out: 3, speed: 2 }] } };
    const edit = await run('edit_graphic', { clip_id: clip.id, inputs: { title: 'New title' } });
    assert.ok(edit.ok, JSON.stringify(edit));
    const updated = state.present.overlayClips[0];
    assert.deepEqual([updated.in, updated.out, updated.speed], [1, 3, 2]);
    assert.equal(renders.at(-1).duration_sec, original.duration);
    assert.deepEqual(renders.at(-1).sample_window, { from: 1, to: 3, speed: 2 });
    assert.deepEqual(state.present.customClips, [shared]);
    assert.ok(state.present.media.some(m => m.id === original.id));
    const resized = await run('edit_graphic', { clip_id: clip.id, duration_sec: 5 });
    assert.ok(resized.ok, JSON.stringify(resized));
    assert.deepEqual([state.present.overlayClips[0].in, state.present.overlayClips[0].out], [1, 5]);
    const count = renders.length;
    assert.match((await run('edit_graphic', { clip_id: clip.id, duration_sec: .5 })).error, /trim point/);
    assert.equal(renders.length, count);
    const render = api.agentRenderGraphic;
    try {
      api.agentRenderGraphic = async req => {
        const out = await render(req);
        ctx.dispatch({ type: 'update', track: 'overlay', id: clip.id, patch: { in: 2 } });
        return out;
      };
      const late = await run('edit_graphic', { clip_id: clip.id, inputs: { title: 'Late result' } });
      assert.match(late.error, /project changed/);
      assert.equal(state.present.overlayClips[0].in, 2);
    } finally { api.agentRenderGraphic = render; }
  } finally { state = before; }
});

await check('arbitrary input declarations preserve legacy values and validate editable controls', () => {
  const schema = { old: 2, object: { x: .2, y: .7 }, rate: { type: 'number', default: 1, min: .25, max: 4, step: .25, unit: 'turns/s' },
    direction: { type: 'choice', default: 1, options: [{ value: 1, label: 'Forward' }, { value: -1, label: 'Reverse' }] },
    flag: { type: 'choice', default: false, options: [false, true] }, anchor: { type: 'point', default: { x: .5, y: .5 } } };
  const values = graphicInputDefaults(schema);
  assert.deepEqual(values, { old: 2, object: { x: .2, y: .7 }, rate: 1, direction: 1, flag: false, anchor: { x: .5, y: .5 } });
  const rate = graphicInputField('rate', schema.rate, 1), direction = graphicInputField('direction', schema.direction, 1);
  assert.equal(graphicInputError(rate, 2), '');
  for (const value of ['', '2', NaN, Infinity, 0, 5]) assert.ok(graphicInputError(rate, value), String(value));
  assert.equal(graphicInputError(direction, -1), ''); assert.ok(graphicInputError(direction, '-1'), 'choices keep their declared types');
  assert.equal(graphicInputError(graphicInputField('flag', schema.flag, false), false), '', 'false is a valid choice');
  const point = graphicInputField('anchor', schema.anchor, values.anchor);
  assert.equal(graphicInputError(point, { x: .4, y: .8 }), ''); assert.ok(graphicInputError(point, { x: .4 })); assert.ok(graphicInputError(point, { x: 2, y: .8 }));
  const malformed = graphicInputField('n', { type: 'number', default: 2, min: 0, max: -1, step: -5 }, 2);
  assert.equal(malformed.slider, false); assert.equal(malformed.max, undefined); assert.equal(malformed.step, 'any');
  assert.equal(graphicInputField('old', 2, values.old).type, 'number');
});

await check('arbitrary JSON has adaptive field types without rewriting stored data', () => {
  const rows = [{ name: 'Actor', dob: 'Apr 4, 1965', now: '61', phase: 1, enabled: false, note: null, details: { tags: ['a', 2, false] } }];
  const before = JSON.stringify(rows);
  assert.equal(graphicDataType(rows), 'array'); assert.equal(graphicDataType(rows[0]), 'object');
  for (const value of [rows, { radius: 60 }, [null], [[1, 2]], ['name'], true, null, '2', 2]) assert.equal(graphicDataError(value), '');
  assert.match(graphicDataError([{ bad: NaN }]), /finite number/);
  assert.equal(JSON.stringify(rows), before, 'choosing the form view does not rewrite strings, numbers, booleans or nulls');
});

await check('a library picture named by an image input travels as a reference; the inspector gets a picker field', async () => {
  ctx.dispatch({ type: 'addMedia', items: [{ id: 'pic', type: 'image', name: 'photo.jpg', path: '/lib/photo.jpg', width: 4000, height: 3000 }, { id: 'vid', type: 'video', name: 'v.mp4', path: '/lib/v.mp4', duration: 3 }] });
  const guide = await run('graphics_guide', { topic: 'toolkit' });
  assert.deepEqual(guide.pictures_available, [{ media_id: 'pic', name: 'photo.jpg' }], 'the toolkit names the library pictures, never videos');
  assert.match(guide.text, /kit\.image\(inputs\.photo\)/);
  const r = await run('add_graphic', { code: GRAPHICS_EXAMPLES.photo_card, inputs: { photo: 'pic', caption: 'Rabat', decoy: 'vid' }, fonts: [], duration_sec: 3, name: 'Photo card' });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(renders.at(-1).images, [{ id: 'pic', path: '/lib/photo.jpg' }], 'only pictures, by id and file; the video id is not a picture');
  const m = state.present.media.find((x) => x.id === r.media_id);
  assert.equal(m.graphic.inputs.photo, 'pic'); assert.ok(!JSON.stringify(m.graphic).includes('base64'), 'the project keeps the id, never picture data');
  const field = graphicInputField('photo', { type: 'image', default: '', label: 'Picture' }, 'pic');
  assert.equal(field.type, 'image'); assert.equal(field.label, 'Picture');
  assert.equal(graphicInputError(field, 'pic'), ''); assert.equal(graphicInputError(field, ''), ''); assert.ok(graphicInputError(field, 3));
  const none = await run('edit_graphic', { clip_id: r.clip_id, inputs: { photo: '' } });
  assert.ok(none.ok); assert.deepEqual(renders.at(-1).images, [], 'no picture chosen: nothing travels');
});

await check('fonts come from the bundled @font-face rules, with missing ones named', async () => {
  const rule = (family, weight, url, range) => ({ type: 5, style: { getPropertyValue: (k) => ({ 'font-family': `"${family}"`, 'font-weight': weight, 'font-style': 'normal', src: `url(${url}) format("woff2")`, 'unicode-range': range })[k] || '' }, parentStyleSheet: { href: 'http://app/assets/index.css' } });
  const doc = { baseURI: 'http://app/', styleSheets: [{ cssRules: [rule('Montserrat', '800', './montserrat-latin-800.woff2', 'U+0000-00FF'), rule('Inter', '100 900', '/inter-var.woff2')] }] };
  const fetched = [];
  const fetchImpl = async (url) => { fetched.push(url); return { ok: true, arrayBuffer: async () => new Uint8Array([119, 79, 70, 50]).buffer }; };
  const out = await resolveGraphicFonts(['Montserrat 800', 'Inter 600', 'Comic Neue'], { doc, fetchImpl });
  assert.deepEqual(out.fonts.map((f) => [f.family, f.weight, f.data]), [['Montserrat', 800, 'd09GMg=='], ['Inter', 600, 'd09GMg==']]);
  assert.equal(out.fonts[0].unicodeRange, 'U+0000-00FF'); assert.deepEqual(out.missing, ['Comic Neue']);
  assert.ok(fetched.includes('http://app/assets/montserrat-latin-800.woff2'));
});

await check('variable fonts answer to their family; the bundled list is offered', async () => {
  const rule = (family, weight) => ({ type: 5, style: { getPropertyValue: (k) => ({ 'font-family': `'${family}'`, 'font-weight': weight, 'font-style': 'normal', src: 'url(/inter.woff2) format("woff2-variations")' })[k] || '' }, parentStyleSheet: { href: 'http://app/a.css' } });
  const doc = { baseURI: 'http://app/', styleSheets: [{ cssRules: [rule('Inter Variable', '100 900'), rule('Montserrat', '900')] }] };
  const out = await resolveGraphicFonts(['Inter 600'], { doc, fetchImpl: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(4) }) });
  assert.deepEqual([out.missing, out.fonts[0].family], [[], 'Inter'], 'drawn as "Inter", the name the component uses');
  assert.deepEqual(bundledGraphicFamilies(doc), ['Inter 100-900', 'Montserrat 900']);
  const near = await resolveGraphicFonts(['Montserrat 800'], { doc, fetchImpl: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(4) }) });
  assert.deepEqual([near.missing, near.fonts.map((f) => f.weight)], [[], [800]], 'a missing weight uses the nearest bundled face');
});

await check('motion graphic fonts retain inline subsets and refuse partial family loads', async () => {
  const rule = (url,range) => ({type:5,style:{getPropertyValue:key=>({'font-family':'Inline font','font-weight':'400','font-style':'normal',src:`url("${url}") format("woff2")`,'unicode-range':range})[key]||''}});
  const doc = {baseURI:'http://app/',styleSheets:[{cssRules:[rule('data:font/woff2;base64,d09GMg==','U+0000-00FF'),rule('/inline-arabic.woff2','U+0600-06FF')]}]};
  const fetched=[];
  const good=await resolveGraphicFonts(['Inline font 400'],{doc,fetchImpl:async url=>{fetched.push(url);return {ok:true,arrayBuffer:async()=>new Uint8Array([119,79,70,50]).buffer};}});
  assert.deepEqual(good.missing,[]);assert.equal(good.fonts.length,2);assert.ok(!fetched.some(url=>url.startsWith('data:')),'inline font data never uses a CSP-blocked fetch');assert.equal(good.fonts[0].data,'d09GMg==');assert.equal(good.fonts[1].unicodeRange,'U+0600-06FF');
  doc.styleSheets[0].cssRules.push(rule('data:font/woff2,%77%4F%46%32','U+0100-017F'));
  const percent=await resolveGraphicFonts(['Inline font 400'],{doc,fetchImpl:async()=>{throw Error('unexpected fetch');}});assert.deepEqual(percent.missing,[]);assert.equal(percent.fonts[2].data,'d09GMg==');
  doc.styleSheets[0].cssRules.push(rule('/unavailable-subset.woff2','U+0400-04FF'));
  const partial=await resolveGraphicFonts(['Inline font 400'],{doc,fetchImpl:async()=>({ok:false,status:404})});
  assert.deepEqual(partial.missing,['Inline font 400'],'cached good subsets must not conceal a missing subset');
});

await check('design warnings: small text, long still holds, very long graphics', () => {
  // The graphic CraftAI first made for the US states request: 28 px notes, 7.5 s still pages, 50 s.
  const first = designWarnings({ width: 1080, fps: 30, duration_sec: 50, stats: { min_font_px: 28, longest_still_frames: 225, longest_still_from: 75 } });
  assert.equal(first.length, 3, JSON.stringify(first));
  assert.match(first[0], /28 px/); assert.match(first[1], /7\.5 s/); assert.match(first[2], /50 s/);
  assert.deepEqual(designWarnings({ width: 1080, fps: 30, duration_sec: 6, stats: { min_font_px: 40, longest_still_frames: 30 } }), []);
});

await check('in the editor a graphic is a graphic: own library group, always a full-frame overlay, one-step swaps', () => {
  const g = { id: 'g', type: 'video', name: 'Chart', path: '/g.mov', duration: 4, width: 1080, height: 1920, fps: 30, graphic: { code: 'x', inputs: {} } };
  const v = { id: 'v', type: 'video', name: 'Shot', path: '/v.mp4', duration: 10, width: 1080, height: 1920 };
  assert.deepEqual([mediaTreeCounts([g, v]).graphic, mediaTreeCounts([g, v]).video], [1, 1], 'graphics are not counted as videos');
  assert.deepEqual(mediaTreeFilter([g, v], 'graphic').map((m) => m.id), ['g']);
  let st = { past: [], future: [], present: { ...emptyProject(), width: 1080, height: 1920, fps: 30, media: [g, v], videoClips: [{ id: 'm', mediaId: 'v', in: 0, out: 10, speed: 1 }] } };
  const go = (a) => { st = historyReducer(st, a); };
  assert.deepEqual(activeGraphicMedia(st.present), [], 'library-only graphics do not need a render');
  assert.deepEqual(activeGraphicMedia(st.present, 'g'), [g], 'previewing a graphic needs its render');
  go({ type: 'addToTimeline', mediaId: 'g', clipId: 'c', at: 2 });
  assert.equal(st.present.videoClips.length, 1, 'never onto the main track');
  const c = st.present.overlayClips.find((x) => x.id === 'c');
  assert.deepEqual([c.start, c.transform.scale], [2, 1], 'over the whole frame at the playhead');
  const next = { ...g, id: 'g2', duration: 6, graphic: { code: 'x', inputs: { title: 'New' } } };
  const past = st.past.length;
  go(swapGraphicActions(st.present, 'overlay', c, next));
  assert.equal(st.past.length, past + 1, 'one Undo step');
  assert.deepEqual([st.present.overlayClips[0].mediaId, st.present.overlayClips[0].out, st.present.media.some((m) => m.id === 'g')], ['g2', 6, false]);
  go({ type: 'undo' }); assert.equal(st.present.overlayClips[0].mediaId, 'g', 'Undo brings the previous render back');
  assert.ok(graphicOutdated(g, { width: 720, height: 1280, fps: 30 }) && !graphicOutdated(g, { width: 1080, height: 1920, fps: 30 }));
  assert.deepEqual(activeGraphicMedia(st.present), [g], 'a placed graphic needs its render');
  const clip = st.present.overlayClips[0];
  go(restoredGraphicAction(st.present, g, { ...g, path: '/rendered/g.mov' }));
  assert.equal(st.present.media.find(item => item.id === 'g').path, '/rendered/g.mov');
  assert.equal(st.present.overlayClips[0], clip, 'a re-draw preserves the clip and its timing');
  assert.equal(st.past.length, past, 'a re-draw is not its own Undo step');
});

console.log(`${checks.length} graphics tool checks passed`);
