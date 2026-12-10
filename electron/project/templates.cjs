const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { nativeImage } = require('electron');
const { randomUUID } = require('node:crypto');
const { graphicPhotoInputs, graphicRecipe, photoInputKey, frozenGraphicRecipe } = require('../../shared/graphicPhotoInputs.mjs');
const { clipMediaSourceMap } = require('../../shared/clipMediaReferences.mjs');
const { isProjectDocument, refreshMediaSizes } = require('./projectfile.cjs');
const { t } = require('../system/i18n.cjs');

const ID = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const MANIFEST = 'template.json';
const DERIVED_MEDIA = [
  'thumb', 'thumbCount', 'thumbInterval', 'thumbW', 'thumbH', 'imageThumb', 'poster',
  'wave', 'proxy', 'lightProxy', 'proxies', 'proxyFailed', 'optimizing', 'missing',
];

const pictureAndSoundClips = project => [...project.videoClips, ...(project.overlayClips || []), ...(project.audioClips || [])];
const unavailable = name => Error(t('templates.media_unavailable', { name }));

function extraMediaReferences(project) {
  const references = [];
  for (const clip of pictureAndSoundClips(project)) {
    for (const item of [clip.enhance, clip.reversed?.original?.enhance]) if (item?.path) references.push({
      item,
      restoredOnReverse: item === clip.reversed?.original?.enhance,
      fallback: () => {
        delete item.path;
        item.on = false;
        item.missing = true;
      },
    });
    const lut = clip.grade?.lut?.ref;
    if (lut?.path && !lut.bundled && !lut.pluginDigest) references.push({
      item: lut,
      fallback: () => {
        delete lut.path;
        clip.grade.lut.intensity = 0;
      },
    });
  }
  return references;
}

function mediaUses(project, library) {
  const uses = new Map();
  const record = (target, audio, end) => {
    if (!target?.mediaId) return;
    const refs = uses.get(target.mediaId) || [];
    refs.push({ target, audio, end });
    uses.set(target.mediaId, refs);
  };
  const audioTracks = new Set((project.customTracks || []).filter(track => track.kind === 'audio').map(track => track.id));
  const audioClips = new Set(project.audioClips || []);
  const clips = [...pictureAndSoundClips(project), ...(project.customClips || [])];
  for (const clip of clips) {
    if (clip.gap) continue;
    const audio = audioClips.has(clip) || audioTracks.has(clip.trackId);
    record(clip, audio, clip.out ?? (clip.sourceIn || 0) + (clip.duration || 0) * (clip.speed || 1));
    record(clip.reversed, audio, clip.reversed?.out);
    record(clip.stabilize, audio, clip.stabilize?.out);
  }
  // Recipes on active or restorable media can refer to pictures or models outside the timeline.
  for (const id of clipMediaSourceMap({ media: library }, clips).keys()) {
    if (!uses.has(id)) uses.set(id, [{ audio: false }]);
  }
  return uses;
}

// Only accept assets in a template's own managed media directory. Retained
// assets from removed templates remain valid for previously created projects.
function isManagedAsset(root, file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) return false;
  const parts = path.relative(root, file).split(path.sep);
  return parts.length === 3 && ID.test(parts[0]) && parts[1] === 'media' && /^source-\d+\./.test(parts[2]);
}

const fileExists = file => typeof file === 'string' && fs.stat(file).then(stat => stat.isFile(), () => false);
const graphicPreviews = new Map();

