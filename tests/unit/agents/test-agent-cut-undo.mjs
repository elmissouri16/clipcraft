// Assistant ripple cuts, undo and retake ids.
// - A cut that only ripples content which already ran past the video (a music bed, a title) applies,
//   adds no black coverage tail, and is not blocked; content the assistant adds still gets coverage.
// - The undo tool reverts the whole last tool call, however many reducer steps it dispatched.
// - remove_retakes ids name the candidate itself: an id from a dry run still names the same sentence
//   after another cut, and an id whose candidate is gone is refused.
// Usage: node tests/unit/agents/test-agent-cut-undo.mjs
import assert from 'node:assert/strict';
globalThis.window = { api: {} };
const { emptyProject, historyReducer, exportDuration } = await import('../../../src/state/store.js');
const { createToolRunner } = await import('../../../src/features/agent/tools.js');
const { makeAgentCtx } = await import('../../../src/features/agent/agentCtx.js');

const talk = { id: 'm', name: 'talk', type: 'video', duration: 30, width: 100, height: 100, hasAudio: true };
const runnerFor = (p, extra = {}) => {
  const box = { s: { past: [], future: [], present: structuredClone(p) } };
  const ctx = { getProject: () => box.s.present, dispatch: (a) => { box.s = historyReducer(box.s, a); }, settle: async () => {}, api: {}, ...extra };
  return { box, runner: createToolRunner(ctx) };
};
const tail = (p) => p.videoClips.filter((c) => c.agentCoverage);

{
  // The background after Main belongs to the title. Editing the shots before
  // it must neither cut off that title nor leave extra black frames after it.
  const p = { ...emptyProject(), media: [talk], videoClips: ['a', 'b'].map(id => ({ id, mediaId: 'm', in: 0, out: 2 })) };
  const s = historyReducer({ present: p, past: [], future: [] }, {
    type: 'addText', clipId: 'title', at: 0, patch: { duration: 6 }, coverExport: true,
  });
  const trim = delta => ({ type: 'trimClip', track: 'video', id: 'a', edge: 'right', delta });
  const toggle = on => ({ type: 'setMagnet', track: 'video', on });
  const drop = { type: 'delete', track: 'video', id: 'a' };
  const copy = { type: 'duplicate', track: 'video', id: 'a', newId: 'copy' };
  for (const [actions, gap] of [
    [[trim(1)], 3], [[trim(-0.5)], 1.5], [[copy], 0], [[drop], 4],
    [[{ type: 'beginGesture' }, trim(1), trim(0.5), { type: 'endGesture' }], 2.5],
    [[toggle(false), trim(1)], 2], [[toggle(false), drop, toggle(true)], 4],
    [[{ type: 'trimAtPlayhead', track: 'video', id: 'a', newId: 'right', side: 'left', t: 0.5 }], 2.5],
  ]) {
    const edited = actions.reduce((st, action) => historyReducer(st, action), s);
    assert.equal(exportDuration(edited.present), 6, JSON.stringify(actions));
    assert.equal(tail(edited.present)[0]?.out ?? 0, gap);
    if (actions.length === 1) assert.deepEqual(historyReducer(edited, { type: 'undo' }).present, s.present);
  }
  const explicit = historyReducer(s, { type: 'delete', track: 'video', id: tail(s.present)[0].id });
  assert.equal(exportDuration(explicit.present), 4, 'closing the automatic gap explicitly still works');
  const fixed = { ...s.present, videoClips: s.present.videoClips.map(c => ({ ...c, agentCoverage: false })) };
  assert.equal(exportDuration(historyReducer({ ...s, present: fixed }, trim(1)).present), 5, 'an authored gap keeps its length');
}

