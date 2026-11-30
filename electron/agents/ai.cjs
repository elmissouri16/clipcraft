const extensionAi=require('./extensionAi.cjs');
const { attachImages, openAiParts, anthropicParts } = require('./agentImages.cjs');
// AI provider layer for the CraftAI assistant. Runs only in the main process so API keys never reach the UI.
// chat() takes plain messages and returns text; tool calling is added on top of this later.
const GEMINI_BASE = 'https://generativelanguage.googleapis.com';
// Providers are rows of shared/providers.json over four wire protocols (providers.cjs): the OpenAI chat
// API (OpenAI, Groq, OpenRouter, xAI, Mistral, DeepSeek, Custom), Anthropic, Gemini and Ollama.
const providers = require('./providers.cjs');
const { openAiLike } = providers;
const OLLAMA_DEFAULT = 'http://localhost:11434';
const localAgents = require('./localAgents.cjs');
const thinking = require('./thinking.cjs');
const { createHash } = require('node:crypto');
const capabilityCache = new Map();

// A deliberately blank SDK model means "use the CLI default", even when a
// different model was saved before opening Settings. API blank-field behavior
// continues to use the saved/default model.
function resolveDraft(saved, draft = {}) {
  const model = localAgents.isProvider(saved.provider) && draft.model !== undefined
    ? String(draft.model || '').trim() : (draft.model || '').trim() || saved.model;
  const baseUrl = typeof draft.baseUrl === 'string' ? draft.baseUrl.trim().replace(/\/+$/, '') : saved.baseUrl;
  const origin = providers.credentialOrigin(saved.provider, baseUrl);
  const sameOrigin = origin !== null && origin === providers.credentialOrigin(saved.provider, saved.baseUrl);
  return {
    provider: saved.provider,
    model,
    reasoningEffort: model === saved.model ? saved.reasoningEffort || ''
      : typeof saved.reasoningEfforts?.[model] === 'string' ? saved.reasoningEfforts[model] : '',
    baseUrl,
    apiKey: (typeof draft.apiKey === 'string' ? draft.apiKey.trim() : '') || (sameOrigin ? saved.apiKey : ''),
    executablePath: draft.executablePath !== undefined ? String(draft.executablePath).trim() : saved.executablePath,
    webResearch: typeof draft.webResearch === 'boolean' ? draft.webResearch : saved.webResearch,
  };
}

// The chat-completions base URL for an OpenAI-like provider, or a clear error.
function openAiBase(cfg) {
  const base = (cfg.baseUrl || '').replace(/\/+$/, '');
  if (cfg.provider === 'ollama') {
    const root = base || OLLAMA_DEFAULT;
    return root.endsWith('/v1') ? root : `${root}/v1`;
  }
  if (base) return base;
  if (openAiLike(cfg.provider) && providers.baseUrlOf(cfg.provider)) return providers.baseUrlOf(cfg.provider);
  throw new AiError('The Custom provider needs the address of the service. Set it in Settings (for example https://api.example.com/v1).', 0);
}
const VERTEX_EXPRESS_BASE = 'https://aiplatform.googleapis.com';

// Server-side "busy / overloaded" answers worth retrying.
const BUSY = [500, 502, 503, 504];

const redact = (text, key) => (key ? String(text).split(key).join('***') : String(text));

class AiError extends Error {
  constructor(message, status, link, short, linkLabel, suggestModel) {
    super(message);
    this.status = status;
    this.link = link; // a help page the UI can offer to open
    this.short = short; // one-line reason, used when several endpoints were tried
    this.linkLabel = linkLabel; // button text for the link (the UI has a default)
    this.suggestModel = suggestModel; // a replacement model id proposed by the service
  }
}

const FREE_KEY_URL = 'https://aistudio.google.com/app/apikey';

