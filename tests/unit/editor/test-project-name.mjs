// The project's name: taken from the file on the first save, and never brought back by Undo.
// Usage: node tests/unit/editor/test-project-name.mjs
import assert from 'node:assert/strict';
import { UNNAMED, projectNameFromFile } from '../../../src/app/projectName.js';
import { emptyProject, historyReducer } from '../../../src/state/store.js';

assert.equal(emptyProject().name, UNNAMED);
assert.equal(projectNameFromFile('/Users/me/Videos/My first video.clipcraft.json'), 'My first video');
assert.equal(projectNameFromFile('C:\\Videos\\Trip v1.2.json'), 'Trip v1.2');
assert.equal(projectNameFromFile('/tmp/.clipcraft.json'), '', 'a file without a name gives none');

let state = { past: [], present: emptyProject(), future: [] };
const run = (action) => { state = historyReducer(state, action); };
run({ type: 'addText', clipId: 't1', at: 0, patch: { text: 'Hello' } });
run({ type: 'addText', clipId: 't2', at: 4, patch: { text: 'Bye' } });
run({ type: 'undo' });
const steps = state.past.length;
run({ type: 'setProject', patch: { name: 'My first video' }, transient: true });
assert.equal(state.past.length, steps, 'a name is not an Undo step');
run({ type: 'undo' });
assert.deepEqual([state.present.name, state.present.textClips.length], ['My first video', 0], 'undo keeps the name');
run({ type: 'redo' }); run({ type: 'redo' });
assert.deepEqual([state.present.name, state.present.textClips.length], ['My first video', 2], 'redo keeps the name');
// A name the agent gives is part of its request, so undoing the request takes it back.
run({ type: 'beginAgentEdit', token: 'agent' });
run({ type: 'setProject', patch: { name: 'Agent title' }, transient: true, agentToken: 'agent' });
assert.equal(state.present.name, 'Agent title');
assert.equal(state.agentEdit.base.name, 'My first video', 'the name before the request is still there to return to');
console.log('project name ok: from the file, and kept through undo and redo');
