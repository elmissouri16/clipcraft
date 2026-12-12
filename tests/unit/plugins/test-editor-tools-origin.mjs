// Edits an extension makes through context.editor.tools.run are its own in history and project
// events ({ kind: 'extension', extensionId }), so it can tell them from other edits (the check in
// docs/sdk/api.md, section 3.10). CraftAI's own edits stay 'agent'.
// Usage: node tests/unit/plugins/test-editor-tools-origin.mjs
import assert from 'node:assert/strict';
globalThis.window = { api: {} };
const { emptyProject, historyReducer, historyOrigin } = await import('../../../src/state/store.js');
const { createExtensionEditorTools } = await import('../../../src/features/plugins/extensionEditorTools.js');

let state = historyReducer({ past: [], present: emptyProject(), future: [] }, { type: 'load', project: { ...emptyProject(),
  media: [{ id: 'm1', type: 'video', duration: 30, hasAudio: true, width: 1920, height: 1080, path: '/x.mp4' }],
  videoClips: [{ id: 'A', mediaId: 'm1', in: 0, out: 30, speed: 1 }] } });
const app = {
  screen: () => 'editor', project: () => state.present, loadVersion: () => 0, craftBusy: () => false,
  dispatch: (action) => { state = historyReducer(state, action); }, settle: async () => {},
  pilotApp: { getAgentEdit: () => state.agentEdit, getAgentInterruption: () => state.agentInterruption },
};
const tools = createExtensionEditorTools(() => app);
assert.ok(!tools.list().some(t => t.name === 'edit_timeline'), 'agent sequences cannot nest inside an extension batch');
const result = await tools.run({ calls: [{ name: 'add_text', args: { text: 'Hello', start_sec: 2, duration_sec: 1 } }] }, undefined, 'acme.styler');
assert.equal(result.changed, true, 'the run edited the project');
assert.deepEqual(historyOrigin(state).source, { kind: 'extension', extensionId: 'acme.styler' }, 'the run is attributed to the calling extension');
assert.equal(state.agentEdit, undefined, 'the run closed its edit');

// A failing atomic run rolls back as the extension's own step too.
await assert.rejects(tools.run({ calls: [{ name: 'add_text', args: { text: 'Kept?', start_sec: 4, duration_sec: 1 } }, { name: 'delete_clip', args: { clip_id: 'missing' } }] }, undefined, 'acme.styler'));
assert.deepEqual(historyOrigin(state).source, { kind: 'extension', extensionId: 'acme.styler' }, 'the rollback is attributed to the extension');

// Pointer down can open a gesture while the extension still owns the document.
for (const nested of [false, true]) {
  state = historyReducer(state, { type: 'undo' });
  const beforePress = state.present, past = state.past, future = state.future;
  app.settle = async () => {
    if (!state.agentEdit || state.gestureStart) return;
    app.dispatch({ type: 'beginGesture' });
    if (nested) app.dispatch({ type: 'beginGesture', group: true });
  };
  await assert.rejects(tools.run({ calls: [
    { name: 'add_text', args: { text: 'Rolled back', start_sec: 4, duration_sec: 1 } },
    { name: 'delete_clip', args: { clip_id: 'missing' } },
  ] }, undefined, 'acme.styler'), /Nothing from this run was kept/);
  assert.equal(state.gestureStart, beforePress);
  if (nested) app.dispatch({ type: 'endGesture', group: true });
  app.dispatch({ type: 'endGesture' });
  assert.equal(state.present, beforePress);
  assert.equal(state.past, past);
  assert.equal(state.future, future);
  app.dispatch({ type: 'redo' });
  assert.deepEqual(state.present.textClips.map(clip => clip.text), ['Hello']);
}
app.settle = async () => {};

const beforeLayer = state.present;
await assert.rejects(tools.run({calls:[
  {name:'layer_tools',args:{action:'update',track:'video',hidden:true}},
  {name:'delete_clip',args:{clip_id:'missing'}},
]}), /Nothing from this run was kept/);
assert.equal(state.present,beforeLayer,'atomic rollback restores track state');
await assert.rejects(tools.run({calls:[
  {name:'add_text',args:{text:'Never published',start_sec:4,duration_sec:1}},
  {name:'export_subtitles',args:{file_path:'/unused.srt'}},
]}), /atomic: false/);
assert.equal(state.present,beforeLayer,'an external write is refused before any editing');

// Authorization can end after a slow media operation starts and before it can publish its result.
let releaseMedia;
let started;
const mediaStarted = new Promise(resolve => { started = resolve; });
window.api.agentMediaJob = () => new Promise(resolve => { releaseMedia = resolve; started(); });
app.pilotApp.addProbed = () => { assert.fail('a stopped extension must not publish media'); };
let authorized = true;
const check = async () => { if (!authorized) throw Error('Extension stopped'); };
const beforeStop = state.present;
const pending = tools.run({ calls: [
  { name: 'add_text', args: { text: 'Roll back', start_sec: 5, duration_sec: 1 } },
  { name: 'clip_tools', args: { clip_id: 'A', action: 'reverse' } },
] }, check, 'acme.styler', () => authorized);
await Promise.race([mediaStarted, pending]);
assert.equal(state.agentEdit.base,beforeStop,'the pending batch retains a committed snapshot for autosave');
authorized = false;
releaseMedia({ path: '/reversed.mp4', type: 'video', duration: 30 });
await assert.rejects(pending, /Extension stopped/);
assert.deepEqual(state.present, beforeStop, 'an atomic batch restores earlier edits when authorization ends');

// A CraftAI edit (no extension source) stays an agent edit; a forged source on an edit is ignored.
state = historyReducer(state, { type: 'beginAgentEdit', token: 'craft' });
state = historyReducer(state, { type: 'addText', clipId: 'c', at: 9, agentToken: 'craft' });
assert.deepEqual(historyOrigin(state).source, { kind: 'agent' });
state = historyReducer(state, { type: 'endAgentEdit', token: 'craft' });
state = historyReducer(state, { type: 'addText', clipId: 'u', at: 12, source: { kind: 'extension', extensionId: 'forged' } });
assert.deepEqual(historyOrigin(state).source, { kind: 'user' });
console.log('Editor tool runs are attributed to the calling extension; agent and user edits keep their origin');