// People often type the display name ("Gemini 3.7 Flash"); the API wants the id ("gemini-3.7-flash").
function normalizeModel(provider, model) {
  const m = (model || '').trim();
  if (provider !== 'gemini') return m;
  return m.replace(/^models\//i, '').toLowerCase().replace(/\s+/g, '-');
}

async function fetchWithProviderKey(url, options) {
  let target = new URL(url);
  const origin = target.origin;
  const redirects = new Set([301, 302, 303, 307, 308]);
  for (let hops = 0; ; hops++) {
    const response = await fetch(target.href, { ...options, redirect: 'manual' });
    const location = redirects.has(response.status) && response.headers?.get('location');
    if (!location) return response;
    await response.body?.cancel();
    const next = new URL(location, target);
    if (next.origin !== origin || next.username || next.password) throw Error('The provider redirected the request to a different origin.');
    if (hops >= 4) throw Error('The provider returned too many redirects.');
    if (options.method === 'POST' && [301, 302, 303].includes(response.status)) {
      const headers = new Headers(options.headers);
      headers.delete('content-type');
      options = { ...options, method: 'GET', body: undefined, headers };
    }
    target = next;
  }
}

async function http(url, { headers, body, timeoutMs = 45000, signal }, key) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let res, raw;
  try {
    const request = {
      method: body ? 'POST' : 'GET',
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
      signal: signal ? AbortSignal.any([ctl.signal, signal]) : ctl.signal,
    };
    res = await (key ? fetchWithProviderKey(url, request) : fetch(url, request));
    raw = await res.text();
  } catch (e) {
    if (signal?.aborted) throw Object.assign(new Error('Stopped.'), { name: 'AbortError' });
    const why = e.name === 'AbortError' ? 'timed out' : redact(e.cause?.code || e.message, key);
    throw new AiError(`Could not reach the AI service (${why}). Check your internet connection or the address in Settings.`, 0);
  } finally {
    clearTimeout(timer);
  }
  let json = null;
  try {
    json = JSON.parse(raw);
  } catch {
    // not JSON
  }
  if (!res.ok) {
    const detail = redact(json?.error?.message || json?.error?.status || json?.message || raw.slice(0, 200), key);
    // A retired model: Google names the replacement in the message ("...use models/gemini-3.8-flash...").
    const suggested = res.status === 404 && /no longer available/i.test(detail) ? (detail.match(/use\s+models\/([A-Za-z0-9._-]+)/i) || [])[1] : undefined;
    if (suggested) {
      throw new AiError(
        `This model is no longer available to new accounts. Google suggests "${suggested}" instead.`,
        res.status, undefined, `model retired, use ${suggested}`, undefined, suggested,
      );
    }
    // Vertex AI needs a billing account; the free AI Studio keys do not.
    if (/requires billing|enable billing|billing (?:account|to be enabled)/i.test(detail)) {
      throw new AiError(
        'This Google key belongs to a project that needs billing (a payment card). You do not need that: create a free key in Google AI Studio (it starts with AIza) and use it instead.',
        res.status, FREE_KEY_URL, 'this project needs billing', 'Get a free key (AI Studio)',
      );
    }
    // Google answers "API not enabled" with the exact page where it can be switched on.
    const link = (detail.match(/https:\/\/console\.(?:developers|cloud)\.google\.com\/[^\s"')]+/) || [])[0];
    if (link && /has not been used|is disabled|SERVICE_DISABLED/i.test(`${detail} ${json?.error?.status || ''}`)) {
      throw new AiError(
        'Google says the service behind this key is not switched on yet. Open the page, press "Enable", wait about 2 minutes, then test again. ' +
        'Easier option: create a free key in Google AI Studio (it starts with AIza) and use that instead.',
        res.status, link, "the API is not switched on for this key's project",
      );
    }
    throw new AiError(explain(res.status, detail), res.status, undefined, `HTTP ${res.status}: ${detail.replace(/\s+/g, ' ').slice(0, 160)}`);
  }
  return json;
}

function explain(status, detail) {
  if (status === 401 || status === 403) return `The AI service rejected the key (HTTP ${status}). Check that the key is correct, active and allowed to use this model. ${detail}`.trim();
  if (status === 404) return `Model or address not found (HTTP 404). Check the model name in Settings. ${detail}`.trim();
  if (status === 429) return `Rate limit or quota reached (HTTP 429). Wait a moment or check your plan. ${detail}`.trim();
  if (BUSY.includes(status)) return `The AI service is busy or overloaded (HTTP ${status}). It is on the service side and usually passes soon: try again in a moment, or pick another model in Settings. ${detail}`.trim();
  return `The AI service returned an error (HTTP ${status}). ${detail}`.trim();
}

const textOf = (parts) => (parts || []).map((p) => p.text || '').join('');

async function modelCapabilities(cfg, { refresh = false, signal } = {}) {
  if(extensionAi.isExtension(cfg.provider))return extensionAi.get().capabilities(cfg,{signal});
  if (signal?.aborted) throw Object.assign(new Error('Stopped.'), { name: 'AbortError' });
  const model = normalizeModel(cfg.provider, cfg.model);
  const key = createHash('sha256').update(JSON.stringify([cfg.provider, model, cfg.baseUrl, cfg.executablePath, cfg.apiKey])).digest('hex');
  const cached = capabilityCache.get(key);
  if (!refresh && cached && Date.now() - cached.time < 180000) return cached.value;
  const result = { ok: true, model, reasoningEfforts: [], source: 'unavailable' };
  if (!model) return { ...result, note: 'Choose a specific model to see its allowed thinking levels.' };
  try {
    const base = (cfg.baseUrl || '').replace(/\/+$/, '');
    if (localAgents.isProvider(cfg.provider)) {
      const catalog = await localAgents.listModels(cfg, { signal, refresh });
      if (!catalog.ok) return catalog;
      result.reasoningEfforts = catalog.modelCapabilities?.[model]?.reasoningEfforts || [];
      result.source = 'installed agent';
    } else if (cfg.provider === 'ollama') {
      const root = (base || OLLAMA_DEFAULT).replace(/\/v1$/, '');
      const entry = await http(`${root}/api/show`, { body: { model }, timeoutMs: 10000, signal });
      result.values = Object.create(null);
      for (const value of entry.thinking?.values || []) {
        if (typeof value === 'boolean') result.values[value ? 'on' : 'off'] = value;
        else if (typeof value === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(value)) result.values[value] = value;
      }
      // A false-only model has no selectable reasoning behavior.
      result.reasoningEfforts = Object.keys(result.values).some((level) => level !== 'off') ? Object.keys(result.values) : [];
      result.source = 'model metadata';
    } else {
      const documented = thinking.documentedLevels(cfg.provider, model);
      let entry;
      if (cfg.apiKey) {
        if (cfg.provider === 'claude') {
          entry = await http(`${base || 'https://api.anthropic.com'}/v1/models/${encodeURIComponent(model)}`, {
            headers: { 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01' }, timeoutMs: 10000, signal }, cfg.apiKey);
        } else if (cfg.provider === 'gemini') {
          entry = await http(`${base || GEMINI_BASE}/v1beta/models/${encodeURIComponent(model)}`, {
            headers: { 'x-goog-api-key': cfg.apiKey }, timeoutMs: 10000, signal }, cfg.apiKey);
        } else if (openAiLike(cfg.provider)) {
          const catalog = await http(`${openAiBase(cfg)}/models`, { headers: { authorization: `Bearer ${cfg.apiKey}`, ...providers.headers(cfg.provider) }, timeoutMs: 10000, signal }, cfg.apiKey);
          entry = (catalog?.data || []).find((item) => item.id === model);
        }
      }
      const hasMetadata = cfg.provider === 'claude' ? !!entry?.capabilities?.effort
        : Array.isArray(entry?.reasoning?.supported_efforts) || Array.isArray(entry?.supported_reasoning_efforts) || Array.isArray(entry?.supportedThinkingLevels);
      const officialBase = providers.baseUrlOf(cfg.provider) || undefined; // documented levels apply to the service itself, not a proxy
      if (hasMetadata) {
        result.reasoningEfforts = thinking.metadataLevels(cfg.provider, entry);
        result.source = 'model metadata';
      } else if (documented.length && (!base || base === officialBase)) {
        result.reasoningEfforts = documented;
        result.source = 'documented model capabilities';
      }
    }
    if (!result.reasoningEfforts.length) result.note = 'No supported thinking levels were reported for this model. Default is available.';
    if (capabilityCache.size >= 100) capabilityCache.delete(capabilityCache.keys().next().value);
    capabilityCache.set(key, { time: Date.now(), value: result });
    return result;
  } catch (error) {
    if (signal?.aborted) throw Object.assign(new Error('Stopped.'), { name: 'AbortError' });
    return { ok: false, model, error: redact(error.message, cfg.apiKey) };
  }
}

async function selectedThinking(cfg, signal) {
  if (!cfg.reasoningEffort) return null;
  const capability = await modelCapabilities(cfg, { signal });
  if (!capability.ok) throw new AiError(`Could not verify the saved thinking level. ${capability.error}`, 0);
  if (!capability.reasoningEfforts.includes(cfg.reasoningEffort)) throw new AiError('The saved thinking level is not supported by this model. Choose an allowed level or Default in the model picker.', 0);
  return capability;
}

const openAiThinking = (cfg) => cfg.reasoningEffort
  ? providers.reasoningField(cfg.provider) === 'reasoning.effort' ? { reasoning: { effort: cfg.reasoningEffort } } : { reasoning_effort: cfg.reasoningEffort }
  : reasoning(cfg.model);

// One Gemini generateContent call. Tries the endpoint that matches the key type, then the other one.
// cfg: { apiKey, model (already normalised), baseUrl, vertexBase?, studioBase? }; body: the request JSON.
async function geminiGenerate(cfg, body, timeoutMs, signal) {
  const { apiKey, model } = cfg;
  const base = (cfg.baseUrl || '').replace(/\/+$/, '');
  // Keys starting with "AQ." are Vertex AI express keys; they use another endpoint than AI Studio keys.
  const vertexFirst = /^AQ\./.test(apiKey);
  const vertex = { label: 'Vertex AI', run: () => http(`${cfg.vertexBase || base || VERTEX_EXPRESS_BASE}/v1/publishers/google/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`, { body, timeoutMs, signal }, apiKey) };
  const studio = { label: 'Google AI Studio (Gemini API)', run: () => http(`${cfg.studioBase || base || GEMINI_BASE}/v1beta/models/${model}:generateContent`, { headers: { 'x-goog-api-key': apiKey }, body, timeoutMs, signal }, apiKey) };
  const candidates = vertexFirst ? [vertex, studio] : [studio, vertex];
  const attempts = cfg.allowEndpointFallback === false ? candidates.slice(0, 1) : candidates;
  const failures = [];
  for (const a of attempts) {
    try {
      return await a.run();
    } catch (e) {
      failures.push({ label: a.label, e });
      // A custom address is used as given. Only a key/endpoint mismatch is worth trying the other endpoint for.
      // A 404 means the key was accepted and the model is the problem, so it is reported as is; so is a 400 that
      // is about the request rather than the key.
      if (base || cfg.allowEndpointFallback === false || !keyRefused(e)) throw e;
    }
  }
  // Both endpoints refused the key: say what each one answered so the real cause is visible.
  const link = failures.map((f) => f.e.link).find(Boolean);
  const lines = failures.map((f) => `• ${f.label}: ${f.e.short || f.e.message}`).join('\n');
  const advice = link
    ? '\nIf you just enabled the API, wait about 2 minutes and test again. Easier option: create a key in Google AI Studio (it starts with AIza).'
    : '\nCheck that the whole key was pasted. The easiest key is a free one from Google AI Studio (it starts with AIza).';
  throw new AiError(`Google did not accept this key on either endpoint.\n${lines}${advice}`, failures[0].e.status, link);
}

// cfg: { provider, model, baseUrl, apiKey }; messages: [{ role: 'user' | 'assistant', content }]; system: string.
async function chat(cfg, { system = '', messages, maxTokens = 1024, timeoutMs, signal, serviceScope }) {
  if(extensionAi.isExtension(cfg.provider))return extensionAi.get().chat(cfg,{system,messages,maxTokens,timeoutMs,signal,serviceScope});
  if (signal?.aborted) throw Object.assign(new Error('Stopped.'), { name: 'AbortError' });
  if (localAgents.isProvider(cfg.provider)) {
    if (cfg.reasoningEffort) await selectedThinking(cfg, signal);
    return localAgents.chat(cfg, { system, messages, timeoutMs, signal });
  }
  const { provider, apiKey } = cfg;
  const model = normalizeModel(provider, cfg.model);
  const base = (cfg.baseUrl || '').replace(/\/+$/, '');
  if (provider !== 'ollama' && providers.byId(provider)?.needsKey!==false && !apiKey) throw new AiError('No API key saved for this provider. Add it in Settings.', 0);
  const capability = await selectedThinking(cfg, signal);
  if (thinking.usesResponses(cfg)) {
    const result = await responsesAgentStep(cfg, { system, contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })), tools: [], maxTokens, timeoutMs, signal });
    return result.text;
  }

  if (provider === 'gemini') {
    const body = {
      contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
      generationConfig: { maxOutputTokens: maxTokens, ...(capability ? { thinkingConfig: { thinkingLevel: cfg.reasoningEffort.toUpperCase() } } : {}) },
    };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    const j = await geminiGenerate({ ...cfg, model }, body, timeoutMs, signal);
    return textOf(j?.candidates?.[0]?.content?.parts);
  }

  if (provider === 'ollama') {
    const j = await http(`${(base || OLLAMA_DEFAULT).replace(/\/v1$/, '')}/api/chat`, {
      body: { model, stream: false, options: { num_predict: maxTokens }, ...(capability ? { think: capability.values[cfg.reasoningEffort] } : {}), messages: [...(system ? [{ role: 'system', content: system }] : []), ...messages] },
      timeoutMs: timeoutMs || 120000, signal,
    });
    return j?.message?.content || '';
  }

  if (openAiLike(provider)) {
    const j = await http(`${openAiBase(cfg)}/chat/completions`, {
      headers: { ...(apiKey?{authorization: `Bearer ${apiKey}`} : {}), ...providers.headers(provider) },
      body: { model, max_tokens: maxTokens, ...openAiThinking(cfg), messages: [...(system ? [{ role: 'system', content: system }] : []), ...messages] },
      timeoutMs, signal,
    }, apiKey);
    return j?.choices?.[0]?.message?.content || '';
  }

  if (provider === 'claude') {
    const j = await http(`${base || 'https://api.anthropic.com'}/v1/messages`, {
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: { model, max_tokens: capability ? Math.max(maxTokens, 8192) : maxTokens, ...(capability ? { output_config: { effort: cfg.reasoningEffort } } : {}), ...(system ? { system } : {}), messages },
      timeoutMs, signal,
    }, apiKey);
    return textOf(j?.content);
  }

  throw new AiError(`Unknown provider: ${provider}`, 0);
}

// One step of a tool-calling conversation. `contents` is the Gemini conversation (kept by the caller and passed
// back unchanged, including any hidden reasoning fields the model returned). `tools` is a list of
// { name, description, parameters } function declarations.
// Returns { content, text, calls: [{ name, args }] }; `content` must be appended to the conversation.
// A rate limit (HTTP 429, e.g. Groq's free tier: a few thousand tokens per minute) or a busy service (500, 502,
// 503 "high demand", 504) is waited out and retried: the wait the service names ("try again in 10.7s"), else 2,
// 5 then 10 seconds, up to about a minute in all.
// Only a structurally broken call (not an object, no name, no arguments object) ends the step here. A call
// that fails its schema or names a tool that is not loaded goes back to the model with the reason
// (runAgent.js validates every call before any runs), so the model can correct it.
async function checkedStep(result) {
  for (const call of result.calls || []) {
    const named = call !== null && typeof call === 'object' && typeof call.name === 'string' && call.name;
    if (!named || call.args === null || typeof call.args !== 'object' || Array.isArray(call.args)) {
      throw new AiError(`Invalid ${named ? call.name : 'tool'} call: tool calls require a name and an arguments object. No tools from this response were executed.`, 0);
    }
  }
  return result;
}
// A reply with neither text nor tool calls: the provider blocked or dropped the answer. It is reported with the
// provider's reason instead of reading as a finished answer, and never moves the request to another provider.
const emptyReply = (reason) => Object.assign(new AiError(`The AI returned an empty reply${reason ? ` (${reason})` : ''}. Nothing from this reply was applied. Try rephrasing the request or choose another model.`, 0), { noFallback: true });
// Gemini 3 checks a thought signature on the first function call of each model step in the current turn.
// Steps the host adds (critique_edit, inspect_frames) or that came from another provider have none, so they
// carry Google's documented placeholder; signatures the model returned are kept as they are.
const PLACEHOLDER_SIGNATURE = 'skip_thought_signature_validator';
function signedForGemini(contents) {
  return (contents || []).map((turn) => {
    if (turn?.role !== 'model' || !Array.isArray(turn.parts)) return turn;
    const calls = turn.parts.filter((part) => part?.functionCall);
    if (!calls.length || calls.some((part) => part.thoughtSignature)) return turn;
    const first = turn.parts.indexOf(calls[0]);
    return { ...turn, parts: turn.parts.map((part, i) => (i === first ? { ...part, thoughtSignature: PLACEHOLDER_SIGNATURE } : part)) };
  });
}
// A Google answer that means the key itself was refused (wrong key type for the endpoint): only then is the
// other endpoint worth trying. Other 400s (a bad request body, a missing signature) are reported as they are.
const keyRefused = (e) => [401, 403].includes(e.status) || (e.status === 400 && /api[ _-]?key|API_KEY_INVALID|credential|unauthenticated|authenticat/i.test(`${e.message} ${e.short || ''}`));

async function agentStep(cfg, opts, sleep = (ms) => new Promise((r) => setTimeout(r, ms))) {
  if(extensionAi.isExtension(cfg.provider))return checkedStep(await extensionAi.get().generate(cfg,{...opts,contents:attachImages(opts.contents||[],opts.images)}));
  if (opts.signal?.aborted) throw Object.assign(new Error('Stopped.'), { name: 'AbortError' });
  if (localAgents.isProvider(cfg.provider)) {
    if (cfg.reasoningEffort) await selectedThinking(cfg, opts.signal);
    if (opts.signal?.aborted) throw Object.assign(new Error('Stopped.'), { name: 'AbortError' });
    return checkedStep(await localAgents.agentStep(cfg, opts));
  }
  opts = { ...opts, contents: attachImages(opts.contents || [], opts.images) };
  let waited = 0;
  for (let attempt = 0; ; attempt++) {
    if (opts.signal?.aborted) throw Object.assign(new Error('Stopped.'), { name: 'AbortError' });
    try {
      return checkedStep(await agentStepOnce(cfg, opts));
    } catch (e) {
      const retryable = e.status === 429 || BUSY.includes(e.status);
      const m = /(?:try again|retry) in ([\d.]+)\s*(ms|s)\b/i.exec(e.message);
      const ms = m ? Number(m[1]) * (m[2].toLowerCase() === 'ms' ? 1 : 1000) + 500 : e.status === 429 ? 8000 : [2000, 5000, 10000][attempt] || 10000;
      if (!retryable || attempt >= 3 || waited + ms > 65000) {
        if (BUSY.includes(e.status) && attempt > 0) {
          throw new AiError(`The AI service is overloaded right now (HTTP ${e.status}); it still failed after ${attempt + 1} tries. `
            + 'This is on the service side and usually passes in a few minutes. Try again later, or pick another model in Settings (a "lite" or smaller model is often less busy).', e.status);
        }
        throw e;
      }
      waited += ms;
      await new Promise((resolve, reject) => {
        const abort = () => { cleanup(); reject(Object.assign(new Error('Stopped.'), { name: 'AbortError' })); };
        const cleanup = () => opts.signal?.removeEventListener('abort', abort);
        opts.signal?.addEventListener('abort', abort, { once: true });
        if (opts.signal?.aborted) { abort(); return; }
        Promise.resolve().then(() => sleep(ms)).then(value => { cleanup(); resolve(value); }, error => { cleanup(); reject(error); });
      });
    }
  }
}

async function agentStepOnce(cfg, { system, contents, tools, maxTokens = 2048, timeoutMs = 90000, signal }) {
  if (thinking.usesResponses(cfg)) return responsesAgentStep(cfg, { system, contents, tools, maxTokens, timeoutMs, signal });
  // Groq counts max_tokens in its per-minute budget: ask for what a step needs (a tool call or a short answer).
  // Other vendors keep the full budget: reasoning models (xAI, DeepSeek) spend part of it on thinking.
  if (openAiLike(cfg.provider) || cfg.provider === 'ollama') return openaiAgentStep(cfg, { system, contents, tools, maxTokens: cfg.provider === 'groq' ? Math.min(maxTokens, 1024) : maxTokens, timeoutMs, signal });
  if (cfg.provider === 'claude') return anthropicAgentStep(cfg, { system, contents, tools, maxTokens, timeoutMs, signal });
  if (cfg.provider !== 'gemini') {
    throw new AiError('Unknown AI provider. Choose one in Settings.', 0);
  }
  if (!cfg.apiKey) throw new AiError('No API key saved for Google Gemini. Add it in Settings.', 0);
  const capability = await selectedThinking(cfg, signal);
  const body = {
    contents: signedForGemini(contents),
    tools: [{ functionDeclarations: tools }],
    generationConfig: { maxOutputTokens: maxTokens, ...(capability ? { thinkingConfig: { thinkingLevel: cfg.reasoningEffort.toUpperCase() } } : {}) },
  };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  const j = await geminiGenerate({ ...cfg, model: normalizeModel('gemini', cfg.model) }, body, timeoutMs, signal);
  const cand = j?.candidates?.[0];
  if (cand?.finishReason === 'MAX_TOKENS') throw new AiError('The model exhausted its output budget and the response was truncated. No tools from this response were executed.', 0);
  const content = cand?.content;
  const parts = Array.isArray(content?.parts) ? content.parts : [];
  const calls = parts.filter((x) => x.functionCall).map((x) => ({ name: x.functionCall.name, args: Object.hasOwn(x.functionCall, 'args') ? x.functionCall.args : {} }));
  const text = parts.filter((x) => x.text && !x.thought).map((x) => x.text).join('');
  if (!calls.length && !text.trim()) {
    const reason = j?.promptFeedback?.blockReason ? `request blocked: ${j.promptFeedback.blockReason}` : cand?.finishReason && cand.finishReason !== 'STOP' ? cand.finishReason : cand ? 'no content' : 'no candidates';
    throw emptyReply(`Google Gemini: ${reason}`);
  }
  if (!content.role) content.role = 'model';
  return { content, text, calls };
}

// ---- Tool calling through the OpenAI chat API (Groq, OpenAI-compatible services) ----
// The agent keeps its conversation in Gemini's format; it is translated both ways here, so the rest of CraftAI
// does not depend on the provider.

// Reasoning models (gpt-oss on Groq) think before answering and those tokens count in max_tokens: keep the
// thinking short so short answers and tool calls are not cut off.
const reasoning = (model) => (/gpt-oss/i.test(model || '') ? { reasoning_effort: 'low' } : {});

// Gemini schema types are upper case (OBJECT, STRING...); JSON Schema wants lower case.
function toJsonSchema(s) {
  if (Array.isArray(s)) return s.map(toJsonSchema);
  if (!s || typeof s !== 'object') return s;
  const out = {};
  for (const [k, v] of Object.entries(s)) out[k] = k === 'type' && typeof v === 'string' ? v.toLowerCase() : toJsonSchema(v);
  return out;
}

// Gemini contents -> OpenAI messages. Tool calls get ids from their place in the conversation; the answers that
// follow a model turn are matched to its calls in order (CraftAI answers every call, in order).
function toOpenAiMessages(system, contents) {
  const msgs = system ? [{ role: 'system', content: system }] : [];
  let lastIds = [];
  // Replayed ids: nine letters or digits, which every openai-protocol vendor accepts (Mistral takes no other shape).
  const toolCallId = (turn, k) => `c${String(turn).padStart(5, '0')}${String(k).padStart(3, '0')}`.slice(0, 9);
  contents.forEach((c, i) => {
    const parts = c.parts || [];
    if (c.role === 'model') {
      const text = parts.filter((p) => p.text && !p.thought).map((p) => p.text).join('');
      const calls = parts.filter((p) => p.functionCall);
      lastIds = calls.map((_, k) => toolCallId(i, k));
      const m = { role: 'assistant', content: text || (calls.length ? null : '') };
      if (calls.length) {
        m.tool_calls = calls.map((p, k) => ({ id: lastIds[k], type: 'function', function: { name: p.functionCall.name, arguments: JSON.stringify(p.functionCall.args || {}) } }));
      }
      msgs.push(m);
      return;
    }
    const answers = parts.filter((p) => p.functionResponse);
    answers.forEach((p, k) => msgs.push({ role: 'tool', tool_call_id: lastIds[k] || toolCallId(i, k), content: JSON.stringify(p.functionResponse.response ?? {}) }));
    const text = parts.filter((p) => p.text).map((p) => p.text).join('');
    if (text || !answers.length || parts.some(p => p.inlineData)) msgs.push({ role: 'user', content: parts.some(p => p.inlineData) ? openAiParts(parts) : text });
  });
  return msgs;
}

// Reasoning models use Responses so effort and function tools can coexist.
// Replay the provider's opaque reasoning items only with the same model.
function toResponsesInput(contents, model) {
  const input = [];
  let lastIds = [];
  contents.forEach((turn, index) => {
    if (turn.role === 'model') {
      if (turn.openaiModel === model && Array.isArray(turn.openaiResponseItems)) {
        input.push(...turn.openaiResponseItems);
        lastIds = turn.openaiResponseItems.filter((item) => item.type === 'function_call').map((item) => item.call_id);
        return;
      }
      const text = (turn.parts || []).filter((part) => part.text && !part.thought).map((part) => part.text).join('');
      if (text) input.push({ role: 'assistant', content: text });
      const calls = (turn.parts || []).filter((part) => part.functionCall);
      lastIds = calls.map((_, k) => `call_${index}_${k}`);
      calls.forEach((part, k) => input.push({ type: 'function_call', call_id: lastIds[k], name: part.functionCall.name, arguments: JSON.stringify(part.functionCall.args || {}) }));
      return;
    }
    const parts = turn.parts || [];
    parts.filter((part) => part.functionResponse).forEach((part, k) => input.push({ type: 'function_call_output', call_id: lastIds[k] || `call_${index}_${k}`, output: JSON.stringify(part.functionResponse.response ?? {}) }));
    const text = parts.filter((part) => part.text).map((part) => part.text).join('');
    if (text || parts.some(p => p.inlineData)) input.push({ role: 'user', content: parts.some(p => p.inlineData)
      ? parts.filter(p => p.text || p.inlineData).map(p => p.inlineData ? { type: 'input_image', image_url: `data:${p.inlineData.mimeType};base64,${p.inlineData.data}`, detail: 'auto' } : { type: 'input_text', text: p.text }) : text });
  });
  return input;
}

async function responsesAgentStep(cfg, { system, contents, tools, maxTokens = 2048, timeoutMs, signal }) {
  if (!cfg.apiKey) throw new AiError('No API key saved for this provider. Add it in Settings.', 0);
  const capability = await selectedThinking(cfg, signal);
  const j = await http(`${openAiBase(cfg)}/responses`, {
    headers: { authorization: `Bearer ${cfg.apiKey}` },
    body: { model: cfg.model, store: false, instructions: system || '', input: toResponsesInput(contents, cfg.model),
      max_output_tokens: Math.max(8192, maxTokens), include: ['reasoning.encrypted_content'],
      ...(capability ? { reasoning: { effort: cfg.reasoningEffort } } : {}),
      ...(tools.length ? { tools: tools.map((tool) => ({ type: 'function', name: tool.name, description: tool.description, parameters: toJsonSchema(tool.parameters), strict: false })) } : {}),
    }, timeoutMs, signal,
  }, cfg.apiKey);
  if (j.error || j.status === 'failed') throw new AiError(j.error?.message || 'The reasoning request failed.', 0);
  if (j.status === 'incomplete') throw new AiError('The model response was incomplete. No tools from this response were executed.', 0);
  const items = j.output || [];
  const calls = items.filter((item) => item.type === 'function_call').map((item) => {
    try { return { name: item.name, args: JSON.parse(item.arguments === undefined ? '{}' : item.arguments) }; }
    catch { throw new AiError(`Invalid JSON arguments for ${item.name}. No tools from this response were executed.`, 0); }
  });
  const text = items.filter((item) => item.type === 'message').flatMap((item) => item.content || []).filter((part) => part.type === 'output_text').map((part) => part.text).join('');
  if (!text.trim() && !calls.length) throw emptyReply(`${providers.byId(cfg.provider)?.short || cfg.provider}: ${items.flatMap((item) => item.content || []).find((part) => part.type === 'refusal')?.refusal?.slice(0, 300) || 'no content'}`);
  return { text, calls, content: { role: 'model', parts: [...(text ? [{ text }] : []), ...calls.map((call) => ({ functionCall: call }))],
    openaiModel: cfg.model, openaiResponseItems: items } };
}

async function ollamaAgentStep(cfg, { system, contents, tools, maxTokens, timeoutMs, signal }, capability) {
  const base = (cfg.baseUrl || OLLAMA_DEFAULT).replace(/\/+$/, '').replace(/\/v1$/, '');
  const callNames = new Map();
  const messages = toOpenAiMessages(system, contents).map((message) => {
    if (message.tool_calls) return { ...message, tool_calls: message.tool_calls.map((call) => {
      callNames.set(call.id, call.function.name);
      return { function: { ...call.function, arguments: JSON.parse(call.function.arguments || '{}') } };
    }) };
    if (message.role === 'tool') {
      const { tool_call_id, ...rest } = message;
      return { ...rest, tool_name: callNames.get(tool_call_id) };
    }
    if (Array.isArray(message.content)) return { ...message, content: message.content.filter(p => p.type === 'text').map(p => p.text).join(''), images: message.content.filter(p => p.type === 'image_url').map(p => p.image_url.url.split(',')[1]) };
    return message;
  });
  const j = await http(`${base}/api/chat`, { body: {
    model: cfg.model, stream: false, think: capability.values[cfg.reasoningEffort], options: { num_predict: maxTokens },
    messages,
    tools: tools.map((tool) => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: toJsonSchema(tool.parameters) } })),
  }, timeoutMs, signal });
  if (j.done_reason === 'length') throw new AiError('The model exhausted its output budget and the response was truncated. No tools from this response were executed.', 0);
  const message = j.message || {};
  const calls = (message.tool_calls || []).map((call) => ({ name: call.function.name,
    args: typeof call.function.arguments === 'string' ? JSON.parse(call.function.arguments) : Object.hasOwn(call.function, 'arguments') ? call.function.arguments : {} }));
  const text = message.content || '';
  if (!text && !calls.length) throw new AiError(j.done_reason === 'length'
    ? 'The model used its output budget before answering. Choose a lower thinking level or retry a smaller request.'
    : 'The model returned no answer or editor tool calls. Try again or choose another model.', 0);
  return { text, calls, content: { role: 'model', parts: [...(text ? [{ text }] : []), ...calls.map((call) => ({ functionCall: call }))] } };
}