async function ensureGraphicPreview(root, item) {
  if (!item.graphic || !isManagedAsset(root, item.path)) return;
  const overrides = [item.proxy, item.proxies?.high, item.proxies?.medium, item.proxies?.low];
  let preview = null;
  for (const file of overrides) {
    if (isManagedAsset(root, file) && path.dirname(file) === path.dirname(item.path) && path.extname(file) === '.webm' && await fileExists(file)) {
      preview = file;
      break;
    }
  }
  if (!preview) {
    preview = item.path + '.preview.webm';
    if (!await fileExists(preview)) {
      let pending = graphicPreviews.get(preview);
      if (!pending) {
        const output = preview + '.' + randomUUID() + '.part.webm';
        const { encodeGraphicPreview } = require('../graphics/service.cjs');
        const { ffmpegPath } = require('../media/ffmpeg.cjs');
        pending = encodeGraphicPreview(ffmpegPath, item.path, output)
          .then(() => fs.rename(output, preview))
          .finally(async () => {
            graphicPreviews.delete(preview);
            await fs.rm(output, { force: true }).catch(() => {});
          });
        graphicPreviews.set(preview, pending);
      }
      await pending;
    }
  }
  item.proxy = preview;
  item.proxies = { high: preview, medium: preview, low: preview };
}

function placeholderWriter(assets, project) {
  const written = new Set();

  async function picture(source, id, name) {
    const width = source?.width > 0 ? source.width : project.width || 1280;
    const height = source?.height > 0 ? source.height : project.height || 720;
    const scale = Math.min(1, 640 / Math.max(width, height));
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const file = path.join(assets, `placeholder-${w}x${h}.png`);
    if (!written.has(file)) {
      // Neutral diagonal lines make the temporary picture recognizable in the player.
      const pixels = Buffer.alloc(w * h * 4);
      const pitch = Math.max(6, Math.round(Math.min(w, h) / 12));
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const line = (x + y) % pitch < 2 ? 9 : 0;
        pixels[i] = 56 + line;
        pixels[i + 1] = 48 + line;
        pixels[i + 2] = 43 + line;
        pixels[i + 3] = 255;
      }
      await fs.writeFile(file, nativeImage.createFromBitmap(pixels, { width: w, height: h }).toPNG());
      written.add(file);
    }
    return { id, name, type: 'image', path: file, width, height, duration: 0, orientation: 1, hasAudio: false, templatePlaceholder: true };
  }

  async function silence(id, name, end) {
    // A sparse mono PCM WAV provides silent samples across the original trim range.
    const rate = 8000;
    const samples = Math.min(0x7ffff000, Math.ceil(Math.max(1, end + 1) * rate));
    const bytes = samples * 2;
    const file = path.join(assets, `silence-${samples}.wav`);
    if (!written.has(file)) {
      const header = Buffer.alloc(44);
      header.write('RIFF', 0);
      header.writeUInt32LE(36 + bytes, 4);
      header.write('WAVEfmt ', 8);
      header.writeUInt32LE(16, 16);
      header.writeUInt16LE(1, 20);
      header.writeUInt16LE(1, 22);
      header.writeUInt32LE(rate, 24);
      header.writeUInt32LE(rate * 2, 28);
      header.writeUInt16LE(2, 32);
      header.writeUInt16LE(16, 34);
      header.write('data', 36);
      header.writeUInt32LE(bytes, 40);
      await fs.writeFile(file, header);
      await fs.truncate(file, 44 + bytes);
      written.add(file);
    }
    return { id, name, path: file, type: 'audio', duration: samples / rate, hasAudio: true, channels: 1, templatePlaceholder: true };
  }

  return { picture, silence };
}

// Older agent frame holds did not store their source link. Recover first-frame
// holds only when the original file identity reproduces the exact cache key.
async function frozenGraphics(project) {
  const library = Array.isArray(project?.media) ? project.media : [];
  const active = new Set(pictureAndSoundClips(project).map(clip => clip.mediaId));
  const frozen = new Map(library.filter(item => active.has(item.id) && item.origin === 'freeze' && !item.frozenGraphic)
    .map(item => [path.basename(item.path || ''), item.id]));
  if (!frozen.size) return {};
  const { agentFrameKey } = require('../agents/editorMedia.cjs');
  const recipes = {};
  for (const item of library) {
    if (!item.graphic || typeof item.path !== 'string') continue;
    const stat = await fs.stat(item.path).catch(() => null);
    if (!stat?.isFile()) continue;
    const id = frozen.get(agentFrameKey(item.path, stat, 0) + '-agent-frame.png');
    if (id) recipes[id] = frozenGraphicRecipe(item, 0);
  }
  return recipes;
}

