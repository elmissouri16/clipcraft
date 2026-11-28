// Keep project JSON parsing and atomic disk writes away from Electron's IPC
// thread. A single worker preserves invocation order for each project and slot.
const { Worker, isMainThread, parentPort } = require('node:worker_threads');

if (!isMainThread) {
  const fs = require('node:fs');
  const slots = require('./autosave.cjs');
  parentPort.on('message', ({ id, kind, args }) => {
    try {
      let value;
      if (kind === 'project') {
        const [file, json] = args;
        const document = require('./projectfile.cjs').relativizeBundleAssets(json, file);
        fs.writeFileSync(`${file}.part`, document, 'utf8');fs.renameSync(`${file}.part`, file);value = true;
      } else if (kind === 'slot') value = slots.writeSlot(...args);
      else if (kind === 'rename') value = slots.renameProject(...args);
      else if (kind === 'chat') value = require('./sidecar.cjs').writeChat(...args);
      else if (kind === 'slotChat') value = slots.writeSlotChat(...args);
      else throw new Error('Unknown persistence operation.');
      parentPort.postMessage({ id, value });
    } catch (error) { parentPort.postMessage({ id, error: error.message }); }
  });
} else {
  const { t } = require('../system/i18n.cjs');
  class ProjectPersistence {
    constructor() { this.worker = null;this.pending = new Map();this.next = 0; }
    request(kind, args) {
      if (!this.worker) {
        const worker = this.worker = new Worker(__filename);
        const failed = error => {
          if (this.worker !== worker) return;
          this.worker = null;
          for (const request of this.pending.values()) request.reject(error);
          this.pending.clear();
        };
        worker.on('error', failed);
        worker.on('exit', code => { if (code !== 0) failed(new Error(t('main.project_writer_stopped', { code }))); });
        worker.on('message', data => {
          const request = this.pending.get(data.id);if (!request) return;
          this.pending.delete(data.id);
          if (data.error) request.reject(new Error(data.error));else request.resolve(data.value);
          if (!this.pending.size) worker.unref();
        });
      }
      return new Promise((resolve, reject) => {
        const id = ++this.next;this.pending.set(id, { resolve, reject });this.worker.ref();
        try { this.worker.postMessage({ id, kind, args }); }
        catch (error) { this.pending.delete(id);if (!this.pending.size) this.worker.unref();reject(error); }
      });
    }
    writeProject(file, json) { return this.request('project', [file, json]); }
    writeSlot(root, record) { return this.request('slot', [root, record]); }
    renameProject(root, id, file, name) { return this.request('rename', [root, id, file, name]); }
    // The chat sidecar of a project file (null removes it), and a slot's chat on its own.
    writeChat(file, json) { return this.request('chat', [file, json]); }
    writeSlotChat(root, id, json) { return this.request('slotChat', [root, id, json]); }
    async close() {
      const worker = this.worker;this.worker = null;
      for (const request of this.pending.values()) request.reject(new Error(t('main.project_writer_closed')));
      this.pending.clear();if (worker) await worker.terminate();
    }
  }
  module.exports = { ProjectPersistence };
}
