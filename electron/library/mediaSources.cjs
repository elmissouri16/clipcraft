// The editor discovers services through the Node extension runtime. Only verified media handles
// can become project files. Source credentials and network transport stay inside each extension.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const KINDS = ['photo', 'video', 'music', 'sfx', 'trolls', 'model'];
const short = value => typeof value === 'string' && value.length > 0 && value.length <= 240;
const usable = entry => entry.kind === 'integration' && entry.point === 'media.sources';
const CALL_MS = 300000;
const CACHE_LIMIT = 512 * 1024 * 1024;
const mediaType = kind => kind === 'photo' ? 'image' : kind === 'video' || kind === 'model' ? kind : 'audio';
function description(entry, value) {
  if (!Array.isArray(value?.kinds) || !value.kinds.length || value.kinds.some(kind => !KINDS.includes(kind))) throw Error('Invalid media source kinds.');
  const categories = {};
  for (const kind of value.kinds) {
    const options = value.categories?.[kind] || [];
    if (!Array.isArray(options) || options.length > 100 || !options.every(short)) throw Error('Invalid media source categories.');
    categories[kind] = [...new Set(options)];
  }
  return {id:entry.service, key:entry.key, name:entry.title, kinds:value.kinds, categories,
    configured:value.configured !== false, attribution:value.attribution === true, orientation:value.orientation === true,
    licenseSummary:short(value.licenseSummary) ? value.licenseSummary : '', sourceLinks:value.sourceLinks === true, searchOnOpen:value.searchOnOpen !== false, notice:short(value.notice) ? value.notice : ''};
}

// Search results may carry vendor data back to the same service. Local file fields are host-only.
function resultItem(value, entry, kind) {
  if (!['string', 'number'].includes(typeof value?.id) || !short(String(value.id)) || JSON.stringify(value).length > 15500) throw Error('Invalid media search item.');
  const {path:ignoredPath, sourceId:ignoredSource, ...data} = value;
  for (const key of ['title','name','user','creator','thumb','category','license','licenseName','landing']) {
    if (data[key] != null && typeof data[key] !== 'string') throw Error('Invalid media search field: ' + key);
  }
  if (data.tags != null && typeof data.tags !== 'string' && !(Array.isArray(data.tags) && data.tags.every(tag => typeof tag === 'string'))) throw Error('Invalid media tags.');
  if (data.duration != null && !(Number.isFinite(data.duration) && data.duration >= 0)) throw Error('Invalid media duration.');
  const title = [data.title, data.tags, data.name, String(data.id)].find(value => typeof value === 'string' && value.trim());
  return {...data, id:String(data.id), title, kind, sourceId:entry.service, sourceName:entry.title};
}

async function publishFile(source, destination) {
  try { await fsp.link(source, destination); return; }
  catch (error) {
    if (error.code === 'EEXIST') return;
    if (!['EXDEV','EPERM','ENOTSUP','EOPNOTSUPP','ENOSYS'].includes(error.code)) throw error;
  }
  const temporary = destination + '.' + crypto.randomUUID() + '.part';
  try {
    await fsp.copyFile(source, temporary, fs.constants.COPYFILE_EXCL);
    await fsp.rename(temporary, destination);
  } finally { await fsp.rm(temporary, {force:true}); }
}

// An error with a text the editor can translate. The message stays English for CraftAI and logs.
const explained = (key, message, params) => Object.assign(Error(message), {text:{key, params}});
const TEXT_KEY = /^[a-z]+\.[a-z0-9_]{1,80}$/;
function readable(error, name) {
  if (error?.name === 'AbortError' || error?.text) return error;
  const message = String(error?.message || error);
  if (error?.timedOut) return explained('stock.source_stalled', name + ' stopped sending data. Try again.', {name});
  if (/^(TypeError: )?(fetch failed|terminated)$|\b(ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|ENETUNREACH|ETIMEDOUT)\b/.test(message)) {
    return explained('stock.source_offline', 'Cannot reach ' + name + '. Check the internet connection and try again.', {name});
  }
  if (/^Unexpected token '<'/.test(message)) {
    return explained('stock.source_web_page', name + ' sent a web page instead of a result. If this network needs a sign-in, open a browser and sign in, then try again.', {name});
  }
  return error;
}
function mediaSourceError(error) {
  const {key, params} = error?.text || {}, result = {error:String(error?.message || error)};
  if (typeof key !== 'string' || !TEXT_KEY.test(key)) return result;
  const values = Object.entries(params && typeof params === 'object' ? params : {}).slice(0, 8).filter(([, value]) => typeof value === 'number' || short(value));
  return {...result, errorKey:key, errorParams:Object.fromEntries(values)};
}

