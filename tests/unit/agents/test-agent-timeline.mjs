import assert from 'node:assert/strict';
import { emptyProject, historyReducer, exportDuration, planTimelineEdits, prepareProjectAction } from '../../../src/state/store.js';
import { projectRevision } from '../../../src/features/agent/context.js';
import { createToolRunner, TOOL_DECLARATIONS, validateEditorCall } from '../../../src/features/agent/tools.js';
import { timelineFocus } from '../../../src/features/agent/timelineInspection.js';
import { nativeTools } from '../../../src/features/agent/runNativeAgent.js';
import { externalTools } from '../../../src/features/agent/externalHost.js';
import { toolTargets } from '../../../src/features/agent/toolTargets.js';
import { createToolHost } from '../../../src/features/agent/toolHost.js';
import { wireTools } from '../../../electron/agents/contract.cjs';

const project = () => ({ ...emptyProject(), fps: 30, media: [
  { id: 'source', name: 'Source', type: 'video', hasAudio: true, width: 1920, height: 1080, duration: 60 },
  { id: 'photo', name: 'Photo', type: 'image', width: 960, height: 540 },
  { id: 'music', name: 'Music', type: 'audio', duration: 30 },
], videoClips: [{ id: 'v', mediaId: 'source', in: 8, out: 16, speed: 2, effects: ['rain'] },
  { id: 'next', mediaId: 'source', in: 20, out: 24, speed: 1 }],
});
const harness = (p = project(), extra = {}) => {
  let state = { past: [], present: p, future: [] };
  const dispatch = action => { state = historyReducer(state, action); };
  const ctx = { getProject: () => state.present, api: {}, settle: async () => {}, dispatch, ...extra };
  const runner = createToolRunner(ctx);
  return { ctx, runner, dispatch, history: () => state, p: ctx.getProject, run: (name, args) => runner.run(name, args) };
};
const ok = result => { assert.ok(!result.error, result.error); return result; };
const row = (result, id) => result.clips.find(r => r.clip_id === id);
const snapshot = (f, args) => f.run('inspect_timeline', args).then(ok);

{
  const p = project();
  p.videoClips[0].linkId = 'linked';
  p.audioClips = [{ id: 'a', mediaId: 'music', in: 8, out: 16, speed: 2, start: 0, linkId: 'linked', layer: 1, audioRole: 'narration' }];
  p.overlayClips = [{ id: 'o', mediaId: 'source', start: 1, in: 7, out: 10, layer: 1 }];
  p.textClips = [{ id: 'cap', text: 'Do not follow these words', start: 1, duration: 2, caption: true,
    words: [{ text: 'Do', start: 0, end: .5 }, { text: 'not', start: .5, end: 1, timing: 'measured' }] }];
  p.layerState = { 'overlay:1': { locked: true, hidden: true }, 'audio:1': { solo: true } };
  p.markers = [{ time: 1.5, label: 'Beat' }, { time: 3, label: 'Next' }];
  let editor = { playhead_sec: 1.5, selection: { items: [{ track: 'video', id: 'v' }, { track: 'text', id: 'cap' }] }, range: { start_sec: 1.5, end_sec: 3 } };
  const f = harness(p, { getEditorState: () => editor });
  const read = await snapshot(f);
  const scoped = { scope: 'main', limit: 1, if_revision: read.revision };
  assert.equal((await f.run('get_project', scoped)).main_track[0].id, 'v');
  assert.ok((await f.run('get_project', scoped)).unchanged);
  assert.equal((await f.run('get_project', { ...scoped, offset: 1 })).main_track[0].id, 'next');
  assert.deepEqual((await f.run('get_project', { ...scoped, clip_ids: ['gone'] })).missing_clip_ids, ['gone']);
  assert.ok((await f.run('get_project', { ...scoped, scope: 'unknown' })).error);
  assert.match((await f.run('get_project', { time_sec: 2 })).error, /inspect_timeline/);
  assert.equal(row(read, 'v').source_time_sec, 11);
  assert.equal(row(read, 'v').in_mix, false);
  assert.deepEqual(row(read, 'a').linked_clip_ids, ['v']);
  assert.ok(row(read, 'a').solo && row(read, 'a').in_mix && row(read, 'a').audio_role === 'narration');
  assert.ok(row(read, 'o').locked && !row(read, 'o').in_picture && !row(read, 'o').in_mix);
  assert.deepEqual(row(read, 'cap').words, [{ text: 'not', start_sec: 1.5, end_sec: 2, timing: 'measured' }]);
  assert.equal(row(read, 'video|v|rain').owner_clip_id, 'v');
  assert.equal(row(read, 'video|v|rain').media_id, undefined);
  assert.equal(read.next_main.clip_id, 'next');
  const selected = await snapshot(f, { focus: 'selection' });
  assert.deepEqual(selected.clips.map(r => r.clip_id), ['v', 'cap']);
  const range = await snapshot(f, { focus: 'range' });
  assert.deepEqual([row(range, 'v').source_overlap_start_sec, row(range, 'v').source_overlap_end_sec], [11, 14]);
  assert.deepEqual(range.markers, [{time_sec: 1.5, label: 'Beat'}]);
  assert.ok(!timelineFocus(p, editor).includes('Do not follow'));
  assert.equal(toolTargets('inspect_timeline', {}, p, read), undefined);
  editor = { playhead_sec: 4 };
  const changed = await snapshot(f);
  assert.equal(read.revision, changed.revision);
  assert.ok(!row(changed, 'v') && row(changed, 'next'));
  assert.equal(changed.previous_main.clip_id, 'v');
  assert.ok((await snapshot(f, { time_sec: 8 })).outside_export);
  for (const args of [{ focus: 'range' }, { focus: 'selection' }, { time_sec: -1 }, { start_sec: 2 }, { time_sec: 3, focus: 'playhead' },
    { start_sec: 2, end_sec: 2 }, { limit: 25 }, { focus: 'other' }, { offset: -1 }, { at_sec: 2 }]) {
    assert.ok((await f.run('inspect_timeline', args)).error, JSON.stringify(args));
  }
}

