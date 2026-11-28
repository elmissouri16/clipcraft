// Keep project JSON parsing and atomic disk writes away from Electron's IPC
// thread. A single worker preserves invocation order for each project and slot.
const { Worker, isMainThread, parentPort } = require('node:worker_threads');

if (!isMainThread) {
  const fs = require('node:fs');
  const path = require('node:path');
  const { COPYFILE_EXCL } = fs.constants;
  const slots = require('./autosave.cjs');
  const { chatPath } = require('./sidecar.cjs');
  const { relativizeBundleAssets } = require('./projectfile.cjs');

  // Stage complete files on the destination volume before publishing either.
  // A new project must never replace a file that appeared after preflight.
  function writeNewProject(file, json, chat) {
    const sidecar = chatPath(file);
    const rejectExisting = target => {
      throw Error(`${target} already exists. Choose a new file name; existing files are never overwritten.`);
    };
    for (const target of [file, sidecar]) {
      if (fs.lstatSync(target, { throwIfNoEntry: false })) rejectExisting(target);
    }
    const staging = fs.mkdtempSync(path.join(path.dirname(file), '.clipcraft-save-'));
    const document = path.join(staging, 'project.json'), conversation = path.join(staging, 'chat.json');
    const publish = (source, target) => {
      try {
        try { fs.linkSync(source, target); }
        catch (error) {
          // Some removable and network volumes do not support hard links.
          if (!['ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM'].includes(error.code)) throw error;
          fs.copyFileSync(source, target, COPYFILE_EXCL);
        }
      } catch (error) {
        if (error.code === 'EEXIST') rejectExisting(target);
        throw error;
      }
    };
    let publishedChat;
    try {
      fs.writeFileSync(document, relativizeBundleAssets(json, file), 'utf8');
      if (chat != null) {
        fs.writeFileSync(conversation, chat, 'utf8');
        publish(conversation, sidecar);
        publishedChat = fs.lstatSync(sidecar);
      }
      publish(document, file);
      return true;
    } catch (error) {
      if (publishedChat) {
        // If the document could not be published, remove only the chat entry we created.
        const current = fs.lstatSync(sidecar, { throwIfNoEntry: false });
        if (current?.dev === publishedChat.dev && current.ino === publishedChat.ino) fs.unlinkSync(sidecar);
      }
      throw error;
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }

  parentPort.on('message', ({ id, kind, args }) => {
    try {
      let value;
      if (kind === 'project') {
        const [file, json] = args;
        const document = relativizeBundleAssets(json, file);
        fs.writeFileSync(`${file}.part`, document, 'utf8');fs.renameSync(`${file}.part`, file);value = true;
      } else if (kind === 'newProject') value = writeNewProject(...args);
      else if (kind === 'slot') value = slots.writeSlot(...args);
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
    writeNewProject(file, json, chat) { return this.request('newProject', [file, json, chat]); }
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
