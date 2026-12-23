// What a CraftAI step recovers from by itself, against a fake fetch (no network, no key): broken connections and
// busy services, waits the service asks for, cut-off replies, output limits and the name of the limit's field.
// Usage: node tests/unit/agents/test-provider-recovery.cjs
const assert = require('node:assert/strict');
const ai = require('../../../electron/agents/ai.cjs');
const { withFallback } = require('../../../electron/agents/aifallback.cjs');
const oldFetch = global.fetch;
const contents = [{ role: 'user', parts: [{ text: 'Hi' }] }];
const ok = { choices: [{ message: { content: 'Done.' } }] }, cut = { choices: [{ finish_reason: 'length', message: { content: 'Do' } }] };
const http = (status, message, headers) => () => new Response(JSON.stringify({ error: { message } }), { status, headers });
const broken = (code) => () => { throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) }); };
let models = 0;
// Runs one step; each fetch takes the next script entry (the last one repeats).
async function step(cfg, script, opts = {}) {
  const bodies = [], waits = [];
  global.fetch = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    const next = script[Math.min(bodies.length - 1, script.length - 1)];
    return typeof next === 'function' ? next() : new Response(JSON.stringify(next));
  };
  const outcome = await ai.agentStep({ model: `m${models++}`, apiKey: 'fake', ...cfg }, { contents, tools: [], ...opts }, async (ms) => { waits.push(ms); }).catch((error) => ({ error }));
  return { ...outcome, bodies, waits, asked: bodies.map((b) => b.max_tokens ?? b.max_completion_tokens ?? b.max_output_tokens ?? b.generationConfig?.maxOutputTokens) };
}
const router = { provider: 'openrouter' }, groq = { provider: 'groq' };
(async () => {
  try {
    let r;
    // Failures that pass by themselves.
    r = await step({ provider: 'claude' }, [http(529, 'Overloaded'), { content: [{ type: 'text', text: 'Done.' }] }]);
    assert.deepEqual([r.text, r.waits], ['Done.', [2000]], '529 is waited out');
    for (const code of ['ECONNRESET', 'UND_ERR_SOCKET', 'EAI_AGAIN', 'EPIPE']) {
      r = await step(router, [broken(code), ok]);
      assert.deepEqual([r.text, r.waits], ['Done.', [2000]], code);
    }
    r = await step(router, [broken('ECONNRESET')]);
    assert.ok(r.bodies.length === 4 && r.error.status === 0 && /Could not reach.*ECONNRESET/.test(r.error.message), 'a connection that keeps breaking is reported');
    for (const code of ['ECONNREFUSED', 'ENOTFOUND', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT']) {
      r = await step(router, [broken(code)]);
      assert.ok(r.bodies.length === 1 && /Could not reach/.test(r.error.message), `${code} fails at once`);
    }
    r = await step(router, [() => new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), 5))], { timeoutMs: 1 });
    assert.ok(r.bodies.length === 1 && /timed out/.test(r.error.message), 'a full timeout is not repeated');
    // The wait the service asks for.
    r = await step(groq, [http(429, 'Rate limit reached', { 'retry-after': '3' }), ok]);
    assert.deepEqual(r.waits, [3500], 'Retry-After');
    r = await step(groq, [http(429, 'Please try again in 1.2s.', { 'retry-after': '2' }), ok]);
    assert.deepEqual(r.waits, [2500], 'the longer of the two');
    r = await step(groq, [http(429, 'Rate limit reached', { 'retry-after': '3600' })]);
    assert.ok(r.error.status === 429 && !r.waits.length, 'a wait past the budget is not started');
    r = await step(groq, [http(429, 'Rate limit reached', { 'retry-after': '30' })]);
    assert.deepEqual(r.waits, [30500, 30500], 'the total wait stays within the budget');
    r = await step(groq, [http(429, 'Please try again in 1m23.4s.')]);
    assert.ok(r.error.status === 429 && !r.waits.length, 'minutes are read, not mistaken for no hint');
    r = await step(groq, [http(429, 'Please try again in 350ms.'), http(429, 'Please try again in 0m2s.'), ok]);
    assert.deepEqual(r.waits, [850, 2500]);
    // A failure inside an HTTP 200 reply.
    r = await step(router, [{ error: { code: 502, message: 'Upstream failed' } }, { choices: [{ finish_reason: 'error', message: { tool_calls: [{ function: { name: 'x', arguments: '{}' } }] } }] }, ok]);
    assert.deepEqual([r.text, r.waits], ['Done.', [2000, 5000]]);
    r = await step(router, [{ error: { code: 403, message: 'Flagged' } }]);
    assert.ok(r.bodies.length === 1 && r.error.noFallback && /Flagged/.test(r.error.message));
    r = await step({ provider: 'openai', model: 'gpt-6-sol' }, [{ status: 'failed', error: { code: 'server_error', message: 'Oops' } }, { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'Done.' }] }] }]);
    assert.deepEqual([r.text, r.waits], ['Done.', [2000]]);
    r = await step({ provider: 'claude' }, [() => new Response('<html>Sign in</html>')]);
    assert.match(r.error.message, /could not be read/);
    assert.equal(r.error.status, 0, 'an unreadable reply is a provider failure, so another provider may answer');
    // A passing failure while the saved thinking level is looked up.
    {
      let lookups = 0;
      global.fetch = async (url) => (String(url).endsWith('/models') ? (lookups++ ? new Response(JSON.stringify({ data: [{ id: 'think', supported_reasoning_efforts: ['high'] }] })) : broken('ECONNRESET')()) : new Response(JSON.stringify(ok)));
      const waits = [];
      const result = await ai.agentStep({ provider: 'custom', baseUrl: 'https://x.test/v1', model: 'think', apiKey: 'f', reasoningEffort: 'high' }, { contents, tools: [] }, async (ms) => { waits.push(ms); });
      assert.deepEqual([result.text, lookups, waits], ['Done.', 2, [2000]]);
    }

    // Output budgets.
    r = await step(router, [ok]);
    assert.deepEqual(r.asked, [8192]);
    r = await step(router, [cut, ok]);
    assert.deepEqual([r.text, r.asked, r.waits], ['Done.', [8192, 24576], []], 'a cut-off reply is asked for again with more room');
    r = await step(router, [cut]);
    assert.ok(/output budget/.test(r.error.message) && r.asked.length === 2, 'then reported');
    r = await step(groq, [cut, ok]);
    assert.deepEqual(r.asked, [1024, 8192], 'Groq starts small');
    r = await step(groq, [cut, http(413, 'Request too large for model on tokens per minute (TPM): Limit 8000')]);
    assert.match(r.error.message, /output budget/, 'only the larger budget was refused: the cut-off reply is reported');
    r = await step(router, [cut], { maxTokens: 1536 });
    assert.deepEqual(r.asked, [1536], 'a budget the caller chose is kept');
    assert.equal((await step(groq, [ok], { maxTokens: 3000 })).asked[0], 3000);
    r = await step({ provider: 'gemini' }, [{ candidates: [{ finishReason: 'MAX_TOKENS' }] }, { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Done.' }] } }] }]);
    assert.deepEqual([r.text, r.asked], ['Done.', [8192, 24576]]);
    r = await step({ provider: 'claude' }, [{ stop_reason: 'model_context_window_exceeded', content: [{ type: 'tool_use', id: 'a', name: 'x', input: {} }] }]);
    assert.ok(r.asked.length === 1 && /truncated/.test(r.error.message), 'a full context is not helped by a larger budget');

    // The model's own maximum, as the services word it.
    for (const [message, expected] of [
      ['max_tokens is too large: 8192. This model supports at most 4096 completion tokens, whereas you provided 8192.', 4096],
      ['max_tokens: 8192 > 5,000, which is the maximum allowed number of output tokens for claude-x-20240307', 5000],
      ['`max_completion_tokens` must be less than or equal to `2048`, the maximum value for `max_completion_tokens`', 2048],
      ['Invalid max_tokens value, the valid range of max_tokens is [1, 6000]', 6000],
      ['maxOutputTokens value of 8192 but the supported range is from 1 (inclusive) to 2049 (exclusive).', 2048],
      ['max_tokens exceeds the maximum for this model', 4096],
      ["This model's maximum context length is 16384 tokens. However, you requested 18192 tokens (10000 in the messages, 8192 in the completion).", 6320],
      ['input length and `max_tokens` exceed context limit: 195000 + 8192 > 200000, decrease input length or `max_tokens`', 4936],
    ]) {
      r = await step(router, [http(400, message), ok]);
      assert.deepEqual([r.text, r.asked], ['Done.', [8192, expected]], message);
    }
    for (const message of ['prompt is too long: 210000 tokens > 200000 maximum', 'Invalid schema for function x', "This model's maximum context length is 8192 tokens. However, you requested 16192 tokens (8000 in the messages, 8192 in the completion)."]) {
      r = await step(router, [http(400, message)]);
      assert.ok(r.asked.length === 1 && r.error.message.includes(message), `not repeated: ${message}`);
    }
    // The maximum is remembered once it worked, and a cut-off reply at the maximum is not asked for again.
    const small = { ...router, model: 'small' };
    await step(small, [http(400, 'supports at most 4096 completion tokens, max_tokens is too large'), ok]);
    assert.deepEqual((await step(small, [cut])).asked, [4096]);
    r = await step(router, [cut, http(400, 'the valid range of max_tokens is [1, 8192]')]);
    assert.ok(/output budget/.test(r.error.message) && r.asked.length === 2);
    r = await step(router, [cut, http(400, 'max_tokens is too large: 24576. This model supports at most 16384 completion tokens'), ok]);
    assert.deepEqual([r.text, r.asked], ['Done.', [8192, 24576, 16384]]);

    // The field that carries the budget.
    const field = (body) => ['max_tokens', 'max_completion_tokens'].filter((name) => name in body).join();
    assert.equal(field((await step({ provider: 'openai', baseUrl: 'https://api.openai.com/v1' }, [ok])).bodies[0]), 'max_completion_tokens');
    for (const cfg of [{ provider: 'openai', baseUrl: 'https://proxy.test/v1' }, router, groq, { provider: 'mistral' }]) assert.equal(field((await step(cfg, [ok])).bodies[0]), 'max_tokens');
    const refusal = "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.";
    const reasoner = { provider: 'custom', baseUrl: 'https://x.test/v1', model: 'reasoner' };
    r = await step(reasoner, [http(400, refusal), ok]);
    assert.deepEqual([r.text, r.bodies.map(field)], ['Done.', ['max_tokens', 'max_completion_tokens']]);
    assert.deepEqual((await step(reasoner, [ok])).bodies.map(field), ['max_completion_tokens'], 'remembered');
    assert.equal((await step({ ...reasoner, model: 'neither' }, [http(400, refusal)])).bodies.length, 2, 'only one swap');
    {
      const bodies = [];
      global.fetch = async (_url, init) => { bodies.push(JSON.parse(init.body)); return bodies.length === 2 ? http(400, refusal)() : new Response(JSON.stringify(ok)); };
      const ask = (cfg) => ai.chat({ apiKey: 'f', ...cfg }, { messages: [{ role: 'user', content: 'Hi' }] });
      assert.equal(await ask({ provider: 'openai', model: 'o-test' }), 'Done.');
      assert.equal(await ask({ ...reasoner, model: 'chat-reasoner' }), 'Done.');
      assert.deepEqual(bodies.map(field), ['max_completion_tokens', 'max_tokens', 'max_completion_tokens'], 'chat() uses the same rule');
    }
    // Stop during a repeat still stops, without another provider.
    {
      const controller = new AbortController(); let calls = 0;
      global.fetch = async () => { calls++; controller.abort(); return new Response(JSON.stringify(cut)); };
      await assert.rejects(withFallback(['groq', 'openrouter'], (provider) => ({ provider, model: 'stop', apiKey: 'f' }), (cfg) => ai.agentStep(cfg, { contents, tools: [], signal: controller.signal })), { name: 'AbortError' });
      assert.equal(calls, 1);
    }
    console.log('provider recovery OK: retries, waits, cut-off replies, output limits, token field');
  } finally { global.fetch = oldFetch; }
})().catch((error) => { console.error(error); process.exitCode = 1; });