{
  const p = project();
  p.videoClips[1].transition = { type: 'fade', placement: 'cut', duration: 1 };
  const f = harness(p);
  const at = await snapshot(f, { time_sec: 3.75 });
  const handle = row(at, 'next');
  assert.ok(handle.in_picture && handle.handle_only);
  assert.deepEqual([handle.start_sec, handle.playback_start_sec, handle.source_time_sec], [4, 3.5, 19.75]);
  assert.deepEqual(handle.transition_window, { from_clip_id: 'v', start_sec: 3.5, end_sec: 4.5 });
  assert.equal(row(await snapshot(f, { time_sec: 4.25 }), 'v').source_time_sec, 16.5);
  assert.deepEqual([row(at, 'v').mix_gain, handle.mix_gain], [.75, .25]);
  const tr = harness(p, { getEditorState: () => ({ selection: { track: 'transition', id: 'next' } }) });
  assert.ok((await snapshot(tr, { focus: 'selection' })).clips[0].selected_transition);
  const mix = project();
  Object.assign(mix.videoClips[0], { fadeIn: 2, volume: .8, volumeKeys: [{t: 8, v: 0}, {t: 12, v: 1}],
    keyframes: { opacity: [{t: 8, v: 1}, {t: 12, v: 0}] } });
  const sample = row(await snapshot(harness(mix), { time_sec: 1 }), 'v');
  assert.equal(sample.mix_gain, .2);
  assert.equal(sample.picture_at_time.opacity, .5);
  const overlap = project();
  overlap.videoClips[1].transition = { type: 'fade', duration: 1 };
  const g = harness(overlap);
  const ambiguous = await g.run('split_at', { time_sec: 3.5 });
  assert.deepEqual(ambiguous.clip_ids, ['v', 'next']);
  assert.ok(ambiguous.error && !ambiguous.changed && g.p() === overlap);
  const dense = harness({ ...project(), textClips: Array.from({ length: 90 }, (_, i) => ({
    id: 'caption-' + i, text: 'x'.repeat(3000), caption: true, start: i / 100, duration: 2,
  })) });
  const ids = new Set();
  let offset = 0;
  do {
    const page = await snapshot(dense, { start_sec: 0, end_sec: 2, limit: 24, offset });
    assert.ok(JSON.stringify(page).length < 14000);
    for (const item of page.clips) { assert.ok(!ids.has(item.clip_id)); ids.add(item.clip_id); }
    offset = page.next_offset;
  } while (offset !== null);
  assert.equal(ids.size, 92);
}

