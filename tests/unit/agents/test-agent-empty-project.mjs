// An empty (or silent) project must not trap the agent: asking for something new ("create a chart of
// US state populations") on an empty timeline once ended in "The native agent ended without
// completing editor validation", because log_footage/transcribe failed with "No audible clips" and
// the completion gate waited for a retry that could never succeed. Then, after that error, the plan
// the agent had proposed was dropped from the conversation, so "Approved" reached an agent that had
// never seen it.
// Usage: node tests/unit/agents/test-agent-empty-project.mjs
import assert from 'node:assert/strict';
import { emptyProject, exportDuration, historyReducer, newGap, videoLayout } from '../../../src/state/store.js';
import { runAgent } from '../../../src/features/agent/runAgent.js';
import { runNativeAgent } from '../../../src/features/agent/runNativeAgent.js';
import { createToolRunner } from '../../../src/features/agent/tools.js';
import { proposedPlanNote } from '../../../src/features/agent/context.js';

const checks = [];
const check = async (name, fn) => { await fn(); checks.push(name); };
const SILENT = 'No audible clips in the selected all source. Check mute, solo, hidden layers and clip selection.';
const PLAN = { goal: 'Animated chart of US state populations', hook: 'California alone outnumbers 21 states', story: [{ beat: 'Bars grow state by state' }] };
const fixture = () => {
  let state = { past: [], present: emptyProject(), future: [] };
  return { getProject: () => state.present, dispatch: (a) => { state = historyReducer(state, a); }, settle: async () => {},
    api: { runCaptions: async () => ({ ok: false, error: SILENT }), mcpTools: async () => ({ ok: true, tools: [] }) } };
};

await check('nothing audible is an answer, not a failed operation', async () => {
  const runner = createToolRunner({ ...fixture(), requestId: 'empty' });
  const t = await runner.run('transcribe', {});
  assert.equal(t.error, SILENT); assert.equal(t.not_applicable, true);
  const log = await runner.run('log_footage', {});
  assert.ok(!log.error, JSON.stringify(log)); assert.equal(log.sentences_total, 0); assert.match(log.note, /empty/);
});

await check('default picture appends fill narration coverage while intentional gaps stay in place', async () => {
  const base = { ...emptyProject(), layerState: { 'audio:0': { ripple: true } }, media: [
    { id: 'voice', name: 'Narration.wav', path: '/tmp/narration.wav', type: 'audio', duration: 5 },
    { id: 'video', name: 'Source.mp4', path: '/tmp/source.mp4', type: 'video', duration: 8, width: 320, height: 180 },
  ] };
  let state = { past: [], present: base, future: [] }, token;
  const runner = createToolRunner({
    getProject: () => state.present,
    dispatch: action => { state = historyReducer(state, { ...action, ...(token ? { agentToken: token } : {}) }); },
    settle: async () => {},
    api: { agentSourceDiscovery: async () => ({ ok: true, pick: { start_sec: 3, end_sec: 5, title: 'A reviewed shot' } }) },
  });
  const narration = await runner.run('add_media', { media_id: 'voice', as: 'audio', audio_role: 'narration', start_sec: .5 });
  assert.ok(narration.ok, narration.error);
  const audioFirst = state.present;
  assert.equal(audioFirst.videoClips[0].agentCoverage, true);
  assert.equal(exportDuration(audioFirst), 5.5);
  token = 'fill-coverage';
  state = historyReducer(state, { type: 'beginAgentEdit', token });
  const ranges = [];
  for (let i = 0; i < 3; i++) {
    const added = await runner.run('add_video_clip', { media_id: 'video', index_id: 'index', pick_id: 'pick' });
    assert.ok(added.ok, added.error);
    ranges.push([added.start_sec, added.end_sec]);
    assert.deepEqual(state.present.audioClips, audioFirst.audioClips);
    assert.equal(exportDuration(state.present), i < 2 ? 5.5 : 6);
  }
  assert.deepEqual(ranges, [[0, 2], [2, 4], [4, 6]]);
  assert.ok(state.present.videoClips.every(c => !c.gap && c.in === 3 && c.out === 5));
  state = historyReducer(state, { type: 'endAgentEdit', token });
  token = undefined;
  state = historyReducer(state, { type: 'undo' });
  assert.deepEqual(state.present.videoClips, audioFirst.videoClips);
  assert.deepEqual(state.present.audioClips, audioFirst.audioClips);

  const gap = newGap('intentional', 1);
  state = { ...state, present: { ...state.present, videoClips: [gap, { ...audioFirst.videoClips[0], out: 4.5 }] } };
  const afterGap = await runner.run('add_video_clip', { media_id: 'video', index_id: 'index', pick_id: 'pick' });
  assert.equal(afterGap.start_sec, 1);
  assert.deepEqual(state.present.videoClips[0], gap);
  assert.equal(videoLayout(state.present.videoClips).at(-1).end, 5.5);

  // An explicitly indexed insertion still uses its requested position.
  state = { ...state, present: audioFirst };
  const explicit = await runner.run('add_media', { media_id: 'video', main_index: 1 });
  assert.ok(explicit.ok, explicit.error);
  assert.equal(videoLayout(state.present.videoClips).at(-1).start, 5.5);
});