{
  // A music bed running far past the video, and a cut on the video.
  const p = { ...emptyProject(), media: [talk, { id: 'song', name: 'song', type: 'audio', duration: 180 }],
    videoClips: [{ id: 'v', mediaId: 'm', in: 0, out: 10, speed: 1 }], audioClips: [{ id: 'music', mediaId: 'song', in: 0, out: 60, start: 0, speed: 1, volume: 0.3 }] };
  for (const [tool, args, length] of [['cut_range', { start_sec: 2, end_sec: 4 }, 8], ['keep_ranges', { ranges: [{ start_sec: 0, end_sec: 6 }] }, 6]]) {
    const { box, runner } = runnerFor(p);
    const r = await runner.run(tool, args);
    assert.equal(r.status, 'applied', `${tool}: ${r.error || ''}`);
    assert.equal(exportDuration(box.s.present), length, `${tool} removes exactly the requested time`);
    assert.deepEqual(tail(box.s.present), [], `${tool} adds no black tail for the music bed`);
  }
  // Twice in a row: the second cut splits a piece of the music again.
  const { box, runner } = runnerFor(p);
  assert.equal((await runner.run('cut_range', { start_sec: 2, end_sec: 4 })).status, 'applied');
  assert.equal((await runner.run('cut_range', { start_sec: 4, end_sec: 5 })).status, 'applied');
  assert.equal(exportDuration(box.s.present), 7);
  assert.deepEqual(tail(box.s.present), []);
}
{
  // An overlay and a title that already ran past the end: rippled along, never covered.
  for (const extra of [{ overlayClips: [{ id: 'o', mediaId: 'm', in: 0, out: 4, speed: 1, start: 8 }] }, { textClips: [{ id: 't', text: 'Title', start: 9, duration: 2 }] }]) {
    const p = { ...emptyProject(), media: [talk], videoClips: [{ id: 'v', mediaId: 'm', in: 0, out: 10, speed: 1 }], ...extra };
    const { box, runner } = runnerFor(p);
    const r = await runner.run('cut_range', { start_sec: 2, end_sec: 4 });
    assert.equal(r.status, 'applied', r.error);
    assert.equal(exportDuration(box.s.present), 8);
    assert.deepEqual(tail(box.s.present), []);
  }
}
{
  // Coverage still follows content the assistant adds past the end, and content inside the export.
  const p = { ...emptyProject(), media: [talk], videoClips: [{ id: 'v', mediaId: 'm', in: 0, out: 10, speed: 1 }] };
  let s = { past: [], future: [], present: p };
  s = historyReducer(s, { type: 'addText', clipId: 'late', at: 9, patch: { duration: 3 }, coverExport: true });
  assert.equal(exportDuration(s.present), 12, 'an added title past the end is covered');
  assert.equal(tail(s.present).length, 1);
  const shorter = { type: 'update', track: 'text', id: 'late', patch: { duration: 2 } };
  const trimmed = historyReducer(s, shorter);
  assert.equal(exportDuration(trimmed.present), 11, 'a manual trim shortens only the unused coverage');
  assert.equal(tail(trimmed.present)[0].id, tail(s.present)[0].id);
  const removed = historyReducer(trimmed, { type: 'delete', track: 'text', id: 'late' });
  assert.deepEqual(removed.present.videoClips, p.videoClips, 'the last title can leave no coverage at all');
  assert.equal(exportDuration(historyReducer(removed, { type: 'undo' }).present), 11);
  const intentional = { ...s.present, videoClips: s.present.videoClips.map(c => ({ ...c, agentCoverage: false })) };
  assert.equal(historyReducer({ ...s, present: intentional }, shorter).present.videoClips, intentional.videoClips);
  const locked = { ...s.present, layerState: { 'video:0': { locked: true } } };
  const lockedEdit = historyReducer({ ...s, present: locked }, shorter);
  assert.equal(lockedEdit.present.textClips[0].duration, 2);
  assert.equal(lockedEdit.present.videoClips, locked.videoClips, 'a locked main track is left alone');
  const wording = { ...shorter, coverExport: true, patch: { text: 'Corrected' } };
  const corrected = historyReducer({ ...s, present: locked }, wording);
  assert.equal(corrected.present.textClips[0].text, 'Corrected', 'an unchanged coverage gap never blocks an agent edit');
  assert.equal(corrected.present.videoClips, locked.videoClips);
  assert.equal(historyReducer(corrected, { ...wording, patch: { duration: 4 } }), corrected, 'growing locked coverage is refused');
}
{
  let s = { past: [], present: emptyProject(), future: [] };
  for (const id of ['a', 'b']) s = historyReducer(s, { type: 'addText', clipId: id, at: 0, patch: { duration: 60 }, coverExport: true });
  const shorten = { type: 'updateMany', updates: ['a', 'b'].map(id => ({ track: 'text', id, patch: { duration: 5 } })) };
  const edited = historyReducer(s, shorten);
  assert.equal(exportDuration(edited.present), 5, 'shortening all titles leaves no blank minute in a text-only project');
  const undone = historyReducer(edited, { type: 'undo' });
  assert.equal(exportDuration(undone.present), 60);
  assert.equal(exportDuration(historyReducer(undone, { type: 'redo' }).present), 5);
  const music = { id: 'music', start: 1, in: 4, out: 20, speed: 2 };
  const withMusic = { ...s, present: { ...s.present, audioClips: [music] } };
  assert.equal(exportDuration(historyReducer(withMusic, shorten).present), 9, 'a longer audio clip keeps its full timeline span');
  const restoreLength = { type: 'update', track: 'text', id: 'a', patch: { duration: 8 } };
  assert.equal(exportDuration(historyReducer(edited, restoreLength).present), 8, 'lengthening a shortened title keeps its final frames in the export');
  const addMusic = historyReducer(edited, { type: 'insertAudioClip', clip: music });
  assert.equal(exportDuration(addMusic.present), 5, 'a new music bed does not extend an existing title export');
  assert.equal(exportDuration(historyReducer(addMusic, restoreLength).present), 8, 'extending the title leaves the music overhang out of export');
  const gesture = historyReducer(s, { type: 'beginGesture' });
  const moved = historyReducer(historyReducer(gesture, shorten), restoreLength);
  assert.equal(exportDuration(historyReducer(moved, { type: 'endGesture' }).present), 8, 'reversing a drag uses its final position');
}