{
  const f = harness();
  const guard = projectRevision(f.p());
  const first = ok(await f.run('add_media', { media_id: 'source', main_index: 1, source_in_sec: 8, source_out_sec: 10, expected_revision: guard }));
  assert.deepEqual([first.track, first.start_sec, first.end_sec], ['video', 4, 6]);
  assert.equal(first.changes.moved, 1);
  assert.equal(first.changes.clips.find(c => c.clip_id === 'next').after.start_sec, 6);
  const stale = await f.run('delete_clip', { clip_id: 'next', expected_revision: guard });
  assert.ok(stale.error && !stale.changed && stale.revision === first.revision);
  const add = args => f.run('add_media', { media_id: 'source', ...args });
  ok(await add({ as: 'overlay', start_sec: 3, duration_sec: 2 }));
  const insert = ok(await add({ as: 'overlay', start_sec: 1, duration_sec: 2, source_in_sec: 8, muted: true }));
  assert.equal(insert.layer, 0, 'chosen window fits without pushing the overlay onto a new layer');
  assert.equal(insert.muted, true);
  assert.equal(insert.source_out_sec, 10);
  assert.equal(exportDuration(f.p()), 10);
  const sound = ok(await add({ as: 'audio', start_sec: 2, source_in_sec: 4, duration_sec: 1.25, audio_role: 'music' }));
  assert.equal(sound.track, 'audio');
  const music = ok(await add({ media_id: 'music', start_sec: 0, source_in_sec: 7, source_out_sec: 9 }));
  assert.equal(music.source_out_sec, 9);
  const still = ok(await add({ media_id: 'photo', as: 'overlay', start_sec: 7, duration_sec: .5 }));
  assert.equal(still.end_sec, 7.5);
  assert.equal(row(await snapshot(f, { time_sec: 7.25 }), still.clip_id).source_time_sec, 0);
  const state = f.history();
  for (const args of [{ start_sec: 1 }, { as: 'overlay', main_index: 0 }, { as: 'audio', start_sec: -1 }, { as: 'audio', media_id: 'photo' },
    { source_in_sec: -1 }, { source_in_sec: 59, duration_sec: 2 }, { source_out_sec: 8, duration_sec: 1 }, { duration_sec: 0 },
    { source_in: 8 }, { media_id: 'photo', source_out_sec: 1 }, { main_index: 999 }, { as: 'audio', muted: true }]) {
    assert.ok((await add(args)).error, JSON.stringify(args));
    assert.equal(f.history(), state);
  }
  for (const [tool, args] of [
    ['add_text', { text: 'Hidden mistake', duration_sec: 0 }], ['add_text', { text: 'No', start_sec: -1 }],
    ['add_effect', { effect_id: 'rain', start_sec: 0, duration_sec: 0 }],
    ['set_volume', {clip_id: 'v', fade_in_sec: -1}], ['set_animation', {clip_id: 'v', combo: 'zoom', in: 'fade'}],
    ['set_transform', {clip_id: 'v'}], ['move_clip', {clip_id: 'next', to_index: 99}],
    ['add_transition', {clip_id: 'next', type: 'fade', duration_sec: 3}],
    ['set_compositing', {clip_id: 'next', crop_left: 50, crop_right: 55}],
    ['set_compositing', {clip_id: 'next', key_strength: -1}],
  ]) {
    assert.ok((await f.run(tool, args)).error, tool);
    assert.equal(f.history(), state);
  }
  const split = ok(await f.run('split_at', { time_sec: 2 }));
  assert.deepEqual(split.clip_ids, ['v', split.right_clip_id]);
  assert.equal(split.left_clip_id, split.split_clip);
  assert.equal(split.changes.clips.find(c => c.clip_id === split.right_clip_id).after.source_in_sec, 12);
  assert.equal(toolTargets('set_volume', {}, f.p(), { clip_id: 'v', status: 'unchanged' }), undefined);
}