async function openaiAgentStep(cfg, { system, contents, tools, maxTokens, timeoutMs, signal }) {
  if (!cfg.apiKey && cfg.provider !== 'ollama' && providers.byId(cfg.provider)?.needsKey!==false) throw new AiError('No API key saved for this provider. Add it in Settings.', 0);
  const base = openAiBase(cfg);
  const capability = await selectedThinking(cfg, signal);
  if (cfg.provider === 'ollama' && capability) return ollamaAgentStep(cfg, { system, contents, tools, maxTokens, timeoutMs, signal }, capability);
  const j = await http(`${base}/chat/completions`, {
    headers: { ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}), ...providers.headers(cfg.provider) },
    body: {
      model: normalizeModel(cfg.provider, cfg.model),
      max_tokens: maxTokens,
      ...openAiThinking(cfg),
      messages: toOpenAiMessages(system, contents),
      tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: toJsonSchema(t.parameters) } })),
      tool_choice: 'auto',
    },
    timeoutMs,
    signal,
  }, cfg.apiKey);
  const finish = j?.choices?.[0]?.finish_reason;
  if (finish === 'length') throw new AiError('The model exhausted its output budget and the response was truncated. No tools from this response were executed. Retry a smaller request.', 0);
  const msg = j?.choices?.[0]?.message || {};
  if (finish === 'content_filter' || (!msg.tool_calls?.length && !String(msg.content || '').trim())) {
    throw emptyReply(`${providers.byId(cfg.provider)?.short || cfg.provider}: ${typeof msg.refusal === 'string' && msg.refusal.trim() ? `refused: ${msg.refusal.trim().slice(0, 300)}` : finish || (j?.choices?.length ? 'no content' : 'no choices')}`);
  }
  const calls = (msg.tool_calls || []).map((tc) => {
    let args = {};
    try {
      args = tc.function.arguments === undefined ? {} : JSON.parse(tc.function.arguments);
    } catch {
      throw new AiError(`Invalid JSON arguments for ${tc.function.name}. No tools from this response were executed.`, 0);
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new AiError(`Invalid arguments object for ${tc.function.name}.`, 0);
    return { name: tc.function.name, args };
  });
  const text = msg.content || '';
  const parts = [...(text ? [{ text }] : []), ...calls.map((c) => ({ functionCall: { name: c.name, args: c.args } }))];
  return { content: { role: 'model', parts: parts.length ? parts : [{ text: '' }] }, text, calls };
}

