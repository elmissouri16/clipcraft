// Motion graphics renderer: runs one graphic component (electron/graphics/runtime.js) in a hidden,
// locked-down window and streams its frames into a transparent lossless video (QuickTime RLE, the
// same pipe as the export's text layer). The page rasterises each SVG frame in a canvas and sends
// the pixels (the method chosen by the phase 0 spike: docs/design/motion-graphics.md).
//
// The window is hostile-code safe by construction: sandboxed renderer, no Node, context isolation,
// its own session that denies every permission and blocks every request except the sandbox's own
// files and the blob:/data: URLs it creates, no navigation, no pop-ups, a time limit per frame, and
// a bridge the component cannot use (the runtime takes the job and its one-time token first).
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { app, BrowserWindow, ipcMain, session } = require('electron');
const { TextStream } = require('../export/textstream.cjs');
const { trustRenderer } = require('../system/windowSecurity.cjs');
const { SCENE3D_MODE } = require('../../shared/scene3d.mjs');
const { bakeScene, normalizeScene3d } = require('./scene3d.cjs');

const DIR = __dirname, PARTITION = 'graphics-sandbox';
const sandboxURL = require('node:url').pathToFileURL(path.join(DIR, 'sandbox.html')).href;
const sceneURL = require('node:url').pathToFileURL(path.join(DIR, 'scene3d.html')).href;
const sceneScript = require('node:url').pathToFileURL(path.join(DIR, 'generated', 'scene3d.js')).href;
// The sandbox folder's URL as Chromium spells requests for it: percent-encoded (spaces, accents) and file:///C:/…
// on Windows. options: url.pathToFileURL's (tests pass { windows }).
function ownPrefix(dir = DIR, options) {
  const href = require('node:url').pathToFileURL(dir, options).href;
  return href.endsWith('/') ? href : href + '/';
}
const jobs = new Map(); // webContents id -> job
let registered = false, secured = false, secured3d = false;

function register() {
  if (registered) return; registered = true;
  const job = (event) => { const j = jobs.get(event.sender.id); if (!j) throw Error('Unknown graphics renderer.'); return j; };
  // The bridge cannot be removed from the page, so it is locked instead: the job is handed out once,
  // before the component loads, with a token the runtime keeps to itself; every later call needs it.
  const owned = (event, token) => { const j = job(event); if (!j.token || token !== j.token) throw Error('Not allowed.'); return j; };
  ipcMain.handle('graphics:job', (event) => {
    const j = job(event);
    if (j.token) throw Error('The job was already taken.');
    j.token = crypto.randomBytes(16).toString('hex');
    return { token: j.token, code: j.code, inputs: j.inputs, fonts: j.fonts, images: j.images || [], width: j.width, height: j.height, fps: j.fps, frames: j.frames, live: !!j.live, still: !!j.still,
      ...(j.renderer === SCENE3D_MODE ? { models: j.models, trajectory: j.trajectory } : {}) };
  });
  ipcMain.handle('graphics:frame', (event, token, index, pixels) => owned(event, token).onFrame(index, pixels));
  ipcMain.handle('graphics:done', (event, token, error, stats) => owned(event, token).onDone(error, stats));
  ipcMain.handle('graphics:liveReady', (event, token, error) => owned(event, token).onReady(error));
  ipcMain.handle('graphics:liveResult', (event, token, index, result) => owned(event, token).onResult(index, result));
}