{
  // Insertion and framing must commit together. Undo leaves the preceding cut intact.
  const p = { ...emptyProject(), media: [talk, { id: 'b', name: 'broll', type: 'video', duration: 8, width: 100, height: 100 }], videoClips: [{ id: 'v', mediaId: 'm', in: 0, out: 10, speed: 1 }] };
  let s = { past: [], future: [], present: p };
  const dispatch = (a) => { s = historyReducer(s, a); };
  const app = { getAgentEdit: () => s.agentEdit, getAgentInterruption: () => s.agentInterruption };
  const ctx = makeAgentCtx({ app, provider: 'x', getProject: () => s.present, dispatch, settle: async () => {}, requestId: 'req1', isCurrent: () => true, isStopped: () => false });
  dispatch({ type: 'beginAgentEdit', token: 'req1' });
  const runner = createToolRunner({ ...ctx, requestId: 'req1' });
  assert.equal((await runner.run('cut_range', { start_sec: 8, end_sec: 9 })).status, 'applied');
  const afterCut = s.present;
  const add = await runner.run('add_media', { media_id: 'b' });
  assert.equal(add.status, 'applied', add.error);
  assert.equal(s.agentEdit.steps.length, 2, 'the cut and the framed placement each dispatch once');
  assert.ok(s.present.videoClips.find(c => c.id === add.clip_id)?.crop, 'framing landed with insertion');
  const u = await runner.run('undo', {});
  assert.ok(!u.error, u.error);
  assert.ok(!s.present.videoClips.some((c) => c.id === add.clip_id), 'the added clip is gone');
  assert.deepEqual(s.present.videoClips, afterCut.videoClips, 'the project is exactly as before add_media');
  assert.equal(exportDuration(s.present), 9, 'the earlier cut stays');
  assert.ok(!(await runner.run('undo', {})).error);
  assert.equal(exportDuration(s.present), 10, 'a second undo reverts the cut call');
  assert.match((await runner.run('undo', {})).error, /Nothing of yours/);
}