// Files a source keeps so it need not download them again. Imports are separate copies, so no
// project refers to these.
async function cachedFiles(directory) {
  const files = [];
  const visit = async folder => {
    for (const entry of await fsp.readdir(folder, {withFileTypes:true}).catch(() => [])) {
      const file = path.join(folder, entry.name);
      if (entry.isDirectory()) await visit(file);
      else if (entry.isFile()) {
        const stat = await fsp.lstat(file).catch(() => null);
        if (stat?.isFile()) files.push({file, size:stat.size, used:stat.mtimeMs});
      }
    }
  };
  // A linked cache folder would lead outside the source's own storage.
  if ((await fsp.lstat(directory).catch(() => null))?.isDirectory()) await visit(directory);
  return files.sort((a, b) => a.used - b.used);
}

// Each bundled source is a process of its own, started by the first use of the online library.
const REST_MS = 5 * 60 * 1000;

class MediaSources {
  constructor(manager, directory, probe, {cacheLimit = CACHE_LIMIT, idleMs = 30000, restMs = REST_MS} = {}) {
    this.manager = manager;
    this.directory = directory;
    this.probe = probe;
    this.cacheLimit = cacheLimit;
    this.idleMs = idleMs;
    this.running = new Map();
    this.pruning = new Map();
    this.shown = new Set();
    this.playing = [];
    this.restMs = restMs;
    this.uses = 0;
    for (const name of ['catalog', 'search', 'preview', 'source', 'download']) {
      const run = this[name].bind(this);
      this[name] = (...args) => this.use(() => run(...args));
    }
  }
  // Runs one request, then lets the sources rest once none has come for a while.
  async use(run) {
    clearTimeout(this.idleTimer);
    this.uses++;
    try {
      await this.resting;
      return await run();
    } finally {
      if (!--this.uses) {
        this.idleTimer = setTimeout(() => this.rest(), this.restMs);
        this.idleTimer.unref?.();
      }
    }
  }
  // Only sources shipped with the app, and only while they do nothing: an extension the user added may
  // have other work. suspend:false keeps them enabled, so the next request starts them again.
  rest() {
    const runtime = this.manager.extensions;
    const idle = [...(this.manager.bundledMediaKeys?.keys() || [])].filter(key => {
      const job = runtime.active.get(key);
      return job?.state === 'running' && !job.jobs.size && ![...runtime.pending.values()].some(request => request.job === job);
    });
    if (!idle.length) return;
    this.rested = Date.now();
    this.resting = Promise.allSettled(idle.map(key => runtime.stop(key, {suspend:false}))).then(() => { this.resting = null; this.rested = Date.now(); });
  }
  // A media call may take as long as it keeps working. Silence ends the call, not the source.
  async call(entry, method, input, {signal, timeoutMs = CALL_MS} = {}) {
    const job = this.manager.extensions.services?.get(entry.service)?.job;
    this.running.set(entry.service, (this.running.get(entry.service) || 0) + 1);
    try { return await this.manager.extensions.callService(entry.service, method, input, {signal, timeoutMs, patient:true}); }
    catch (error) { throw readable(error, entry.title); }
    finally {
      this.running.set(entry.service, this.running.get(entry.service) - 1);
      if (job?.storage && ['preview', 'download'].includes(method)) this.pruneLater(entry.service, path.join(job.storage, 'media-cache'));
    }
  }
  pruneLater(service, directory) {
    clearTimeout(this.pruning.get(service));
    const timer = setTimeout(() => {
      this.pruning.delete(service);
      this.prune(service, directory).catch(error => console.warn('[media sources] Cache cleanup:', error.message));
    }, this.idleMs);
    timer.unref?.();
    this.pruning.set(service, timer);
  }
  // Remove the files unused for longest, but nothing on screen, playing or in use by a running call.
  async prune(service, directory) {
    const files = await cachedFiles(directory), root = await fsp.realpath(directory).catch(() => directory);
    let total = files.reduce((sum, row) => sum + row.size, 0), removed = 0;
    if (total <= this.cacheLimit) return 0;
    for (const {file, size} of files) {
      if (total <= this.cacheLimit * .8 || this.running.get(service)) break;
      const real = path.join(root, path.relative(directory, file));
      if (this.shown.has(real) || this.playing.includes(real)) continue;
      // Synchronous, so a call that starts later finds the file missing and downloads it again.
      try { fs.unlinkSync(file); total -= size; removed++; } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    return removed;
  }
  async entries() {
    await this.manager.ready;
    const extensions = this.manager.extensions;
    await extensions.activate('ui:media.sources', {continueOnError:true});
    return extensions.ui.list().filter(usable);
  }
  async catalog() {
    // An open library panel asks again when a source stops. That must not start the sources that just went to rest.
    if (this.known && this.rested && Date.now() - this.rested < 2000) return this.known;
    const entries = await this.entries();
    const results = await Promise.allSettled(entries.map(async entry => description(entry,
      await this.call(entry, 'describe', {}, {timeoutMs:10000}))));
    return this.known = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
  }
  async entry(id) {
    if (!short(id)) throw Error('Choose an enabled media source.');
    const lookup = list => list.find(entry => usable(entry) && entry.service === id);
    const entry = lookup(this.manager.extensions.ui.list()) || lookup(await this.entries());
    if (!entry) {
      // Enabled but not running: it crashed or was stopped, so "enable it" would be the wrong advice.
      const row = (await this.manager.list?.() || []).find(row => row.enabled && row.manifest?.main && id.startsWith(row.manifest.id + '.'));
      if (row) throw explained('stock.source_stopped', row.manifest.name + ' has stopped. In Settings → Plugins, select ' + row.manifest.name + ' and choose Trust & activate.', {name:row.manifest.name});
      throw explained('stock.source_disabled', 'This media source is unavailable. Enable its extension in Plugins.', {});
    }
    return entry;
  }
  async search(input, signal) {
    if (!KINDS.includes(input.kind)) throw Error('Unsupported media kind.');
    let source;
    if (input.provider?.includes('.')) {
      const entry = await this.entry(input.provider);
      const details = description(entry, await this.call(entry, 'describe', {}, {signal}));
      if (details.kinds.includes(input.kind)) source = details;
    } else {
      const matches = (await this.catalog()).filter(row => row.kinds.includes(input.kind));
      source = input.provider ? matches.find(row => row.name.toLowerCase() === String(input.provider).toLowerCase()) : matches[0];
    }
    if (!source) throw Error('No enabled media source for this request. Check Plugins.');
    if (!source.configured) throw Error('Configure ' + source.name + ' in Settings → Plugins.');
    const entry = await this.entry(source.id);
    const {requestId,provider,...params} = input;
    const value = await this.call(entry, 'search', params, {signal});
    if (!Array.isArray(value?.results) || value.results.length > 100 || ![value.page,value.pages,value.total].every(n => Number.isSafeInteger(n) && n >= 0)) throw Error('Invalid media search page.');
    return {page:value.page, pages:value.pages, total:value.total, results:value.results.map(item => ({...resultItem(item, entry, input.kind), sourceLinks:source.sourceLinks}))};
  }
  async preview(item, signal) {
    const entry = await this.entry(item.sourceId);
    const runtime = this.manager.extensions;
    const job = runtime.services.get(entry.service)?.job;
    if (!job) throw Error('Media source is unavailable.');
    const result = await this.call(entry, 'preview', {item}, {signal});
    const [file,cache] = await Promise.all([fsp.realpath(result.path), fsp.realpath(path.join(job.storage, 'media-cache'))]);
    const relative = path.relative(cache, file);
    if (relative.startsWith('..') || path.isAbsolute(relative) || !relative || !/\.(png|jpe?g|webp|gif|mp3|wav|ogg|flac|aac|m4a|opus)$/i.test(file) || !(await fsp.stat(file)).isFile()) throw Error('Invalid media source preview.');
    if (runtime.services.get(entry.service)?.job !== job) throw Error('Media source stopped.');
    if (/\.(png|jpe?g|webp|gif)$/i.test(file)) this.shown.add(file);
    else this.playing = [file, ...this.playing.filter(other => other !== file)].slice(0, 4);
    const now = new Date();
    await fsp.utimes(file, now, now).catch(() => {}); // The time of last use orders the cleanup.
    return {path:file};
  }
  async source(item) {
    const entry = await this.entry(item.sourceId);
    const result = await this.call(entry, 'source', {item});
    const url = new URL(result.url);
    if (url.protocol !== 'https:' || url.username || url.password) throw Error('Invalid media source link.');
    return url.href;
  }
  async download(item, signal) {
    const entry = await this.entry(item.sourceId);
    const runtime = this.manager.extensions, media = this.manager.extensionMedia;
    const job = runtime.services.get(entry.service)?.job;
    if (!job) throw Error('Media source is unavailable.');
    const {artifact,credit} = await this.call(entry, 'download', {item}, {signal});
    try {
      if (!credit || typeof credit !== 'object' || Array.isArray(credit) || JSON.stringify(credit).length > 16384 ||
        !Object.values(credit).every(value => typeof value === 'string' || typeof value === 'boolean')) throw Error('Invalid media credit.');
      const verified = await media.item(job, artifact.id);
      if (verified.type !== mediaType(item.kind)) throw Error('Downloaded media has the wrong type.');
      const hash = crypto.createHash('sha256').update(JSON.stringify([entry.service, item.id, credit])).update('\0');
      for await (const chunk of fs.createReadStream(verified.path, {signal})) hash.update(chunk);
      const dest = path.join(this.directory, hash.digest('hex') + path.extname(verified.path));
      await fsp.mkdir(this.directory, {recursive:true});
      await publishFile(verified.path, dest);
      signal?.throwIfAborted();
      if (verified.type === 'model') {
        return {type:'model', path:dest, name:verified.name, size:verified.size, animations:verified.animations, credit};
      }
      const [probed] = await this.probe([dest]);
      if (probed.error) throw Error(probed.error);
      signal?.throwIfAborted();
      return {...probed, name:verified.name, credit};
    } finally {
      if (artifact?.id) await media.release(job, artifact.id).catch(() => {});
    }
  }
}
module.exports = {MediaSources, mediaSourceError};
