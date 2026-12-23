const { app, BrowserWindow, ClipboardItem, ipcMain, clipboard, dialog, shell, net, nativeImage, powerSaveBlocker, Menu, screen, protocol } = require('electron');
const { pathToFileURL } = require('node:url');
const { trustRenderer, allowsApplicationIpc } = require('./system/windowSecurity.cjs');

require('./plugins/ipcGuard.cjs').installExtensionViewIpcGuard(ipcMain, allowsApplicationIpc);
protocol.registerSchemesAsPrivileged([require('./plugins/extensionViewProtocol.cjs').VIEW_SCHEME]);

const { scopedFetch, checkAbort, activityTimeout } = require("./system/cancel.cjs");
app.setName('ClipCraft');
// UI tests keep Chromium's own files (caches, cookies, local storage) in their test folder. Two test
// windows sharing the real profile make Chromium delete and recreate its local storage database.
if (process.env.FVE_SMOKE && !app.getPath('userData').startsWith(process.env.FVE_SMOKE)) app.setPath('userData', require('node:path').join(process.env.FVE_SMOKE, 'profile'));
// One ClipCraft at a time: a second launch would share the user-data folder and the media cache, and
// its autosaves and partial files would overwrite the first one's. It brings the running window
// forward instead. The UI test harness (FVE_SMOKE) runs several instances on purpose, each with its
// own folders.
if (!process.env.FVE_SMOKE && !app.requestSingleInstanceLock()) {
  app.quit();
  return;
}
app.on('second-instance', () => {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});
const quietSmoke=!!process.env.FVE_SMOKE&&process.env.FVE_SMOKE_QUIET==='1';
// UI tests keep every window off the screen and leave the keyboard with the app in use.
if (process.env.FVE_SMOKE) { if (process.env.FVE_SMOKE_VISIBLE !== '1') require('../tests/smoke/quietWindow.cjs'); }
// Keep the Windows driver workaround; macOS/Linux use Chromium's normal decode
// policy. FVE_GPU_VIDEO=0/1 explicitly disables/allows GPU video on any platform.
if (require('./system/videoPolicy.cjs').disableGpuVideo()) app.commandLine.appendSwitch('disable-accelerated-video-decode');
// The screen recording UI test uses Chromium's fake camera and microphone, never the real ones.
if (process.env.FVE_SMOKE && process.env.FVE_SMOKE_MODE === 'screenrec') {
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
}
// UI tests never touch the real macOS Keychain: safeStorage would ask the user to allow each new
// Electron binary (or stall while the Keychain decides), once per test process. Their settings
// live under the test folder and hold no keys, so Chromium's in-memory test keychain serves them.
if (process.env.FVE_SMOKE && process.platform === 'darwin') app.commandLine.appendSwitch('use-mock-keychain');
if (process.env.FVE_SMOKE && process.platform === 'linux') app.commandLine.appendSwitch('password-store','basic');
const path = require('path');
const fs = require('fs');
const os = require('os');
const editorFile = path.join(__dirname, '..', 'dist', 'index.html');
function localDevURL() {
  if (app.isPackaged || !process.env.VITE_DEV_SERVER_URL) return null;
  const url = new URL(process.env.VITE_DEV_SERVER_URL);
  if (!['http:', 'https:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.username || url.password) throw Error('The editor development server must use a loopback address.');
  return url.href;
}
const editorDevURL = localDevURL();
const editorURL = editorDevURL || pathToFileURL(editorFile).href;
const { FxJobs } = require("./export/fxjobs.cjs");
const { probe, runExport, exportAudio, toM4a, renderTimelineAudio, detectSilences, makeVisuals, needsProxy, makeProxy, makeQualityProxy, hasLibx265, pickEncoder } = require("./media/ffmpeg.cjs");
const { needsMediaCardThumbnail } = require('../shared/mediaCardThumbnail.mjs');
const { supportsFullSeekProxy } = require('../shared/mediaPreview.mjs');
const { qualityTargetSize } = require("./media/quality.cjs");
const { mediaWorkBudget } = require('./media/workBudget.cjs');
const whisper = require("./audio/whisper.cjs");
const cloudCaptions = require("./audio/cloudCaptions.cjs");

// Whisper lived under the old app name; move it instead of downloading ~150 MB again.
const whisperDir = () => {
  if (process.env.FVE_SMOKE) return path.join(process.env.FVE_SMOKE, 'whisper-test');
  const dir = path.join(app.getPath('userData'), 'whisper');
  const old = path.join(app.getPath('appData'), 'free-video-editor', 'whisper');
  if (!fs.existsSync(dir) && fs.existsSync(old)) {
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    fs.renameSync(old, dir);
  }
  return dir;
};

const VIDEO_EXT = ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v', 'wmv', 'flv', '3gp', 'mts', 'm2ts', 'ts', 'mpg', 'mpeg', 'ogv'];
const AUDIO_EXT = ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac', 'wma', 'aiff', 'aif', 'amr', 'ac3', 'mka'];
const IMAGE_EXT = ['png', 'apng', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'];

let win;
const pluginManager = require('./plugins/ipc.cjs').registerPlugins({
  ipcMain, app, dialog, getWindow:()=>win, fontDirectory:()=>fontDir(),
  root:path.join(process.env.FVE_SMOKE || app.getPath('userData'),'plugins'),
  bundledMediaDirectory: process.env.FVE_SMOKE && process.env.CLIPCRAFT_BUNDLED_MEDIA !== '1' ? undefined
    : app.isPackaged ? path.join(process.resourcesPath, 'app.asar.unpacked', 'electron', 'bundled-media') : path.join(__dirname, 'bundled-media'),
  examplesDirectory:!app.isPackaged && process.env.CLIPCRAFT_DEV_EXAMPLES === '1' ? path.join(__dirname,'../examples/plugins') : undefined,
});
let currentExport = null;
let exportSleepBlocker = null;
let exportBackgroundThrottle = null;
function exportActivity(active,progress=0) {
  if (active && exportSleepBlocker===null) exportSleepBlocker=powerSaveBlocker.start('prevent-app-suspension');
  if (!active && exportSleepBlocker!==null) {powerSaveBlocker.stop(exportSleepBlocker);exportSleepBlocker=null;}
  if (win && !win.isDestroyed()) {
    if (active && exportBackgroundThrottle===null) {exportBackgroundThrottle=win.webContents.getBackgroundThrottling();win.webContents.setBackgroundThrottling(false);}
    if (!active && exportBackgroundThrottle!==null) {win.webContents.setBackgroundThrottling(exportBackgroundThrottle);exportBackgroundThrottle=null;}
    win.setProgressBar(active?Math.max(0,Math.min(1,Number(progress)||0)):-1);
  }
}
ipcMain.handle('export:activity',(_event,state)=>exportActivity(state?.active===true,state?.progress));
function stopExportWork(){currentExport?.cancel();fxJobs.clear();for(const stream of textStreams.values())stream.kill();for(const bundle of projectExportBundles.values())bundle.controller.abort();}
// Every FFmpeg the main process started (proxies, thumbnails, clip renders, export helpers) stops with the app.
const childProcesses=require('./system/childProcesses.cjs');
// Quitting removes the export's working folders synchronously: the app is gone before an async cleanup runs.
app.on('will-quit',()=>{exportActivity(false);currentExport?.abandon?.();stopExportWork();for(const dir of [...frameDirs])dropFrames(dir);graphicsService?.abortAll();childProcesses.killAll();});
process.once('exit',()=>childProcesses.killAll());
// Working folders an earlier run left in the temp folder when it crashed (their owner process is gone), and
// half-rendered motion graphics (the service sweeps its partial folders when it starts).
app.whenReady().then(()=>{require('./system/workDirs.cjs').sweepWorkDirs();graphics();}).catch(()=>{});

// Restore the last window placement when it is still on a connected display.
function savedBounds() {
  const saved = !process.env.FVE_SMOKE && settings.getWindowState();
  if (!saved || saved.x === null || saved.y === null) return saved ? { width: saved.width, height: saved.height, maximized: saved.maximized } : null;
  const visible = screen.getAllDisplays().some(d => { const a = d.workArea; return saved.x < a.x + a.width - 80 && saved.x + saved.width > a.x + 80 && saved.y >= a.y - 20 && saved.y < a.y + a.height - 80; });
  return visible ? saved : { width: saved.width, height: saved.height, maximized: saved.maximized };
}
function createWindow() {
  const placement = savedBounds();
  const mac = process.platform === 'darwin';
  win = new BrowserWindow({
    width: placement?.width || 1400,
    height: placement?.height || 860,
    ...(Number.isFinite(placement?.x) ? { x: placement.x, y: placement.y } : {}),
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: '#07070e',
    title: 'ClipCraft',
    show: false,
    ...(quietSmoke?{focusable:false}:{}),
    // Align the close button with the Agent header icon and center the controls beside Project.
    ...(mac ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 14 } } : {}),
    // The .ico carries 16-256 px versions, so the title bar and taskbar stay sharp on Windows.
    icon: path.join(__dirname, '..', 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      // Dev server pages are http://localhost and must still read local media files.
      webSecurity: !editorDevURL,
      navigateOnDragDrop: false,
      // UI tests keep their local storage (the unsaved-project copy) in memory, away from the real one.
      ...(process.env.FVE_SMOKE ? { partition: 'fve-smoke' } : {}),
    },
  });
  trustRenderer(win.webContents, editorURL);
  if (editorDevURL) win.loadURL(editorDevURL);
  else win.loadFile(editorFile);
  // Show once painted (no blank frame), at the remembered size; first launch opens maximized.
  let shown = false;
  const showWindow = () => {
    if (shown || !win || win.isDestroyed()) return; shown = true;
    if (process.env.FVE_SMOKE) return; // UI tests show and size their own window
    if (!placement || placement.maximized) win.maximize();
    win.show();
  };
  win.once('ready-to-show', showWindow);
  setTimeout(showWindow, 3000);
  // A desktop app does not zoom like a web page (pinch or Ctrl+wheel).
  win.webContents.setVisualZoomLevelLimits(1, 1).catch(() => {});
  win.webContents.on('zoom-changed', () => win.webContents.setZoomFactor(1));
  const rememberPlacement = () => {
    if (process.env.FVE_SMOKE || !win || win.isDestroyed()) return;
    try { settings.setWindowState({ ...win.getNormalBounds(), maximized: win.isMaximized(), fullScreen: win.isFullScreen() }); } catch {}
  };
  win.on('close', rememberPlacement);
  win.once('closed', () => timelineCapture.close());
  // Native right-click menu for text fields and selected text (cut, copy, paste, spelling).
  win.webContents.on('context-menu', (_e, params) => {
    if (!params.isEditable && !params.selectionText) return;
    const items = [];
    if (params.misspelledWord) {
      for (const word of (params.dictionarySuggestions || []).slice(0, 5)) items.push({ label: word, click: () => win.webContents.replaceMisspelling(word) });
      if (params.dictionarySuggestions?.length) items.push({ type: 'separator' });
    }
    if (params.isEditable) items.push({ ...menuRole('undo'), enabled: params.editFlags.canUndo }, { ...menuRole('redo'), enabled: params.editFlags.canRedo }, { type: 'separator' },
      { ...menuRole('cut'), enabled: params.editFlags.canCut }, { ...menuRole('copy'), enabled: params.editFlags.canCopy }, { ...menuRole('paste'), enabled: params.editFlags.canPaste },
      { type: 'separator' }, { ...menuRole('selectAll'), enabled: params.editFlags.canSelectAll });
    else items.push({ ...menuRole('copy'), enabled: params.editFlags.canCopy });
    Menu.buildFromTemplate(items).popup({ window: win });
  });
  win.on('close', (e) => {
    if (allowClose) return;
    e.preventDefault();
    win.webContents.send('app:closeRequest');
    clearTimeout(closeTimer);
    closeTimer = setTimeout(closeNow, 5000);
  });
  // The interface files may be missing for a moment (being rebuilt by "npm run build" / "npm start" in another
  // window) or the page may crash: load it again instead of leaving a black window.
  let reloads = 0;
  const reloadSoon = () => {
    if (reloads++ < 10) setTimeout(() => { if (win && !win.isDestroyed()) win.webContents.reload(); }, 1500);
  };
  win.webContents.on('did-fail-load', (_e, code, desc, _url, isMainFrame) => {
    if (!isMainFrame || code === -3) return;
    logCrash('page failed to load', { code, desc });
    reloadSoon();
  });
  win.webContents.on('render-process-gone', (_e, d) => {
    timelineCapture.close();
    exportActivity(false);stopExportWork();dropExportTargetsOf(win.webContents);
    if (d.reason === 'clean-exit') return;
    logCrash('interface crashed', { reason: d.reason, exitCode: d.exitCode });
    recovered = true; // the interface reloads and restores the project it autosaved
    reloadSoon();
  });
  const exportOwner = win.webContents;
  exportOwner.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) dropManualExportTargetsOf(exportOwner);
  });
  exportOwner.once('destroyed', () => dropManualExportTargetsOf(exportOwner));
  win.webContents.on('unresponsive', () => logCrash('interface not responding', {}));
  win.webContents.on('console-message', (e) => { // the event object (Electron 35+); the positional arguments are deprecated
    if (e.level === 'error') logCrash('interface error', { message: String(e.message).slice(0, 500), at: `${path.basename(e.sourceId || '')}:${e.lineNumber}` });
  });
  win.webContents.on('did-start-loading', () => {
    latestCoverRequests.delete(win.webContents);
    pickedAgentExecutables.delete(win.webContents);
    externalAgents.rendererGone();
  });
  win.webContents.on('render-process-gone', () => externalAgents.rendererGone());
  win.webContents.on('did-finish-load', () => {
    // An empty page (index.html written but the scripts not yet): check that the interface started.
    setTimeout(() => {
      if (!win || win.isDestroyed()) return;
      win.webContents.executeJavaScript("!!(document.getElementById('root') && document.getElementById('root').children.length)")
        .then((ok) => { if (ok) reloads = 0; else reloadSoon(); }).catch(() => {});
    }, 4000);
  });
  if (process.env.FVE_SMOKE) {
    win.webContents.once('did-finish-load', () => require("../tests/smoke/index.cjs")(win, app, process.env.FVE_SMOKE));
  }
}

// ---- Crash log: <userData>/logs/crash.log, so a black or frozen window can be explained afterwards. ----
// Only what went wrong and the app's memory use: no project content, no keys.
let recovered = false;
const crashDir = () => (process.env.FVE_SMOKE ? path.join(process.env.FVE_SMOKE, 'logs') : path.join(app.getPath('userData'), 'logs'));
let lastLog = { key: '', at: 0 };
function logCrash(what, details) {
  try {
    const key = `${what}|${JSON.stringify(details)}`;
    if (key === lastLog.key && Date.now() - lastLog.at < 5000) return; // the same error repeating every frame
    lastLog = { key, at: Date.now() };
    const dir = crashDir();
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'crash.log');
    const mem = app.getAppMetrics().map((m) => `${m.type}:${Math.round((m.memory?.workingSetSize || 0) / 1024)}MB`).join(' ');
    const line = `${new Date().toISOString()} v${app.getVersion()} ${what} ${JSON.stringify(details)} | memory ${mem}\n`;
    if (fs.existsSync(file) && fs.statSync(file).size > 300000) fs.writeFileSync(file, fs.readFileSync(file, 'utf8').slice(-150000));
    fs.appendFileSync(file, line);
  } catch {
    // logging must never break the app
  }
}
// Graphics chip and driver, written with graphics process crashes.
let gpuName = '';
app.whenReady().then(() => app.getGPUInfo('basic')).then((info) => {
  const g = (info.gpuDevice || []).find((x) => x.active) || (info.gpuDevice || [])[0];
  if (g) gpuName = `${Number(g.vendorId).toString(16)}:${Number(g.deviceId).toString(16)} driver ${g.driverVersion || '?'}`;
}).catch(() => {});
app.on('child-process-gone', (_e, d) => {
  if (d.reason === 'clean-exit') return;
  logCrash(`${d.type} process gone`, { reason: d.reason, exitCode: d.exitCode, name: d.name || '', ...(d.type === 'GPU' ? { gpu: gpuName } : {}) });
});
ipcMain.handle('app:recovered', () => {
  const r = recovered;
  recovered = false;
  return r;
});
ipcMain.handle('app:openCrashLog', () => {
  const file = path.join(crashDir(), 'crash.log');
  if (fs.existsSync(file)) shell.showItemInFolder(file);
  return fs.existsSync(file);
});

async function probeAll(files) {
  const items = [];
  for (const file of files) {
    try {
      const info = await probe(file);
      items.push({ path: file, name: path.basename(file), ...info });
    } catch (e) {
      const reason = require('./media/importErrors.cjs').importErrorKey(e);
      if (reason) console.warn('Import refused:', path.basename(file), e.message);
      items.push({ path: file, name: path.basename(file), error: reason ? i18n.t(reason) : e.message });
    }
  }
  queueVisuals(items.filter((i) => !i.error));
  return items;
}

// Thumbnails and waveforms are generated in the background; the UI gets each result
// through 'media:visuals' so importing never waits for them. How many jobs run at once
// is the performance mode's concurrency knob (measured per mode — see PERF-REPORT).
const visualsQueue = [];
const visualsQueued = new Set();
let visualsActive = 0;
const VISUALS_CONCURRENCY = { 'low-end': 1, balanced: 2, 'high-performance': 3 };
const visualTasks = new Map();
const backgroundVisuals = (item, cache, emit) => {
  if (!visualTasks.has(item.path)) {
    const task = makeVisuals(item, cache, emit).catch(() => {}).finally(() => visualTasks.delete(item.path));
    visualTasks.set(item.path, task);
  }
  // Do not occupy a proxy-preparation slot while optional visuals are deferred.
  return Promise.resolve();
};
ipcMain.handle('media:foregroundWork', (_event, state) => {
  mediaWorkBudget.setState({ playing: state?.playing === true, exporting: state?.exporting === true,
    limit: VISUALS_CONCURRENCY[settings.getPerfMode()] || 2 });
});

function queueVisuals(items) {
  for (const it of items) {
    if (it.type === 'image' && !needsMediaCardThumbnail(it)) continue;
    if (visualsQueued.has(it.path)) continue;
    if (visualTasks.has(it.path) && !needsPreviewWork(it)) continue;
    visualsQueued.add(it.path);
    visualsQueue.push(it);
  }
  pumpVisuals();
}

function needsPreviewWork(item) {
  if (item.type !== 'video') return false;
  if (!item.vcodec || item.pixFmt === undefined || item.hdr === undefined) return true;
  const quality = settings.getQuality(), scaled = quality !== 'full' && qualityTargetSize(item.width, item.height, quality);
  if (scaled && item.proxies?.[quality] == null) return true;
  if (quality === 'full' && !item.proxy && !item.proxyFailed && supportsFullSeekProxy(item)) return true;
  return needsProxy(item) && !item.proxy && !item.proxyFailed && (quality === 'full' || quality === 'high' || !scaled);
}

// Thumbnails, waveforms and preview proxies. Not "cache": on Windows that is the same folder as Chromium's own
// "Cache", which Chromium cleans, deleting our files. Proxies left there by older versions are moved over once.
let mediaCacheReady = false;
function mediaCacheDir() {
  // UI tests use their own folder (they make and delete proxies).
  const dir = process.env.FVE_SMOKE ? path.join(process.env.FVE_SMOKE, 'media-cache-test') : path.join(app.getPath('userData'), 'media-cache');
  if (!mediaCacheReady) {
    mediaCacheReady = true;
    fs.mkdirSync(dir, { recursive: true });
    // Half-written files of jobs that were running when the app last stopped.
    childProcesses.sweepPartFiles(dir);
    const old = path.join(app.getPath('userData'), 'cache');
    try {
      for (const f of fs.readdirSync(old)) {
        if (!/-proxy\.mp4$/.test(f)) continue; // thumbnails and waveforms are quick to make again
        try { fs.renameSync(path.join(old, f), path.join(dir, f)); } catch { /* in use or already there */ }
      }
    } catch { /* no old folder */ }
  }
  return dir;
}

function pumpVisuals() {
  const limit = VISUALS_CONCURRENCY[settings.getPerfMode()] || 2;
  while (visualsActive < limit && visualsQueue.length) {
    visualsActive++;
    processVisualItem(visualsQueue.shift())
      .catch(() => {})
      .finally(() => { visualsActive--; pumpVisuals(); });
  }
}

