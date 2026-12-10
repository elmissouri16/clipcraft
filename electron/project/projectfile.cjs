const fs = require('fs');
const path = require('path');
const { audioStreamStamp, derivedCurrent } = require('../media/quality.cjs');
const { readPngOrientation } = require('../media/pngOrientation.cjs');
const { visitProjectAssets } = require('../../shared/clipMediaReferences.mjs');

// Generated files (thumbnails, waveform, preview proxy) recorded in a saved project may be gone (cache cleaned,
// another PC): drop them so they are made again, instead of the player showing black without sound.
const GENERATED = { thumb: ['thumb', 'thumbCount', 'thumbInterval', 'thumbW', 'thumbH'], wave: ['wave'], proxy: ['proxy'] };
const FILE_CLIP_LISTS = ['videoClips', 'overlayClips', 'audioClips'];

const isBundleAsset = file => /^media\/(?!\.{1,2}$)[^/\\:\0]+$/.test(file);
function mapBundleAssets(project, projectFile, resolve) {
  if (project.portableMedia !== true || !projectFile) return false;
  const dir = path.dirname(projectFile);
  let changed = false;
  visitProjectAssets(project, (owner, key) => {
    const file = owner[key];
    const relative = resolve ? file : path.relative(dir, file).split(path.sep).join('/');
    if (!isBundleAsset(relative) || (resolve ? path.isAbsolute(file) : !path.isAbsolute(file))) return;
    owner[key] = resolve ? path.resolve(dir, relative) : relative;
    changed = true;
  });
  return changed;
}