{
  // Retake ids from a dry run keep naming the same candidate after an earlier cut.
  const W = (text, s, e) => ({ text, start: s, end: e, timing: 'measured' });
  const seg = (ws) => ({ start: ws[0].start, end: ws.at(-1).end, text: ws.map((w) => w.text).join(' '), word_timing: 'measured', words: ws });
  const segments = [
    seg([W('So', 0, .3), W('today', .3, .6), W('we', .6, .9), W('talk.', .9, 1.4)]),
    seg([W('So', 2.5, 2.8), W('today', 2.8, 3.1), W('we', 3.1, 3.4), W('talk', 3.4, 3.7), W('about', 3.7, 4), W('editing.', 4, 4.5)]),
    seg([W('Sorry', 9, 9.4), W('again.', 9.4, 10)]),
    seg([W('Here', 11, 11.3), W('is', 11.3, 11.5), W('the', 11.5, 11.7), W('plan.', 11.7, 12.2)]),
    seg([W('We', 15, 15.3), W('love', 15.3, 15.6), W('simple', 15.6, 16), W('cuts.', 16, 16.5)]),
    seg([W('We', 17, 17.3), W('love', 17.3, 17.6), W('simple', 17.6, 18), W('tools', 18, 18.4), W('too.', 18.4, 19)]),
  ];
  const p = { ...emptyProject(), fps: 30, media: [talk], videoClips: [{ id: 'v', mediaId: 'm', in: 0, out: 30, speed: 1 }] };
  const { box, runner } = runnerFor(p, { api: { runCaptions: async () => ({ ok: true, segments, language: 'en' }) } });
  const dry = await runner.run('remove_retakes', { dry_run: true, kinds: ['restart', 'restart_cue'] });
  const [first, cue, legit] = dry.candidates;
  assert.deepEqual([first.removed, cue.removed, legit.removed], ['So today we talk.', 'Sorry again.', 'We love simple cuts.']);
  assert.ok(dry.candidates.every((c) => !/^r\d+$/.test(c.id)), 'ids are not list positions');
  assert.equal((await runner.run('remove_retakes', { retake_ids: [first.id] })).status, 'applied');
  const second = await runner.run('remove_retakes', { retake_ids: [cue.id] });
  assert.equal(second.status, 'applied', second.error);
  assert.deepEqual(second.removed.map((r) => r.removed), ['Sorry again.'], 'the remembered id still names "Sorry again."');
  const again = await runner.run('remove_retakes', { dry_run: true, kinds: ['restart', 'restart_cue'] });
  assert.ok(again.candidates.some((c) => c.id === legit.id && c.removed === 'We love simple cuts.'), 'the kept candidate keeps its id');
  assert.match((await runner.run('remove_retakes', { retake_ids: [first.id] })).error, /unknown/, 'an id whose candidate is gone is refused');
  assert.equal(exportDuration(box.s.present) < 30, true);
}
{
  // generate_images runs through runImages, not run(): it must mark where its steps begin too, or the
  // undo that follows also reverts the call before it.
  let state = { past: [], future: [], present: { ...emptyProject(), name: 'Original' } };
  const raw = (a) => { state = historyReducer(state, a); };
  const token = 'req-images';
  window.api = { agentGenerateImages: async (req) => ({ results: req.scenes.map((s, i) => ({ type: 'image', path: `/gen${i}.png`, name: `g${i}`, width: 1080, height: 1920 })) }) };
  raw({ type: 'beginAgentEdit', token });
  let ctx;
  const app = { getAgentEdit: () => state.agentEdit, addProbed: (res) => { const m = { ...res, id: res.path }; ctx.dispatch({ type: 'addMedia', items: [m] }); return m; } };
  ctx = { ...makeAgentCtx({ app, provider: 'codex-sdk', getProject: () => state.present, dispatch: raw, settle: async () => {}, requestId: token, isCurrent: () => true, isStopped: () => false }), requestId: token, isCanceled: () => false };
  const runner = createToolRunner(ctx);
  assert.equal((await runner.run('set_project', { name: 'Renamed first' })).status, 'applied');
  const images = await runner.runImages([{ prompt: 'one', start_sec: 0, duration_sec: 2 }, { prompt: 'two', start_sec: 2, duration_sec: 2 }]);
  assert.ok(images.every((r) => r.status === 'applied') && state.present.overlayClips.length === 2, 'the image batch inserts its scenes');
  assert.equal((await runner.run('undo', {})).status, 'applied');
  assert.equal(state.present.overlayClips.length, 0, 'undo removes the image batch');
  assert.equal(state.present.name, 'Renamed first', 'and keeps the call before it');
  window.api = {};
}
console.log('agent cut coverage, call undo and retake ids OK');