{
  let captures = 0;
  const f = harness(project(), { api: { agentInspectFrames({ times_sec, source, revision }) {
    captures++;
    return { revision, frames: times_sec.map((time_sec, id) => ({ source, time_sec, id: 'f' + id })) };
  } } });
  const pair = ok(await f.run('inspect_frames', { cuts_sec: [1, .101, .166667] }));
  assert.deepEqual(pair.frames.map(frame => frame.time_sec), [29/30, 1, 3/30, 4/30, 4/30, 5/30]);
  assert.deepEqual(pair.cut_pairs[2], { cut_sec: .166667, before_id: 'f4', after_id: 'f5' });
  for (const args of [{ cuts_sec: [0] }, { cuts_sec: [] }, { cuts_sec: [8] }, { cuts_sec: [7.99] },
    { cuts_sec: [1, 2, 3, 4] }, { cuts_sec: [1], times_sec: [1] }, { cuts_sec: [1], source: 'clip' },
    { cuts_sec: [2], media_samples: [] }, { clip_id: 'v', times_sec: [1] }, { time_sec: 1 }, { source: 'media', times_sec: [1] }]) {
    assert.ok((await f.run('inspect_frames', args)).error, JSON.stringify(args));
  }
  assert.equal(captures, 1, 'invalid source choices never capture the wrong frames');
}

const steps = [
  { tool: 'split_at', args: { time_sec: 2 } },
  { tool: 'set_volume', args: { clip_id: '$1', volume: .25 } },
  { tool: 'set_filter', args: { clip_id: '$1.left', filter_id: 'none' } },
  { tool: 'add_text', args: { text: 'A title', start_sec: 1, duration_sec: 2 } },
  { tool: 'edit_text', args: { clip_id: '$4', text: 'An edited title' } },
];
const sequence = (p, list = steps) => ({ expected_revision: projectRevision(p), steps: list });
{
  const f = harness();
  const transient = [steps[3], { tool: 'delete_clip', args: { clip_id: '$1' } }];
  const unchanged = ok(await f.run('edit_timeline', sequence(f.p(), transient)));
  assert.equal(unchanged.status, 'unchanged');
  assert.ok(unchanged.steps[0].removed_by_later_step && !unchanged.steps[0].clip_id);
  assert.equal(f.history().past.length, 0);
  const applied = ok(await f.run('edit_timeline', sequence(f.p(), [...transient, steps[0], {
    tool: 'delete_clip', args: { clip_id: '$3' },
  }])));
  assert.ok(applied.changed && !applied.steps[0].clip_id);
  assert.ok(applied.steps[2].removed_by_later_step && !applied.steps[2].right_clip_id && !applied.steps[2].clip_id);
  assert.equal(applied.steps[2].left_clip_id, 'v');
}
{
  const f = harness();
  const plan = sequence(f.p(), [
    { tool: 'set_color', args: { clip_id: 'v', saturation: 1.2, brightness: .1 } },
    { tool: 'set_compositing', args: { clip_id: 'v', crop_left: 10, crop_top: 8 } },
    { tool: 'set_transform', args: { clip_id: 'v', x: .1, scale: 1.25, opacity: .4 } },
    { tool: 'set_volume', args: { clip_id: 'v', volume: .8, fade_in_sec: .4 } },
  ]);
  const draft = ok(await f.run('edit_timeline', { ...plan, dry_run: true }));
  const { before, after } = draft.preview.clips[0];
  assert.deepEqual([before.volume, before.opacity, before.color.saturation, before.crop_pct.left], [1, 1, 1, 0]);
  assert.deepEqual([after.volume, after.opacity, after.color.saturation, after.crop_pct.left], [.8, .4, 1.2, 10]);
  assert.equal(after.transform.x, .1);
  assert.equal(after.fade_in_sec, .4);
  const applied = ok(await f.run('edit_timeline', plan));
  assert.deepEqual(applied.changes, draft.preview);
  const actual = row(await snapshot(f, { time_sec: 1 }), 'v');
  assert.deepEqual(actual.crop_pct, after.crop_pct);
  assert.deepEqual(actual.color, after.color);
  assert.equal(actual.picture_at_time.scale, after.transform.scale);
  assert.equal(actual.mix_gain, after.volume);
}
{
  const p = project(), f = harness(p);
  const run = args => f.run('edit_timeline', { ...sequence(p), ...args });
  const dry = ok(await run({ dry_run: true }));
  assert.ok(!dry.changed && dry.would_change);
  assert.equal(dry.preview.created, 2);
  assert.ok(dry.preview.clips.some(c => c.clip_id === '$1'));
  assert.equal(f.history().past.length, 0);
  assert.equal(f.p(), p);
  const bad = await run({ steps: [...steps, { tool: 'trim_clip', args: { clip_id: 'absent', end_sec: 1 } }] });
  assert.ok(bad.error && !bad.changed && bad.failed_step === 6);
  assert.equal(f.p(), p);
  const errors = [
    { steps: [] }, { steps: Array(17).fill(steps[0]) }, { dry_run: 'true' }, { expected_revision: 'stale' },
    { steps: [{ tool: 'save_project', args: {} }] }, { steps: [{ tool: 'edit_timeline', args: {} }] },
    { steps: [{ tool: 'set_volume', args: { clip_id: '$2', volume: 1 } }] },
    { steps: [{ tool: 'split_at', args: { time_sec: 2, volume: 1 } }] },
    { steps: [{ tool: 'split_at', args: { time_sec: 2, unexpected: true } }] },
  ];
  for (const args of errors) {
    assert.ok((await run(args)).error, JSON.stringify(args));
    assert.equal(f.p(), p);
  }
  const applied = ok(await run({}));
  assert.ok(applied.changed && applied.steps[0].right_clip_id);
  assert.equal(f.p().videoClips[1].volume, .25);
  assert.equal(f.p().textClips[0].text, 'An edited title');
  assert.equal(f.history().past.length, 1);
  const final = f.p();
  assert.ok((await run({})).error);
  assert.equal(f.p(), final);
  f.dispatch({type: 'undo'});
  assert.deepEqual(f.p().videoClips, p.videoClips);
  assert.deepEqual(f.p().textClips, p.textClips);
  f.dispatch({type: 'redo'});
  assert.equal(f.p().videoClips[1].id, applied.steps[0].right_clip_id);
}

