// Keep project JSON parsing and atomic disk writes away from Electron's IPC
// thread. A single worker preserves invocation order for each project and slot.
const { Worker, isMainThread, parentPort } = require('node:worker_threads');

if (!isMainThread) {
  const fs = require('node:fs');
  const path = require('node:path');
  const { COPYFILE_EXCL } = fs.constants;
  const slots = require('./autosave.cjs');
  const sidecars = require('./sidecar.cjs');
  const projectFiles = require('./projectfile.cjs');

  function readProject(filePath, cacheDir, allowUnreadable) {
    const file = sidecars.documentFor(filePath);
    let text;
    try { text = fs.readFileSync(file, 'utf8'); }
    catch (error) {
      if (allowUnreadable) return null;
      throw error;
    }
    if (!projectFiles.isProjectDocument(text)) return { file, invalid: true };
    const chat = sidecars.readChat(file, text);
    const json = projectFiles.checkGenerated(projectFiles.relocateMedia(text, file), cacheDir);
    return { file, json, chat };
  }

  function readSlot(root, id, cacheDir) {
    const slot = slots.readSlot(root, id);
    if (!slot || slot.error) return { slot };
    if (slots.fileChangedSince(slot, root)) return { slot: { ...slot, fileChanged: true } };
    const file = typeof slot.file === 'string' ? slot.file : null;
    if (slot.project) {
      const project = file ? projectFiles.relocateMediaProject(slot.project, file) : slot.project;
      slot.project = projectFiles.checkGeneratedProject(project, cacheDir);
    }
    // Only valid ClipCraft documents may be adopted as an autosave target.
    let knownFile = null;
    try {
      if (file && projectFiles.isProjectDocument(fs.readFileSync(file, 'utf8'))) knownFile = file;
    } catch { /* The project can still open from the slot. */ }
    return { slot, knownFile };
  }

  // Stage complete files on the destination volume before publishing either.
  // Stage the document first. Publish the sidecar before stripping any embedded
  // chat, and restore its previous contents if the final document rename fails.
  function writeProject(file, json, chat) {
    const document = `${file}.part`, sidecar = sidecars.chatPath(file);
    fs.writeFileSync(document, projectFiles.relativizeBundleAssets(json, file), 'utf8');
    let backupDir, backup, published = false;
    try {
      if (chat !== undefined) {
        const old = fs.lstatSync(sidecar, { throwIfNoEntry: false });
        if (old) {
          if (!old.isFile()) throw new Error('The project chat destination must be a regular file.');
          backupDir = fs.mkdtempSync(path.join(path.dirname(file), '.clipcraft-chat-'));
          backup = path.join(backupDir, 'previous.json');
          fs.copyFileSync(sidecar, backup);
          fs.utimesSync(backup, old.atime, old.mtime);
        }
        sidecars.writeChat(file, chat);
        published = true;
      }
      fs.renameSync(document, file);
      return true;
    } catch (error) {
      if (published) {
        if (backup) {
          const restore = backup;
          // Leave the recovery copy in place if even restoring the sidecar fails.
          backupDir = null;
          fs.renameSync(restore, sidecar);
          fs.rmdirSync(path.dirname(restore));
        } else if (chat != null) fs.unlinkSync(sidecar);
      }
      throw error;
    } finally {
      fs.rmSync(document, { force: true });
      if (backupDir) fs.rmSync(backupDir, { recursive: true, force: true });
    }
  }

  // A new project must never replace a file that appeared after preflight.
  function writeNewProject(file, json, chat) {
    const sidecar = sidecars.chatPath(file);
    const rejectExisting = target => {
      throw Object.assign(Error(`${target} already exists. Choose a new file name; existing files are never overwritten.`), {code:'PROJECT_DESTINATION_EXISTS'});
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
      fs.writeFileSync(document, projectFiles.relativizeBundleAssets(json, file), 'utf8');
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
      if (kind === 'project') value = writeProject(...args);
      else if (kind === 'newProject') value = writeNewProject(...args);
      else if (kind === 'slot') value = slots.writeSlot(...args);
      else if (kind === 'rename') value = slots.renameProject(...args);
      else if (kind === 'chat') value = sidecars.writeChat(...args);
      else if (kind === 'slotChat') value = slots.writeSlotChat(...args);
      else if (kind === 'readProject') value = readProject(...args);
      else if (kind === 'readSlot') value = readSlot(...args);
      else throw new Error('Unknown persistence operation.');
      parentPort.postMessage({ id, value });
    } catch (error) { parentPort.postMessage({ id, error: error.message, code: error.code }); }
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
        worker.on('exit', code => failed(new Error(t('main.project_writer_stopped', { code }))));
        worker.on('message', data => {
          const request = this.pending.get(data.id);if (!request) return;
          this.pending.delete(data.id);
          if (data.error) request.reject(Object.assign(new Error(data.error), { code: data.code }));
          else request.resolve(data.value);
          if (!this.pending.size) worker.unref();
        });
      }
      return new Promise((resolve, reject) => {
        const id = ++this.next;this.pending.set(id, { resolve, reject });this.worker.ref();
        try { this.worker.postMessage({ id, kind, args }); }
        catch (error) { this.pending.delete(id);if (!this.pending.size) this.worker.unref();reject(error); }
      });
    }
    writeProject(file, json, chat) { return this.request('project', [file, json, chat]); }
    writeNewProject(file, json, chat) { return this.request('newProject', [file, json, chat]); }
    readProject(file, cacheDir, allowUnreadable = false) { return this.request('readProject', [file, cacheDir, allowUnreadable]); }
    async readSlot(root, id, cacheDir) {
      const restored = await this.request('readSlot', [root, id, cacheDir]);
      if (restored.slot?.project) {
        await require('./projectfile.cjs').refreshMediaSizes(restored.slot.project, file => require('../media/ffmpeg.cjs').probe(file));
      }
      return restored;
    }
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
