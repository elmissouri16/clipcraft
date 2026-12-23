// Minimal MCP (Model Context Protocol) client over stdio: spawns a server process, speaks
// newline-delimited JSON-RPC, and exposes initialize / tools/list / tools/call. Deliberately
// free of Electron imports so it can be unit-tested in plain node (tests/unit/agents/test-mcp.mjs).
const { spawn } = require('child_process');
const { createHash } = require('node:crypto');
const { abortable, checkAbort, abortError } = require("../system/cancel.cjs");
const { launchSpec, stopProcessTree } = require('../system/windowsCommands.cjs');

const PROTOCOL_VERSION = '2024-11-05';
const CLIENT_INFO = { name: 'ClipCraft', version: require('../../package.json').version };
const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;

class McpError extends Error {}

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function validResult(method, result) {
  if (method === 'initialize') return record(result) && typeof result.protocolVersion === 'string';
  if (method === 'tools/list') {
    return Array.isArray(result?.tools) && result.tools.every(tool =>
      record(tool) && typeof tool.name === 'string' && tool.name.length > 0 &&
      (tool.description === undefined || typeof tool.description === 'string') &&
      (tool.inputSchema === undefined || record(tool.inputSchema)));
  }
  if (method === 'tools/call') {
    return record(result) && (result.content === undefined || (Array.isArray(result.content) &&
      result.content.every(block => record(block) && typeof block.type === 'string' &&
        (block.type !== 'text' || typeof block.text === 'string'))));
  }
  return true;
}

class McpClient {
  // timeoutMs: starting and listing tools, which should be quick. callTimeoutMs: a tool doing real work (a
  // render, a download); Stop cancels it at any time. platform: for tests only (how a Windows launch is built).
  constructor(server, { timeoutMs = 20000, callTimeoutMs = 5 * 60 * 1000, platform = process.platform } = {}) {
    this.server = server; // { name, command, args }
    this.timeoutMs = timeoutMs;
    this.callTimeoutMs = callTimeoutMs;
    this.platform = platform;
    this.proc = null;
    this.buffer = null;
    this.bufferedBytes = 0;
    this.nextId = 1;
    this.pending = new Map(); // id -> { resolve, reject }
    this.started = null; // promise of the initialize handshake
  }