function validate(project) {
  const { template } = project;
  if (template?.version !== 1 || typeof template.title !== 'string' ||
      !template.title.trim() || template.title.length > 120 ||
      !Array.isArray(template.fields) || !template.fields.length) throw Error(t('templates.invalid'));
  const seen = new Set();
  for (const { track, clipId, kind, label, inputPath } of template.fields) {
    const list = track === 'video' ? project.videoClips : track === 'overlay' ? project.overlayClips
      : track === 'text' ? project.textClips : null;
    const clip = list?.find(clip => clip.id === clipId);
    const key = JSON.stringify([track, clipId, inputPath]);
    const media = project.media.find(item => item.id === clip?.mediaId);
    const recipe = graphicRecipe(media);
    const validKind = kind === 'text' ? track === 'text' && !clip?.caption && !clip?.words?.length
      : track !== 'text' && (kind === 'image' && media?.type === 'image' ||
        kind === 'graphic-image' && recipe && Array.isArray(inputPath) &&
        graphicPhotoInputs(recipe).some(photo => photoInputKey(photo.inputPath) === photoInputKey(inputPath)));
    if (!clip || clip.gap || !validKind || seen.has(key) ||
        typeof label !== 'string' || !label.trim() || label.length > 120) throw Error(t('templates.invalid'));
    seen.add(key);
  }
}