function relativizeBundleAssets(projectJson, projectFile) {
  if (!projectJson.includes('"portableMedia"')) return projectJson;
  const project = JSON.parse(projectJson);
  if (!mapBundleAssets(project, projectFile, false)) return projectJson;
  const indent = /^\{\r?\n([ \t]+)"/.exec(projectJson)?.[1];
  return JSON.stringify(project, null, indent);
}
// cacheDir: where generated files live now; a file moved there (older versions used another folder) is found again.
// A generated file made from an earlier version of the source (replaced at the same path) counts as gone:
// its name no longer matches the source's key (electron/media/quality.cjs derivedCurrent).
function checkGenerated(projectJson, cacheDir) {
  try {
    const p = JSON.parse(projectJson);
    let changed = false;
    p.media = (p.media || []).map((m) => {
      const out = { ...m };
      const usable = (file) => fs.existsSync(file) && derivedCurrent(m, file);
      // A copy that is gone (Clear proxies, a cleaned cache) is dropped like a stale one, so it is made
      // again instead of the player playing a file that does not exist; one moved to cacheDir is kept.
      const found = (file) => {
        if (usable(file)) return file;
        const moved = cacheDir && path.join(cacheDir, path.basename(file));
        return moved && usable(moved) ? moved : null;
      };
      for (const field of ['poster', 'lightProxy', 'imageThumb']) {
        if (typeof out[field] !== 'string') continue;
        const file = found(out[field]);
        if (file === out[field]) continue;
        if (file) out[field] = file; else delete out[field];
        changed = true;
      }
      if (out.proxies && typeof out.proxies === 'object') {
        const entries = Object.entries(out.proxies).map(([level, f]) => [level, typeof f === 'string' ? found(f) : f]);
        if (entries.some(([level, f]) => f !== out.proxies[level])) {
          out.proxies = Object.fromEntries(entries.filter(([, f]) => f !== null));
          changed = true;
        }
      }
      for (const [key, fields] of Object.entries(GENERATED)) {
        if (!out[key] || usable(out[key])) continue;
        const moved = cacheDir && path.join(cacheDir, path.basename(out[key]));
        if (moved && usable(moved)) {
          out[key] = moved;
          changed = true;
        } else {
          fields.forEach((f) => delete out[f]);
          if (key === 'proxy') out.optimizing = true;
          changed = true;
        }
      }
      // A source file that is not there (and was not found next to the project) is offline, not "optimizing":
      // no copy can be made of it until the user locates it.
      if (typeof out.path === 'string' && out.path && !fs.existsSync(out.path)) {
        if (!out.missing || out.optimizing) changed = true;
        out.missing = true;
        delete out.optimizing;
      } else if (out.missing) {
        delete out.missing;
        changed = true;
      }
      return out;
    });
    // A Voice Enhancer render that is gone (project opened on another computer, cache cleared): the export would
    // fall back to the original sound while the player played the missing file as silence. The clip is set back
    // to its original sound and flagged, so the Enhance voice section says so and offers to render it again.
    for (const key of FILE_CLIP_LISTS) {
      if (!Array.isArray(p[key])) continue;
      for (const clip of p[key]) {
        for (const owner of [clip, clip?.reversed?.original]) {
          const e = owner?.enhance;
          if (typeof e?.path !== 'string' || fs.existsSync(e.path)) continue;
          const moved = cacheDir && path.join(cacheDir, path.basename(e.path));
          if (moved && fs.existsSync(moved)) owner.enhance = { ...e, path: moved };
          else {
            const { path: _gone, ...rest } = e;
            owner.enhance = { ...rest, on: false, missing: true };
          }
          changed = true;
        }
      }
    }
    return changed ? JSON.stringify(p) : projectJson;
  } catch {
    return projectJson;
  }
}

// Media whose file is no longer where the project recorded it (the project folder copied to another computer,
// a drive with another letter, a Windows project opened here). The recorded path's trailing components are
// tried under the project file's own folder (both separators understood): clip.mp4, Footage/clip.mp4, ...
// A file is adopted only when exactly one candidate exists and, when the project recorded a size, it matches.
const isFile = (file) => { try { return fs.statSync(file).isFile(); } catch { return false; } };
const pathParts = (file) => String(file || '').split(/[\\/]+/).filter((s) => s && s !== '.' && s !== '..' && !/^[A-Za-z]:$/.test(s));
function movedCandidates(recorded, projectDir) {
  const parts = pathParts(recorded), out = [];
  for (let k = 1; k <= Math.min(parts.length, 8); k++) {
    const file = path.join(projectDir, ...parts.slice(-k));
    if (isFile(file) && !out.includes(file)) out.push(file);
  }
  return out;
}
function findMovedMedia(m, projectDir) {
  if (!m || typeof m.path !== 'string' || !m.path || !projectDir) return null;
  const found = movedCandidates(m.path, projectDir);
  if (found.length !== 1) return null;
  if (Number.isFinite(m.size) && m.size > 0) { try { if (fs.statSync(found[0]).size !== m.size) return null; } catch { return null; } }
  return found[0];
}
function relocateMedia(projectJson, projectFile) {
  try {
    const p = JSON.parse(projectJson);
    if (!projectFile || !Array.isArray(p.media)) return projectJson;
    const dir = path.dirname(projectFile);
    let changed = false;
    p.media = p.media.map((m) => {
      if (!m || typeof m.path !== 'string' || !m.path || (p.portableMedia === true && isBundleAsset(m.path)) || fs.existsSync(m.path)) return m;
      const file = findMovedMedia(m, dir);
      if (!file) return m;
      changed = true;
      return { ...m, path: file };
    });
    return mapBundleAssets(p, projectFile, true) || changed ? JSON.stringify(p) : projectJson;
  } catch {
    return projectJson;
  }
}
function relocateMediaProject(project, projectFile) {
  const text = JSON.stringify(project), moved = relocateMedia(text, projectFile);
  return moved === text ? project : JSON.parse(moved);
}
// Locate: the user pointed the offline item at `oldFile` to `newFile`; another offline item that sat under the
// same old folder is looked for at the same relative path under the new folder. Returns that path or null.
function relocatedPath(oldFile, newFile, otherFile) {
  if (![oldFile, newFile, otherFile].every(file => typeof file === 'string' && file)) return null;
  const windows = /^(?:[A-Za-z]:|[\\/]{2})/.test(oldFile) || oldFile.includes('\\');
  const source = windows ? path.win32 : path.posix;
  const folder = source.dirname(oldFile);
  if (!source.isAbsolute(folder) || !source.isAbsolute(otherFile)) return null;
  const relative = source.relative(folder, otherFile);
  if (!relative || source.isAbsolute(relative) || relative.split(source.sep)[0] === '..') return null;
  return path.join(path.dirname(newFile), ...relative.split(source.sep));
}

// The same check for a project already parsed (an autosave slot): the project itself when nothing changed.
function checkGeneratedProject(project, cacheDir) {
  const text = JSON.stringify(project), checked = checkGenerated(text, cacheDir);
  return checked === text ? project : JSON.parse(checked);
}

// Repair the in-memory media records returned by a file or autosave slot. Both can
// predate channel counts, orientation, display aspect and animated picture cycle metadata. Offline items keep
// their saved dimensions and can be checked again when their file becomes available.
async function refreshMediaSizes(project, probe) {
  let changed = false;
  for (const [index, media] of (Array.isArray(project?.media) ? project.media : []).entries()) {
    const legacyApng = media?.type === 'video' && /\.apng$/i.test(media.path) && (media.vcodec === 'apng' || media.container === 'apng');
    const video = media?.type === 'video' && !legacyApng;
    const image = media?.type === 'image' || legacyApng;
    const png = image && /\.a?png$/i.test(media.path) && (!media.vcodec || ['png','apng'].includes(media.vcodec));
    const animated = image && (media.vcodec === 'apng' || media.container === 'apng' || /\.gif$/i.test(media.path));
    // Earlier imports stored orientation 1 for PNGs. Read just the chunk headers
    // on first open instead of decoding every old project's photos again.
    if (png && !media.pngExifChecked && media.orientation !== undefined) {
      try {
        const orientation = await readPngOrientation(media.path);
        if (orientation !== null) {
          if ((media.orientation >= 5) !== (orientation >= 5)) [media.width, media.height] = [media.height, media.width];
          if (orientation !== 1 || orientation !== media.orientation) delete media.imageThumb;
          Object.assign(media, { orientation, pngExifChecked: true });
          changed = true;
        }
      } catch { /* An offline photo can be checked when it becomes available. */ }
    }
    const missingAlpha = ['vp8', 'vp9'].includes(media?.vcodec) && media.hasAlpha === undefined;
    const staleWebp = image && media.orientation > 1 && (media.vcodec === 'webp' || !media.vcodec && /\.webp$/i.test(media.path));
    const staleGeometry = legacyApng || video && (media.rotation === undefined || media.hdr === undefined || media.sampleAspectRatio === undefined || missingAlpha)
      || image && (media.orientation === undefined || staleWebp || png && !media.vcodec || animated && (media.animationFrames === undefined || media.animationDuration === undefined));
    const missingChannels = (video || media?.type === 'audio') && media.channels == null;
    const soundSource = (video || media?.type === 'audio') && media.path;
    const stat = soundSource ? await fs.promises.stat(media.path).catch(() => null) : null;
    const staleProgram = stat && (media.audioStream == null || video && media.videoStream == null || media.audioStreamStamp !== audioStreamStamp(stat));
    if ((!staleGeometry && !missingChannels && !staleProgram) || !fs.existsSync(media.path)) continue;
    try {
      const info = await probe(media.path, { includeVideoLength: media.videoDuration !== undefined || media.videoFrameCount !== undefined });
      const changedProgram = staleProgram && ((media.audioStream || 0) !== (info.audioStream || 0)
        || video && (media.videoStream || 0) !== (info.videoStream || 0));
      if (missingChannels || staleProgram) media.channels = info.channels;
      if (staleProgram) {
        media.audioStream = info.audioStream ?? 0;
        media.audioStreamStamp = info.audioStreamStamp || audioStreamStamp(stat);
        if (info.hasAudio !== undefined) media.hasAudio = info.hasAudio;
        if (info.acodec !== undefined) media.acodec = info.acodec;
      }
      if (staleProgram && video) {
        media.videoStream = info.videoStream ?? 0;
        for (const key of ['vcodec', 'pixFmt', 'profile', 'fps', 'colorSpace', 'videoDuration', 'videoFrameCount']) {
          if (info[key] !== undefined) media[key] = info[key];
        }
        if (info.hasAlpha === undefined && !['vp8', 'vp9'].includes(info.vcodec)) delete media.hasAlpha;
      }
      if (staleGeometry || staleProgram && video) {
        Object.assign(media, { width: info.width, height: info.height, rotation: info.rotation, hdr: info.hdr });
        if (video) media.sampleAspectRatio = info.sampleAspectRatio ?? 1;
        if (info.hasAlpha !== undefined) media.hasAlpha = info.hasAlpha;
        if (legacyApng && info.type === 'image') Object.assign(media, { type: info.type, duration: info.duration });
        if (image) media.orientation = info.orientation ?? 1;
        if (png && info.pngExifChecked) media.pngExifChecked = true;
        if (png && info.vcodec) Object.assign(media, { vcodec: info.vcodec, container: info.container });
        if (info.animationFrames !== undefined) Object.assign(media, { animationFrames: info.animationFrames, animationDuration: info.animationDuration });
      }
      // Old generated proxies and waveforms may have captured track zero on their first import.
      if (changedProgram) project.media[index] = checkGeneratedProject({ media: [media] }).media[0];
      changed = true;
    } catch { /* Unreadable media retains the geometry in the document. */ }
  }
  return changed;
}

async function refreshSizes(projectJson, probe) {
  try {
    const project = JSON.parse(projectJson);
    return await refreshMediaSizes(project, probe) ? JSON.stringify(project) : projectJson;
  } catch {
    return projectJson;
  }
}

// A ClipCraft project file, not merely JSON: an object with the media and main-track lists every
// saved project carries. Only such a file may become an auto save target (another JSON file opened
// by mistake, or by an outside agent, would be rewritten as a project).
function isProjectDocument(projectJson) {
  let p;
  try { p = JSON.parse(projectJson); } catch { return false; }
  return !!p && typeof p === 'object' && !Array.isArray(p) && Array.isArray(p.media) && Array.isArray(p.videoClips);
}

module.exports = { checkGenerated, checkGeneratedProject, refreshMediaSizes, refreshSizes, isProjectDocument, relocateMedia, relocateMediaProject, findMovedMedia, relocatedPath, visitProjectAssets, relativizeBundleAssets };