// ---- Tool calling through the Anthropic messages API (Claude) ----
// Same contract as the other adapters: the conversation stays in Gemini format in the caller.
function toAnthropicMessages(system, contents, model) {
  const messages = [];
  let lastIds = [];
  contents.forEach((c, i) => {
    const parts = c.parts || [];
    if (c.role === 'model') {
      if (model && c.anthropicModel === model && Array.isArray(c.anthropicBlocks)) {
        messages.push({ role: 'assistant', content: c.anthropicBlocks });
        lastIds = c.anthropicBlocks.filter((block) => block.type === 'tool_use').map((block) => block.id);
        return;
      }
      const blocks = [];
      const text = parts.filter((x) => x.text && !x.thought).map((x) => x.text).join('');
      if (text) blocks.push({ type: 'text', text });
      const calls = parts.filter((x) => x.functionCall);
      lastIds = calls.map((_, k) => `toolu_${i}_${k}`);
      calls.forEach((x, k) => blocks.push({ type: 'tool_use', id: lastIds[k], name: x.functionCall.name, input: x.functionCall.args || {} }));
      messages.push({ role: 'assistant', content: blocks.length ? blocks : [{ type: 'text', text: '' }] });
      return;
    }
    const blocks = [];
    parts.filter((x) => x.functionResponse).forEach((x, k) => blocks.push({
      type: 'tool_result', tool_use_id: lastIds[k] || `toolu_${i}_${k}`,
      content: JSON.stringify(x.functionResponse.response ?? {}),
    }));
    const text = parts.filter((x) => x.text).map((x) => x.text).join('');
    if (text) blocks.push({ type: 'text', text });
    blocks.push(...anthropicParts(parts));
    if (blocks.length) messages.push({ role: 'user', content: blocks });
  });
  return { system: system || undefined, messages };
}