  start() {
    if (this.started) return this.started;
    this.started = (async () => {
      const { command, args = [] } = this.server;
      if (!command) throw new McpError('This MCP server has no command.');
      // On Windows npx and other .cmd launchers need cmd.exe: the line is built with every argument quoted
      // (system/windowsCommands.cjs), and no console window opens.
      const launch = launchSpec(command, args, { platform: this.platform });
      const proc = this.proc = spawn(launch.command, launch.args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, ...launch.options });
      proc.stdout.on('data', chunk => { if (this.proc === proc) this.onData(chunk); });
      proc.stderr.resume(); // Drain server logs without retaining them.
      const pipeError = error => { if (this.proc === proc) this.disconnect(new McpError(error.message)); };
      for (const pipe of [proc.stdin, proc.stdout, proc.stderr]) pipe.on('error', pipeError);
      proc.on('error', error => {
        if (this.proc === proc) this.disconnect(new McpError(`Could not start the MCP server "${this.server.name}": ${error.message}`));
      });
      proc.on('exit', code => {
        if (this.proc === proc) this.disconnect(new McpError(`The MCP server "${this.server.name}" exited (code ${code}).`), false);
      });
      const init = await this.request('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: CLIENT_INFO,
      });
      this.notify('notifications/initialized', {});
      return init;
    })();
    // A failed start must not poison later retries.
    const startup = this.started;
    startup.catch(() => { if (this.started === startup) { this.stop(); } });
    return this.started;
  }

  onData(chunk) {
    for (let start = 0; start < chunk.length;) {
      const newline = chunk.indexOf(10, start);
      const end = newline === -1 ? chunk.length : newline;
      const length = this.bufferedBytes + end - start;
      if (length > MAX_MESSAGE_BYTES) {
        this.disconnect(new McpError(`The MCP server "${this.server.name}" exceeded the reply size limit.`));
        return;
      }
      let bytes = chunk.subarray(start, end);
      if (newline === -1 || this.bufferedBytes) {
        const capacity = this.buffer?.length ?? 0;
        if (length > capacity) {
          const expanded = Buffer.allocUnsafe(Math.min(MAX_MESSAGE_BYTES, Math.max(length, capacity * 2, 4096)));
          this.buffer?.copy(expanded, 0, 0, this.bufferedBytes);
          this.buffer = expanded;
        }
        bytes.copy(this.buffer, this.bufferedBytes);
        this.bufferedBytes = length;
        if (newline === -1) return;
        bytes = this.buffer.subarray(0, length);
      }
      start = newline + 1;
      const line = bytes.toString('utf8').trim();
      this.buffer = null;
      this.bufferedBytes = 0;
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; } // Some servers write diagnostics to stdout.
      if (record(msg) && Object.hasOwn(msg, 'method')) {
        // A server may ping during a long call and give up without an answer. Notifications need none.
        if (msg.id !== undefined && msg.id !== null) this.answer(msg);
        continue;
      }
      // Messages without a matching call have no pending result.
      const pending = record(msg) ? this.pending.get(msg.id) : null;
      if (!pending) continue;
      const success = Object.hasOwn(msg, 'result');
      const hasError = Object.hasOwn(msg, 'error');
      if (msg.jsonrpc !== '2.0' || success === hasError ||
          (success ? !validResult(pending.method, msg.result) :
            !record(msg.error) || !Number.isInteger(msg.error.code) || typeof msg.error.message !== 'string')) {
        this.disconnect(new McpError(`The MCP server "${this.server.name}" returned an invalid reply to "${pending.method}".`));
        return;
      }
      if (success) pending.resolve(msg.result);
      else pending.reject(new McpError(msg.error.message || `MCP error ${msg.error.code}`));
    }
  }

  failAll(err) {
    for (const { reject } of this.pending.values()) reject(err);
    this.pending.clear();
  }

  send(obj) {
    if (!this.proc || !this.proc.stdin.writable) throw new McpError(`The MCP server "${this.server.name}" is not running.`);
    this.proc.stdin.write(`${JSON.stringify(obj)}\n`);
  }

  // ClipCraft offers servers nothing to call, but the protocol wants every request answered.
  answer({ id, method }) {
    try { this.send({ jsonrpc: '2.0', id, ...(method === 'ping' ? { result: {} } : { error: { code: -32601, message: 'Method not found' } }) }); } catch { /* the server is gone */ }
  }

  request(method, params, { signal } = {}) {
    checkAbort(signal);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); this.pending.delete(id); };
      const cancel = error => {
        // Initialization is shared by callers and cannot be canceled by MCP.
        if (method !== 'initialize') this.notify('notifications/cancelled', { requestId: id, reason: error.message });
        cleanup(); reject(error);
      };
      const abort = () => cancel(abortError());
      const timer = setTimeout(() => cancel(new McpError(`The MCP server "${this.server.name}" did not answer "${method}" in time.`)), method === 'tools/call' ? this.callTimeoutMs : this.timeoutMs);
      this.pending.set(id, {
        method,
        resolve: value => { cleanup(); resolve(value); },
        reject: error => { cleanup(); reject(error); },
      });
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) { abort(); return; }
      try { this.send({ jsonrpc: '2.0', id, method, params }); }
      catch (error) { cleanup(); reject(error); }
    });
  }

  notify(method, params) {
    try { this.send({ jsonrpc: '2.0', method, params }); } catch { /* a dead server surfaces on the next request */ }
  }

  async listTools({ signal } = {}) {
    checkAbort(signal); await abortable(this.start(), signal);
    const res = await this.request('tools/list', {}, { signal });
    return (res?.tools || []).map((t) => ({ name: t.name, description: t.description || '', inputSchema: t.inputSchema || { type: 'object' } }));
  }

  async callTool(name, args, { signal } = {}) {
    checkAbort(signal); await abortable(this.start(), signal);
    const res = await this.request('tools/call', { name, arguments: args || {} }, { signal });
    if (res?.isError) {
      const text = (res.content || []).filter((c) => c.type === 'text').map((c) => c.text).join(' ');
      throw new McpError(text || `The MCP tool ${name} reported an error.`);
    }
    return res;
  }

  disconnect(error, terminate = true) {
    const child = this.proc;
    this.proc = null;
    this.started = null;
    this.buffer = null;
    this.bufferedBytes = 0;
    // The whole tree: on Windows the direct child is cmd.exe or an npx shim, the server runs below it.
    // A command that could not start has no pid, and killing it before Node reports that would signal ClipCraft itself.
    if (terminate && child?.pid && child.exitCode == null && child.signalCode == null) {
      stopProcessTree(child, { platform: this.platform });
    }
    this.failAll(error);
  }

  stop() {
    this.disconnect(new McpError('The MCP client was stopped.'));
  }
}