async function processVisualItem(it) {
  const quality = settings.getQuality();
  let latest = it;
  try {
    latest = await require('./media/preparePreview.cjs').preparePreview(it, quality, mediaCacheDir(),
      patch => { if (win && !win.isDestroyed()) win.webContents.send('media:visuals', { path: it.path, ...patch }); },
      { probe, needsProxy, makeProxy, makeQualityProxy, makeVisuals: backgroundVisuals });
  } finally {
    visualsQueued.delete(it.path);
    // A quality switch during an encode must not get lost behind deduplication.
    // Completed paths travel into the next job so its metadata merge retains them.
    if (settings.getQuality() !== quality) queueVisuals([latest]);
  }
}

// Playback quality: the current level, the space the scaled copies take, and deleting them
// (only at Full quality, so the player is never left pointing at deleted files).
const proxyFiles = () => {
  try {
    return fs.readdirSync(mediaCacheDir()).filter((f) => /-(lproxy|qfull|qhigh|qmedium|qlow)\.(?:mp4|webm)$/.test(f)).map((f) => path.join(mediaCacheDir(), f));
  } catch {
    return [];
  }
};
const proxyStatus = () => {
  const quality = settings.getQuality();
  const files = proxyFiles();
  return { on: quality !== 'full', quality, files: files.length, bytes: files.reduce((n, f) => n + fs.statSync(f).size, 0) };
};
ipcMain.handle('proxy:status', () => proxyStatus());
ipcMain.handle('proxy:setQuality', (_e, q) => {
  settings.setQuality(q);
  return proxyStatus();
});
// Performance mode: a bundle applied on selection — Low-End defaults playback to the
// Low tier, High-Performance to Full, Balanced leaves the user's tier alone. The other
// knobs (visuals concurrency, export priority) read the persisted mode where they run.
ipcMain.handle('perf:getMode', () => settings.getPerfMode());
ipcMain.handle('perf:setMode', (_e, mode) => {
  const m = settings.setPerfMode(mode);
  mediaWorkBudget.setState({ limit: VISUALS_CONCURRENCY[m] || 2 });
  if (m === 'low-end') settings.setQuality('low');
  if (m === 'high-performance') settings.setQuality('full');
  pumpVisuals(); // a wider or narrower gate applies to the queue right away
  return { mode: m, ...proxyStatus() };
});
// keep: the copies the open project's player plays at Full quality (the compatibility proxies of HEVC,
// ProRes, 10-bit or very large sources share the High copy's file): those stay. A project opened
// later finds its deleted copies missing and makes them again (projectfile.cjs checkGenerated).
ipcMain.handle('proxy:clear', (_e, keep) => {
  if (settings.getQuality() !== 'full') return { ...proxyStatus(), deleted: [] };
  const deleted = [], kept = new Set((Array.isArray(keep) ? keep : []).filter(f => typeof f === 'string').map(f => path.resolve(f)));
  for (const f of proxyFiles()) {
    if (kept.has(path.resolve(f))) continue;
    try {
      fs.rmSync(f);
      deleted.push(f);
    } catch { /* still open in the player */ }
  }
  return { ...proxyStatus(), deleted };
});

// Adjust > Auto: a few small frames of the clip (the analysis itself runs in the renderer, src/features/effects/autocolor.js).
ipcMain.handle('color:sample', async (_e, item, from, to) => {
  try {
    if (!item || !fs.existsSync(item.path)) return { error: i18n.t('main.video_file_not_found') };
    const frames = await require("./media/ffmpeg.cjs").sampleFrames(item, from, to);
    return frames.length ? { frames } : { error: i18n.t('main.could_not_read_pictures_from_clip') };
  } catch (e) {
    return { error: e.message };
  }
});

ipcMain.handle('media:ensureVisuals', (_e, items) => queueVisuals(items.filter((i) => i && fs.existsSync(i.path))));

ipcMain.handle('media:import', async (_e, kind) => {
  const photosOnly = kind === 'image';
  const imageFilter = { name: i18n.t('main.filter_images'), extensions: IMAGE_EXT };
  const res = await dialog.showOpenDialog(win, {
    title: i18n.t('home.import_media'),
    properties: photosOnly ? ['openFile'] : ['openFile', 'multiSelections'],
    filters: photosOnly ? [imageFilter] : [
      { name: i18n.t('app.media'), extensions: [...VIDEO_EXT, ...AUDIO_EXT, ...IMAGE_EXT] },
      { name: i18n.t('pack.video'), extensions: VIDEO_EXT },
      { name: i18n.t('edit-plan-card.audio'), extensions: AUDIO_EXT },
      imageFilter,
    ],
  });
  return res.canceled ? [] : probeAll(res.filePaths);
});

// Locate an offline media item: the user picks its file; other offline items that sat under the same old
// folder are looked for at the same relative path under the chosen file's folder. Only paths of files that
// exist are returned; the renderer re-points the items (one Undo step) and their copies are made again.
ipcMain.handle('media:locate', async (_e, oldPath, others) => {
  if (typeof oldPath !== 'string' || !oldPath) return null;
  const name = path.basename(oldPath.replace(/\\/g, '/'));
  const res = await dialog.showOpenDialog(win, { title: i18n.t('main.locate_media', { name }), properties: ['openFile'],
    filters: [{ name: i18n.t('app.media'), extensions: [...VIDEO_EXT, ...AUDIO_EXT, ...IMAGE_EXT] }, { name: i18n.t('main.filter_all_files'), extensions: ['*'] }] });
  if (res.canceled || !res.filePaths[0]) return null;
  const chosen = res.filePaths[0], pf = require('./project/projectfile.cjs'), moved = {}, metadata = {};
  const inspect = async file => {
    if (path.extname(file).toLowerCase() === '.glb') {
      const { size, animations } = await require('./graphics/scene3d.cjs').inspectModel(file);
      return { type: 'model', size, animations };
    }
    const info = await probe(file, { includeVideoLength: true });
    return { ...info, size: (await fs.promises.stat(file)).size };
  };
  try { metadata[chosen] = await inspect(chosen); }
  catch (error) { return { error: error.message }; }
  for (const other of new Set(Array.isArray(others) ? others.slice(0, 5000) : [])) {
    if (typeof other !== 'string' || other === oldPath) continue;
    const file = pf.relocatedPath(oldPath, chosen, other);
    try {
      if (!file || !(await fs.promises.stat(file)).isFile()) continue;
      metadata[file] ??= await inspect(file);
      moved[other] = file;
    } catch { /* unavailable or unreadable siblings remain offline */ }
  }
  return { path: chosen, moved, metadata };
});

// Files dropped from the file manager. A file of another kind is answered too: a drop that does nothing looks broken.
ipcMain.handle('media:probe', async (_e, files) => {
  const ok = [...VIDEO_EXT, ...AUDIO_EXT, ...IMAGE_EXT];
  const readable = (f) => ok.includes(path.extname(f).slice(1).toLowerCase());
  return [...await probeAll(files.filter(readable)),
    ...files.filter((f) => !readable(f)).map((f) => ({ path: f, name: path.basename(f), error: i18n.t('main.import_not_media') }))];
});

// Voice-over recorded in the UI (MediaRecorder webm) -> m4a in the user data folder.
ipcMain.handle('media:saveRecording', async (_e, bytes) => {
  const dir = path.join(app.getPath('userData'), 'recordings');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const webm = path.join(dir, `voiceover-${stamp}.webm`);
  fs.writeFileSync(webm, Buffer.from(bytes));
  const m4a = webm.replace(/\.webm$/, '.m4a');
  try {
    await toM4a(webm, m4a);
  } catch (e) {
    // The conversion failed (an empty or cut-off recording, a full disk): nothing is swallowed. An empty file is
    // removed; otherwise the original is kept and added if it plays, or the message says where it is.
    fs.rmSync(m4a, { force: true });
    if (!(bytes?.byteLength > 0)) { fs.rmSync(webm, { force: true }); return { error: i18n.t('main.recording_was_empty') }; }
    const [kept] = await probeAll([webm]);
    if (kept && !kept.error && kept.duration > 0) return kept;
    return { error: `${i18n.t('main.could_not_save_recording', { reason: String(e.message || '').trim().split('\n').pop() })} ${i18n.t('main.original_was_kept', { path: webm })}` };
  }
  fs.rmSync(webm, { force: true });
  return (await probeAll([m4a]))[0];
});

// ---- Your fonts: .ttf / .otf / .woff / .woff2 kept in <userData>/fonts for every project. ----
const userFonts = require('./export/fonts.cjs');
const fontDir = () => (process.env.FVE_SMOKE ? path.join(process.env.FVE_SMOKE, 'fonts-test') : path.join(app.getPath('userData'), 'fonts'));
const fontList = async () => {await pluginManager.ready;return [...userFonts.list(fontDir()).map(({ id, name }) => ({ id, name })), ...await pluginManager.fonts()];};
ipcMain.handle('fonts:list', () => fontList());
ipcMain.handle('fonts:import', async (_e, files) => {
  try {
    let paths = Array.isArray(files) ? files.filter((f) => typeof f === 'string') : null;
    if (!paths) {
      const res = await dialog.showOpenDialog(win, {
        title: i18n.t('main.add_fonts'), properties: ['openFile', 'multiSelections'],
        filters: [{ name: i18n.t('font-picker.fonts'), extensions: userFonts.EXT.map((x) => x.slice(1)) }],
      });
      if (res.canceled) return { added: [], skipped: [], list: await fontList() };
      paths = res.filePaths;
    }
    return { ...userFonts.add(fontDir(), paths), list: await fontList() };
  } catch (e) {
    return { error: e.message };
  }
});
ipcMain.handle('fonts:data', async (_e, id, face=0) => {
  if(typeof id==='string'&&id.startsWith('pack-font:'))return (await pluginManager.contentBytes(id,'font',face)).bytes;
  const file = userFonts.fileOf(fontDir(), id);
  return file ? fs.readFileSync(file) : null;
});
ipcMain.handle('fonts:remove', async (_e, id) => {
  if(typeof id==='string'&&id.startsWith('pack-font:'))throw Error('Manage font packs in Settings → Plugins.');
  try {
    userFonts.remove(fontDir(), id);
  } catch (e) {
    return { error: e.message };
  }
  return { list: await fontList() };
});

// ---- Favorites (sounds, videos, photos), kept across projects. UI tests use their own file. ----
const favorites = require("./project/favorites.cjs");
const favDir = () => (process.env.FVE_SMOKE ? path.join(process.env.FVE_SMOKE, 'favorites-test') : app.getPath('userData'));
ipcMain.handle('favorites:list', () => favorites.list(favDir()));
ipcMain.handle('favorites:toggle', (_e, entry) => {
  try {
    return favorites.toggle(favDir(), entry);
  } catch (e) {
    return { error: e.message };
  }
});

// Online media flows through the same enabled extension services for the UI and CraftAI.
const mediaLibraryRoot = process.env.FVE_SMOKE ? path.join(process.env.FVE_SMOKE,'library-test') : path.join(app.getPath('userData'),'library');
const {MediaSources, mediaSourceError} = require('./library/mediaSources.cjs');
const mediaSources = new MediaSources(pluginManager, path.join(mediaLibraryRoot,'imports'), probeAll);
ipcMain.handle('mediaSources:list', () => mediaSources.catalog());
ipcMain.handle('mediaSources:search', (event, input) => withAgentJob(event, input.requestId, async signal => {
  try { return await mediaSources.search(input, signal); } catch (e) { return mediaSourceError(e); }
}));
ipcMain.handle('mediaSources:preview', async (_event, item) => {
  try { return await mediaSources.preview(item); } catch (e) { return mediaSourceError(e); }
});
ipcMain.handle('mediaSources:source', async (_event, item) => {
  try { await shell.openExternal(await mediaSources.source(item)); return true; } catch (e) { return mediaSourceError(e); }
});
ipcMain.handle('mediaSources:add', (event, item, options={}) => withAgentJob(event, options.requestId, async signal => {
  try { return await mediaSources.download(item, signal); } catch (e) { return mediaSourceError(e); }
}));

// Project files the user picked in a Save or Open dialog: only these are written without asking (auto save).
const projectFiles = new Set();
const persistence = new (require('./project/persistence.cjs').ProjectPersistence)();
const sidecar = require('./project/sidecar.cjs');
// The chat sidecar, then the document (docs/architecture/project-file.md): chat undefined keeps the
// sidecar as it is, null removes it. The sidecar lands first: the first save of an older file strips
// the chat it embeds from the document, so the document must never be the only write that succeeded.
const writeProjectFiles = async (file, json, chat) => {
  if (json != null) await pluginManager.extensionMedia.retention.retain(json,()=>persistence.writeProject(file, json, chat),{durable:true});
  else if (chat !== undefined) await persistence.writeChat(file, chat);
};
// Choosing a destination is separate from preparation: canceling the picker
// never runs hooks or publishes a staged editor change.
const pickProjectSaveTarget=async(file,opts={})=>{
 if(file&&projectFiles.has(file)&&!opts.saveAs)return file;
 const name=String(opts.name||'project').replace(/[\\/:*?"<>|]+/g,'').trim()||'project';
 const res=await dialog.showSaveDialog(win,{title:opts.saveAs?i18n.t('main.save_project_as'):i18n.t('main.save_project'),defaultPath:file||`${name}.clipcraft.json`,filters:[{name:i18n.t('main.filter_project'),extensions:['json']}]});
 if(res.canceled)return null;projectFiles.add(res.filePath);return res.filePath;
};
ipcMain.handle('project:saveTarget',async(_event,file,opts)=>{try{return await pickProjectSaveTarget(file,opts);}catch(error){return {error:i18n.t('main.could_not_save_project',{reason:error.message})};}});
ipcMain.handle('project:save',async(_event,json,file,opts={})=>{
 try{const target=await pickProjectSaveTarget(file,opts);if(!target)return null;await writeProjectFiles(target,json,opts.chat);return target;}
 catch(error){return {error:i18n.t('main.could_not_save_project',{reason:error.message})};}
});
// An agent's save_project with a path (docs/design/external-agent-mcp.md): no dialog, so only a
// new *.clipcraft.json in an existing folder, or the project's own file; never another existing file.
const checkAgentProjectTarget=(target,current)=>{
  if (typeof target !== 'string' || !path.isAbsolute(target)) return { error: 'Give an absolute path ending in .clipcraft.json.' };
  const file = path.resolve(target);
  if (!/\.clipcraft\.json$/i.test(file)) return { error: 'The path must end in .clipcraft.json.' };
  if (!fs.existsSync(path.dirname(file)) || !fs.statSync(path.dirname(file)).isDirectory()) return { error: `The folder ${path.dirname(file)} does not exist.` };
  const own = typeof current === 'string' && path.resolve(current) === file;
  if (!own) {
    for (const target of [file, sidecar.chatPath(file)]) {
      if (fs.lstatSync(target, { throwIfNoEntry: false })) return { error: `${target} already exists. Choose a new file name; existing files are never overwritten.` };
    }
  }
  return {file, own};
};
ipcMain.handle('project:saveAgentTarget',(_event,target,current)=>{try{return checkAgentProjectTarget(target,current);}catch(error){return {error:`Could not save the project: ${error.message}`};}});
ipcMain.handle('project:saveAgent', async (_e, json, target, current, chat) => {
  try {
    const checked=checkAgentProjectTarget(target,current);if(checked.error)return checked;const file=checked.file;
    if (checked.own) await writeProjectFiles(file, json, chat);
    else await pluginManager.extensionMedia.retention.retain(json, () => persistence.writeNewProject(file, json, chat), { durable: true });
    projectFiles.add(file);
    return { file };
  } catch (e) {
    return { error: `Could not save the project: ${e.message}` };
  }
});
// Auto save: rewrites an already chosen project file (json), its chat sidecar (chat), or both.
ipcMain.handle('project:autosave', async (_e, file, json, chat) => {
  if (!projectFiles.has(file)) return false;
  try {
    await writeProjectFiles(file, json, chat);
    return true;
  } catch {
    return false;
  }
});

async function openProjectFile(filePath, allowUnreadable = false) {
  const result = await persistence.readProject(filePath, mediaCacheDir(), allowUnreadable);
  if (!result) return null;
  if (result.invalid) return { error: i18n.t('main.not_a_project_file', { name: path.basename(result.file) }) };
  result.json = await require('./project/projectfile.cjs').refreshSizes(result.json, probe);
  projectFiles.add(result.file);
  return result;
}

ipcMain.handle('project:open', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: i18n.t('home.open_project'),
    properties: ['openFile'],
    filters: [{ name: i18n.t('main.filter_project'), extensions: ['json'] }],
  });
  if (res.canceled) return null;
  return openProjectFile(res.filePaths[0]);
});

// Reopen a known project file by path (Home screen recents): same refresh as project:open,
// no dialog. Returns null when the file is gone or unreadable.
ipcMain.handle('project:openPath', (_e, filePath) =>
  typeof filePath === 'string' && filePath ? openProjectFile(filePath, true) : null);

// ---- Per-project autosave slots (electron/project/autosave.cjs): one slot per project id under
// <userData>/autosave, so Home is a switchboard — leaving a project (Home, another open,
// a new project) flushes its slot, and every project the user touched is listed there.
const autosaveStore = require("./project/autosave.cjs");
const autosaveDir = () => (process.env.FVE_SMOKE ? path.join(process.env.FVE_SMOKE, 'autosave-test') : path.join(app.getPath('userData'), 'autosave'));
ipcMain.handle('slots:write', (_e, record) => /^[A-Za-z0-9_-]{1,80}$/.test(record?.id||'')?pluginManager.extensionMedia.retention.retain(record.projectJson,()=>persistence.writeSlot(autosaveDir(), record),{owner:'slot:'+record.id}):persistence.writeSlot(autosaveDir(), record));
ipcMain.handle('slots:writeChat', (_e, id, json) => persistence.writeSlotChat(autosaveDir(), id, json));
ipcMain.handle('slots:list', () => autosaveStore.listSlots(autosaveDir()));
ipcMain.handle('slots:forFile', (_e, filePath) => autosaveStore.slotForFile(autosaveDir(), filePath));
ipcMain.handle('project:rename', (_e, slotId, file, name) => persistence.renameProject(autosaveDir(), slotId, file, name));
ipcMain.handle('slots:read', async (_e, id) => {
  try {
    const { slot, knownFile } = await persistence.readSlot(autosaveDir(), id, mediaCacheDir());
    if (knownFile) projectFiles.add(knownFile);
    return slot;
  } catch (error) {
    return { error: error.message };
  }
});
ipcMain.handle('slots:delete', (_e, id) => /^[A-Za-z0-9_-]{1,80}$/.test(id||'')?pluginManager.extensionMedia.retention.retain(null,()=>autosaveStore.deleteSlot(autosaveDir(), id),{owner:'slot:'+id,successful:()=>!fs.existsSync(autosaveStore.slotPath(autosaveDir(),id))}):false);

const projectTemplates = require('./project/templates.cjs');
const templateDir = () => path.join(process.env.FVE_SMOKE || app.getPath('userData'), 'project-templates');
ipcMain.handle('project-templates:save', (_e, json, options) => projectTemplates.save(templateDir(), json, options));
ipcMain.handle('project-templates:frozen-graphics', (_e, project) => projectTemplates.frozenGraphics(project));
ipcMain.handle('project-templates:list', () => projectTemplates.list(templateDir()));
ipcMain.handle('project-templates:open', (_e, id) => projectTemplates.open(templateDir(), id));
ipcMain.handle('project-templates:remove', (_e, id) => projectTemplates.remove(templateDir(), id));
ipcMain.handle('project-templates:rename', (_e, id, title) => projectTemplates.rename(templateDir(), id, title));

// Recovery has an atomic native copy so reference replacement cannot outrun a
// delayed Chromium localStorage flush after a hard kill. The renderer mirrors it.
const recoveryFile=()=>path.join(process.env.FVE_SMOKE||app.getPath('userData'),'project-recovery.json');
ipcMain.handle('project:writeRecovery',(_event,json)=>pluginManager.extensionMedia.retention.retain(json,()=>persistence.writeProject(recoveryFile(),json),{owner:'recovery'}));
ipcMain.handle('project:readRecovery',async()=>{await pluginManager.ready;try{return await fs.promises.readFile(recoveryFile(),'utf8');}catch(error){if(error.code==='ENOENT')return null;throw error;}});