async function anthropicAgentStep(cfg, { system, contents, tools, maxTokens, timeoutMs, signal }) {
  if (!cfg.apiKey) throw new AiError('No API key saved for Anthropic Claude. Add it in Settings.', 0);
  const base = (cfg.baseUrl || '').replace(/\/+$/, '') || 'https://api.anthropic.com';
  const conv = toAnthropicMessages(system, contents, cfg.model);
  const capability = await selectedThinking(cfg, signal);
  const j = await http(`${base}/v1/messages`, {
    headers: { 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01' },
    body: {
      model: normalizeModel(cfg.provider, cfg.model),
      max_tokens: capability ? Math.max(maxTokens, 8192) : maxTokens,
      ...(capability ? { output_config: { effort: cfg.reasoningEffort } } : {}),
      ...(conv.system ? { system: conv.system } : {}),
      messages: conv.messages,
      tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: toJsonSchema(t.parameters) })),
    },
    timeoutMs,
    signal,
  }, cfg.apiKey);
  if (j.stop_reason === 'max_tokens') throw new AiError('The model exhausted its output budget and the response was truncated. No tools from this response were executed.', 0);
  const blocks = j?.content || [];
  const calls = blocks.filter((b) => b.type === 'tool_use').map((b) => ({ name: b.name, args: Object.hasOwn(b, 'input') ? b.input : {} }));
  const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('');
  if (j.stop_reason === 'refusal' || (!calls.length && !text.trim())) throw emptyReply(`Anthropic Claude: ${j.stop_reason === 'refusal' ? 'refused' : j.stop_reason || 'no content'}`);
  const parts = [...(text ? [{ text }] : []), ...calls.map((c) => ({ functionCall: { name: c.name, args: c.args } }))];
  return { content: { role: 'model', parts: parts.length ? parts : [{ text: '' }], anthropicModel: cfg.model, anthropicBlocks: blocks }, text, calls };
}