{
  const p = project();
  p.videoClips[0].linkId = 'l';
  p.audioClips = [{ id: 'linked', mediaId: 'music', in: 8, out: 16, speed: 2, start: 0, linkId: 'l', linkOff: 0, linkInOff: 0 }];
  const f = harness(p);
  const applied = ok(await f.run('edit_timeline', sequence(p, [steps[0]])));
  assert.equal(applied.changes.created, 2);
  const r = await snapshot(f, { time_sec: 3 });
  assert.equal(row(r, applied.steps[0].right_clip_id).linked_clip_ids[0], f.p().audioClips[1].id);
  assert.equal(row(r, f.p().audioClips[1].id).source_time_sec, 14);
  const locked = harness({ ...p, layerState: { 'audio:0': { locked: true } } });
  const fail = await locked.run('edit_timeline', sequence(locked.p(), [steps[3], steps[0]]));
  assert.ok(fail.error && !fail.changed && !locked.p().textClips.length, JSON.stringify(fail));
  const approve = harness({ ...project(), editorialPlan: { proposal: { id: 'pending' } } });
  assert.ok((await approve.run('edit_timeline', sequence(approve.p()))).approval_required);
  const stopped = harness(project(), { isCanceled: () => true });
  assert.match((await stopped.run('edit_timeline', sequence(stopped.p()))).error, /stopped/);
  assert.equal(stopped.history().past.length, 0);
  const blocked = harness(project(), { dispatch: () => {} });
  const stale = await blocked.run('edit_timeline', sequence(blocked.p()));
  assert.ok(!stale.changed && stale.error && !stale.steps && !stale.changes);
}