// Closing the window: the interface saves the project, or asks (in its own dialog) about a project that never had
// a file. If it does not answer (frozen), the window closes anyway after a few seconds; the next start offers the
// autosaved copy.
let allowClose = !!process.env.FVE_SMOKE && !['autosave','persistence-performance','extension-document-hooks'].includes(process.env.FVE_SMOKE_MODE);
let closeTimer = null;
let relaunchOnClose = false; // Restart from Settings: relaunch only once the close went through
const closeNow = () => {
  clearTimeout(closeTimer);
  allowClose = true;
  if (win && !win.isDestroyed()) win.close();
  if (relaunchOnClose) { relaunchOnClose = false; app.relaunch(); app.quit(); }
};
ipcMain.handle('app:closeNow', () => closeNow());
ipcMain.handle('app:closeCancel', () => { clearTimeout(closeTimer); relaunchOnClose = false; });
// The responsive editor owns close preparation after acknowledging the request.
// Preserve a pending Settings restart while extension hooks or Save are running.
ipcMain.handle('app:closeDefer', () => { clearTimeout(closeTimer); });

// Export happens in two steps: the UI renders the text layer to PNG frames (export:frame / export:blanks),
// then FFmpeg composes everything (export:run). Frame folders are only accepted if created by export:begin.
const frameDirs = new Set();
// The file the save dialog returned for each user export (by frame folder): the only existing file a
// user export may replace (electron/export/exportTarget.cjs).
const manualExportTargets = new Map();
// A save dialog can resolve after its renderer document was replaced.
const manualExportGenerations = new WeakMap();
const pickedBundleFolders = new WeakMap();
const projectExportBundles = new Map();
const { beginProjectBundle, prepareProjectBundle, publishProjectBundle } = require('./export/projectBundle.cjs');
const agentExportTargets = new Map();
const chapterPreviewDir = () => path.join(mediaCacheDir(), 'agent-chapter-previews');
const extensionExportTargets = new Map();
let currentExportFrameDir=null;
pluginManager.extensionExports.configure({
  begin(record){
    if(currentExport||agentExportTargets.size||extensionExportTargets.size||projectExportBundles.size)throw Error('Another export is already running.');
    const target=require('./agents/editorExport.cjs').createEditorExportTarget({...record.input,requestId:record.id,kind:'export'},{outputDir:process.env.FVE_SMOKE||app.getPath('downloads'),cacheDir:path.join(mediaCacheDir(),'extension-renders')});
    frameDirs.add(target.frameDir);extensionExportTargets.set(target.frameDir,{...target,record,sender:record.owner,controller:record.controller});return target;
  },
  cancel(record){if(record.target?.frameDir===currentExportFrameDir)stopExportWork();},
  async release(record){if(record.target.frameDir===currentExportFrameDir&&currentExport)await currentExport.promise.catch(()=>{});dropFrames(record.target.frameDir);},
});
const agentExportOutputs = new Map();
// Subtitle files the assistant wrote in this session, by path: { owner, fingerprint }.
const agentSubtitleOutputs = new Map();
// An assistant (in-app or outside agent) replaces an existing file only when this app wrote it for the
// same owner in this session and it is unchanged since; never another file, whatever the model asks.
const agentMayReplace = (owner, file) => {
  const output = agentExportOutputs.get(file) || agentSubtitleOutputs.get(file);
  try { return !!output && output.owner === owner && output.fingerprint === fileFingerprint(file); } catch { return false; }
};

ipcMain.handle('agent:exportBegin', (event, req = {}) => {
  try {
    if (currentExport || agentExportTargets.size || extensionExportTargets.size || projectExportBundles.size) throw Error('Another export is already running.');
    const key = agentRequestKey(event, req.requestId);
    if (agentRequests.has(key)) throw Error('This assistant request is already running.');
    const outputDir = process.env.FVE_SMOKE || app.getPath('downloads');
    const target = req.kind === 'bundle' ? agentProjectBundleTarget(event.sender, req, outputDir) : require('./agents/editorExport.cjs').createEditorExportTarget(req, {
      outputDir, cacheDir: req.kind === 'review' && req.chapter_preview === true ? chapterPreviewDir() : path.join(mediaCacheDir(), 'agent-reviews'),
      mayReplace: file => agentMayReplace(event.sender.id, file),
    });
    const controller = new AbortController(), destroyed = () => { controller.abort();dropFrames(target.frameDir); };
    controller.signal.addEventListener('abort', () => stopExportWork(), { once: true });
    event.sender.once('destroyed', destroyed);
    agentRequests.set(key, controller);frameDirs.add(target.frameDir);
    agentExportTargets.set(target.frameDir, { ...target, key, controller, sender: event.sender, destroyed,
      chapterPreview: req.kind === 'review' && req.chapter_preview === true });
    return target;
  } catch (error) { return { error: error.message }; }
});

ipcMain.handle('agent:roughCutPreviews', (event, ids) => {
  if (event.sender !== win?.webContents) throw Error('Chapter previews are available in the editor.');
  return require('./agents/editorExport.cjs').findChapterPreviews(chapterPreviewDir(), ids);
});

ipcMain.handle('export:begin', async (event, suggested, formatId='mp4') => {
  if(currentExport||agentExportTargets.size||extensionExportTargets.size||projectExportBundles.size)throw Error('Another export is already running.');
  const sender = event.sender;
  const generation = manualExportGenerations.get(sender);
  const {videoFormat,formatFromPath}=require('../shared/exportFormats.cjs'),format=videoFormat(formatId);
  let file = process.env.FVE_SMOKE ? path.join(process.env.FVE_SMOKE, 'ui-export.'+format.extension) : null;
  if (!file) {
    const base = String(suggested || 'export').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80) || 'export';
    const res = await dialog.showSaveDialog(win, {
      title: i18n.t('export.export_video'),
      defaultPath: `${base}.${format.extension}`,
      filters: [{ name: format.name, extensions: [format.extension] }],
    });
    if (res.canceled) return { canceled: true };
    file = res.filePath;
  }
  if (sender.isDestroyed() || manualExportGenerations.get(sender) !== generation) return { canceled: true };
  if(formatFromPath(file)?.id!==format.id)throw Error('Output path extension must match the selected export format');
  const frameDir = require('./system/workDirs.cjs').makeWorkDir('clipcraft-text-');
  frameDirs.add(frameDir);
  manualExportTargets.set(frameDir, { file, sender });
  return { file, format:format.id, frameDir };
});

