// A request survives what it can recover from: an edit that turns out to be impossible, a batch refused
// for one wrong argument, a layer muted by the user while the model thinks; and the step budget is
// announced. API loop (runAgent.js) and native host (toolHost.js).
// Usage: node tests/unit/agents/test-agent-recovery.mjs
import assert from 'node:assert/strict';
import { emptyProject, historyReducer } from '../../../src/state/store.js';
import { runAgent } from '../../../src/features/agent/runAgent.js';
import { nativeTools } from '../../../src/features/agent/runNativeAgent.js';
import { createToolHost } from '../../../src/features/agent/toolHost.js';
import { COMPLETION_CHECK, contentRevision, prepareContext, projectRevision } from '../../../src/features/agent/context.js';

function editor() {
  const project = { ...emptyProject(), fps: 30, media: [{ id: 'm', name: 'cam.mp4', path: '/a', type: 'video', duration: 60, width: 1920, height: 1080, hasAudio: true }],
    videoClips: [{ id: 'v1', mediaId: 'm', in: 0, out: 10 }, { id: 'v2', mediaId: 'm', in: 10, out: 20 }] };
  let state = historyReducer({ past: [], present: project, future: [] }, { type: 'load', project });
  const dispatch = (action) => { state = historyReducer(state, action); };
  return { get p() { return state.present; }, dispatch, ctx: { getProject: () => state.present, dispatch, settle: async () => {}, api: {} } };
}
async function chat(e, turns) {
  const requests = [];
  e.ctx.api = { mcpTools: async () => ({ tools: [] }), agentStep: async (request) => {
    requests.push(structuredClone(request));
    const turn = typeof turns === 'function' ? turns(requests.length, request) : typeof turns[requests.length - 1] === 'function' ? turns[requests.length - 1](request) : turns[requests.length - 1];
    assert.ok(turn, `unexpected step ${requests.length}`);
    const calls = turn.calls || [];
    return { ok: true, provider: 'openai', model: 'x', calls, text: turn.text || '', content: { role: 'model', parts: [...(turn.text ? [{ text: turn.text }] : []), ...calls.map((functionCall) => ({ functionCall }))] } };
  } };
  const contents = [{ role: 'user', parts: [{ text: 'do it' }] }];
  return { result: await runAgent({ contents, ctx: e.ctx, onEvent: () => {}, isCanceled: () => false, requestId: 'q' }), requests, contents };
}
const load = (...groups) => ({ calls: [{ name: 'load_tools', args: { groups } }] });

{ // the model tries something impossible and says so
  const why = 'The first clip has nothing before it, so no transition can go there.';
  const { result, requests } = await chat(editor(), [load('visual', 'timeline'), { calls: [{ name: 'add_transition', args: { clip_id: 'v1', type: 'fade' } }] }, { text: why }, { text: why }]);
  assert.ok(!result.error, JSON.stringify(result.error)); assert.ok(result.text.startsWith(why), 'the explanation reaches the user');
  assert.match(result.text, /Not applied: /); assert.equal(result.unresolved.length, 1);
  assert.ok(requests[3].contents.at(-1).parts[0].text.startsWith(COMPLETION_CHECK), 'the failure was put to the model once');
}
{ // one bad argument refuses the batch; the corrected batch settles it without retry_of
  const e = editor(), volume = (value) => ({ calls: [{ name: 'set_volume', args: { clip_id: 'v1', volume: 0.5 } }, { name: 'set_volume', args: { clip_id: 'v2', volume: value } }] });
  const { result } = await chat(e, [load('audio', 'timeline'), volume('loud'), volume(0.5), { text: 'Both clips are at 50%.' }]);
  assert.deepEqual([result.error, result.text, result.unresolved], [undefined, 'Both clips are at 50%.', undefined], JSON.stringify(result));
  assert.deepEqual(e.p.videoClips.map((c) => c.volume), [0.5, 0.5]);
}
{ // the user mutes a layer while the model is thinking; a real edit still stops the request
  const e = editor();
  const ok = await chat(e, [() => { e.dispatch({ type: 'setLayerState', track: 'audio', layer: 0, patch: { muted: true } }); return { text: 'There are two clips.' }; }]);
  assert.equal(ok.result.text, 'There are two clips.', JSON.stringify(ok.result));
  const stale = await chat(e, [() => { e.dispatch({ type: 'delete', track: 'video', id: 'v2' }); return { text: 'There are two clips.' }; }]);
  assert.match(stale.result.error.error, /project changed while the agent was deciding/);
  const before = e.p; e.dispatch({ type: 'setLayerState', track: 'text', layer: 0, patch: { hidden: true } });
  assert.equal(contentRevision(before), contentRevision(e.p)); assert.notEqual(projectRevision(before), projectRevision(e.p), 'layer tools still see their own change');
}
{ // the step budget is announced, and the last step asks for a plain answer
  let last;
  const { result } = await chat(editor(), (n, request) => { last = request.system; return /Reply now in plain text/.test(last) ? { text: 'Done what fits.' } : { calls: [{ name: 'get_project', args: { offset: n } }] }; });
  assert.equal(result.text, 'Done what fits.', JSON.stringify(result.error)); assert.match(last, /Step budget: 1 of 60/);
}
{ // a host message never replaces the user's instruction when the history is archived
  const wish = `Make a reel. ${'Keep the first joke and do not touch the music. '.repeat(12)}FINAL-CONSTRAINT`;
  const contents = [{ role: 'user', parts: [{ text: wish }] }];
  for (let i = 0; i < 20; i++) contents.push({ role: 'model', parts: [{ functionCall: { name: 'get_project', args: { i } }, thoughtSignature: 'x'.repeat(5000) }] }, { role: 'user', parts: [{ functionResponse: { name: 'get_project', response: { result: { i, d: 'y'.repeat(4000) } } } }] });
  contents.push({ role: 'model', parts: [{ text: 'done' }] }, { role: 'user', parts: [{ text: `${COMPLETION_CHECK} Pending beat records.` }] });
  assert.ok(JSON.stringify(prepareContext(contents, { maxChars: 60000 }).contents).includes('FINAL-CONSTRAINT'));
}
{ // native agents: complete_edit reports a failure once, then accepts it and passes it on
  const e = editor(), { catalog, tools } = nativeTools('claude-agent-sdk', []);
  const host = createToolHost({ ctx: e.ctx, contents: [], onEvent() {}, isCanceled: () => false, requestId: 'r', tools, catalog });
  assert.ok((await host.enqueue({ name: 'add_transition', args: { clip_id: 'v1', type: 'fade' } })).failed_operation_id);
  const first = await host.enqueue({ name: 'complete_edit', args: {} });
  assert.ok(!first.ready && first.unresolved_operations.length === 1);
  const second = await host.enqueue({ name: 'complete_edit', args: {} });
  assert.ok(second.ready, JSON.stringify(second)); assert.ok(host.settled()); assert.equal(host.unresolved[0].name, 'add_transition');
}
console.log('agent recovery ok (impossible edits, refused batches, layer toggles, step budget, archived instructions, native completion)');