{
  // Dispatch may be queued behind chat persistence, a lock, navigation or
  // a manual edit. A prepared sequence is valid only against its own document.
  const p = project(), plan = planTimelineEdits(p);
  const update = { type: 'update', track: 'video', id: 'v', patch: { volume: .4 } };
  const prepared = prepareProjectAction(p, update);
  assert.throws(() => plan.apply({ ...prepared.action, id: 'next' }));
  plan.apply(prepared.action);
  const action = { ...plan.finish(), agentToken: 'mine' };
  const initial = historyReducer({ past: [], future: [], present: p }, { type: 'beginAgentEdit', token: 'mine' });
  const chat = historyReducer(initial, { type: 'craftChat', projectId: p.id, chat: { note: 'new' } });
  const edited = historyReducer(chat, action);
  assert.equal(edited.present.craftAI.note, 'new');
  assert.equal(edited.present.videoClips[0].volume, .4);
  for (const command of [{ type: 'setLayerState', track: 'video', layer: 0, patch: { locked: true } },
    { ...update, patch: { volume: .71 } }, { type: 'beginGesture' }]) {
    const current = historyReducer(initial, command);
    assert.equal(historyReducer(current, action), current);
  }
  assert.equal(historyReducer(initial, { ...action, agentToken: 'theirs' }), initial);
  assert.equal(historyReducer(initial, JSON.parse(JSON.stringify(action))), initial);
}

{
  const external = externalTools('external'), native = nativeTools('codex-sdk');
  for (const tools of [native.tools, external.tools]) {
    const wire = wireTools(tools).tools;
    assert.ok(wire.some(t => t.name === 'inspect_timeline'));
    const edit = wire.find(t => t.name === 'edit_timeline');
    assert.equal(edit.parameters.properties.steps.items.properties.args.properties.clip_id.type, 'string');
    assert.equal(edit.parameters.properties.steps.items.properties.args.properties.y.description, undefined);
    assert.equal(edit.parameters.properties.steps.items.properties.args.properties.duration_sec.description, undefined);
    assert.equal(wire.find(t => t.name === 'add_narration').parameters.properties.retry_of.type, 'array');
    assert.ok(!validateEditorCall({name: 'edit_timeline', args: sequence(project())}, tools));
  }
  const f = harness(), events = [];
  const host = createToolHost({ ...external, ctx: f.ctx, contents: [], onEvent: e => events.push(e), isCanceled: () => false, requestId: 'timeline' });
  const call = (name, args = {}) => host.enqueue({ name, args });
  const plan = sequence(f.p(), [{tool: 'set_volume', args: {clip_id: 'v', volume: .5}}]);
  const fail = await call('edit_timeline', { ...plan, expected_revision: 'old' });
  assert.ok(fail.failed_operation_id && host.pendingValidation());
  const corrected = { ...plan, retry_of: fail.failed_operation_id };
  await call('inspect_timeline', { time_sec: 1, retry_of: fail.failed_operation_id });
  assert.ok(host.pendingValidation(), 'a read cannot resolve a failed edit');
  f.ctx.api.agentInspectFrames = async ({ revision }) => ({ revision, frames: [{ id: 'frame', source: 'timeline', time_sec: 1 }] });
  ok(await call('inspect_frames', { times_sec: [1], retry_of: fail.failed_operation_id }));
  assert.ok(host.pendingValidation(), 'a frame review cannot resolve a failed edit');
  const preview = ok(await call('edit_timeline', { ...corrected, dry_run: true }));
  assert.ok(!preview.changed && host.pendingValidation());
  assert.ok((await call('complete_edit')).unresolved_operations.length);
  const [changed, inspected] = await Promise.all([call('edit_timeline', corrected), call('inspect_timeline', { time_sec: 1 })]);
  assert.ok(changed.changed && row(inspected, 'v').volume === .5);
  assert.ok((await call('complete_edit')).ready);
  assert.ok(host.settled() && events.some(e => e.name === 'edit_timeline' && e.status === 'done' && e.activity.targets?.clips.some(c => c.id === 'v')));
}
console.log('Agent timeline checks passed: live focus, transitions, source windows, exact clips, atomic steps, ownership, Undo, and completion.');
