// An idle Codex conversation gives its process back, and the chat goes on: the next request starts a
// new session that receives the saved conversation. Driven through the renderer's own request path.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { runAgent } from '../../../src/features/agent/runAgent.js';
import { emptyProject } from '../../../src/state/store.js';
const require = createRequire(import.meta.url);
const { createNativeAgents } = require('../../../electron/agents/nativeAgents.cjs');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const sessions = [];
let turnMs = 0;
class FakeCodex {
  constructor({ cwd }) { this.cwd = cwd; this.prompts = []; this.images = []; this.closed = false; this.tokenUsage = null; sessions.push(this); }
  async run({ prompt, images }) {
    assert.ok(!this.closed, 'a closed session is never used');
    this.prompts.push(prompt); this.images.push(images.map(image => image.path));
    await sleep(turnMs);
    return { text: `Reply ${sessions.length}.${this.prompts.length}` };
  }
  async close() { this.closed = true; }
}
const idleSessionMs = 150;
const native = createNativeAgents({ loadSdk: async () => ({}), resolveExecutable: () => '/fake/codex', childEnv: () => ({}), CodexSession: FakeCodex, idleSessionMs });
try {
  const project = emptyProject(), contents = [], provider = 'codex-sdk';
  const api = { mcpTools: async () => ({ ok: true, tools: [] }), onAgentNativeTool: () => () => {}, onAgentNativeStop: () => () => {}, agentNativeToolResult: async () => {},
    agentRunNative: async req => ({ ok: true, ...await native.run({ provider, model: 'm' }, { ...req, sessionKey: 'window:chat', historyImages: [{ path: '/saved/photo.png' }], onTool: async () => ({}), isComplete: async () => true }) }) };
  const ask = async text => {
    contents.push({ role: 'user', parts: [{ text }] });
    const result = await runAgent({ contents, ctx: { provider, api, getProject: () => project, dispatch() {}, settle: async () => {} }, onEvent() {}, isCanceled: () => false, requestId: 'r', sessionKey: 'chat' });
    assert.ok(!result.error, JSON.stringify(result));
    return result.text;
  };

  await ask('Call the dog Biscuit');
  await sleep(idleSessionMs / 3);
  await ask('What breed is he?');
  assert.equal(sessions.length, 1, 'requests close together share one session');
  assert.ok(!sessions[0].prompts[1].includes('Biscuit'), 'which already knows the conversation');

  turnMs = idleSessionMs * 2;
  await ask('Think about it for longer than the idle time');
  turnMs = 0;
  assert.ok(!sessions[0].closed && sessions.length === 1, 'a request is never cut off by the idle timer');

  await sleep(idleSessionMs * 2);
  assert.ok(sessions[0].closed, 'the idle session gives its process back');
  assert.ok(!fs.existsSync(sessions[0].cwd), 'and its working folder');

  assert.equal(await ask('What was his name?'), 'Reply 2.1');
  const [prompt] = sessions[1].prompts;
  for (const said of ['Call the dog Biscuit', 'Reply 1.1', 'What breed is he?', 'Reply 1.2', 'Reply 1.3']) assert.ok(prompt.includes(said), `the new session is told: ${said}`);
  assert.ok(prompt.endsWith('Current user request:\nWhat was his name?'));
  assert.deepEqual(sessions[1].images[0], ['/saved/photo.png'], 'with the pictures of the chat');

  await native.closeOwner('window:');
  assert.ok(sessions[1].closed);
  console.log('native idle session OK: the process stops, the conversation continues');
} finally { await native.close(); }