// Both render paths use the same restrictions. A live component never runs in the editor process.
function sandboxWindow(width, height, three = false) {
  const win = new BrowserWindow({ show: false, width, height, useContentSize: true, frame: false, transparent: true, backgroundColor: '#00000000', enableLargerThanScreen: true,
    webPreferences: { preload: path.join(DIR, 'sandboxPreload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, partition: three ? PARTITION + '-3d' : PARTITION,
      // The display's scale, as offscreen windows had before Electron 42 made 1.0 the default: the sandbox page sees the same devicePixelRatio as before.
      offscreen: { deviceScaleFactor: require('electron').screen.getPrimaryDisplay().scaleFactor }, backgroundThrottling: false, spellcheck: false, webgl: three, devTools: false, navigateOnDragDrop: false } });
  trustRenderer(win.webContents, three ? sceneURL : sandboxURL, ['graphics:job', 'graphics:frame', 'graphics:done', 'graphics:liveReady', 'graphics:liveResult']);
  return win;
}

// A persistent sandbox imports the component/fonts once. Each request paints just one current
// frame, with no video encoding, disk writes or full-resolution pixel copy through the editor.
function createLiveGraphic(job) {
  const three = job.renderer === SCENE3D_MODE, controller = new AbortController();
  register(); secure(three);
  const win = sandboxWindow(job.width, job.height, three), wc = win.webContents, id = wc.id;
  let pending, sequence = 0, closed = false, bootTimer, settleReady, rejectReady;
  let preparing = false, lastScene, lastFrames;
  const ready = new Promise((resolve, reject) => { settleReady = resolve; rejectReady = reject; });
  ready.catch(() => {});
  const close = (error = Error('Live graphic preview closed.')) => {
    if (closed) return; closed = true;
    controller.abort(error);
    clearTimeout(bootTimer); rejectReady(error);
    if (pending) { clearTimeout(pending.timer); pending.reject(error); pending = null; }
    jobs.delete(id); if (!win.isDestroyed()) win.destroy();
  };
  jobs.set(id, { ...job, live: true,
    onReady: (error) => {
      clearTimeout(bootTimer);
      if (!error) settleReady();
      else if (error.retryable === true) close(Object.assign(Error(String(error.message)), { retryable: true }));
      else close(Error(error));
    },
    onDone: (error) => close(Error(error || 'Unexpected live preview completion.')),
    onFrame: () => { throw Error('Not a video render.'); },
    onResult: (index, result) => {
      if (!pending || index !== pending.index) throw Error('Unexpected live preview frame.');
      if (result?.error) {
        const error = Object.assign(Error(String(result.error).slice(0, 2000)), { retryable: result.retryable === true });
        if (error.retryable) { close(error); return; }
        const p = pending; pending = null; clearTimeout(p.timer); p.reject(error); return;
      }
      if (job.still || three) {
        const bytes = result?.bytes;
        if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > job.width * job.height * 4 + 1024 ** 2) {
          close(Error('Invalid motion graphic still.'));
          return;
        }
        const p = pending; pending = null; clearTimeout(p.timer);
        const png = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        p.resolve(job.still ? { png, ...(p.diagnostics && Array.isArray(result.bounds) ? { bounds: result.bounds } : {}) } : { image: 'data:image/png;base64,' + png.toString('base64'),
          render_ms: result.render_ms, session: id, width: result.width, height: result.height });
        return;
      }
      if (typeof result?.image !== 'string' || !result.image.startsWith('data:image/png;base64,') || result.image.length > 12 * 1024 * 1024) { close(Error('Invalid live preview image.')); return; }
      const p = pending; pending = null; clearTimeout(p.timer);
      p.resolve({ image: result.image, render_ms: result.render_ms, session: id, width: result.width, height: result.height });
    },
  });
  const interrupted = message => close(Object.assign(Error(message), { retryable: true }));
  bootTimer = setTimeout(() => interrupted('The live graphic did not start.'), 15000);
  wc.once('render-process-gone', () => interrupted('The live graphics renderer stopped.'));
  (three ? win.loadURL(sceneURL) : win.loadFile(path.join(DIR, 'sandbox.html'))).catch(close);
  return { close, get closed() { return closed; }, async frame(request) {
    await ready; if (closed) throw Error('Live preview closed.');
    if (pending || preparing) throw Error('A live preview frame is already running.');
    if (three) {
      if (request.frames > Math.floor(60 * job.fps)) throw Error('A 3D scene is limited to 60 seconds.');
      const scene = normalizeScene3d(request.inputs.scene);
      const recipe = JSON.stringify(scene);
      if (recipe !== lastScene || request.frames !== lastFrames) {
        preparing = true;
        try {
          const trajectory = await bakeScene(scene, request.frames / job.fps, controller.signal);
          request = { ...request, trajectory };
        } finally { preparing = false; }
      }
      request = { ...request, inputs: { scene } };
      if (closed) throw Error('Live preview closed.');
      lastScene = recipe; lastFrames = request.frames;
    }
    const index = sequence++;
    return new Promise((resolve, reject) => {
      pending = { index, resolve, reject, diagnostics: request.diagnostics, timer: setTimeout(() => interrupted('A live graphic frame exceeded 2000 ms.'), 2000) };
      try { wc.send('graphics:liveRequest', { ...request, index }); }
      catch { interrupted('The live graphics renderer stopped before receiving its frame.'); }
    });
  } };
}

// Keep the owner and its last painted frame in the editor while a 3D sandbox is recreated.
// A failing frame has one retry; invalid recipes and explicit cancellation go straight to the caller.
function createRecoverableGraphic(job, create = createLiveGraphic) {
  if (job.renderer !== SCENE3D_MODE) return create(job);
  let renderer, disposed = false, drawing = false;
  return {
    close(error) { disposed = true; renderer?.close(error); },
    async frame(request) {
      if (disposed) throw Error('Live preview closed.');
      if (drawing) throw Error('A live preview frame is already running.');
      drawing = true;
      try {
        if (!renderer || renderer.closed) renderer = create(job);
        try { return await renderer.frame(request); }
        catch (error) {
          if (disposed || !error.retryable) throw error;
          renderer.close(error);
          renderer = create(job);
          return await renderer.frame(request);
        }
      } finally { drawing = false; }
    },
  };
}