await check('native agent: an empty project with a proposed plan completes', async () => {
  const ctx = fixture(); let listener;
  const results = new Map();
  ctx.provider = 'codex-sdk';
  Object.assign(ctx.api, {
    onAgentNativeTool: (cb) => { listener = cb; return () => {}; }, agentCancel: async () => {},
    agentNativeToolResult: async (r) => results.get(r.callId)?.(r),
    agentRunNative: async () => {
      // The provider's tool calls, in the order of the failed run: footage, transcript, plan, status.
      const call = (callId, name, args = {}) => new Promise((resolve) => { results.set(callId, resolve); listener({ requestId: 'native-empty', callId, name, args }); });
      for (const [id, name, args] of [['1', 'get_project', {}], ['2', 'log_footage', {}], ['3', 'transcribe', {}], ['4', 'propose_edit_plan', PLAN]]) {
        const r = await call(id, name, args); assert.ok(r, name);
      }
      const status = await call('5', '__native_status');
      return status.result?.ready ? { ok: true, text: 'Here is the plan. Approve?' } : { ok: false, error: 'The native agent ended without completing editor validation. Completed changes were kept.' };
    },
  });
  const out = await runNativeAgent({ contents: [], ctx, requestId: 'native-empty', sessionKey: 'empty', isCanceled: () => false, onEvent() {} });
  assert.ok(!out.error && out.ok !== false, JSON.stringify(out.error || out));
});

await check('API agent: the same turn finishes instead of erroring', async () => {
  const ctx = fixture(); let n = 0;
  const reply = (calls) => ({ ok: true, calls, text: calls.length ? '' : 'Here is the plan. Approve?', content: { role: 'model', parts: calls.length ? calls.map((functionCall) => ({ functionCall })) : [{ text: 'Here is the plan. Approve?' }] } });
  ctx.api.agentStep = async () => [reply([{ name: 'load_tools', args: { groups: ['editorial', 'text'] } }]), reply([{ name: 'transcribe', args: {} }]),
    reply([{ name: 'propose_edit_plan', args: PLAN }]), reply([])][n++];
  const out = await runAgent({ contents: [], ctx, requestId: 'api-empty', onEvent() {}, isCanceled: () => false });
  assert.ok(!out.error, JSON.stringify(out.error)); assert.match(out.text, /plan/);
});

await check('the proposed plan survives the recovery checkpoint', () => {
  const entries = [{ role: 'model', parts: [{ functionCall: { name: 'propose_edit_plan', args: PLAN } }] },
    { role: 'user', parts: [{ functionResponse: { name: 'propose_edit_plan', response: { result: { ok: true, status: 'awaiting_approval', plan: PLAN } } } }] }];
  const note = proposedPlanNote(entries);
  assert.match(note, /carry out exactly this plan/); assert.ok(note.includes(PLAN.hook));
  entries[1].parts[0].functionResponse.response.result.plan_id = 'saved-plan';
  assert.match(proposedPlanNote(entries), /saved-plan.*confirm its current saved approval/);
  assert.equal(proposedPlanNote([{ role: 'user', parts: [{ text: 'hi' }] }]), '');
});

console.log(`${checks.length} empty-project agent checks passed`);
