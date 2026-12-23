// Network behaviour shared by the bundled sources. Packages are self-contained, so each one carries
// this same file (tests/unit/library/test-source-network.cjs keeps the copies identical).
// messageKey names a translated text for the editor; the English message is what CraftAI reads.
const STALL_MS = 60000;

function problem(messageKey, message, messageParams = {}) {
  return Object.assign(Error(message), {messageKey, messageParams});
}
const offline = name => problem('stock.source_offline', `Cannot reach ${name}. Check the internet connection and try again.`, {name});
const webPage = name => problem('stock.source_web_page', `${name} sent a web page instead of a result. If this network needs a sign-in, open a browser and sign in, then try again.`, {name});
const stalled = name => problem('stock.source_stalled', `${name} stopped sending data. Try again.`, {name});

// fetch() for one service call. The limit is on silence, not on total time, so a long download over a
// slow connection finishes. keepAlive tells the host that this call is still making progress.
function request(name, {signal, keepAlive} = {}, {stallMs = STALL_MS, fetchImpl = (...args) => fetch(...args)} = {}) {
  return async (url, options = {}) => {
    const stall = new AbortController();
    let timer;
    const done = () => clearTimeout(timer);
    const touch = () => {
      clearTimeout(timer);
      timer = setTimeout(() => stall.abort(stalled(name)), stallMs);
      timer.unref?.();
      keepAlive?.();
    };
    touch();
    let response;
    try {
      response = await fetchImpl(url, {...options, signal:AbortSignal.any([stall.signal, signal, options.signal].filter(Boolean))});
    } catch (error) {
      done();
      if (stall.signal.aborted) throw stall.signal.reason;
      if (signal?.aborted || error?.name === 'AbortError' || error?.messageKey) throw error;
      throw offline(name);
    }
    if (!response.body) { done(); return response; }
    const reader = response.body.getReader();
    const body = new ReadableStream({
      async pull(controller) {
        try {
          const {done:ended, value} = await reader.read();
          if (ended) { done(); controller.close(); return; }
          touch();
          controller.enqueue(value);
        } catch (error) {
          done();
          controller.error(stall.signal.aborted ? stall.signal.reason : signal?.aborted ? error : offline(name));
        }
      },
      cancel(reason) { done(); return reader.cancel(reason); },
    });
    const wrapped = new Response(body, {status:response.status, statusText:response.statusText, headers:response.headers});
    Object.defineProperty(wrapped, 'url', {value:response.url});
    return wrapped;
  };
}

// Failures of a caller-supplied fetch keep their own explanation when they have one.
function networkError(error, name) {
  return error?.messageKey || error?.name === 'AbortError' ? error : offline(name);
}

// A captive portal answers every address with its own sign-in page.
async function readJson(response, name) {
  if (/^text\/html\b/i.test(response.headers?.get?.('content-type') || '')) throw webPage(name);
  try { return await response.json(); }
  catch (error) {
    if (error?.messageKey || error?.name === 'AbortError') throw error;
    throw webPage(name);
  }
}

module.exports = {request, readJson, networkError, problem, offline, webPage, stalled};
