// MCP client: real handshake, tools/list and tools/call round-trip against the stub server,
// plus registry declaration naming and call routing — all in plain node, no Electron.
import assert from 'assert/strict';
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const { McpClient, createRegistry } = require("../../../electron/agents/mcp.cjs");
const stub = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../fixtures/mcp-stub.mjs");
const server = { name: 'Stub Server', command: process.execPath, args: [stub] };

const client = new McpClient(server, { timeoutMs: 10000 });
const init = await client.start();
assert.equal(init.serverInfo.name, 'stub', 'initialize handshake returned the stub identity');
const tools = await client.listTools();
assert.deepEqual(tools.map((t) => t.name), ['echo']);
const res = await client.callTool('echo', { text: 'hello mcp' });
assert.equal(res.content[0].text, 'echo: hello mcp', 'tools/call round-trip');
await assert.rejects(() => client.callTool('missing', {}), /Unknown tool/, 'unknown tools surface the server error');
client.stop();

// Exercise the wire reader without relying on where the OS splits a pipe write.
const wire = new McpClient(server);
let requestId;
wire.send = request => { requestId = request.id; };
const reply = result => Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: requestId, result }) + '\r\n');
const valid = wire.request('tools/call', {});
wire.onData(Buffer.from('server log\nnull\n{"jsonrpc":"2.0","method":"notice"}\n'));
const content = [{ type: 'text', text: 'Café 🎞' }];
for (const byte of reply({ content })) wire.onData(Buffer.from([byte]));
assert.deepEqual(await valid, { content }, 'decodes fragmented UTF-8 and ignores unrelated lines');

const malformed = wire.request('tools/list', {});
wire.onData(reply({ tools: [null] }));
await assert.rejects(malformed, /invalid reply to "tools\/list"/);
assert.equal(wire.pending.size, 0);

const tooLong = wire.request('tools/call', {});
const whitespace = Buffer.alloc(1024 * 1024, ' ');
for (let i = 0; i < 17; i++) wire.onData(whitespace);
await assert.rejects(tooLong, /reply size limit/);
assert.equal(wire.buffer, null, 'discards buffered bytes on disconnect');
assert.equal(wire.pending.size, 0);

// Registry: names are prefixed mcp_<server>_<tool> and calls route back.
const registry = createRegistry(() => [server]);
const { decls, problems } = await registry.declarations();
assert.deepEqual(problems, []);
assert.equal(decls.length, 1);
assert.equal(decls[0].name, 'mcp_stub-server_echo');
assert.deepEqual(decls[0].parameters.required, ['text']);
const routed = await registry.call('mcp_stub-server_echo', { text: 'routed' });
assert.equal(routed.result, 'echo: routed');
const tested = await registry.test(server);
assert.deepEqual(tested, { ok: true, tools: ['echo'] });
const badTest = await registry.test({ name: 'nope', command: '/nonexistent/mcp-binary-xyz', args: [] });
assert.equal(badTest.ok, false, 'a missing binary reports failure honestly');
registry.stopAll();

// A tool that works for longer than the handshake may take still answers, and Stop ends it at once.
const slow = (name, body) => ({ name, command: process.execPath, args: ['-e', `
  const say = m => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
  require('readline').createInterface({ input: process.stdin }).on('line', line => { const m = JSON.parse(line);
    if (m.method === 'initialize') say({ id: m.id, result: { protocolVersion: '2024-11-05' } });
    ${body} });`] });
const pinging = slow('Slow', `
    if (m.method === 'tools/call') { global.call = m.id; if (m.params.name === 'wait') say({ id: 'p1', method: 'ping' }); }
    if (m.id === 'p1' && m.result) setTimeout(() => say({ id: global.call, result: { content: [{ type: 'text', text: 'rendered' }] } }), 700);`);
const patient = new McpClient(pinging);
try {
  await patient.start();
  patient.timeoutMs = 300;
  assert.equal((await patient.callTool('wait', {})).content[0].text, 'rendered', 'a call may outlast the start timeout, and the server\'s ping is answered');
  const stop = new AbortController(), stuck = patient.callTool('never', {}, { signal: stop.signal });
  setTimeout(() => stop.abort(), 20);
  const from = Date.now();
  await assert.rejects(stuck, { name: 'AbortError' });
  assert.ok(Date.now() - from < 400 && patient.pending.size === 0, 'Stop does not wait for the tool');
  await assert.rejects(patient.request('tools/list', {}), /did not answer "tools\/list" in time/, 'listing keeps the short limit');
  patient.callTimeoutMs = 30;
  await assert.rejects(patient.callTool('never', {}), /did not answer "tools\/call" in time/);
} finally { patient.stop(); }

// Servers are listed at the same time, in the order of Settings, and a broken one only reports itself.
const list = (name, tool, delay) => slow(name, `if (m.method === 'tools/list') setTimeout(() => say({ id: m.id, result: { tools: [{ name: ${JSON.stringify(tool)} }] } }), ${delay});
    if (m.method === 'tools/call') say({ id: m.id, result: { content: [{ type: 'text', text: ${JSON.stringify(name)} + ':' + m.params.name }] } });`);
const long = 'files.read/' + 'x'.repeat(80);
const servers = [list('Late', 'first', 1000), { name: 'Broken', command: '/nonexistent/mcp-binary-xyz' }, list('Also late', long, 1000), list('Twin', 'same', 0), list('twin', 'same', 0)];
const many = createRegistry(() => servers);
try {
  const from = Date.now(), listed = await many.declarations(), took = Date.now() - from;
  assert.ok(took < 1900, `listed in parallel (${took} ms)`);
  assert.deepEqual(listed.decls.map(d => d._mcp.tool), ['first', long, 'same', 'same']);
  assert.deepEqual(listed.problems.map(p => p.server), ['Broken']);
  // Every name is one the AI services accept, and still reaches its own server and tool.
  const names = listed.decls.map(d => d.name);
  assert.ok(new Set(names).size === 4 && names.every(name => /^[A-Za-z0-9_-]{1,64}$/.test(name)), names.join());
  assert.deepEqual(await Promise.all(names.map(async name => (await many.call(name, {})).result)), ['Late:first', 'Also late:' + long, 'Twin:same', 'twin:same']);
  assert.deepEqual((await many.declarations()).decls.map(d => d.name), names, 'names are stable between requests');
  const stop = new AbortController(), listing = many.declarations({ signal: stop.signal }); stop.abort();
  await assert.rejects(listing, { name: 'AbortError' });
} finally { many.stopAll(); }
console.log('mcp OK: handshake, list, call, bounded wire reader, routing, test, long calls, parallel listing pass');
process.exit(0);