// Sends one tiny prompt and reports whether the provider answered.
async function testConnection(cfg) {
  const t0 = Date.now();
  try {
    const reply = await chat(cfg, { messages: [{ role: 'user', content: 'Reply with the single word: OK' }], maxTokens: 256, timeoutMs: localAgents.isProvider(cfg.provider) ? 120000 : 30000 });
    return { ok: true, ms: Date.now() - t0, reply: reply.trim().slice(0, 60) };
  } catch (e) {
    let { message } = e;
    let suggest = e.suggestModel;
    // The key works but cannot use this model (not on the account, blocked in the project, retired): ask which
    // models it can use and offer one, preferring models that handle CraftAI's tools well.
    if (e.status === 404 && openAiLike(cfg.provider) && providers.baseUrlOf(cfg.provider)) {
      const list = await listModels(cfg);
      if (list.ok && !list.models.includes(cfg.model)) {
        const prefer = ['openai/gpt-oss-120b', 'llama-3.3-70b-versatile', 'openai/gpt-oss-20b', 'gpt-4o-mini', 'llama-3.1-8b-instant'];
        suggest = prefer.find((m) => list.models.includes(m)) || list.models[0];
        message = `Your key cannot use "${cfg.model}". It can use: ${list.models.slice(0, 8).join(', ')}${list.models.length > 8 ? '…' : ''}. ` +
          'Pick one (or press the button below). On Groq, also check that the model is allowed for your project in the Groq console.';
      }
    }
    return { ok: false, ms: Date.now() - t0, error: redact(message, cfg.apiKey), link: e.link, linkLabel: e.linkLabel, suggestModel: suggest };
  }
}