// Keeps one client per configured server (keyed by name + command + args), so agent runs
// reuse the spawned processes. getServers() returns the current settings list.
function createRegistry(getServers) {
  const clients = new Map();
  const keyOf = (s) => JSON.stringify([s.name, s.command, s.args || []]);
  // A server removed or changed in Settings stops now, not at quit: only the current list keeps a process.
  const prune = (servers = getServers()) => {
    const current = new Set(servers.map(keyOf));
    for (const [key, client] of clients) if (!current.has(key)) { client.stop(); clients.delete(key); }
    return servers;
  };
  const clientFor = (server) => {
    const key = keyOf(server);
    if (!clients.has(key)) clients.set(key, new McpClient(server));
    return clients.get(key);
  };
  const sanitize = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'server';

  const run = async (server, tool, args, signal) => {
    const res = await clientFor(server).callTool(tool, args, { signal });
    const text = (res?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    const typed = res?.structuredContent !== undefined || (res?.content || []).some(block => block.type !== 'text');
    return { result: typed ? res : text || res || {} };
  };
  const routes = new Map(); // declared name -> { key, tool }
  // AI services take letters, digits, _ and - up to 64 characters, each name once, and refuse the whole request
  // otherwise. A name outside that is shortened and told apart by a hash that stays the same between requests.
  const declaredName = (server, tool, used) => {
    const name = `mcp_${sanitize(server.name)}_${tool.name}`;
    if (/^[A-Za-z0-9_-]{1,64}$/.test(name) && !used.has(name)) return name;
    return `${name.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 55)}_${createHash('sha256').update(JSON.stringify([keyOf(server), tool.name])).digest('hex').slice(0, 8)}`;
  };

  return {
    // Gemini-format tool declarations for every configured server, named mcp_<server>_<tool>. The servers are asked
    // at the same time, so a slow or broken one does not hold up the rest; the order stays that of Settings.
    async declarations({ signal } = {}) {
      checkAbort(signal);
      const decls = [];
      const problems = [];
      const used = new Set();
      const servers = prune().slice();
      const lists = await Promise.all(servers.map(async server => {
        try { return { tools: await clientFor(server).listTools({ signal }) }; } catch (e) { return { error: e }; }
      }));
      checkAbort(signal);
      servers.forEach((server, i) => {
        if (lists[i].error) { problems.push({ server: server.name, error: lists[i].error.message }); return; }
        for (const tool of lists[i].tools) {
          const name = declaredName(server, tool, used);
          if (used.has(name)) continue; // the same server saved twice
          used.add(name);
          routes.set(name, { key: keyOf(server), tool: tool.name });
          decls.push({
            name,
            description: `[MCP: ${server.name}] ${tool.description}`.trim(),
            parameters: tool.inputSchema,
            _mcp: { server: server.name, tool: tool.name },
          });
        }
      });
      return { decls, problems };
    },
    // Routes a declared name to its server, or mcp_<server>_<tool> when the name was not declared in this session.
    async call(prefixedName, args, { signal } = {}) {
      checkAbort(signal);
      const configured = prune(), route = routes.get(prefixedName);
      const owner = route && configured.find(server => keyOf(server) === route.key);
      if (owner) return run(owner, route.tool, args, signal);
      const servers = configured.slice().sort((a, b) => sanitize(b.name).length - sanitize(a.name).length);
      for (const server of servers) {
        const prefix = `mcp_${sanitize(server.name)}_`;
        if (prefixedName.startsWith(prefix)) {
          return run(server, prefixedName.slice(prefix.length), args, signal);
        }
      }
      throw new McpError(`No MCP server matches the tool "${prefixedName}".`);
    },
    async test(server) {
      const client = new McpClient(server, { timeoutMs: 15000 });
      try {
        const tools = await client.listTools();
        return { ok: true, tools: tools.map((t) => t.name) };
      } catch (e) {
        return { ok: false, error: e.message };
      } finally {
        client.stop();
      }
    },
    prune: () => { prune(); },
    stopAll() { for (const c of clients.values()) c.stop(); clients.clear(); },
  };
}

module.exports = { McpClient, McpError, createRegistry, PROTOCOL_VERSION };