async function pickBundleFolder(sender) {
  if (sender !== win.webContents) throw Error('Choose a destination in the editor.');
  const result = process.env.FVE_SMOKE ? { filePaths: [process.env.FVE_SMOKE] } : await dialog.showOpenDialog(win, {
    title: i18n.t('export.choose_bundle_destination'), properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || !result.filePaths?.[0]) return { canceled: true };
  const parent = fs.realpathSync(result.filePaths[0]);
  pickedBundleFolders.set(sender, parent);
  return { parent };
}

ipcMain.handle('export:pickBundleFolder', event => pickBundleFolder(event.sender));
function registerProjectBundle(sender, parent, name, format) {
  const frameDir = require('./system/workDirs.cjs').makeWorkDir('clipcraft-text-');
  frameDirs.add(frameDir);
  try {
    const bundle = beginProjectBundle(parent, name, format.extension);
    bundle.sender = sender;
    projectExportBundles.set(frameDir, bundle);
    const destination = path.join(parent, bundle.base, path.basename(bundle.file));
    return { file: bundle.file, format: format.id, frameDir, destination, parent };
  } catch (error) {
    dropFrames(frameDir);
    throw error;
  }
}

function agentProjectBundleTarget(sender, req, outputDir) {
  if (sender !== win.webContents || typeof req.requestId !== 'string' || !req.requestId || req.requestId.length > 100) throw Error('Project folder export requires an active editor request.');
  if (req.file_path !== undefined || req.overwrite !== undefined) throw Error('Project folder export creates a new folder. Specify destination_folder instead.');
  const parent = fs.realpathSync(req.destination_folder === undefined ? outputDir : require('./agents/editorFiles.cjs').localPath(req.destination_folder));
  if (!fs.statSync(parent).isDirectory()) throw Error('Choose an existing destination folder.');
  const format = require('../shared/exportFormats.cjs').exportSelection({ format: req.format });
  return { ...registerProjectBundle(sender, parent, req.name, format), requestId: req.requestId, revision: req.revision, kind: 'bundle', noOverwrite: true, timelineStart: 0 };
}

ipcMain.handle('export:beginBundle', async (event, name, formatId, parent) => {
  if (event.sender !== win.webContents) throw Error('Choose a destination in the editor.');
  if (!parent || parent !== pickedBundleFolders.get(event.sender)) {
    const selection = await pickBundleFolder(event.sender);
    if (selection.canceled) return selection;
    parent = selection.parent;
  }
  if (currentExport || agentExportTargets.size || extensionExportTargets.size || projectExportBundles.size) throw Error('Another export is already running.');
  return registerProjectBundle(event.sender, parent, name, require('../shared/exportFormats.cjs').videoFormat(formatId));
});

ipcMain.handle('export:prepareBundle', async (event, frameDir, document) => {
  const bundle = projectExportBundles.get(frameDir);
  if (bundle?.sender !== event.sender || bundle.preparing) throw Error('Invalid project folder export.');
  bundle.preparing = prepareProjectBundle(bundle, document, progress => {
    if (!event.sender.isDestroyed()) event.sender.send('export:progress', progress, { phase: 'bundle' });
  }, () => pluginManager.list());
  try { return { ok: true, renderPaths: await bundle.preparing }; }
  catch (error) { return { error: error.message }; }
  finally { if (!projectExportBundles.has(frameDir)) await require('./system/workDirs.cjs').removeWorkDir(bundle.dir); }
});

ipcMain.handle('export:publishBundle', (event, frameDir) => {
  const bundle = projectExportBundles.get(frameDir);
  if (bundle?.sender !== event.sender || !bundle.encoded) throw Error('Invalid project folder export.');
  try { return publishProjectBundle(bundle); }
  catch (error) { return { error: error.message }; }
});

// Text layer: raw frames from the interface, packed by FFmpeg into <frameDir>/text.mov as they come (textstream.cjs).
const { TextStream } = require("./export/textstream.cjs");
const { SparseTextStream } = require('./export/sparseText.cjs');
const textRenderCache = new (require('./export/renderCache.cjs').RenderCache)();
const textCacheKeys = new Map();
const textStreams = new Map(); // frameDir -> TextStream
const textStream = (dir) => {
  const s = textStreams.get(dir);
  if (!s) throw new Error('Unknown text layer');
  return s;
};
ipcMain.handle('export:textCached', async (_event, dir, width, height, fps, count, signature) => {
  if (!frameDirs.has(dir)) throw new Error('Unknown frame folder');
  const key = textRenderCache.key({signature,width,height,fps,count});
  const file = textRenderCache.get(key);if (!file) return false;
  try { await fs.promises.copyFile(file,path.join(dir,'text.mov'));return true; }
  catch { return false; }
});
ipcMain.handle('export:textBegin', (_e, dir, width, height, fps, options) => {
  if (!frameDirs.has(dir)) throw new Error('Unknown frame folder');
  textStreams.get(dir)?.kill();
  const Stream = options?.sparse ? SparseTextStream : TextStream;
  if (options?.cacheKey) textCacheKeys.set(dir,textRenderCache.key({signature:options.cacheKey,width,height,fps,count:options.count}));
  textStreams.set(dir, new Stream(require("./media/ffmpeg.cjs").ffmpegPath, dir, width, height, fps));
});
ipcMain.handle('export:textFrame', (_e, dir, frame) => textStream(dir).add(frame));
ipcMain.handle('export:textEnd', async (_e, dir) => {
  const s = textStream(dir);
  await s.finish();
  await textRenderCache.put(textCacheKeys.get(dir),s.file,{immutable:true}).catch(() => {});
  return s.count;
});

const dropFrames = (dir) => {
  if (!frameDirs.has(dir)) return;
  const owned = agentExportTargets.get(dir);
  if (owned) {
    agentExportTargets.delete(dir);agentRequests.delete(owned.key);
    if (!owned.sender.isDestroyed()) owned.sender.removeListener('destroyed', owned.destroyed);
  }
  frameDirs.delete(dir);manualExportTargets.delete(dir);
  extensionExportTargets.delete(dir);
  const bundle = projectExportBundles.get(dir);
  if (bundle) {
    projectExportBundles.delete(dir);
    bundle.controller.abort();
    try { fs.rmSync(bundle.dir, { recursive: true, force: true }); }
    catch { void require('./system/workDirs.cjs').removeWorkDir(bundle.dir); }
  }
  textStreams.get(dir)?.kill();
  textStreams.delete(dir);
  textCacheKeys.delete(dir);
  try { fs.rmSync(dir, { recursive: true, force: true }); }
  catch { void require('./system/workDirs.cjs').removeWorkDir(dir); }
};

ipcMain.handle('export:abort', (_e, dir) => dropFrames(dir));
function dropManualExportTargetsOf(contents) {
  manualExportGenerations.set(contents, (manualExportGenerations.get(contents) || 0) + 1);
  for (const [dir, target] of manualExportTargets) {
    if (target.sender !== contents) continue;
    // A running encoder releases its resources in export:run's finally block.
    if (dir === currentExportFrameDir && currentExport) currentExport.cancel();
    else dropFrames(dir);
  }
}

// A crash reloads the same WebContents, so 'destroyed' does not fire for its exports.
function dropExportTargetsOf(contents) {
  dropManualExportTargetsOf(contents);
  for (const [dir, owned] of [...agentExportTargets]) if (owned.sender === contents) { owned.controller.abort(); dropFrames(dir); }
  for (const [dir, owned] of [...extensionExportTargets]) if (owned.sender === contents) dropFrames(dir);
  for (const [dir, bundle] of projectExportBundles) if (bundle.sender === contents) dropFrames(dir);
}

// Animated effects pass (see electron/export/fxjobs.cjs): frames go to the interface's WebGL shaders and back.
const fxJobs = new FxJobs();
const fxCall = (fn) => async (...args) => {
  try {
    return { ok: true, value: await fn(...args) };
  } catch (e) {
    logCrash('effect export failed',{message:String(e.message).slice(0,3000)});
    return { ok: false, error: e.message };
  }
};
ipcMain.handle('fx:begin', fxCall((_e, project, spec) => fxJobs.begin(project, spec)));
ipcMain.handle('fx:read', fxCall((_e, id, count) => fxJobs.read(id, count)));
ipcMain.handle('fx:write', fxCall((_e, id, bytes) => fxJobs.write(id, bytes)));
ipcMain.handle('fx:end', fxCall((_e, id) => fxJobs.end(id)));
ipcMain.handle('fx:lut', fxCall((_e, size, bytes) => fxJobs.lut(size, bytes)));
ipcMain.handle('fx:clear', () => fxJobs.clear());
app.on('will-quit', () => { fxJobs.clear();fxJobs.cache.clear();textRenderCache.clear(); });

// What the bundled FFmpeg can do, for the export-quality UI (H.265 availability drives the summary's
// stated fallback). Cached: the encoder list does not change at runtime.
let exportCapsCache = null;
ipcMain.handle('export:caps', async () => {
  exportCapsCache ||= (async () => ({ vp9:require('./media/ffmpeg.cjs').hasVp9(),libx265: hasLibx265(), h265Hardware: (await pickEncoder('h265')) === 'hevc_videotoolbox' }))();
  return exportCapsCache;
});

ipcMain.handle('export:run', async (event, projectIn, target, textFrames, range) => {
  let exportJob, ownsFrames = false;
  const bundle = projectExportBundles.get(target?.frameDir);
  try {
    const author=target?.authorToken?pluginManager.authoring.verify(target.authorToken,event.sender):null;
    if(author&&author.kind!=='exportPresets')throw Error('Invalid author export authorization.');
    const extensionOwned=extensionExportTargets.get(target?.frameDir);
    const owned = agentExportTargets.get(target?.frameDir)||extensionOwned;
    const manual = manualExportTargets.get(target?.frameDir);
    if ((owned || target?.requestId) && (!owned || owned.sender.id !== event.sender.id || owned.requestId !== target.requestId || owned.file !== target.file)) throw Error('This assistant export target is not valid.');
    if (bundle && (bundle.sender !== event.sender || bundle.file !== target.file || !bundle.prepared || bundle.encoded)) throw Error('Invalid project folder export.');
    if (manual && manual.sender !== event.sender) throw Error('This export target belongs to another window.');
    if (currentExport && currentExportFrameDir === target?.frameDir) throw Error('Another video is already being encoded.');
    ownsFrames = frameDirs.has(target?.frameDir);
    if (!ownsFrames) throw Error('Unknown frame folder');
    if (bundle?.controller.signal.aborted) return { canceled: true };
    if (owned?.controller.signal.aborted) return { canceled: true };
    if (currentExport) throw Error('Another video is already being encoded.');
    const project = fxJobs.resolve(projectIn);
    const selectedFormat=require('../shared/exportFormats.cjs').exportSelection({format:owned?.format??target?.format,file_path:target?.file});
    const { format, outW, outH } = require('./media/ffmpeg.cjs').effectiveExport(project);
    if(format!==selectedFormat.id)throw Error('Rendered settings do not match the host export destination format');
    // No export writes over the project's source media; a user export replaces an existing file only
    // when the save dialog returned that path for this export (a typed Name was never confirmed).
    const targetProblem = require('./export/exportTarget.cjs').exportTargetProblem({ file: target?.file, mediaPaths: [...(projectIn?.media || []), ...(project.media || [])].map(m => m?.path), confirmed: manual?.file || null, user: !owned });
    if (targetProblem) throw Error(owned ? 'Choose an output path different from source media.' : i18n.t(targetProblem.reason === 'source' ? 'main.export_target_is_source' : 'main.export_target_exists', { name: path.basename(target.file) }));
    // Media the timeline uses whose file is gone (moved, a disconnected drive): refused here, by name, instead
    // of failing inside FFmpeg.
    const missingMedia = require('./export/exportTarget.cjs').missingExportMedia(project);
    if (missingMedia.length) throw Error(i18n.t('main.export_media_missing', { count: missingMedia.length, names: missingMedia.slice(0, 5).join(', ') + (missingMedia.length > 5 ? ', …' : '') }));
    const textFile = path.join(target.frameDir, 'text.mov');
    const withText = textFrames > 0 && frameDirs.has(target.frameDir) && fs.existsSync(textFile)
      ? { ...project, textOverlay: { file: textFile, count: textFrames } }
      : project;
    // Low-End mode: the export yields CPU to the rest of the PC (nice +10). Other modes
    // run at normal priority. Priority never changes the encoder settings or output.
    let verifiedProbe, size = 0, metadata;
    const verifyOutput = owned || bundle ? async file => {
      const probe = await require('./media/ffmpeg.cjs').probe(file);
      size = fs.statSync(file).size;
      if (probe.type !== 'video' || !probe.width || !(probe.duration > 0) || !size) throw Error('The rendered file could not be verified as a video.');
      if (probe.width !== outW || probe.height !== outH) throw Error(`Rendered video measures ${probe.width} × ${probe.height}. Expected ${outW} × ${outH}.`);
      verifiedProbe = probe;
      metadata = { container:probe.container,duration_sec: probe.duration, width: probe.width, height: probe.height, fps: probe.fps, video_codec: probe.vcodec, audio_codec: probe.acodec || null, has_audio: probe.hasAudio };
    } : undefined;
    exportJob = runExport(withText, target.file, (p,detail) => {if(!win.isDestroyed())win.webContents.send('export:progress',p,detail);}, { range, nice: settings.getPerfMode() === 'low-end' ? 10 : 0, noOverwrite: !!bundle || !!owned?.noOverwrite, verifyOutput,
      onPublished:extensionOwned?()=>{extensionOwned.record.published=true;}:undefined,beforePublish:()=>{if(author)pluginManager.authoring.verify(target.authorToken,event.sender);if(extensionOwned)pluginManager.extensionExports.assert(extensionOwned.record);
      if(owned&&!extensionOwned&&!owned.noOverwrite&&fs.existsSync(target.file)&&!agentMayReplace(event.sender.id,target.file))throw Error('The export destination already exists and this assistant did not create it. Choose a new file name.');} });
    const stopAuthor=()=>exportJob.cancel();
    author?.controller.signal.addEventListener('abort',stopAuthor,{once:true});
    exportJob.promise.finally(()=>author?.controller.signal.removeEventListener('abort',stopAuthor)).catch(()=>{});
    currentExport = exportJob;currentExportFrameDir=target.frameDir;
    await exportJob.promise;
    if (!verifyOutput) try { size = fs.statSync(target.file).size; } catch { /* the done card shows no size */ }
    if (owned || bundle) {
      const probe = verifiedProbe;
      if (owned && !extensionOwned && !bundle) {
        const graphicIds = new Set((project.overlayClips || []).filter(clip => !clip.videoOverride).map(clip => clip.mediaId));
        const graphics = new Map();
        if (owned.kind === 'review') for (const media of project.media || []) {
          if (!media.graphic || media.type !== 'video' || !graphicIds.has(media.id)) continue;
          try {
            const { path, width, height, fps, duration } = media;
            graphics.set(media.id, { path, width, height, fps, duration, fingerprint: fileFingerprint(path) });
          } catch { /* This graphic is unavailable to the layout audit. */ }
        }
        const requestedStart = owned.timelineStart || 0;
        const frameStart = Math.floor(requestedStart * probe.fps + Number.EPSILON * Math.max(1, requestedStart * probe.fps));
        agentExportOutputs.set(target.file, { owner: event.sender.id, requestId: owned.requestId, revision: owned.revision, kind: owned.kind, chapterPreview: owned.chapterPreview, timelineStart: frameStart / probe.fps,
          metadata, graphics, fingerprint: fileFingerprint(target.file) });
      }
      while (agentExportOutputs.size > 64) agentExportOutputs.delete(agentExportOutputs.keys().next().value);
    }
    if (bundle) bundle.encoded = true;
    return { ok: true, file: target.file, size, ...(metadata ? { metadata } : {}) };
  } catch (e) {
    if (exportJob?.canceled) return { canceled: true };
    return { ok: false, error: e.message };
  } finally {
    if (currentExport === exportJob) {currentExport = null;currentExportFrameDir=null;}
    if (ownsFrames && !bundle) dropFrames(target.frameDir);
    if (exportJob) fxJobs.clear();
  }
});

// One full-resolution frame of an original media file at `at` seconds, as a JPEG in the media
// cache (never scaled — the Export dialog's cover preview shows this, not a thumbnail-sprite
// frame). Cached per file+position; the cache keeps only the newest few grabs.
ipcMain.handle('media:frame', async (_e, mediaPath, at, videoStream) => {
  const { execFile } = require('./system/childProcesses.cjs');
  const { ffmpegPath, hasAnimatedImageHeader, isAnimatedPicture, picturePhase, heldFrameFilters } = require('./media/ffmpeg.cjs');
  try {
    if (!mediaPath || !fs.existsSync(mediaPath)) return { ok: false, error: i18n.t('main.media_file_not_found') };
    const st = fs.statSync(mediaPath);
    const { readPngOrientation, pngDisplayArgs } = require('./media/pngOrientation.cjs');
    const time = Math.max(0, Number(at) || 0), png = /\.a?png$/i.test(mediaPath);
    const animation = /\.gif$/i.test(mediaPath) || png && await hasAnimatedImageHeader(mediaPath) ? await probe(mediaPath) : null;
    const hold = isAnimatedPicture(animation);
    const picture = videoStream == null && VIDEO_EXT.includes(path.extname(mediaPath).slice(1).toLowerCase())
      ? await probe(mediaPath) : { videoStream };
    const { videoStreamSpec } = require('./media/quality.cjs');
    const micros = hold ? Math.round(picturePhase(time, animation.animationDuration) * 1e6) : null;
    const orientation = animation?.orientation ?? (png ? await readPngOrientation(mediaPath) : 1);
    const display = pngDisplayArgs({ type: 'image', path: mediaPath, orientation });
    const key = require('crypto').createHash('sha1')
      .update(`${mediaPath}|${st.size}|${st.mtimeMs}|${hold ? 'hold-'+micros : time.toFixed(2)}${picture.videoStream > 0 ? '|video'+picture.videoStream : ''}${display.length ? '|exif' + orientation : ''}`).digest('hex').slice(0, 16);
    const out = path.join(mediaCacheDir(), `${key}-frame.jpg`);
    if (!fs.existsSync(out)) {
      await new Promise((resolve, reject) => execFile(ffmpegPath,
        ['-y', '-hide_banner', '-loglevel', 'error', ...(hold ? [] : ['-ss', String(time)]), ...display, '-i', mediaPath, '-map', videoStreamSpec(0, picture), '-frames:v', '1',
          '-vf', [...(hold ? heldFrameFilters(micros) : []), 'format=rgb24'].join(','), '-q:v', '3', out],
        (e) => (e ? reject(e) : resolve())));
      // Prune older grabs (keep the newest 16) so scrubbing the cover chooser cannot fill the cache.
      try {
        const grabs = fs.readdirSync(mediaCacheDir()).filter((f) => f.endsWith('-frame.jpg'))
          .map((f) => path.join(mediaCacheDir(), f))
          .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
        for (const f of grabs.slice(16)) { try { fs.rmSync(f); } catch { /* in use */ } }
      } catch { /* cache dir unavailable */ }
    }
    return { ok: true, path: out };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// The Export dialog's cover preview: the COMPOSITED timeline frame at `at` seconds — main track,
// overlays, graphics and text, exactly what the export shows — rendered by the offscreen preview
// renderer that also serves the agent's frame inspection. The immutable frame cache
// is shared by duplicate requests, while only the latest selection writes the poster.
const coverRenders = new Map();
const latestCoverRequests = new WeakMap();

async function pruneCoverFrames(dir) {
  const files = (await fs.promises.readdir(dir)).filter(file => file.endsWith('-cover.jpg'));
  if (files.length <= 32) return;
  const entries = await Promise.all(files.map(async name => {
    const file = path.join(dir, name);
    try { return { file, time: (await fs.promises.stat(file)).mtimeMs }; }
    catch { return null; }
  }));
  const oldest = entries.filter(Boolean).sort((a, b) => b.time - a.time).slice(32);
  await Promise.all(oldest.map(({ file }) => fs.promises.rm(file, { force: true })));
}

ipcMain.handle('export:coverFrame', async (event, project, at) => {
  try {
    const { planFrames } = require("./agents/agentFrames.cjs");
    const { craftAI, posterAt, posterImage, posterImageAt, ...snapshot } = project || {};
    const t = Math.max(0, Number(at) || 0);
    const request = Symbol();
    const owner = event.sender;
    latestCoverRequests.set(owner, request);
    const frameMedia = await frameMediaState(snapshot, t);
    const key = require('crypto').createHash('sha1').update(JSON.stringify([snapshot, t, frameMedia.versions])).digest('hex').slice(0, 16);
    const dir = mediaCacheDir();
    const out = path.join(dir, `${key}-cover.jpg`);
    let rendering = coverRenders.get(out);
    if (!rendering) {
      rendering = (async () => {
        try { await fs.promises.access(out); return; }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
        const [plan] = await planFrames(snapshot, 'timeline', undefined, [t]);
        const bytes = await timelineCapture.capture({ ...plan, frameMedia });
        const partial = out + '.part';
        try {
          await fs.promises.writeFile(partial, bytes);
          await fs.promises.rename(partial, out);
        } finally { await fs.promises.rm(partial, { force: true }).catch(() => {}); }
        await pruneCoverFrames(dir).catch(() => {});
      })().finally(() => coverRenders.delete(out));
      coverRenders.set(out, rendering);
    }
    await rendering;
    let poster = null;
    const id = String(snapshot.id || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (id && !owner.isDestroyed() && latestCoverRequests.get(owner) === request) {
      const destination = path.join(dir, `poster-${id}.jpg`);
      const partial = destination + '.' + require('node:crypto').randomUUID() + '.part';
      try {
        await fs.promises.copyFile(out, partial);
        // No yield between the last ownership check and replacement.
        if (!owner.isDestroyed() && latestCoverRequests.get(owner) === request) {
          fs.renameSync(partial, destination);
          poster = destination;
        }
      } finally { await fs.promises.rm(partial, { force: true }).catch(() => {}); }
    }
    return { ok: true, path: out, poster };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// Embed the chosen poster frame as the MP4's attached cover picture: grab the frame from
// `mediaPath` at `at` — the renderer passes the exported file itself, so the cover is the
// exported frame, overlays included — then a stream-copy remux adds it as attached_pic (the
// original file is only replaced once the remux succeeds, so a failure leaves the export untouched).
ipcMain.handle('export:cover', async (event, file, mediaPath, at) => {
  const { execFile } = require('./system/childProcesses.cjs');
  const { ffmpegPath } = require("./media/ffmpeg.cjs");
  const run = (args) => new Promise((resolve, reject) => execFile(ffmpegPath, args, (e) => (e ? reject(e) : resolve())));
  let tmp;
  try {
    if(path.extname(file).toLowerCase()!=='.mp4')throw Error('Embedded cover pictures are supported only for MP4 exports.');
    if (!fs.existsSync(file) || !fs.existsSync(mediaPath)) throw new Error('missing file');
    tmp = fs.mkdtempSync(path.join(path.dirname(file), '.clipcraft-cover-'));
    const cover = path.join(tmp, 'cover.jpg');
    // Through RGB: JPEG viewers read the picture with the BT.601 convention, so the video's BT.709
    // YUV must not be copied into the JPEG as-is (that shifted saturated colours: 22.9 dB vs 43.6 dB).
    await run(['-y', '-hide_banner', '-loglevel', 'error', '-ss', String(Math.max(0, Number(at) || 0)), '-i', mediaPath, '-frames:v', '1', '-vf', 'format=rgb24', '-q:v', '3', cover]);
    const out = path.join(tmp, 'with-cover.mp4');
    await run(['-y', '-hide_banner', '-loglevel', 'error', '-i', file, '-i', cover, '-map', '0', '-map', '1', '-c', 'copy', '-disposition:v:1', 'attached_pic', out]);
    fs.renameSync(out, file);
    const output = agentExportOutputs.get(file);
    if (output?.owner === event.sender.id) output.fingerprint = fileFingerprint(file);
    let size = 0;
    try { size = fs.statSync(file).size; } catch { /* ignore */ }
    return { ok: true, size };
  } catch (e) {
    return { ok: false, error: e.message };
  } finally {
    if(tmp)fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// Audio only: asks where to save, then mixes the timeline's sound into MP3, WAV or M4A.
const AUDIO_FORMATS = { mp3: 'main.filter_mp3_audio', wav: 'main.filter_wav_audio', m4a: 'main.filter_m4a_audio' };
ipcMain.handle('export:audio', async (_e, project, format, name) => {
  if (!AUDIO_FORMATS[format]) return { ok: false, error: i18n.t('main.unknown_audio_format') };
  if (currentExport || agentExportTargets.size || extensionExportTargets.size || projectExportBundles.size) {
    return { ok: false, error: 'Another export is already running.' };
  }
  const controller = new AbortController();
  const job = { cancel: () => controller.abort() };
  currentExport = job;
  try {
    const base = String(name || 'audio').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80) || 'audio';
    let file = process.env.FVE_SMOKE ? path.join(process.env.FVE_SMOKE, `ui-audio.${format}`) : null;
    if (!file) {
      const res = await dialog.showSaveDialog(win, {
        title: i18n.t('main.export_audio'),
        defaultPath: `${base}.${format}`,
        filters: [{ name: i18n.t(AUDIO_FORMATS[format]), extensions: [format] }],
      });
      if (res.canceled) return { canceled: true };
      file = res.filePath;
    }
    await exportAudio(project, file, format, { signal: controller.signal });
    return { ok: true, file };
  } catch (e) {
    if (controller.signal.aborted) return { canceled: true };
    return { ok: false, error: e.message };
  } finally {
    if (currentExport === job) currentExport = null;
  }
});

ipcMain.handle('export:cancel', () => {
  // Stop preprocessing too: it may be awaiting a decoder or encoder pipe.
  stopExportWork();
});
// ---- Settings and AI. API keys stay in this process; the renderer only ever sees a hint like "…abcd". ----
const settings = require("./system/settings.cjs");
settings.onChanged(({keys})=>pluginManager.extensions.emit('application.configurationChanged',{keys},{source:{kind:'unknown'},reason:'configuration'}).catch(()=>{}));
const ai = require("./agents/ai.cjs");
const localAgents = require("./agents/localAgents.cjs");
const agentRuntimes = require('./agents/agentRuntime.cjs').createAgentRuntimes({
  root: path.join(process.env.FVE_SMOKE || app.getPath('userData'), 'agent-runtimes'),
  fetchImpl: (...args) => net.fetch(...args),
  onProgress: (progress, owner) => { const sender = require('electron').webContents.fromId(owner); if (sender && !sender.isDestroyed()) sender.send('ai:runtimeProgress', progress); },
});
localAgents.setRuntimeDirectory(agentRuntimes.root);

// Opens a help page in the browser. Only a short allowlist of known sites is accepted.
// Help and key-page links from the renderer open in the system browser when they are https; nothing else
// (no file:, custom schemes or http) reaches the shell.
ipcMain.handle('app:openHelp', (_e, url) => {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:') return shell.openExternal(u.toString());
  } catch {
    // not a URL
  }
  return false;
});

pluginManager.extensionAi=new (require('./agents/extensionAi.cjs').ExtensionAi)(pluginManager);
require('./agents/extensionAi.cjs').configure(pluginManager.extensionAi);
new (require('./agents/extensionAiAccess.cjs').ExtensionAiAccess)({getConfig:()=>settings.getActive(),chat:(...args)=>require('./agents/ai.cjs').chat(...args),presets:require('./agents/providers.cjs'),onChanged:listener=>settings.onChanged(listener),prepare:async context=>{const providers=require('./agents/providers.cjs'),id=settings.getPublic().provider;if(providers.isExtension(id)){if(id.startsWith('extension:'+context.owner.manifest.id+'.'))throw Error('An AI service cannot recursively request its selected connection.');providers.setExtensionProviders(await pluginManager.extensionAi.catalog());}}}).register(pluginManager.extensions);
pluginManager.refreshAiCatalog=async()=>require('./agents/providers.cjs').setExtensionProviders(await pluginManager.extensionAi.catalog());
ipcMain.handle('settings:get',async()=>{await pluginManager.refreshAiCatalog();return settings.getPublic();});
const isEditorFrame = event => event.sender === win?.webContents && allowsApplicationIpc(event);
ipcMain.handle('settings:rendererPreferencesLoad', (event, legacy) => {
  if (!isEditorFrame(event)) return {};
  return settings.loadRendererPreferences(legacy);
});
ipcMain.on('settings:rendererPreferenceSave', (event, key, value) => {
  if (isEditorFrame(event)) settings.setRendererPreference(key, value);
});
app.on('will-quit', () => {
  try { settings.flushRendererPreferences(); } catch { /* Closing still works if settings are unwritable. */ }
});
// UI language (docs/design/localization.md): settled at startup for both processes; the renderer asks
// synchronously before React renders; a change is saved and applies after Restart.
const i18n = require('./system/i18n.cjs');
i18n.setLanguage(settings.getLanguagePreference(), app.getLocale()); // settled again once ready: getLocale is final only then
ipcMain.on('i18n:language', (e) => { e.returnValue = i18n.getLanguage(); });
// macOS moves the window buttons to the right when the system itself runs right to left, whatever language
// ClipCraft uses, so the top bar needs to know which corner to keep clear.
ipcMain.on('window:buttonsSide', (e) => { e.returnValue = i18n.isRTL(app.getLocale()) ? 'right' : 'left'; });
ipcMain.handle('settings:setLanguage', (_e, value) => settings.setLanguagePreference(value));
// Restart goes through the window's close flow, so an unsaved project still gets its Save / Discard /
// Cancel question, and Cancel leaves no relaunch armed and nothing torn down.
ipcMain.handle('app:relaunch', () => { relaunchOnClose = true; if (win && !win.isDestroyed()) win.close(); else { app.relaunch(); app.quit(); } });
// ---- MCP servers: external tool servers (stdio) whose tools CraftAI may call. ----
const mcp = require("./agents/mcp.cjs");
const mcpRegistry = mcp.createRegistry(() => settings.getMcpServers());
// Servers removed or edited in Settings stop at once; the rest stop when the app quits.
settings.onChanged(({ keys }) => { if (keys?.includes('mcpServers')) mcpRegistry.prune(); });
app.on('will-quit', () => mcpRegistry.stopAll());
function normalizeMcpServer(server) {
  const { name, command, args = [] } = server || {};
  if (typeof name !== 'string' || !name.trim() || name.length > 120 ||
      typeof command !== 'string' || !command.trim() || command.length > 4096 || command.includes('\0') ||
      !Array.isArray(args) || args.length > 64 ||
      args.some(argument => typeof argument !== 'string' || argument.length > 4096 || argument.includes('\0'))) {
    throw Error(i18n.t('main.invalid_mcp_configuration'));
  }
  return { name: name.trim(), command: command.trim(), args };
}
const sameMcpServer = (left, right) => left.name === right.name && left.command === right.command &&
  JSON.stringify(left.args) === JSON.stringify(right.args);

let executableConfirmation;
async function confirmExecutable(event, message, detail) {
  if (!isEditorFrame(event) || executableConfirmation) return false;
  const source = event.sender;
  const controller = executableConfirmation = new AbortController();
  const abort = () => controller.abort();
  const navigating = details => { if (details.isMainFrame && !details.isSameDocument) abort(); };
  source.on('did-start-navigation', navigating);
  source.once('render-process-gone', abort);
  source.once('destroyed', abort);
  try {
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning', message, detail,
      buttons: [i18n.t('app.cancel'), i18n.t('main.allow_local_program')],
      defaultId: 0, cancelId: 0, noLink: true, signal: controller.signal,
    });
    return response === 1 && !controller.signal.aborted && isEditorFrame(event);
  } finally {
    executableConfirmation = null;
    if (!source.isDestroyed()) {
      source.removeListener('did-start-navigation', navigating);
      source.removeListener('render-process-gone', abort);
      source.removeListener('destroyed', abort);
    }
  }
}

const approveMcp = (event, server) => confirmExecutable(event, i18n.t('main.allow_mcp_command'),
  JSON.stringify([server.command, ...server.args]));

ipcMain.handle('settings:setMcpServers', async (event, list) => {
  try {
    if (!Array.isArray(list) || list.length > 32) throw Error(i18n.t('main.invalid_mcp_configuration'));
    const servers = list.map(normalizeMcpServer);
    const saved = settings.getMcpServers();
    for (const server of servers) {
      if (saved.some(previous => sameMcpServer(previous, server))) continue;
      if (!await approveMcp(event, server)) return { ok: false, canceled: true };
    }
    if (JSON.stringify(saved) !== JSON.stringify(settings.getMcpServers())) {
      throw Error(i18n.t('main.mcp_configuration_changed'));
    }
    return { ok: true, settings: settings.setMcpServers(servers) };
  } catch (error) { return { ok: false, error: error.message }; }
});
ipcMain.handle('settings:setShortcuts', (_e, map) => settings.setShortcuts(map));
ipcMain.handle('mcp:tools', (event, opts = {}) => withAgentJob(event, opts.requestId, async signal => {
  try {
    const { decls, problems } = await mcpRegistry.declarations({ signal });
    // The renderer/agent only needs the Gemini declaration shape; _mcp routing stays server-side.
    return { ok: true, tools: decls.map(({ _mcp, ...d }) => d), problems };
  } catch (e) {
    return { ok: false, error: e.message, tools: [], problems: [] };
  }
}));
ipcMain.handle('mcp:call', (event, { name, args, requestId, revision }) => withAgentJob(event, requestId, async signal => {
  try {
    const { result } = await mcpRegistry.call(name, args || {}, { signal });
    const normalized = await require("./agents/mcpResult.cjs").prepareMcpResult(result, async block => {
      checkAbort(signal);
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(block.mimeType) || typeof block.data !== 'string' || block.data.length > 12 * 1024 * 1024) throw new Error('Unsupported or oversized MCP image.');
      const image = nativeImage.createFromBuffer(Buffer.from(block.data, 'base64'));
      if (image.isEmpty()) throw new Error('MCP returned an unreadable image.');
      const size = image.getSize(), scale = Math.min(1, 1024 / Math.max(size.width, size.height));
      return agentFrames.addExternal(event.sender.id, image.resize({ width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) }).toJPEG(88), { revision, label: `Image returned by external tool ${name}` });
    });
    return { ok: true, result: normalized };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}));
ipcMain.handle('mcp:test', async (event, draft) => {
  try {
    const server = normalizeMcpServer(draft);
    if (!settings.getMcpServers().some(saved => sameMcpServer(saved, server)) && !await approveMcp(event, server)) {
      return { ok: false, canceled: true };
    }
    return await mcpRegistry.test(server);
  } catch (error) { return { ok: false, error: error.message }; }
});

const pickedAgentExecutables = new WeakMap();
function pickedAgentExecutable(event, provider, file) {
  const approval = pickedAgentExecutables.get(event.sender)?.get(provider);
  return approval?.frame === event.senderFrame && approval?.file === file;
}

ipcMain.handle('settings:save', async(event, patch) => {
  try {
    const file = typeof patch?.executablePath === 'string' ? patch.executablePath.trim() : '';
    const knownProvider = require('./agents/providers.cjs').ids().includes(patch?.provider);
    const provider = knownProvider ? patch.provider : settings.getPublic().provider;
    if (file && localAgents.isProvider(provider) && file !== settings.getActive(provider).executablePath &&
        !pickedAgentExecutable(event, provider, file) &&
        !await confirmExecutable(event, i18n.t('main.allow_agent_executable'), JSON.stringify(file))) {
      return { ok: false, canceled: true };
    }
    return { ok: true, settings: settings.save(patch) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});
ipcMain.handle('settings:clearKey', (_e, provider) => settings.clearKey(provider));
ipcMain.handle('settings:saveProviderKey', async(event, provider, key) => {
  try { return { ok: true, settings: settings.saveProviderKey(provider, key) }; }
  catch (error) { return { ok: false, error: error.message }; }
});
ipcMain.handle('settings:setModel', (_e, provider, model) => {
  try { return { ok: true, settings: settings.setModel(provider, model) }; }
  catch (error) { return { ok: false, error: error.message }; }
});
ipcMain.handle('settings:setSubagents', (_e, provider, patch) => {
  try { return { ok: true, settings: settings.setSubagents(provider, patch) }; }
  catch (error) { return { ok: false, error: error.message }; }
});
ipcMain.handle('settings:setReasoningEffort', async (_e, provider, model, effort) => {
  try {
    const active = settings.getActive();
    if (active.provider !== provider || active.model !== model) throw new Error(i18n.t('main.ai_provider_or_model_changed'));
    let levels = [];
    if (effort) {
      const capability = await ai.modelCapabilities(active, { refresh: true });
      if (!capability.ok) throw new Error(capability.error || i18n.t('main.could_not_check_thinking_efforts'));
      levels = capability.reasoningEfforts;
      if (!levels.includes(effort)) throw new Error(i18n.t('main.model_no_thinking_effort_support'));
    }
    return { ok: true, settings: settings.setReasoningEffort(provider, model, effort, levels) };
  } catch (error) { return { ok: false, error: error.message }; }
});
ipcMain.handle('settings:saveServiceKey', (_e, name, key) => {
  try {
    return { ok: true, settings: settings.saveServiceKey(name, key) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});
ipcMain.handle('settings:clearServiceKey', (_e, name) => settings.clearServiceKey(name));

// ---- About: the app version. There is no updater; releases live on the repository's Releases page. ----
ipcMain.handle('app:version', () => app.getVersion());


// ---- Built-in voice engines and general extension integrations. ----
const tts = require('./audio/tts.cjs');
const geminiTts = require('./audio/geminiTts.cjs');
const extensionVoices=new (require('./audio/extensionVoices.cjs').ExtensionVoices)(pluginManager);
const ttsOut = () => path.join(process.env.FVE_SMOKE || app.getPath('userData'), 'voiceovers');
const ttsWords = (text) => String(text || '').trim().split(/\s+/).slice(0, 5).join(' ').replace(/[\\/:*?"<>|]+/g, '');
ipcMain.handle('tts:status', async () => ({extensions:await extensionVoices.catalog(),elevenKey:!!settings.getServiceKey('elevenlabs'),geminiKey:!!settings.getServiceKey('gemini-tts'),gemini:geminiTts.catalog(),voiceDefault:settings.getVoiceDefault()}));
ipcMain.handle('settings:setVoiceDefault',(_e,value)=>settings.setVoiceDefault(value));
ipcMain.handle('tts:geminiTestKey', async (_e, key) => {
  try { return await geminiTts.testKey(net.fetch, String(key || '').trim() || settings.getServiceKey('gemini-tts')); }
  catch (e) { return { ok: false, text: e.message }; }
});
ipcMain.handle('tts:elevenVoices', (event, opts = {}) => withAgentJob(event, opts.requestId, async signal => {
  try {
    return { voices: await tts.elevenVoices(scopedFetch(net.fetch, signal), settings.getServiceKey('elevenlabs')) };
  } catch (e) {
    return { error: e.message };
  }
}));
ipcMain.handle('tts:elevenUsage', async () => {
  try {
    return { usage: await tts.elevenUsage(net.fetch, settings.getServiceKey('elevenlabs')) };
  } catch (e) {
    return { error: e.message };
  }
});
ipcMain.handle('tts:testKey', async (_e, key) => {
  try {
    const k = String(key || '').trim() || settings.getServiceKey('elevenlabs');
    const v = await tts.elevenVoices(net.fetch, k);
    // A key without the "User" read permission cannot see its credits; the voices still work.
    const u = await tts.elevenUsage(net.fetch, k).catch(() => null);
    const credits = u ? ` ${i18n.t('main.credits_left_this_month', { left: i18n.formatNumber(u.left), limit: i18n.formatNumber(u.limit) })}` : '';
    return { ok: true, text: `${i18n.t('main.elevenlabs_works', { count: v.length })}${credits}` };
  } catch (e) {
    return { ok: false, text: e.message };
  }
});
// Speaks the text and returns a media item (the file stays in <userData>/voiceovers).
ipcMain.handle('tts:speak', (event, req) => withAgentJob(event, req?.requestId, async signal => {
  try {
    if (!req || !['eleven', 'gemini'].includes(req.engine)&&!/^extension:[a-z][\w.-]{1,159}$/.test(req.engine)) return { error: 'Choose a supported speech engine.' };
    const send = (stage, fraction, extra) => { if (win && !win.isDestroyed()) win.webContents.send('tts:progress', { stage, fraction, ...extra }); };
    let file, waited = 0, extensionItem = null;
    if (req.engine === 'gemini') {
      send('speech', 0);
      const onWait = (seconds) => { waited += seconds; send('wait', 0, { seconds }); };
      file = await geminiTts.speak(scopedFetch(net.fetch, signal), settings.getServiceKey('gemini-tts'), ttsOut(), { ...req, signal, onWait });
    } else if (req.engine === 'eleven') {
      send('voice', 0);
      file = await tts.elevenSpeak(scopedFetch(net.fetch, signal), settings.getServiceKey('elevenlabs'), ttsOut(), { ...req, signal });
    } else {
      send('extension',0);extensionItem=await extensionVoices.generate(req.engine,req,signal);file=extensionItem.path;
    }
    const [m] = await probeAll([file]);
    if (m.error) return { error: m.error };
    const words = ttsWords(req.text);
    const credit = req.engine === 'gemini'
      ? { license: 'gemini', providerName: 'Google Gemini', creator: req.voiceId || geminiTts.DEFAULT_VOICE, line: 'Speech generated with Google Gemini TTS' }
      : req.engine === 'eleven'
      ? { license: 'elevenlabs', providerName: 'ElevenLabs', creator: req.voiceName || 'ElevenLabs voice', line: 'Voice generated with ElevenLabs (elevenlabs.io)' }
      : extensionItem.credit;
    return { ...m, origin: 'tts', name: `Voice - ${words || 'text'}${path.extname(file)}`, credit, ...(waited ? { waited_sec: Math.round(waited) } : {}) };
  } catch (e) {
    return { error: e.message, ...(e.limit ? { limit: e.limit } : {}) };
  }
}));
// Several narration lines from one Gemini request, cut into one audio item per line (audio/narration.cjs).
ipcMain.handle('tts:speakLines', (event, req) => withAgentJob(event, req?.requestId, async signal => {
  try {
    const lines = Array.isArray(req?.lines) ? req.lines.map((t) => String(t ?? '')) : [];
    const send = (stage, extra) => { if (win && !win.isDestroyed()) win.webContents.send('tts:progress', { stage, fraction: 0, ...extra }); };
    const key = settings.getServiceKey('gemini-tts'), voiceId = req?.voiceId || geminiTts.DEFAULT_VOICE, model = req?.model || geminiTts.DEFAULT_MODEL;
    if (lines.join('\n\n').length > geminiTts.MAX_TEXT) return { error: `Keep one narration to ${geminiTts.MAX_TEXT} characters in total; split it into two add_narration calls.` };
    let waited = 0;
    const onWait = (seconds) => { waited += seconds; send('wait', { seconds }); };
    send('speech');
    const out = await require('./audio/narration.cjs').speakLines({ ffmpegPath: require('./media/ffmpeg.cjs').ffmpegPath, outDir: ttsOut(), lines, style: req?.style,
      cacheKey: ['gemini', model, voiceId], signal,
      speak: (text, style) => geminiTts.speak(scopedFetch(net.fetch, signal), key, ttsOut(), { text, voiceId, model, style, signal, onWait }) });
    const probed = await probeAll(out.files);
    const bad = probed.find((m) => m.error);
    if (bad) return { error: bad.error };
    const credit = { license: 'gemini', providerName: 'Google Gemini', creator: voiceId, line: 'Speech generated with Google Gemini TTS' };
    return { items: probed.map((m, i) => ({ ...m, origin: 'tts', name: `Voice ${i + 1} - ${ttsWords(lines[i]) || 'text'}.wav`, credit })),
      mode: out.mode, requests: out.requests, ...(waited ? { waited_sec: Math.round(waited) } : {}) };
  } catch (e) {
    return { error: e.message, ...(e.limit ? { limit: e.limit } : {}) };
  }
}));

// ---- Asset pack library: folder-backed (electron/library/assets.cjs). The folder is created on
// first read so the panels can name a real path in their empty state. ----
const assets = require("./library/assets.cjs");
ipcMain.handle('assets:list', async () => {
  await pluginManager.ready;
  const root = assets.assetsRoot(app.getPath('userData'), process.env);
  assets.ensureRoot(root);
  const lib=assets.readLibraryFor(app.getPath('userData'), process.env, process.resourcesPath), sounds=await pluginManager.sounds();
  return {...lib,items:[...lib.items,...sounds],total:lib.total+sounds.length,hasLibrary:lib.hasLibrary||sounds.length>0};
});

// Background pictures for scenes without footage (CraftAI's add_scene), kept with the library downloads.
ipcMain.handle('scene:make', async (_e, opts) => {
  try {
    const file = await require("./media/ffmpeg.cjs").makeScene(opts || {}, path.join(mediaLibraryRoot, 'scenes'));
    const [m] = await probeAll([file]);
    if (m.error) return { error: m.error };
    const o = opts || {};
    return { ...m, sceneBackground: true, name: `Background ${o.color}${o.color2 ? `-${o.color2}` : ''}.png` };
  } catch (e) {
    return { error: e.message };
  }
});

// Stabilization (vid.stab, electron/media/stabilize.cjs): one clip at a time; the stabilized copy comes back as a media item.
const { stabilize } = require("./media/stabilize.cjs");
let stabJob = null;
ipcMain.handle('stabilize:run', async (_e, item, from, to, level) => {
  if (stabJob) return { error: i18n.t('main.another_clip_being_stabilized') };
  if (!item || !fs.existsSync(item.path)) return { error: i18n.t('main.video_file_not_found') };
  const job = { canceled: false };
  stabJob = job;
  try {
    const out = await stabilize(item, {
      from, to, level, cacheDir: mediaCacheDir(), ffmpegPath: require("./media/ffmpeg.cjs").ffmpegPath, toSdr: require("./media/ffmpeg.cjs").toSdr,
      isCanceled: () => job.canceled,
      onProgress: (fraction) => { if (win && !win.isDestroyed()) win.webContents.send('stabilize:progress', { path: item.path, fraction }); },
    });
    const [m] = await probeAll([out]);
    if (!m || m.error) return { error: i18n.t('main.could_not_read_stabilized_video') };
    return { ...m, name: `${path.basename(item.path).replace(/\.[^.]+$/, '')} (stabilized)${path.extname(out)}` };
  } catch (e) {
    return e.canceled ? { canceled: true } : { error: e.message };
  } finally {
    stabJob = null;
  }
});
ipcMain.handle('stabilize:cancel', () => { if (stabJob) stabJob.canceled = true; });

// Motion tracking (electron/media/track.cjs): one job at a time; the path comes back to the renderer, which
// stores it on the clip. The render is cached by file, range, pick and box, like the other derivatives.
const { trackMotion } = require("./media/track.cjs");
let trackJob = null;
ipcMain.handle('track:run', async (_e, item, from, to, pick, box) => {
  if (trackJob) return { error: i18n.t('main.another_clip_being_tracked') };
  if (!item || !fs.existsSync(item.path)) return { error: i18n.t('main.video_file_not_found') };
  if (!pick || !Number.isFinite(pick.x) || !Number.isFinite(pick.y)) return { error: i18n.t('main.no_point_to_track') };
  const job = { canceled: false };
  trackJob = job;
  try {
    const res = await trackMotion(item, {
      from, to, pick, box: box || { w: 0.055, h: 0.095 }, cacheDir: mediaCacheDir(), ffmpegPath: require("./media/ffmpeg.cjs").ffmpegPath,
      isCanceled: () => job.canceled,
      onProgress: (fraction) => { if (win && !win.isDestroyed()) win.webContents.send('track:progress', { path: item.path, fraction }); },
    });
    return { points: res.points, fps: res.fps, frames: res.raw, cached: !!res.cached };
  } catch (e) {
    return e.canceled ? { canceled: true } : { error: e.message };
  } finally {
    trackJob = null;
  }
});
ipcMain.handle('track:cancel', () => { if (trackJob) trackJob.canceled = true; });

// Reverse (context menu, item 12): same one-job-at-a-time derivative-render pattern.
const { reverse } = require("./media/reverse.cjs");
let revJob = null;
ipcMain.handle('reverse:run', async (_e, item, from, to) => {
  if (revJob) return { error: i18n.t('main.another_clip_being_reversed') };
  if (!item || !fs.existsSync(item.path)) return { error: i18n.t('main.media_file_not_found') };
  const job = { canceled: false };
  revJob = job;
  try {
    const out = await reverse(item, {
      from, to, hasVideo: item.type !== 'audio', cacheDir: mediaCacheDir(), ffmpegPath: require("./media/ffmpeg.cjs").ffmpegPath, toSdr: require("./media/ffmpeg.cjs").toSdr,
      isCanceled: () => job.canceled,
      onProgress: (fraction) => { if (win && !win.isDestroyed()) win.webContents.send('reverse:progress', { path: item.path, fraction }); },
    });
    const [m] = await probeAll([out]);
    if (!m || m.error) return { error: i18n.t('main.could_not_read_reversed_video') };
    return { ...m, name: `${path.basename(item.path).replace(/\.[^.]+$/, '')} (reversed)${path.extname(out)}` };
  } catch (e) {
    return e.canceled ? { canceled: true } : { error: e.message };
  } finally {
    revJob = null;
  }
});
ipcMain.handle('reverse:cancel', () => { if (revJob) revJob.canceled = true; });

// Detach audio (clip menu): render a video clip's sound into its own audio file, cached
// like the reverse renders. The project then holds it as a linked audio clip.
const { detach } = require("./media/detach.cjs");
let detachJob = null;
ipcMain.handle('detach:run', async (_e, item, from, to) => {
  if (detachJob) return { error: i18n.t('main.another_clip_being_detached') };
  if (!item || !fs.existsSync(item.path)) return { error: i18n.t('main.media_file_not_found') };
  const job = { canceled: false };
  detachJob = job;
  try {
    const source = item.channels && item.audioStream != null ? item : { ...item, ...await probe(item.path) };
    const out = await detach(source, {
      from, to, cacheDir: mediaCacheDir(), ffmpegPath: require("./media/ffmpeg.cjs").ffmpegPath,
      isCanceled: () => job.canceled,
      onProgress: (fraction) => { if (win && !win.isDestroyed()) win.webContents.send('detach:progress', { path: item.path, fraction }); },
    });
    const [m] = await probeAll([out]);
    if (!m || m.error) return { error: i18n.t('main.could_not_read_detached_audio') };
    return { ...m, name: `${path.basename(item.path).replace(/\.[^.]+$/, '')} (detached).wav` };
  } catch (e) {
    return e.canceled ? { canceled: true } : { error: e.message };
  } finally {
    detachJob = null;
  }
});
ipcMain.handle('detach:cancel', () => { if (detachJob) detachJob.canceled = true; });

// Voice Enhancer (clip Audio tab): render the clip's sound cleaned (electron/media/enhance.cjs,
// cached like the detach renders). The clip then plays / exports the enhanced file.
const { enhance } = require("./media/enhance.cjs");
let enhanceJob = null;
ipcMain.handle('enhance:run', async (_e, item, from, to, strength) => {
  if (enhanceJob) return { error: i18n.t('main.another_clip_being_enhanced') };
  if (!item || !fs.existsSync(item.path)) return { error: i18n.t('main.media_file_not_found') };
  const job = { canceled: false };
  enhanceJob = job;
  try {
    const res = await enhance(item, {
      from, to, strength, cacheDir: mediaCacheDir(), ffmpegPath: require("./media/ffmpeg.cjs").ffmpegPath,
      isCanceled: () => job.canceled,
      onProgress: (fraction) => { if (win && !win.isDestroyed()) win.webContents.send('enhance:progress', { path: item.path, fraction }); },
    });
    return { path: res.path };
  } catch (e) {
    return e.canceled ? { canceled: true } : { error: e.message };
  } finally {
    enhanceJob = null;
  }
});
ipcMain.handle('enhance:cancel', () => { if (enhanceJob) enhanceJob.canceled = true; });

// Freeze frame (context menu, item 12): grab one frame of a media file as a PNG still the
// project can hold. Cached by file + time; the file lands in the media cache like other stills.
ipcMain.handle('media:frameImage', async (_e, mediaPath, at) => {
  try {
    if (!fs.existsSync(mediaPath)) return { error: i18n.t('main.media_file_not_found') };
    return await require('./agents/editorMedia.cjs').runEditorMediaJob(
      { action: 'frame', item: { path: mediaPath }, at }, { cacheDir: mediaCacheDir(), probeAll });
  } catch (e) {
    return { error: e.message };
  }
});

// Tests the typed (not yet saved) values when given, otherwise the saved configuration.
const draftConfig = (event, draft = {}) => {
  const saved = settings.getActive(draft.provider);
  const config = ai.resolveDraft(saved, draft);
  const file = config.executablePath;
  if (file && localAgents.isProvider(saved.provider) && file !== saved.executablePath &&
      !pickedAgentExecutable(event, saved.provider, file)) throw Error(i18n.t('main.choose_or_save_agent_executable'));
  return config;
};
ipcMain.handle('ai:test', async(event, draft) => {try{return await ai.testConnection(draftConfig(event, draft));}catch(error){return {ok:false,error:error.message};}});
ipcMain.handle('ai:models', async(event, draft) => {try{return await ai.listModels(draftConfig(event, draft),{refresh:!!draft?.refresh});}catch(error){return {ok:false,error:error.message};}});
ipcMain.handle('ai:modelCapabilities', (event, draft) => ai.modelCapabilities(draftConfig(event, draft), { refresh: !!draft?.refresh }));
ipcMain.handle('ai:sdkStatus', async (event, draft) => {
  try {
    const cfg = draftConfig(event, draft);
    return { ...await localAgents.status(cfg), runtime: agentRuntimes.describe(cfg.provider) };
  } catch (error) { return { ok: false, error: error.message }; }
});
ipcMain.handle('ai:runtimeInstall', async (event, provider) => {
  if (!localAgents.isProvider(provider)) return { ok:false, error:'Unknown agent provider.' };
  const owner = event.sender.id;
  const gone = () => agentRuntimes.cancelOwner(owner);
  event.sender.once('destroyed', gone);
  try { return await agentRuntimes.install(provider, owner); }
  finally { if (!event.sender.isDestroyed()) event.sender.removeListener('destroyed', gone); }
});
ipcMain.handle('ai:runtimeCancel', (event, provider) => { if (localAgents.isProvider(provider)) agentRuntimes.cancel(provider, event.sender.id); });
ipcMain.handle('ai:pickExecutable', async (event, provider) => {
  if (!localAgents.isProvider(provider)) return null;
  const res = await dialog.showOpenDialog(win, { title: i18n.t('main.choose_installed_executable', { cli: localAgents.PROVIDERS[provider].cli }), properties: ['openFile'] });
  const file = res.canceled ? null : res.filePaths[0];
  if (!file || !isEditorFrame(event)) return null;
  let approvals = pickedAgentExecutables.get(event.sender);
  if (!approvals) pickedAgentExecutables.set(event.sender, approvals = new Map());
  approvals.set(provider, { frame: event.senderFrame, file });
  return file;
});

// ---- LUTs (.cube): the bundled ones in shared/luts, or a file the user picked. ----
const LUT_DIR = path.join(__dirname, '..', 'shared', 'luts');
const MAX_LUT_BYTES = 60 * 1024 * 1024;
const lutReads = new Map();
const lutStamp = stat => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;

async function readUserLut(file) {
  const stat = await fs.promises.stat(file, { bigint: true });
  if (!stat.isFile()) throw Error('Only regular files can be used as LUTs.');
  if (stat.size > MAX_LUT_BYTES) throw Error('This LUT file is too big.');
  const stamp = lutStamp(stat);
  const key = JSON.stringify([file, stamp]);
  if (lutReads.has(key)) return lutReads.get(key);

  const read = (async () => {
    const handle = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
    const changed = () => Error('The LUT file changed while it was being read. Try again.');
    try {
      if (lutStamp(await handle.stat({ bigint: true })) !== stamp) throw changed();
      // Read one extra byte to detect growth while keeping the allocation bounded.
      const length = Number(stat.size);
      const buffer = new Uint8Array(length + 1);
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, null);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset !== length || lutStamp(await fs.promises.stat(file, { bigint: true })) !== stamp) throw changed();
      // Decode in the renderer to keep large UTF-8 conversions off the main thread.
      return { bytes: buffer.subarray(0, length), stamp };
    } finally { await handle.close(); }
  })().finally(() => lutReads.delete(key));
  lutReads.set(key, read);
  return read;
}

ipcMain.handle('lut:read', async (_e, ref) => {
  let file;
  try {
    if(ref?.pluginDigest!==undefined||ref?.assetId!==undefined){await pluginManager.ready;const value=await pluginManager.contentBytes(`pack-lut:${ref.pluginDigest}:${ref.assetId}`,'lut');return {text:new TextDecoder('utf-8',{fatal:true}).decode(value.bytes)};}
    if (ref?.bundled) {
      if (!/^[\w.-]+\.cube$/i.test(ref.bundled)) return { error: 'Unknown LUT' };
      file = path.join(LUT_DIR, ref.bundled);
      return { text: await fs.promises.readFile(file, 'utf8') };
    }
    if (!ref?.path) return { error: 'No LUT' };
    if (typeof ref.path !== 'string' || !/\.cube$/i.test(ref.path)) return { error: 'Only .cube LUT files are supported.' };
    file = path.resolve(ref.path);
    return await readUserLut(file);
  } catch (e) {
    return { error: file && e.code === 'ENOENT' ? `LUT file not found: ${path.basename(file)}` : e.message };
  }
});
// The renderer compares file versions to decide whether to reread a user LUT (lut.js).
ipcMain.handle('lut:stamp', async (_e, ref) => {
  if (typeof ref?.path !== 'string' || !/\.cube$/i.test(ref.path)) return null;
  try {
    const stat = await fs.promises.stat(ref.path, { bigint: true });
    return stat.isFile() ? lutStamp(stat) : null;
  } catch { return null; }
});
ipcMain.handle('lut:import', async () => {
  const res = await dialog.showOpenDialog(win, { title: i18n.t('main.import_a_lut'), properties: ['openFile'], filters: [{ name: i18n.t('main.filter_3d_lut'), extensions: ['cube'] }] });
  if (res.canceled || !res.filePaths[0]) return null;
  const file = res.filePaths[0];
  return { path: file, name: path.basename(file).replace(/\.cube$/i, '') };
});

// ---- CraftAI agent: one model step per call; tools run in the interface, heavy ones call back here. ----
// If the provider fails, the step goes to the next one with a saved key (Gemini, Groq, OpenAI-compatible).
// req.provider: the provider that answered the previous step of this request, so a run stays on it.
const agentRequests = new Map();
const nativeRuns = new Map();
const nativeOwners = new Set();
const { TimelineCapture } = require('./agents/timelineCapture.cjs');
const { frameMediaState } = require('./agents/agentFrames.cjs');
const timelineCapture = new TimelineCapture({
  url: editorURL,
  development: !!editorDevURL,
  preload: path.join(__dirname, 'agents', 'framePreload.cjs'),
  async prepareMedia(plan) {
    const { versions, staleProxies } = plan.frameMedia || await frameMediaState(plan.project, plan.time_sec);
    let project = plan.project;
    if (staleProxies.length) {
      const stale = new Set(staleProxies);
      const media = await Promise.all(project.media.map(async item => {
        if (!stale.has(item.id)) return item;
        const current = { ...await probe(item.path), path: item.path };
        const proxy = needsProxy(current) ? await makeProxy(current, mediaCacheDir()) : item.path;
        return { ...item, proxy };
      }));
      project = { ...project, media };
    }
    return { ...plan, project, mediaVersions: versions };
  },
  async prepare(plan) {
    await pluginManager.ready;
    const [pluginEffects, pluginTransitions, timelineTypes] = await Promise.all([
      pluginManager.effects(), pluginManager.transitions(), pluginManager.timelineTypes(),
    ]);
    return { ...plan, pluginEffects, pluginTransitions, timelineTypes };
  },
});
ipcMain.handle('agent:frameJob', event => timelineCapture.read(event));
ipcMain.handle('agent:frameReady', (event, error, sequence) => timelineCapture.ready(event, error, sequence));
app.on('will-quit', () => timelineCapture.close());
const ANNOTATION_MAX_SIDE = 1568;
let annotationCapture;
ipcMain.handle('preview:captureAnnotationFrame', async (event, project, time) => {
  if (event.sender !== win?.webContents) throw Error('Frame annotation is only available in the editor.');
  annotationCapture?.abort();
  const controller = new AbortController();
  annotationCapture = controller;
  const stop = () => controller.abort();
  event.sender.once('destroyed', stop);
  try {
    const { planFrames } = require('./agents/agentFrames.cjs');
    const [plan] = await planFrames(project, 'timeline', undefined, [time]);
    const scale = Math.min(1, ANNOTATION_MAX_SIDE / Math.max(project.width, project.height));
    const width = Math.max(1, Math.round(project.width * scale));
    const height = Math.max(1, Math.round(project.height * scale));
    const bytes = await timelineCapture.capture({ ...plan, width, height, annotation: true, strict: true }, controller.signal);
    return { width, height, bytes };
  } finally {
    if (annotationCapture === controller) annotationCapture = undefined;
    if (!event.sender.isDestroyed()) event.sender.removeListener('destroyed', stop);
  }
});
ipcMain.handle('preview:copyAnnotationImage', (event, bytes) => {
  if (event.sender !== win?.webContents) throw Error('Frame annotation is only available in the editor.');
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 33 || bytes.byteLength > 20 * 1024 ** 2) {
    throw Error('Invalid annotation image.');
  }
  const png = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || png.toString('ascii', 12, 16) !== 'IHDR' ||
    [png.readUInt32BE(16), png.readUInt32BE(20)].some(side => side < 1 || side > ANNOTATION_MAX_SIDE)) {
    throw Error('Invalid annotation PNG.');
  }
  const image = nativeImage.createFromBuffer(png);
  if (image.isEmpty()) throw Error('Could not decode the annotation image.');
  return clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
});
const {AgentFrames}=require("./agents/agentFrames.cjs");
const agentFrames = new AgentFrames((plan, signal) => timelineCapture.capture(plan, signal));
const { ChatImages, EXTENSIONS: CHAT_IMAGE_EXTENSIONS } = require('./agents/chatImages.cjs');
const chatImages = new ChatImages(path.join(process.env.FVE_SMOKE || app.getPath('userData'), 'chat-images'), { nativeImage, BrowserWindow });
ipcMain.handle('agent:attachImages', async (event, items) => {
  const controller = new AbortController(), stop = () => controller.abort();
  event.sender.once('destroyed', stop);
  try {
    if (items == null) {
      const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
        title: i18n.t('main.attach_images_to_craftai'), properties: ['openFile', 'multiSelections'],
        filters: [{ name: i18n.t('main.filter_images'), extensions: CHAT_IMAGE_EXTENSIONS }, { name: i18n.t('main.filter_all_files'), extensions: ['*'] }],
      });
      if (result.canceled) return { images: [], errors: [] };
      items = result.filePaths.map(file => ({ path: file }));
    }
    return await chatImages.add(items, controller.signal);
  } catch (error) { return { images: [], errors: [{ name: '', error: error.message }] }; }
  finally { if (!event.sender.isDestroyed()) event.sender.removeListener('destroyed', stop); }
});
ipcMain.handle('agent:imagePreview', async (_event, id) => { try { return { url: await chatImages.preview(id) }; } catch (error) { return { error: error.message }; } });
ipcMain.handle('agent:validateImages', async (_event, ids) => { try { await chatImages.validate(ids); return { ok: true }; } catch (error) { return { error: error.message }; } });
const agentRequestKey = (event, id) => `${event.sender.id}:${String(id || 'legacy').slice(0, 100)}`;
ipcMain.handle('agent:cancel', (event, requestId) => {
  const key = agentRequestKey(event, requestId);
  nativeRuns.get(key)?.controller.abort();
  agentRequests.get(key)?.abort();
});
// Native agent sessions stop and delete their stored transcripts before the app exits (bounded wait).
let nativeSessionsClosed = false;
app.on('before-quit', (event) => {
  externalAgents.stop().catch(() => {}); agentRuntimes.close(); for (const job of nativeRuns.values()) job.controller.abort(); for (const controller of agentRequests.values()) controller.abort(); agentFrames.dispose();
  if (nativeSessionsClosed) return;
  nativeSessionsClosed = true; event.preventDefault();
  Promise.race([localAgents.closeNativeSessions(), new Promise((resolve) => setTimeout(resolve, 8000))]).catch(() => {}).finally(() => app.quit());
});
// Tile 2–6 already captured frames into one numbered contact sheet (see agentFrames.cjs).
ipcMain.handle('agent:frameSheet',async(event,req={})=>{
  try{return await agentFrames.sheet(event.sender.id,req.frame_ids,{revision:req.revision});}
  catch(error){return {error:error.message};}
});
ipcMain.handle('agent:inspectFrames',async(event,req)=>{
  const key=agentRequestKey(event,req?.requestId);
  if(agentRequests.has(key))return {error:'This assistant request is already running.'};
  const controller=new AbortController();agentRequests.set(key,controller);
  const onDestroyed=()=>{controller.abort();agentFrames.clearOwner(event.sender.id);};
  event.sender.once('destroyed',onDestroyed);
  try{return await agentFrames.inspect(event.sender.id,req,controller.signal);}
  catch(error){return {error:error.message,...(controller.signal.aborted?{canceled:true}:{})};}
  finally{agentRequests.delete(key);if(!event.sender.isDestroyed())event.sender.removeListener('destroyed',onDestroyed);}
});
const { MediaAnalysis, fileFingerprint } = require("./media/mediaAnalysis.cjs");
const sceneAnalysis = new MediaAnalysis(path.join(process.env.FVE_SMOKE || app.getPath('userData'), 'scene-analysis'));
ipcMain.handle('agent:analyzeScenes', async(event,req)=>{
  const key=agentRequestKey(event,req?.requestId);
  if(agentRequests.has(key))return {error:'This assistant request is already running.'};
  const controller=new AbortController();agentRequests.set(key,controller);
  const destroyed=()=>controller.abort();event.sender.once('destroyed',destroyed);
  try{
    if(!Array.isArray(req?.project?.media)||!Array.isArray(req.media_ids)||!req.media_ids.length||req.media_ids.length>100)throw new Error('Select one to 100 media IDs for scene analysis.');
    const analyses=[];
    for(const id of [...new Set(req.media_ids)]){
      const media=req.project.media.find(m=>m.id===id);if(!media)throw new Error('Scene source no longer exists.');
      const index=await sceneAnalysis.analyze(media,req.options,controller.signal);analyses.push({media_id:id,...index});
    }
    let audio_key;
    if(req.audio_selection)try{audio_key=require("./media/ffmpeg.cjs").audioAnalysisKey(req.project,req.audio_selection);}catch{}
    return {analyses,audio_key};
  }catch(error){return {error:error.message,...(controller.signal.aborted?{canceled:true}:{})};}
  finally{agentRequests.delete(key);if(!event.sender.isDestroyed())event.sender.removeListener('destroyed',destroyed);}
});
// Reference videos attached to CraftAI, and the edit fingerprint of a reference
// (electron/media/editStyle.cjs): how it is cut, measured locally, never uploaded.
const { ChatVideos, VIDEO_EXTENSIONS } = require('./agents/chatVideos.cjs');
const chatVideos = new ChatVideos(path.join(process.env.FVE_SMOKE || app.getPath('userData'), 'chat-videos'),
  { ffmpegPath: require('./media/ffmpeg.cjs').ffmpegPath, probe: require('./media/ffmpeg.cjs').probe, fingerprint: fileFingerprint });
ipcMain.handle('agent:attachVideos', async (event, items) => {
  try {
    if (items == null) {
      const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
        title: i18n.t('main.attach_reference_videos_to_craftai'), properties: ['openFile', 'multiSelections'],
        filters: [{ name: i18n.t('main.filter_videos'), extensions: VIDEO_EXTENSIONS }],
      });
      if (result.canceled) return { videos: [], errors: [] };
      items = result.filePaths.map(file => ({ path: file }));
    }
    return await chatVideos.add(items);
  } catch (error) { return { videos: [], errors: [{ name: '', error: error.message }] }; }
});
ipcMain.handle('agent:pickAttachments', async (event) => {
  try {
    const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
      title: i18n.t('main.attach_images_or_videos_to_craftai'), properties: ['openFile', 'multiSelections'],
      filters: [{ name: i18n.t('main.filter_images_and_videos'), extensions: [...CHAT_IMAGE_EXTENSIONS, ...VIDEO_EXTENSIONS] }, { name: i18n.t('main.filter_images'), extensions: CHAT_IMAGE_EXTENSIONS }, { name: i18n.t('main.filter_videos'), extensions: VIDEO_EXTENSIONS }],
    });
    if (result.canceled) return { images: [], videos: [], errors: [] };
    const isVideo = file => VIDEO_EXTENSIONS.includes(path.extname(file).slice(1).toLowerCase());
    const videoPaths = result.filePaths.filter(isVideo), imagePaths = result.filePaths.filter(file => !isVideo(file));
    const images = imagePaths.length ? await chatImages.add(imagePaths.map(file => ({ path: file }))).catch(error => ({ images: [], errors: [{ name: '', error: error.message }] })) : { images: [], errors: [] };
    const videos = videoPaths.length ? await chatVideos.add(videoPaths.map(file => ({ path: file }))).catch(error => ({ videos: [], errors: [{ name: '', error: error.message }] })) : { videos: [], errors: [] };
    return { images: images.images, videos: videos.videos, errors: [...images.errors, ...videos.errors] };
  } catch (error) { return { images: [], videos: [], errors: [{ name: '', error: error.message }] }; }
});
ipcMain.handle('agent:videoPreview', (_event, id) => chatVideos.preview(id).catch(error => ({ error: error.message })));
ipcMain.handle('agent:validateVideos', async (_event, ids) => { try { await chatVideos.validate(ids); return { ok: true }; } catch (error) { return { error: error.message }; } });
let editStyleService = null;
const editStyle = () => editStyleService ||= require('./media/editStyle.cjs').createEditStyle({
  ffmpegPath: require('./media/ffmpeg.cjs').ffmpegPath, probe: require('./media/ffmpeg.cjs').probe,
  analyzeSamples: require('./audio/rhythm.cjs').analyzeSamples, fingerprint: fileFingerprint,
  spawnDecoder: require('./export/framePipes.cjs').spawnDecoder,
  cacheDir: path.join(process.env.FVE_SMOKE || app.getPath('userData'), 'edit-style'),
  // Speech pacing of a reference, with the local speech model when it is installed.
  transcribe: async (file, { seconds, signal, media }) => {
    const { audioStreamSpec } = require('./media/quality.cjs');
    const dir = whisperDir();
    if (!whisper.status(dir).installed) throw new Error('the local speech model is not installed (Settings › Voice).');
    const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'clipcraft-reference-speech-'));
    try {
      const wav = path.join(tmp, 'speech.wav');
      await new Promise((resolve, reject) => {
        const p = require('./system/childProcesses.cjs').spawn(require('./media/ffmpeg.cjs').ffmpegPath, ['-hide_banner', '-v', 'error', '-y', '-i', file, '-t', String(seconds), '-map', audioStreamSpec(0, media), '-vn', '-ac', '1', '-ar', '16000', wav], { windowsHide: true, stdio: 'ignore', signal });
        p.once('error', reject); p.once('close', code => code === 0 ? resolve() : reject(new Error('Could not read the reference audio.')));
      });
      // Segments keep their words: the timed transcript and the speech pacing both come from them.
      return (await whisper.transcribe(dir, wav, { language: 'auto', maxLen: 0, signal }))
        .map(segment => ({ start: segment.start, end: segment.end, text: segment.text, words: segment.words || [] }));
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  },
});
ipcMain.handle('agent:analyzeReference', (event, req = {}) => withAgentJob(event, req.requestId, async signal => {
  let file, name;
  if (req.reference_id) { const meta = await chatVideos.get(req.reference_id); file = meta.path; name = meta.name; }
  else {
    const media = Array.isArray(req.project?.media) ? req.project.media.find(m => m.id === req.media_id) : null;
    if (!media || media.type !== 'video') throw new Error('Choose a video from the media library or an attached reference video.');
    file = media.path; name = media.name;
  }
  const { summarize } = require('./media/editStyle.cjs');
  const value = await editStyle().analyze(file, { speech: req.speech !== false, signal,
    onProgress: p => { if (!event.sender.isDestroyed()) event.sender.send('agent:referenceProgress', { requestId: req.requestId, progress: p }); } });
  return { ok: true, name, cached: value.cached, fingerprint: summarize(value, { transcriptFrom: Math.max(0, Number(req.transcript_from_sec) || 0) }), source: { path: file, width: value.frame.width, height: value.frame.height, duration: value.duration_sec } };
}));
// Frames count as evidence for the request that was shown them, or for an outside agent's session
// (external/host.cjs presents them under that id; each of its calls runs in a separate edit).
const evidenceScope = req => typeof req?.evidenceId === 'string' && req.evidenceId ? req.evidenceId : req?.requestId;
ipcMain.handle('agent:annotateScene',async(event,req)=>{
  try{
    const media=req?.project?.media?.find(m=>m.id===req.media_id);if(!media)throw new Error('Unknown media source.');
    const index=sceneAnalysis.read(req.analysis_id),shot=index?.shots.find(s=>s.id===req.shot_id);
    if(!shot||index.fingerprint!==fileFingerprint(media.path))throw new Error('The source analysis is stale. Analyse the current source again.');
    const frames=agentFrames.evidence(event.sender.id,req.frame_ids,evidenceScope(req));
    if(frames.some(f=>f.source==='timeline'||f.media_id!==media.id||f.fingerprint!==index.fingerprint||f.source_time_sec<shot.start_sec||(!(['image'].includes(media.type))&&f.source_time_sec>=shot.end_sec)))throw new Error('Evidence must show the same source shot and current source file.');
    const active=settings.getActive();
    return {shot:sceneAnalysis.annotate(req.analysis_id,req.shot_id,{description:req.description,tags:req.tags,action:req.action,evidence:frames.map(f=>({source_time_sec:f.source_time_sec,image_hash:f.image_hash,source_fingerprint:f.fingerprint})),provider:frames[0].presentedProvider||active.provider,model:frames[0].presentedModel||active.model})};
  }catch(error){return {error:error.message};}
});
ipcMain.handle('agent:step', async (event, req) => {
  const key = agentRequestKey(event, req?.requestId);
  if (externalHolder()) return { ok: false, error: externalHolder() };
  if (agentRequests.has(key)) return { ok: false, error: 'This assistant request is already running.' };
  const controller = new AbortController();
  agentRequests.set(key, controller);
  const onDestroyed = () => controller.abort();
  event.sender.once('destroyed', onDestroyed);
  try {
    const fb = require("./agents/aifallback.cjs");
    const active = settings.getActive();
    const first = require('./agents/providers.cjs').isRetired(req.provider)||require('./agents/providers.cjs').isExtension(req.provider)||fb.TOOL_PROVIDERS.includes(req.provider) || localAgents.isProvider(req.provider) ? req.provider : active.provider;
    if (localAgents.isProvider(first)) throw new Error('SDK editing now uses native tools. Restart ClipCraft to load the updated editor.');
    const keys = settings.getPublic().keys || {};
    const order = require('./agents/providers.cjs').isRetired(first)||require('./agents/providers.cjs').isExtension(first)?[first]:fb.TOOL_PROVIDERS.includes(first) ? fb.fallbackOrder(first, (p) => p === 'ollama' || !!keys[p]) : [first];
    // SDK choices are explicit: never silently send their conversations to an API
    // provider (or launch a local SDK as an API provider's fallback).
    const images=agentFrames.images(event.sender.id,req.frameIds||[]);
    await chatImages.validate(req.chatImageIds || []);
    const contents = await chatImages.hydrate(req.contents);
    const onSearch = search => {
      if (!event.sender.isDestroyed()) event.sender.send('agent:search', { ...search, requestId: req.requestId });
    };
    const { result, provider, failed } = await fb.withFallback(order, (p) => settings.getActive(p), (cfg) => ai.agentStep(cfg, { ...req, contents, images, onSearch, signal: controller.signal }));
    agentFrames.markPresented(event.sender.id,req.frameIds,req.requestId,provider,settings.getActive(provider).model);
    return {
      ok: true, ...result, provider, model: settings.getActive(provider).model,
      fellBack: failed.map((f) => ({ provider: f.provider, name: fb.NAMES[f.provider], reason: f.reason })),
    };
  } catch (e) {
    if (controller.signal.aborted || e.name === 'AbortError') return { ok: false, canceled: true };
    return { ok: false, error: e.message, link: e.link, linkLabel: e.linkLabel, suggestModel: e.suggestModel };
  } finally {
    agentRequests.delete(key);
    if (!event.sender.isDestroyed()) event.sender.removeListener('destroyed', onDestroyed);
  }
});
// Native SDK tasks keep their provider loop in the main process. Editor tools
// are routed back to exactly the renderer/request that owns the transaction.
ipcMain.handle('agent:nativeToolResult', (event, req) => {
  const job = nativeRuns.get(agentRequestKey(event, req?.requestId));
  const pending = job?.pending.get(req?.callId);
  if (!pending || job.controller.signal.aborted) return false;
  job.pending.delete(req.callId); job.lifetime.touch(); pending.resolve(req.result); return true;
});
const NATIVE_CALL_BACKSTOP = require('./agents/contract.cjs').LIMITS.toolCallsPerRequest + 100;
ipcMain.handle('agent:runNative', async (event, req) => {
  const key = agentRequestKey(event, req?.requestId);
  if (nativeRuns.has(key) || agentRequests.has(key)) return { ok:false, error:'This assistant request is already running.' };
  if (externalHolder()) return { ok:false, error:externalHolder() };
  if (!localAgents.isProvider(req?.provider) || typeof req.requestId !== 'string' || !req.requestId || typeof req.sessionKey !== 'string' || !req.sessionKey || !Array.isArray(req.tools) || req.tools.length > 512) return { ok:false, error:'Invalid native editor request.' };
  const job = { controller:new AbortController(), pending:new Map(), calls:0 };
  nativeRuns.set(key, job);
  const stop = () => job.controller.abort();
  event.sender.once('destroyed', stop);
  const ownerId = event.sender.id;
  if (!nativeOwners.has(ownerId)) {
    nativeOwners.add(ownerId);
    event.sender.once('destroyed', () => { nativeOwners.delete(ownerId); localAgents.closeNativeOwner(`${ownerId}:`); });
  }
  job.lifetime = activityTimeout(() => {
    job.failure = { code:'edit_timeout', error:'The assistant made no tool progress for 30 minutes. Completed edits were kept. Continue from the current timeline.' };
    stop();
  }, 30 * 60 * 1000);
  const onAbort = () => {
    agentRequests.get(key)?.abort();
    for (const pending of job.pending.values()) pending.reject(Object.assign(new Error('Stopped.'), {name:'AbortError'}));
    job.pending.clear();
    if (!event.sender.isDestroyed()) event.sender.send('agent:nativeStop', {requestId:req.requestId, ...(job.failure ? {error:job.failure} : {})});
  };
  job.controller.signal.addEventListener('abort', onAbort, {once:true});
  const invoke = (name,args,analysis) => {
    checkAbort(job.controller.signal);
    job.lifetime.touch();
    if (event.sender.isDestroyed()) throw new Error('The editor window closed.');
    // A backstop only: the request's budget (LIMITS.toolCallsPerRequest) is enforced gently by the
    // session manager (nativeAgents.cjs), which answers over-budget calls itself so the agent can still
    // validate. complete_edit and the host's own completion check are always allowed, and an
    // analysis subagent's calls are its own, not the parent's.
    if (!analysis && name !== 'complete_edit' && name !== '__native_status' && ++job.calls > NATIVE_CALL_BACKSTOP) { job.failure = {code:'edit_limit',error:'The assistant reached its tool-call limit. Completed edits were kept. Continue from the current timeline.'}; job.controller.abort(); throw new Error(job.failure.error); }
    const callId = require('node:crypto').randomUUID();
    return new Promise((resolve,reject) => {
      job.pending.set(callId,{resolve,reject,...(analysis ? {analysisRequestId:analysis.request_id} : {})});
      event.sender.send('agent:nativeTool',{requestId:req.requestId,callId,name,args,...(analysis ? {analysis} : {})});
    });
  };
  try {
    const {validateToolCall} = await import('../shared/toolArguments.mjs');
    const cfg = settings.getActive(req.provider);
    const declarations = req.tools.filter(tool => cfg.subagents || tool.name !== 'delegate_video_analysis');
    const { tools, aliases } = require('./agents/contract.cjs').wireTools(declarations);
    job.cfg = cfg;
    job.declarations = declarations;job.invokeAnalysis = (name, args, scope) => invoke(name, args, scope);
    const measureTokenPhases = process.env.FVE_SMOKE_MODE === 'agent-eval' && cfg.provider === 'codex-sdk';
    job.report = require('./agents/runReport.cjs').createRunReport({ dir:crashDir(), provider:cfg.provider, model:cfg.model, webResearch:require('./agents/research.cjs').enabled(cfg), subagents:cfg.subagents, subagentConcurrency:cfg.subagentConcurrency, measureTokenPhases });
    const attached = await chatImages.native(req.prompt, req.history, req.chatImageIds || []);
    const result = await localAgents.runEditorNative(cfg, {
      sessionKey:`${event.sender.id}:${req.sessionKey}`, tools, system:req.system, context:typeof req.context === 'string' ? req.context.slice(0, 4000) : '', ...attached,
      signal:job.controller.signal,
      ...(measureTokenPhases ? { onUsageCheckpoint: (usage, name, args) => {
        if (!name || aliases.has(name) && !validateToolCall({ name, args }, tools)) job.report.usageCheckpoint(usage, aliases.get(name), args);
      } } : {}),
      onSearch:search=>{if(!event.sender.isDestroyed())event.sender.send('agent:nativeProgress',{requestId:req.requestId,event:{type:'tool',id:`native-web-${search.id}`,name:'web_search',label:search.query?`Searching web: ${search.query}`:'Searching the web',status:search.status}});},
      onTool:require('./agents/toolResult.cjs').createToolCaller({ tools, aliases, validateToolCall, report:job.report, invoke, agentFrames,
        ownerId:event.sender.id, requestId:req.requestId, provider:cfg.provider, model:cfg.model, compactVision:true, checkAbort:()=>checkAbort(job.controller.signal) }),
      isComplete:async()=>await invoke('__native_status',{}),
      onToolTimeout: name => {
        job.failure = { code: 'edit_timeout', error: `The assistant tool ${name} timed out. Its request was stopped to prevent late changes. Completed edits were kept.` };
        stop();
      },
    });
    checkAbort(job.controller.signal);
    job.report?.finish({ outcome:'completed', tokenUsage:result.tokenUsage });
    return {ok:true,...result,provider:cfg.provider,model:cfg.model};
  } catch(error) {
    const canceled = !job.failure && (job.controller.signal.aborted || error.name === 'AbortError');
    job.report?.finish({ outcome:canceled ? 'canceled' : 'failed' });
    if(job.failure)return {ok:false,...job.failure};
    if(canceled)return {ok:false,canceled:true};
    return {ok:false,error:error.message};
  } finally {
    job.lifetime.dispose();
    // Provider failure/cleanup is not a user pressing Stop. Preserve the error
    // response while canceling any unfinished editor jobs.
    job.controller.signal.removeEventListener('abort',onAbort);
    if (job.pending.size || agentRequests.has(key)) { agentRequests.get(key)?.abort(); job.controller.abort(); }
    nativeRuns.delete(key);
    for(const pending of job.pending.values())pending.reject(new Error('The native task ended.'));
    job.pending.clear();
    if(!event.sender.isDestroyed())event.sender.removeListener('destroyed',stop);
  }
});
const analysisDelegation = require('./agents/analysisDelegation.cjs').createAnalysisDelegation({
  localAgents, agentFrames, agentRequests, sourceIndex: () => sourceDiscovery,
  enabled: provider => settings.getActive(provider).subagents,
  emit: (event, requestId, progress) => { if (!event.sender.isDestroyed()) event.sender.send('agent:nativeProgress', { requestId, event: progress }); },
});
ipcMain.handle('agent:delegateAnalysis', async (event, req = {}) => {
  const job = nativeRuns.get(agentRequestKey(event, req.requestId));
  if (!job || job.controller.signal.aborted) return { ok: false, error: 'Delegation requires an active native coordinator request.' };
  try { return await analysisDelegation.run({ job, event, req, declarations: job.declarations }); }
  catch (error) { return { ok: false, error: error.message, ...(job.controller.signal.aborted ? { canceled: true } : {}) }; }
});
// ---- External agents over MCP (docs/design/external-agent-mcp.md): an outside agent edits through
// ClipCraft's MCP server (HTTP on 127.0.0.1) while ClipCraft is open; one agent at a time, never
// together with CraftAI. UI tests install into a temporary home, never the user's agents. ----
const externalHome = process.env.FVE_SMOKE ? path.join(process.env.FVE_SMOKE, 'agent-home') : require('node:os').homedir();
const externalAgents = require('./agents/external/host.cjs').createExternalAgents({ ipcMain, getWindow: () => win, settings,
  version: app.getVersion(), agentFrames, reportDir: crashDir,
  installer: { home: externalHome, searchDirectories: localAgents.searchDirectories,
    env: process.env.FVE_SMOKE ? { ...process.env, CLAUDE_CONFIG_DIR: path.join(externalHome, '.claude'), CODEX_HOME: path.join(externalHome, '.codex') } : process.env } });
// CraftAI may start unless an outside agent is working; an idle one gives the editor back.
const externalHolder = () => { const name = externalAgents.yieldToCraft(); return name ? i18n.t('main.agent_working_wait_or_disconnect', { name }) : null; };
ipcMain.handle('agent:openSource', async (_event, value) => {
  const { webSourceUrl } = await import('../shared/webSource.mjs');
  const url = webSourceUrl(value);
  if (!url) return { error: 'Source links must be HTTP or HTTPS URLs.' };
  await shell.openExternal(url);
  return { ok: true };
});
const { runImageJobs, sceneImage } = require("./agents/imageJobs.cjs");
const { fitImageFrame } = require("./media/imageFrame.cjs");
// One scene image: Codex's imagegen output fitted to the project canvas (agents/imageJobs.cjs).
const generateSceneImage = (cfg, req, signal) => sceneImage(cfg, req, signal, { generateImage: localAgents.generateImage, fitImageFrame, probeAll,
  outputDir: path.join(process.env.FVE_SMOKE || app.getPath('userData'), 'codex-images') });
function registerImageHandler(channel, batch = false) {
  ipcMain.handle(channel, async (event, req) => {
    const key = agentRequestKey(event, req?.requestId);
    if (nativeRuns.get(key)?.controller.signal.aborted) return { canceled:true, error:'Image generation stopped.' };
    if (agentRequests.has(key)) return { error: 'This assistant request is already running.' };
    const controller = new AbortController();
    agentRequests.set(key, controller);
    const onDestroyed = () => controller.abort();
    event.sender.once('destroyed', onDestroyed);
    const started = Date.now();
    let latest = { completed:0, failed:0, active:0, total:batch ? req?.scenes?.length || 0 : 1 };
    const progress = value => {
      const { result, ...summary } = value;
      latest = summary;
      if (!controller.signal.aborted && !event.sender.isDestroyed()) event.sender.send('agent:imageProgress', {
        requestId:req?.requestId, batchId:req?.batchId, ...summary, elapsed_sec:Math.floor((Date.now()-started)/1000), ...(result ? { result } : {}),
      });
    };
    const heartbeat = setInterval(() => progress(latest), 1000);
    try {
      const cfg = nativeRuns.get(key)?.cfg || settings.getActive();
      if (cfg.provider !== 'codex-sdk') return { error: 'Choose Codex SDK in Settings to generate images with its installed imagegen skill.' };
      if (batch) return { results: await runImageJobs(req?.scenes, scene => generateSceneImage(cfg, scene, controller.signal), controller.signal, progress) };
      progress({ ...latest, index:0, status:'running', active:1 });
      const result = await generateSceneImage(cfg, req, controller.signal);
      progress({ ...latest, index:0, status:result.error?'error':'done', completed:1, failed:result.error?1:0, active:0 });
      return result;
    } catch (e) {
      if (controller.signal.aborted || e.name === 'AbortError') return { canceled: true, error: 'Image generation stopped.' };
      return { error: e.message };
    } finally {
      clearInterval(heartbeat);
      agentRequests.delete(key);
      if (!event.sender.isDestroyed()) event.sender.removeListener('destroyed', onDestroyed);
    }
  });
}
registerImageHandler('agent:generateImage');
registerImageHandler('agent:generateImages', true);
// All editor analysis jobs share the request's cancellation owner, including
// FFmpeg decoding, downloads, Whisper inference and cloud transcription.
async function withAgentJob(event, requestId, run) {
  const key = agentRequestKey(event, requestId || `job-${require('crypto').randomUUID()}`);
  if (nativeRuns.get(key)?.controller.signal.aborted) return {ok:false,canceled:true,error:'Editing stopped.'};
  if (agentRequests.has(key)) return { ok: false, error: 'This assistant request is already running.' };
  const controller = new AbortController(); agentRequests.set(key, controller);
  const destroyed = () => controller.abort(); event.sender.once('destroyed', destroyed);
  try { const result = await run(controller.signal); checkAbort(controller.signal); return result; }
  catch (error) {
    return { ok: false, error: controller.signal.aborted ? 'Assistant job stopped.' : error.message,
      ...(controller.signal.aborted || error.name === 'AbortError' ? { canceled: true } : {}) };
  } finally {
    agentRequests.delete(key);
    if (!event.sender.isDestroyed()) event.sender.removeListener('destroyed', destroyed);
  }
}
ipcMain.handle('agent:silences', (event, project, opts = {}) => withAgentJob(event, opts.requestId,
  async signal => ({ ok: true, silences: await detectSilences(project, { ...opts, signal }),
    audible: require('./media/ffmpeg.cjs').audibleIntervals(project, { source: opts.source || 'all', clip_ids: opts.clip_ids }) })));
// Beat grid and loudness of the rendered timeline mix (or selected sources), timeline seconds.
const rhythm = () => require('./audio/rhythm.cjs').createRhythmService({ renderAudio: renderTimelineAudio, ffmpegPath: require('./media/ffmpeg.cjs').ffmpegPath });
ipcMain.handle('agent:beats', (event, project, opts = {}) => withAgentJob(event, opts.requestId, signal => rhythm().beats(project, { ...opts, signal })));
ipcMain.handle('agent:refineCuts', (event, project, opts = {}) => withAgentJob(event, opts.requestId, signal => require('./audio/speechCuts.cjs').refineCuts(project,
  { spans: opts.spans, source: opts.source, clip_ids: opts.clip_ids, signal, renderAudio: renderTimelineAudio, ffmpegPath: require('./media/ffmpeg.cjs').ffmpegPath,
    // Each candidate sound is recognized on its own to confirm it is a hesitation.
    verify: (files, jobSignal) => whisper.transcribeClips(whisperDir(), files, { language: opts.language && opts.language !== 'auto' ? opts.language : 'en', signal: jobSignal }) })));
ipcMain.handle('agent:loudness', (event, project, opts = {}) => withAgentJob(event, opts.requestId, signal => rhythm().loudness(project, { ...opts, signal })));
ipcMain.handle('agent:mediaJob', (event, req = {}) => withAgentJob(event, req.requestId, signal => {
  if (req.action === 'track') {
    const frames = agentFrames.evidence(event.sender.id, req.frame_ids, evidenceScope(req));
    if (frames.some(f => f.presentedVia)) throw Error('Tracking needs the starting frame inspected on its own (inspect_frames source clip), not a contact-sheet cell.');
    if (frames.length !== 1 || frames.some(f => f.source === 'timeline' || f.media_id !== req.item?.id || f.fingerprint !== fileFingerprint(req.item.path)
      || Math.abs(f.source_time_sec - req.from) > .05)) throw Error('Inspect and present the raw source at this clip’s starting frame in the current request before tracking.');
  }
  return require('./agents/editorMedia.cjs').runEditorMediaJob(req, { signal, cacheDir: mediaCacheDir(), probeAll });
}));
ipcMain.handle('agent:fileJob', (event, req = {}) => withAgentJob(event, req.requestId, signal =>
  require('./agents/editorFiles.cjs').runEditorFileJob(req, { signal, probeAll, outputDir: app.getPath('downloads'),
    mayReplace: file => agentMayReplace(event.sender.id, file),
    wrote: file => { try { agentSubtitleOutputs.set(file, { owner: event.sender.id, fingerprint: fileFingerprint(file) }); } catch { /* gone again */ } while (agentSubtitleOutputs.size > 64) agentSubtitleOutputs.delete(agentSubtitleOutputs.keys().next().value); },
    choosePaths: async pick => {
      const result = await dialog.showOpenDialog(win, { title: pick === 'folder' ? i18n.t('main.choose_media_folder_for_craftai') : i18n.t('main.choose_media_for_craftai'),
        properties: pick === 'folder' ? ['openDirectory'] : ['openFile', 'multiSelections'],
        ...(pick === 'folder' ? {} : { filters: [{ name: i18n.t('app.media'), extensions: [...VIDEO_EXT, ...AUDIO_EXT, ...IMAGE_EXT, 'glb'] }] }),
      });
      return result.canceled ? [] : result.filePaths;
    },
  })));

ipcMain.handle('agent:reviewRendered', (event, req = {}) => withAgentJob(event, req.requestId, async signal => {
  const output = agentExportOutputs.get(req.file);
  // External read-only calls can each have a new transaction. Only editor-owned
  // chapter previews can be sampled again across those transactions.
  if (!output || output.owner !== event.sender.id || output.revision !== req.revision ||
    (output.requestId !== req.requestId && !output.chapterPreview)) throw Error('Review requires a rendered output from this editor request and revision.');
  if (output.fingerprint !== fileFingerprint(req.file)) throw Error('The rendered file changed before review. Render the section again.');
  const result = await require('./agents/renderReview.cjs').inspectRenderedVideo(req.file, {
    signal, sampleTimes: req.sample_times, sampleFullFile: output.kind === 'export',
    chapterSamples: req.chapter_samples === true && output.kind === 'review',
  });
  if (output.fingerprint !== fileFingerprint(req.file)) throw Error('The rendered file changed during review.');
  const frames = result.frames.map(frame => agentFrames.addRendered(event.sender.id, frame.bytes, {
    revision: req.revision, time_sec: output.timelineStart + frame.render_time_sec, render_time_sec: frame.render_time_sec,
    width: frame.width, height: frame.height,
    label: `Encoded section image at timeline ${output.timelineStart + frame.render_time_sec}s; sampled still, not continuous playback or audio.`,
  }));
  return { ...result, frames, revision: req.revision, semantic_audio_review: false, continuous_semantic_video_review: false };
}));

ipcMain.handle('agent:reviewGraphicAlpha', (event, req = {}) => withAgentJob(event, req.requestId, async signal => {
  const output = agentExportOutputs.get(req.file);
  if (output?.kind !== 'review' || output.owner !== event.sender.id || output.requestId !== req.requestId || output.revision !== req.revision
    || output.fingerprint !== fileFingerprint(req.file)) throw Error('Motion graphic review requires an unchanged rendered section from this request.');
  const media = output.graphics.get(req.media_id);
  if (!media || media.fingerprint !== fileFingerprint(media.path)) throw Error('The exported motion graphic is unavailable or changed.');
  const result = await require('./agents/renderReview.cjs').graphicAlphaFrames(media, req, signal);
  if (media.fingerprint !== fileFingerprint(media.path)) throw Error('The motion graphic changed during review.');
  return { ok: true, ...result };
}));

// Motion graphics: a component the agent wrote, rendered in the locked-down sandbox
// (electron/graphics/) into a transparent video plus a transparent preview copy. Sample frames are
// registered like inspected frames, so the model sees what it drew.
let graphicsService;
const graphics = () => graphicsService ||= new (require('./graphics/service.cjs').GraphicsService)({
  root: path.join(process.env.FVE_SMOKE || app.getPath('userData'), 'graphics'), ffmpegPath: require('./media/ffmpeg.cjs').ffmpegPath, probe,
  renderGraphic: require('./graphics/render.cjs').renderGraphic,
});
ipcMain.handle('agent:renderGraphic', (event, req = {}) => withAgentJob(event, req.requestId, async signal => {
  let last = 0;
  const cut = req.sample_window;
  const sampleOffsets = new Map();
  let sampleTimes = req.sample_times_sec;
  if (cut && [cut.from, cut.to, cut.speed].every(Number.isFinite) && cut.from >= 0 && cut.to > cut.from && cut.speed > 0) {
    // Pick frames the editor actually displays, including when playback skips source frames.
    const fps = req.fps || 30;
    const lastFrame = Math.max(0, Math.round(req.duration_sec * fps) - 1);
    const lastTick = Math.max(0, Math.ceil((cut.to - cut.from) * fps / cut.speed - 1e-8) - 1);
    sampleTimes = [0, .2, .4, .6, .8, 1].map(fraction => {
      const tick = Math.round(lastTick * fraction);
      const frame = Math.min(lastFrame, Math.floor(cut.from * fps + tick * cut.speed + 1e-8));
      const time = Math.round(frame / fps * 1000) / 1000;
      if (!sampleOffsets.has(time)) sampleOffsets.set(time, tick / fps);
      return frame / fps;
    });
  }
  const result = await graphics().render(req, { signal, sampleTimes, samples: req.renderer !== 'three' || req.samples !== false, onProgress: (done, total) => {
    const now = Date.now(); if ((now - last < 150 && done < total) || event.sender.isDestroyed()) return; last = now;
    event.sender.send('agent:graphicProgress', { requestId: req.requestId, done, total });
  } });
  const start = Number.isFinite(req.start_sec) ? req.start_sec : 0;
  const frames = result.samples.map(sample => {
    const time = start + (sampleOffsets.get(sample.time_sec) ?? sample.time_sec);
    return agentFrames.addRendered(event.sender.id, sample.bytes, { revision: req.revision, time_sec: time, render_time_sec: sample.time_sec, width: sample.width, height: sample.height,
      label: `Graphic frame at ${sample.time_sec}s of the graphic (timeline ${Math.round(time * 1000) / 1000}s), drawn over neutral grey: grey is transparent.` });
  });
  const { samples, media, ...rest } = result;
  return { ok: true, ...rest, media: { ...media, path: result.file }, frames };
}));

ipcMain.handle('agent:preview3dGraphic', (event, req = {}) => withAgentJob(event, req.requestId, async signal => {
  const { validate } = require('./graphics/service.cjs');
  const project = req.project;
  const job = validate(await graphics().prepare({ ...req, renderer: 'three', width: project?.width, height: project?.height,
    fps: project?.fps }, { signal }));
  const samples = await require('./graphics/reviewScene3d.cjs').reviewScene3d({ job, request: req, project,
    root: mediaCacheDir(), capture: (plan, abort) => timelineCapture.capture(plan, abort), signal });
  const frames = samples.map(({ bytes, time, at, width, height }) => agentFrames.addRendered(event.sender.id, bytes, {
    revision: req.revision, render_time_sec: time, time_sec: at, width, height,
    label: `3D draft composed over the timeline at ${at.toFixed(3)}s (3D source time ${time.toFixed(3)}s).`,
  }));
  return { ok: true, frames, draft_key: graphics().key(job), framing_warnings: samples.flatMap(({ warnings, time }) =>
    warnings.map(warning => ({ time_sec: Math.round(time * 1000) / 1000, ...warning }))) };
}));

ipcMain.handle('graphics:renderStill', (event, req = {}) => withAgentJob(event, req.agent ? req.requestId : undefined, async signal => {
  const { validate } = require('./graphics/service.cjs');
  const { randomUUID } = require('node:crypto');
  const job = validate(await graphics().prepare(req, { signal }));
  if (!Number.isFinite(req.at) || req.at < 0) throw Error('Choose a source time for the graphic still.');
  // Match FFmpeg's input seek: use the first frame at or after the requested time.
  const frame = Math.min(job.frames - 1, Math.max(0, Math.ceil(Math.round(req.at * 1e6) * job.fps / 1e6 - 0.00005)));
  const key = graphics().key(job);
  const file = path.join(mediaCacheDir(), `graphic-still-${key}-${frame}.png`);
  if (!fs.existsSync(file)) {
    const bytes = await require('./graphics/render.cjs').renderGraphicStill(job, frame, signal);
    const temporary = `${file}.${process.pid}-${randomUUID().replaceAll('-', '')}.part.png`;
    try {
      await fs.promises.writeFile(temporary, bytes);
      checkAbort(signal);
      if (!fs.existsSync(file)) fs.renameSync(temporary, file);
    } finally {
      await fs.promises.rm(temporary, { force: true });
    }
  }
  return { ok: true, file, key };
}));

// The editor re-rendering a graphic (inspector fields, a new canvas size, missing cached files): the
// same sandbox and cache, no sample frames. One render per window at a time; a newer one replaces it.
const graphicJobs = new Map();
ipcMain.handle('graphics:pickModel', async (event) => {
  if (event.sender !== win?.webContents) throw Error('Choose a 3D model inside the editor.');
  const result = await dialog.showOpenDialog(win, {
    title: 'Choose a 3D model', properties: ['openFile'], filters: [{ name: 'glTF binary', extensions: ['glb'] }],
  });
  if (result.canceled || !result.filePaths.length) return null;
  const file = result.filePaths[0];
  try {
    const { size, animations } = await require('./graphics/scene3d.cjs').inspectModel(file);
    return { id: require('node:crypto').randomUUID(), type: 'model', path: file, name: path.basename(file), size, animations };
  } catch (error) { return { error: error.message }; }
});
ipcMain.handle('graphics:inspectModel', async (event, req = {}) => {
  if (event.sender !== win?.webContents) return { error: 'Model inspection is only available in the editor.' };
  try {
    const { animations, bytes } = await require('./graphics/scene3d.cjs').inspectModel(req.path);
    if (!req.preview) return { ok: true, animations };
    const job = require('./graphics/service.cjs').validate({ renderer: 'three', width: 420, height: 320, fps: 24, duration_sec: 1,
      models: [{ id: 'asset', bytes }], inputs: { scene: {
        camera: { position: [3.15, 2.05, 4.25], target: [0, 0, 0], fov: 33 },
        light: { environment: 'studio' },
        objects: [{ id: 'asset', shape: 'model', model_id: 'asset', rotation: req.rotation, size: [2.1, 2.1, 2.1], animation: { clip: null } }],
      } } });
    const png = await require('./graphics/render.cjs').renderGraphicStill(job, 0);
    return { ok: true, animations, image: `data:image/png;base64,${png.toString('base64')}` };
  } catch (error) { return { error: error.message }; }
});
ipcMain.handle('graphics:cancelRender', (event, requestId) => {
  graphicJobs.get(`${event.sender.id}:${String(requestId).slice(0, 80)}`)?.abort();
});
const liveGraphics = new Map();
const closeLiveGraphic = live => {
  live?.controller.abort();
  live?.renderer?.close();
};
ipcMain.handle('graphics:liveOpen', async (event, req = {}) => {
  const owner = String(req.owner || '').slice(0, 120), id = event.sender.id, key = `${id}:${owner}`;
  if (!owner) return { error: 'Missing live graphic owner.' };
  closeLiveGraphic(liveGraphics.get(key));
  const live = { owner, controller: new AbortController() };
  liveGraphics.set(key, live);
  if (!event.sender.__liveGraphicCleanup) {
    event.sender.__liveGraphicCleanup = true;
    event.sender.once('destroyed', () => {
      for (const [key, live] of liveGraphics) if (key.startsWith(`${id}:`)) { closeLiveGraphic(live); liveGraphics.delete(key); }
    });
  }
  try {
    const { signal } = live.controller;
    const job = require('./graphics/service.cjs').validate(await graphics().prepare(req, { signal }));
    signal.throwIfAborted();
    live.renderer = require('./graphics/render.cjs').createRecoverableGraphic(job);
    return { ok: true };
  } catch (error) {
    if (liveGraphics.get(key) === live) liveGraphics.delete(key);
    return { error: error.message };
  }
});
ipcMain.handle('graphics:liveDraw', async (event, req = {}) => {
  const live = liveGraphics.get(`${event.sender.id}:${String(req.owner || '').slice(0, 120)}`);
  if (!live?.renderer || req.owner !== live.owner) return { error: 'Live graphic preview closed.' };
  if (!Number.isInteger(req.frame) || !Number.isInteger(req.frames) || req.frames < 1 || req.frames > 3600 || req.frame < 0 || req.frame >= req.frames
    || !req.inputs || typeof req.inputs !== 'object' || Array.isArray(req.inputs) || JSON.stringify(req.inputs).length > 2 * 1024 * 1024) return { error: 'Invalid live graphic frame.' };
  try { return { ok: true, ...await live.renderer.frame({ frame: req.frame, frames: req.frames, inputs: req.inputs, side: Math.min(960, Math.max(160, Number(req.side) || 960)) }) }; }
  catch (error) { return { error: error.message }; }
});
ipcMain.handle('graphics:liveClose', (event, owner) => {
  const key = `${event.sender.id}:${String(owner || '').slice(0, 120)}`, live = liveGraphics.get(key);
  if (live?.owner === owner) { closeLiveGraphic(live); liveGraphics.delete(key); }
});
ipcMain.handle('graphics:render', async (event, req = {}) => {
  // One render per window and purpose (the inspector, each automatic re-render): a newer one replaces it.
  const jobKey = `${event.sender.id}:${String(req.requestId || 'editor').slice(0, 80)}`;
  graphicJobs.get(jobKey)?.abort();
  const controller = new AbortController(); graphicJobs.set(jobKey, controller);
  let last = 0;
  try {
    const { samples, media, ...rest } = await graphics().render(req, { signal: controller.signal, samples: false, onProgress: (done, total) => {
      const now = Date.now(); if ((now - last < 150 && done < total) || event.sender.isDestroyed()) return; last = now;
      event.sender.send('agent:graphicProgress', { requestId: req.requestId || 'editor', done, total });
    } });
    return { ok: true, ...rest, media: { ...media, path: rest.file } };
  } catch (error) { return { ok: false, error: controller.signal.aborted ? 'Graphic render replaced or stopped.' : error.message, ...(controller.signal.aborted ? { canceled: true } : {}) }; }
  finally { if (graphicJobs.get(jobKey) === controller) graphicJobs.delete(jobKey); }
});
// Editor and export consumers in each window own separate sets of cache keys.
const graphicsOwners = new Set();
ipcMain.handle('graphics:inUse', (event, keys = [], scope) => {
  const owner = event.sender.id;
  graphics().setInUse(scope === 'export' ? `${owner}:export` : owner, (Array.isArray(keys) ? keys : []).filter(k => typeof k === 'string' && /^[a-f0-9]{8,64}$/.test(k)));
  if (!graphicsOwners.has(owner)) {
    graphicsOwners.add(owner);
    event.sender.once('destroyed', () => {
      graphicsOwners.delete(owner);
      graphics().setInUse(owner, []);
      graphics().setInUse(`${owner}:export`, []);
    });
  }
  return true;
});
ipcMain.handle('graphics:usage', () => graphics().usage());
ipcMain.handle('graphics:clear', () => graphics().clear());
// Which graphics lost their cached files (moved user data, cleaned disk): the editor draws them again.
// A template keeps its own lossless render outside the graphics cache.
ipcMain.handle('graphics:missing', (_event, items = []) => {
  const root = path.resolve(path.join(process.env.FVE_SMOKE || app.getPath('userData'), 'graphics')) + path.sep;
  const inside = file => typeof file === 'string' && path.resolve(file).startsWith(root);
  const templates = templateDir();
  return (Array.isArray(items) ? items : []).filter(item => {
    if (!item) return false;
    if (projectTemplates.isManagedAsset(templates, item.path)) return !fs.existsSync(item.path);
    if (item.portable && typeof item.path === 'string' && typeof item.preview === 'string' &&
      path.isAbsolute(item.path) && path.basename(path.dirname(item.path)) === 'media' && path.dirname(item.preview) === path.dirname(item.path)) {
      return !fs.existsSync(item.path) || !fs.existsSync(item.preview);
    }
    return [item.path, item.preview].some(file => !inside(file) || !fs.existsSync(file));
  }).map(item => item.id);
});

ipcMain.handle('captions:status', () => whisper.status(whisperDir()));
let transcriptService;
const getTranscriptService = () => transcriptService ||= require("./audio/audioAnalysis.cjs").createTranscriptService({
  cacheDir: path.join(process.env.FVE_SMOKE || app.getPath('userData'), 'transcript-cache'), whisperDir: whisperDir(),
  whisper, cloud: cloudCaptions, fetchImpl: net.fetch, getKey: service => settings.getServiceKey(service),
});
const sourceDiscovery = require('./agents/sourceDiscovery.cjs').registerSourceDiscovery({
  ipcMain, root: path.join(process.env.FVE_SMOKE || app.getPath('userData'), 'source-index'), withAgentJob, agentFrames,
  transcribe: async (media, start, end, language, signal) => {
    // A chunk is a standalone analysis timeline: returned times start at zero.
    const project = { width: media.width, height: media.height, fps: 24, media: [media],
      videoClips: [{ id: 'source-chunk', mediaId: media.id, in: start, out: end, speed: 1, volume: 1 }],
      overlayClips: [], audioClips: [], textClips: [], effectClips: [] };
    try {
      const result = await getTranscriptService().run(project, { engine: 'local', language, source: 'video', maxLen: 0 }, { signal });
      return result.segments;
    } catch (error) {
      // A speech-free passage is normal in movies/gameplay. Engine failures and
      // cancellations remain failures; only the recognizer's empty result is valid.
      if (/^No speech was detected in the selected audible source\./.test(error.message)) return [];
      throw error;
    }
  },
});
function runCaptionAnalysis(event, project, opts) {
  return withAgentJob(event, opts.requestId, signal => getTranscriptService().run(project, opts, { signal,
    onProgress: (stage, progress) => { if (!event.sender.isDestroyed()) event.sender.send('captions:progress', { stage, progress }); },
  }));
}
// Both UI captions and agent speech reads reuse source-fingerprinted transcripts.
ipcMain.handle('captions:run', (event, project, opts = {}) => runCaptionAnalysis(event, project, { ...opts, engine: 'local' }));

ipcMain.handle('shell:show', (_e, file) => shell.showItemInFolder(file));
ipcMain.handle('shell:open', (_e, file) => shell.openPath(file));

// Cloud results retain the same measured-word shape as local transcripts.
ipcMain.handle('captions:runCloud', (event, project, opts = {}) => runCaptionAnalysis(event, project, { ...opts, engine: 'cloud' }));

// Test a cloud caption key: the typed key when given, otherwise the saved one.
ipcMain.handle('captions:testCloud', async (_e, provider, keyOverride) => {
  try {
    const meta = cloudCaptions.PROVIDERS[provider];
    if (!meta) return { error: i18n.t('main.unknown_caption_provider', { provider }) };
    const key = String(keyOverride || '').trim() || settings.getServiceKey(meta.service);
    if (!key) return { error: i18n.t('main.no_key_to_test', { name: meta.name }) };
    await cloudCaptions.testConnection({ provider, key, fetchImpl: net.fetch });
    return { ok: true };
  } catch (e) {
    return { error: e.message };
  }
});

// Native menus. macOS gets a standard menu bar (app, File, Edit, View, Window) whose
// editor commands go to the renderer; Windows and Linux use ClipCraft's own top bar,
// so the default developer menu (Reload, DevTools) is removed.
function sendCommand(command) { if (win && !win.isDestroyed()) win.webContents.send('app:command', command); }
// Electron labels its menu roles in English only; the behaviour stays the role's, the text is ours.
const MENU_ROLES = { undo: 'undo', redo: 'redo', cut: 'cut', copy: 'copy', paste: 'paste', selectAll: 'select_all', services: 'services', hide: 'hide_app', hideOthers: 'hide_others',
  unhide: 'show_all', quit: 'quit_app', close: 'close_window', togglefullscreen: 'toggle_full_screen', minimize: 'minimize', zoom: 'zoom', front: 'bring_all_to_front' };
const menuRole = (role) => ({ role, label: i18n.t(`main.menu_${MENU_ROLES[role]}`, { app: app.name }) });
function installMenu() {
  if (process.platform !== 'darwin') { Menu.setApplicationMenu(null); return; }
  const dev = !!editorDevURL, { t } = i18n;
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: app.name, submenu: [
      { label: t('main.menu_about'), click: () => sendCommand('about') },
      { type: 'separator' },
      { label: t('main.menu_settings'), accelerator: 'Command+,', click: () => sendCommand('settings') },
      { type: 'separator' }, menuRole('services'), { type: 'separator' },
      menuRole('hide'), menuRole('hideOthers'), menuRole('unhide'), { type: 'separator' }, menuRole('quit'),
    ] },
    { label: t('main.menu_file'), submenu: [
      { label: t('main.menu_home'), click: () => sendCommand('home') },
      { label: t('main.menu_open_project'), click: () => sendCommand('open') },
      { type: 'separator' },
      // Shown without registering: the editor's own (remappable) shortcuts handle these keys.
      { label: t('main.menu_save'), accelerator: 'Command+S', registerAccelerator: false, click: () => sendCommand('save') },
      { label: t('main.menu_save_as'), accelerator: 'Command+Alt+S', registerAccelerator: false, click: () => sendCommand('saveAs') },
      { type: 'separator' },
      { label: t('main.menu_import_media'), click: () => sendCommand('import') },
      { label: t('main.menu_export'), click: () => sendCommand('export') },
      { type: 'separator' }, menuRole('close'),
    ] },
    { label: t('main.menu_edit'), submenu: [
      menuRole('undo'), menuRole('redo'), { type: 'separator' },
      menuRole('cut'), menuRole('copy'), menuRole('paste'), menuRole('selectAll'),
    ] },
    { label: t('main.menu_view'), submenu: [
      menuRole('togglefullscreen'),
      ...(dev ? [{ type: 'separator' }, { role: 'reload' }, { role: 'toggleDevTools' }] : []),
    ] },
    { role: 'windowMenu', label: t('main.menu_window'), submenu: [menuRole('minimize'), menuRole('zoom'), { type: 'separator' }, menuRole('front')] },
  ]));
}
// Native message boxes replace the page's alert/confirm. UI tests stub the page
// functions, so in test runs the renderer falls back to them.
ipcMain.on('dialog:messageSync', (event, req = {}) => {
  if (process.env.FVE_SMOKE || !win || win.isDestroyed()) { event.returnValue = { unavailable: true }; return; }
  const text = String(req.message || '').slice(0, 4000), [first, ...rest] = text.split('\n');
  const confirm = req.kind === 'confirm';
  const choice = dialog.showMessageBoxSync(win, { type: confirm ? 'question' : 'warning', message: first, detail: rest.join('\n').trim() || undefined,
    buttons: confirm ? [String(req.confirmLabel || i18n.t('main.ok')).slice(0, 40), i18n.t('app.cancel')] : [i18n.t('main.ok')], defaultId: 0, cancelId: confirm ? 1 : 0, noLink: true });
  event.returnValue = { confirmed: confirm ? choice === 0 : true };
});

app.whenReady().then(() => {
  // The development Electron bundle keeps its own Dock icon unless set explicitly.
  if (process.platform === 'darwin' && !app.isPackaged && !process.env.FVE_SMOKE) {
    app.dock.setIcon(path.join(__dirname, '..', 'assets', 'icon.png'));
  }
  i18n.setLanguage(settings.getLanguagePreference(), app.getLocale());
  installMenu();
  createWindow();
  externalAgents.start().then((r) => { if (!r.ok) logCrash('external agents', { message: r.error }); });
  // Find the graphics card's video encoder now (a short test encode), so the first export does not wait for it.
  setTimeout(() => { const ff = require("./media/ffmpeg.cjs"); ff.warmEncoders().then(() => ff.pickEncoder()); }, 4000);
  // macOS may prompt for Keychain access. Leave it until a feature needs its saved key.
  if (process.platform !== 'darwin') settings.warmKeys();
  // Screen recording (Media > Record screen).
  require("./recording/screenrec.cjs").install({ app, getWin: () => win, ffmpegPath: require("./media/ffmpeg.cjs").ffmpegPath, probe, queueVisuals });
});
app.on('window-all-closed', () => app.quit());