// Asks the provider which models this key can use, so the user picks a real model id instead of typing one.
// Returns { ok, models: [id...] } or { ok: false, error }.
async function listModels(cfg, {refresh=false,signal}={}) {
  if(extensionAi.isExtension(cfg.provider))return extensionAi.get().listModels(cfg,{signal});
  if (localAgents.isProvider(cfg.provider)) return localAgents.listModels(cfg,{refresh});
  const { provider, apiKey } = cfg;
  const base = (cfg.baseUrl || '').replace(/\/+$/, '');
  try {
    if (provider !== 'ollama' && providers.byId(provider)?.needsKey!==false && !apiKey) throw new AiError('Paste or save an API key first, then load the models.', 0);
    let ids = [];
    if (provider === 'gemini') {
      // The models list is part of the AI Studio API (AIza keys). Vertex express keys cannot list models there.
      const j = await http(`${cfg.studioBase || base || GEMINI_BASE}/v1beta/models?pageSize=200`, { headers: { 'x-goog-api-key': apiKey } }, apiKey);
      ids = (j?.models || [])
        .filter((m) => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent'))
        .map((m) => String(m.name).replace(/^models\//, ''))
        .filter((id) => id.startsWith('gemini'));
    } else if (provider === 'ollama') {
      const j = await http(`${(base || 'http://localhost:11434').replace(/\/v1\/?$/, '')}/api/tags`, {}); // the native API sits beside /v1
      ids = (j?.models || []).map((m) => m.name);
    } else if (openAiLike(provider)) {
      const j = await http(`${openAiBase({ provider, baseUrl: base })}/models`, { headers: { ...(apiKey?{authorization: `Bearer ${apiKey}`} : {}), ...providers.headers(provider) } }, apiKey);
      // Groq also lists speech and safety models: keep the chat ones.
      ids = (j?.data || []).filter((m) => m.active !== false && !/whisper|tts|guard|orpheus|playai/i.test(m.id)).map((m) => m.id);
    } else if (provider === 'claude') {
      const j = await http(`${base || 'https://api.anthropic.com'}/v1/models?limit=100`, { headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' } }, apiKey);
      ids = (j?.data || []).map((m) => m.id);
    }
    ids = [...new Set(ids)].sort();
    if (!ids.length) throw new AiError('The service returned no models for this key.', 0);
    return { ok: true, models: ids };
  } catch (e) {
    return { ok: false, error: redact(e.message, apiKey), link: e.link, linkLabel: e.linkLabel };
  }
}

const currentConnection=fn=>async(cfg,...args)=>{if(providers.isRetired(cfg?.provider))throw Error('This provider recipe is retired. Select an available connection or a Node extension service.');return fn(cfg,...args);};
module.exports = { chat:currentConnection(chat), agentStep:currentConnection(agentStep), testConnection:currentConnection(testConnection), listModels:currentConnection(listModels), modelCapabilities:currentConnection(modelCapabilities), normalizeModel, AiError, toOpenAiMessages, toJsonSchema, toAnthropicMessages, openAiBase, resolveDraft };
