const { BrowserWindow, screen } = require('electron');
const { abortable, abortError, checkAbort } = require('../system/cancel.cjs');
const { trustRenderer } = require('../system/windowSecurity.cjs');

const CHANNELS = ['agent:frameJob', 'agent:frameReady', 'fonts:list', 'fonts:data', 'lut:read'];
const CAPTURE_TIMEOUT = 25_000;
const IDLE_TIMEOUT = 30_000;
const QUEUE_LIMIT = 32;

class TimelineCapture {
  constructor({ url, development, preload, prepare, prepareMedia = plan => plan }) {
    this.url = url;
    this.development = development;
    this.preload = preload;
    this.prepare = prepare;
    this.prepareMedia = prepareMedia;
    this.renderer = null;
    this.active = null;
    this.sequence = 0;
    this.generation = 0;
    this.pending = 0;
    this.queue = Promise.resolve();
  }

  capture(plan, signal) {
    checkAbort(signal);
    if (this.pending >= QUEUE_LIMIT) throw Error('Too many timeline frames are waiting to render.');
    const generation = this.generation;
    this.pending++;
    const result = this.queue.then(async () => {
      if (generation !== this.generation) throw abortError();
      checkAbort(signal);
      // A replaced source may need a new compatibility proxy. Keep its place
      // in the bounded queue without starting the renderer's paint deadline.
      const prepared = await abortable(this.prepareMedia(plan), signal);
      if (generation !== this.generation) throw abortError();
      return this.render(prepared, signal);
    }).finally(() => this.pending--);
    this.queue = result.catch(() => {});
    return abortable(result, signal);
  }

  read(event) {
    if (event.sender !== this.renderer?.webContents) throw Error('Unknown frame inspection renderer.');
    return this.active?.payload || null;
  }

  ready(event, error, sequence) {
    if (event.sender !== this.renderer?.webContents) throw Error('Unknown frame inspection renderer.');
    const job = this.active;
    if (!job || sequence !== job.sequence) return;
    if (error) job.reject(new Error(String(error).slice(0, 1000)));
    else job.resolve();
  }

  create(plan) {
    const renderer = new BrowserWindow({
      width: plan.width, height: plan.height, useContentSize: true, show: false,
      frame: false, enableLargerThanScreen: true,
      webPreferences: {
        preload: this.preload, sandbox: true, contextIsolation: true, nodeIntegration: false,
        webSecurity: !this.development, backgroundThrottling: false, navigateOnDragDrop: false,
        offscreen: { deviceScaleFactor: screen.getPrimaryDisplay().scaleFactor },
      },
    });
    const contents = renderer.webContents;
    trustRenderer(contents, this.url, CHANNELS);
    const gone = () => {
      if (this.renderer !== renderer) return;
      this.active?.stop(Error('Frame inspection renderer stopped.'));
      this.disposeRenderer();
    };
    contents.once('render-process-gone', gone);
    renderer.once('closed', () => {
      if (this.renderer === renderer) {
        this.renderer = null;
        this.active?.stop(Error('Frame inspection renderer closed.'));
      }
    });
    this.renderer = renderer;
    return renderer;
  }

  async render(plan, signal) {
    checkAbort(signal);
    clearTimeout(this.idleTimer);
    const fresh = !this.renderer || this.renderer.isDestroyed();
    const renderer = fresh ? this.create(plan) : this.renderer;
    const contents = renderer.webContents;
    const sequence = ++this.sequence;
    const payload = Promise.resolve().then(() => this.prepare({ ...plan, sequence }));
    let job;
    const ready = new Promise((resolve, reject) => { job = { sequence, payload, resolve, reject }; });
    this.active = job;
    let timer;
    const deadline = new Promise((_, reject) => {
      job.stop = reject;
      timer = setTimeout(() => reject(Error('Frame inspection renderer timed out.')), CAPTURE_TIMEOUT);
    });
    try {
      payload.catch(job.reject);
      if (fresh) renderer.loadURL(this.url).catch(job.reject);
      else {
        renderer.setContentSize(plan.width, plan.height);
        payload.then(value => {
          if (this.active === job && !contents.isDestroyed()) contents.send('agent:frameNext', value);
        }).catch(job.reject);
      }
      const image = await abortable(Promise.race([
        ready.then(() => contents.capturePage({ x: 0, y: 0, width: plan.width, height: plan.height },
          { stayHidden: true, stayAwake: true })),
        deadline,
      ]), signal);
      checkAbort(signal);
      if (image.isEmpty()) throw Error('The preview frame was empty.');
      const resized = image.resize({ width: plan.width, height: plan.height, quality: 'best' });
      contents.send('agent:frameNext', null);
      this.idleTimer = setTimeout(() => this.disposeRenderer(), IDLE_TIMEOUT);
      this.idleTimer.unref?.();
      return plan.annotation ? resized.toPNG() : resized.toJPEG(88);
    } catch (error) {
      this.disposeRenderer();
      throw error;
    } finally {
      clearTimeout(timer);
      this.active = null;
    }
  }

  disposeRenderer() {
    clearTimeout(this.idleTimer);
    const renderer = this.renderer;
    this.renderer = null;
    if (renderer && !renderer.isDestroyed()) renderer.destroy();
  }

  close() {
    this.generation++;
    this.active?.stop(abortError());
    this.disposeRenderer();
  }
}

module.exports = { TimelineCapture };