async function renderGraphicStill(job, frame, signal) {
  const [still] = await renderGraphicStills(job, [frame], signal);
  return still.png;
}

async function renderGraphicStills(job, frames, signal, side = Math.max(job.width, job.height), diagnostics = false) {
  signal?.throwIfAborted();
  const renderer = createRecoverableGraphic({ ...job, still: true });
  const abort = () => renderer.close(signal.reason);
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const stills = [];
    for (const frame of frames) {
      signal?.throwIfAborted();
      stills.push(await renderer.frame({ frame, frames: job.frames, inputs: job.inputs, side, diagnostics }));
    }
    return stills;
  } finally {
    signal?.removeEventListener('abort', abort);
    renderer.close();
  }
}

function secure(three = false) {
  if (three ? secured3d : secured) return;
  if (three) secured3d = true; else secured = true;
  const ses = session.fromPartition(three ? PARTITION + '-3d' : PARTITION);
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  const own = ownPrefix();
  ses.webRequest.onBeforeRequest((details, callback) => {
    const url = details.url;
    const local = three ? url === sceneURL || url === sceneScript : url.startsWith(own);
    callback({ cancel: !(local || url.startsWith('blob:') || url.startsWith('data:')) });
  });
}

// Render `frames` frames of `code` at width x height into dir/graphic.mov.
// fonts: [{ family, weight, style, unicodeRange, data (base64) }], embedded in every frame.
// images: [{ id, data (base64), type, width, height }], library pictures the component reads with kit.image(id).
// onProgress(done, total) after each frame. Resolves with { file, stats }.
async function renderGraphic({ ffmpegPath, code, inputs = {}, fonts = [], images = [], width, height, fps = 30, frames, dir, frameTimeoutMs = 2000, signal, onProgress, renderer, models }) {
  const three = renderer === SCENE3D_MODE;
  const trajectory = three ? await bakeScene(inputs.scene, frames / fps, signal) : null;
  signal?.throwIfAborted();
  register(); secure(three);
  fs.mkdirSync(dir, { recursive: true });
  const started = Date.now();
  const win = sandboxWindow(width, height, three);
  const wc = win.webContents, id = wc.id;
  const stream = new TextStream(ffmpegPath, dir, width, height, fps);
  const stats = { frames: 0, load_ms: 0, encode_wait_ms: 0, peak_memory_mb: 0 };
  let timer = null, memoryTimer = null, loaded = 0;
  try {
    const result = await new Promise((resolve, reject) => {
      const arm = () => { clearTimeout(timer); timer = setTimeout(() => reject(Error(`A graphic frame took longer than ${frameTimeoutMs} ms; the render was stopped. Simplify the drawing or remove the endless loop.`)), loaded ? frameTimeoutMs : 15000); };
      const stop = () => reject(Object.assign(Error('Graphic render stopped.'), { name: 'AbortError' }));
      signal?.addEventListener('abort', stop, { once: true }); if (signal?.aborted) stop();
      wc.once('render-process-gone', () => reject(Error('The graphics renderer stopped.')));
      jobs.set(id, { code, inputs, fonts, images, width, height, fps, frames, renderer, models, trajectory,
        // pixels null: the same picture as the previous frame.
        onFrame: async (index, pixels) => {
          if (!loaded) { loaded = Date.now(); stats.load_ms = loaded - started; }
          arm();
          if (index !== stats.frames || (pixels === null ? index === 0 : pixels?.byteLength !== width * height * 4)) throw Error('Bad frame from the graphic.');
          const t = Date.now(); await stream.add(pixels === null ? { same: 1 } : pixels); stats.encode_wait_ms += Date.now() - t; stats.frames++;
          onProgress?.(stats.frames, frames);
        },
        onDone: (error, pageStats) => { clearTimeout(timer); if (error) reject(Error(error)); else resolve(pageStats); } });
      memoryTimer = setInterval(() => {
        try { const pid = wc.getOSProcessId(), m = app.getAppMetrics().find((x) => x.pid === pid); if (m) stats.peak_memory_mb = Math.max(stats.peak_memory_mb, Math.round(m.memory.workingSetSize / 1024)); } catch { /* window closing */ }
      }, 200);
      arm();
      (three ? win.loadURL(sceneURL) : win.loadFile(path.join(DIR, 'sandbox.html'))).catch(reject);
    });
    const file = await stream.finish(), out = path.join(dir, 'graphic.mov');
    fs.renameSync(file, out);
    Object.assign(stats, result, { total_ms: Date.now() - started });
    return { file: out, stats };
  } catch (error) { stream.kill(); throw error; }
  finally {
    clearTimeout(timer); clearInterval(memoryTimer); jobs.delete(id);
    if (!win.isDestroyed()) win.destroy();
  }
}

module.exports = { renderGraphic, renderGraphicStill, renderGraphicStills, createLiveGraphic, createRecoverableGraphic, PARTITION, ownPrefix };