async function save(root, json, { photoPlaceholders = false } = {}) {
  if (typeof json !== 'string' || !isProjectDocument(json)) throw Error(t('templates.invalid'));
  const project = JSON.parse(json);
  validate(project);
  const id = randomUUID();
  const folder = path.join(root, id);
  const assets = path.join(folder, 'media');
  const sources = new Map();
  const sourceMedia = new Map(project.media.map(item => [item.id, item]));
  const substitutions = new Set();
  const placeholders = placeholderWriter(assets, project);

  async function copy(file) {
    if (sources.has(file)) return sources.get(file);
    if (typeof file !== 'string' || !path.isAbsolute(file)) return null;
    try {
      if (!(await fs.stat(file)).isFile()) return null;
      await fs.access(file, constants.R_OK);
    } catch (error) {
      if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) return null;
      throw error;
    }
    try {
      const extension = path.extname(file).replace(/[^.a-z0-9]/gi, '').slice(0, 12);
      const target = path.join(assets, `source-${sources.size}${extension}`);
      await fs.copyFile(file, target);
      sources.set(file, target);
      return target;
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
        // A source may disappear between stat and copy. An output error still fails the save.
        if (!(await fs.stat(file).catch(() => null))?.isFile()) return null;
      }
      throw error;
    }
  }

  try {
    await fs.mkdir(assets, { recursive: true });
    project.media = [];
    if (photoPlaceholders === true) {
      for (const field of project.template.fields) {
        if (field.kind !== 'image') continue;
        const clip = (field.track === 'video' ? project.videoClips : project.overlayClips).find(clip => clip.id === field.clipId);
        const photo = await placeholders.picture(sourceMedia.get(clip.mediaId), randomUUID(), field.label);
        clip.mediaId = photo.id;
        project.media.push(photo);
      }
    }
    const generated = new Set(project.media.map(item => item.id));
    for (const [mediaId, refs] of mediaUses(project, [...sourceMedia.values()])) {
      if (generated.has(mediaId)) continue;
      const source = sourceMedia.get(mediaId);
      const file = await copy(source?.path);
      if (file) {
        const item = { ...source, path: file };
        for (const key of DERIVED_MEDIA) delete item[key];
        if (item.graphic) {
          const preview = source.proxy || source.proxies?.high;
          if (typeof preview === 'string' && path.extname(preview).toLowerCase() === '.webm') {
            item.proxy = await copy(preview);
          }
          await ensureGraphicPreview(root, item);
        }
        project.media.push(item);
        continue;
      }
      const name = source?.name || mediaId;
      substitutions.add(name);
      const audio = refs.filter(ref => ref.audio);
      const hasPicture = audio.length < refs.length;
      if (hasPicture) project.media.push(await placeholders.picture(source, mediaId, t('templates.missing_photo', { name })));
      if (audio.length) {
        const id = hasPicture ? randomUUID() : mediaId;
        const end = audio.reduce((max, ref) => Math.max(max, ref.end || 0), 0);
        project.media.push(await placeholders.silence(id, t('templates.missing_audio', { name }), end));
        for (const ref of audio) ref.target.mediaId = id;
      }
    }
    for (const { item, fallback } of extraMediaReferences(project)) {
      const file = await copy(item.path);
      if (file) item.path = file;
      else {
        substitutions.add(path.basename(item.path));
        fallback();
      }
    }
    delete project.craftAI;
    const info = { id, title: project.template.title, ratio: project.ratio, fields: project.template.fields.length, createdAt: Date.now() };
    const target = path.join(folder, MANIFEST);
    await fs.writeFile(target + '.part', JSON.stringify({ info, project }));
    await fs.rename(target + '.part', target);
    return { ...info, substitutions: [...substitutions] };
  } catch (error) {
    await fs.rm(folder, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

async function read(root, id) {
  if (typeof id !== 'string' || !ID.test(id)) return null;
  try {
    const entry = JSON.parse(await fs.readFile(path.join(root, id, MANIFEST), 'utf8'));
    return entry.info?.id === id && entry.project?.template?.version === 1 ? entry : null;
  } catch {
    return null;
  }
}

async function open(root, id) {
  const entry = await read(root, id);
  if (!entry) return null;
  validate(entry.project);
  for (const { path: file, name } of entry.project.media) {
    if (!(await fs.stat(file).catch(() => null))?.isFile()) throw unavailable(name || path.basename(String(file || '')));
  }
  for (const { item, fallback, restoredOnReverse } of extraMediaReferences(entry.project)) {
    if (await fileExists(item.path)) continue;
    // Older templates left this optional forward-only track in the original cache.
    if (restoredOnReverse && !isManagedAsset(root, item.path)) fallback();
    else throw unavailable(path.basename(item.path));
  }
  // Older templates stored the lossless render but omitted its player copy.
  // Rebuild just the preview from that render, without running the component.
  for (const item of entry.project.media) await ensureGraphicPreview(root, item);
  await refreshMediaSizes(entry.project, require('../media/ffmpeg.cjs').probe);
  return entry.project;
}

async function list(root) {
  const ids = await fs.readdir(root).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const entries = await Promise.all(ids.map(id => read(root, id)));
  return entries.filter(Boolean).map(entry => entry.info).sort((a, b) => b.createdAt - a.createdAt);
}

async function remove(root, id) {
  if (typeof id !== 'string' || !ID.test(id)) return false;
  // Existing projects can still reference these sources, including projects saved to external files.
  await fs.rm(path.join(root, id, MANIFEST), { force: true });
  return true;
}

async function rename(root, id, title) {
  title = typeof title === 'string' ? title.trim() : '';
  if (!title || title.length > 120) return null;
  const entry = await read(root, id);
  if (!entry) return null;
  entry.info.title = title;
  entry.project.template.title = title;
  const target = path.join(root, id, MANIFEST);
  const temporary = target + '.' + randomUUID() + '.part';
  try {
    await fs.writeFile(temporary, JSON.stringify(entry));
    await fs.rename(temporary, target);
    return entry.info;
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => {});
  }
}

module.exports = { save, open, list, remove, rename, isManagedAsset, frozenGraphics };
