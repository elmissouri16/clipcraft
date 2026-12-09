const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { graphicImageRefs } = require('../../shared/graphicImageRefs.mjs');
const { graphicRecipe } = require('../../shared/graphicPhotoInputs.mjs');
const { SCENE3D_MODE, sceneModelIds } = require('../../shared/scene3d.mjs');
const { visitProjectAssets } = require('../project/projectfile.cjs');
const { bundleLicenses } = require('./bundleLicenses.cjs');

const clipLists = ['videoClips', 'overlayClips', 'audioClips', 'customClips'];
const cleanName = value => {
  const name = Array.from(String(value || '').replace(/[\x00-\x1f\\/:*?"<>|]/g, '_').trim()).slice(0, 50).join('').replace(/[. ]+$/, '');
  return !name || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name) ? 'export' : name;
};

function referencedMedia(project) {
  const media = new Map(project.media.map(item => [item.id, item]));
  const used = new Set();
  const add = id => {
    if (id == null || used.has(id)) return;
    const item = media.get(id);
    if (!item?.path) throw Error(`Missing project media: ${item?.name || id}`);
    used.add(id);
    for (const image of graphicImageRefs(project, graphicRecipe(item)?.inputs)) add(image.id);
    if (graphicRecipe(item)?.renderer === SCENE3D_MODE) for (const model of sceneModelIds(graphicRecipe(item).inputs.scene)) add(model);
  };
  for (const key of clipLists) {
    for (const clip of project[key] || []) {
      if (clip.gap) continue;
      add(clip.mediaId);
      add(clip.reversed?.mediaId);
      for (const image of graphicImageRefs(project, clip.graphicDraft?.inputs)) add(image.id);
      if (graphicRecipe(media.get(clip.mediaId))?.renderer === SCENE3D_MODE) {
        for (const model of sceneModelIds(clip.graphicDraft?.inputs?.scene)) add(model);
      }
    }
  }
  return project.media.filter(item => used.has(item.id));
}

function beginProjectBundle(parent, name, extension) {
  const base = cleanName(name);
  const dir = fs.mkdtempSync(path.join(parent, '.clipcraft-bundle-'));
  return { parent, base, dir, file: path.join(dir, `${base}.${extension}`), projectFile: path.join(dir, `${base}.clipcraft.json`), licensesFile: path.join(dir, 'LICENSES.txt'), controller: new AbortController() };
}

async function prepareProjectBundle(bundle, source, onProgress, listPacks) {
  const { signal } = bundle.controller;
  signal.throwIfAborted();
  const project = structuredClone(source);
  delete project.craftAI;
  delete project.posterImage;
  delete project.posterImageAt;
  project.id = randomUUID();
  project.portableMedia = true;
  project.media = referencedMedia(project).map(item => {
    const { thumb, thumbCount, thumbInterval, thumbW, thumbH, wave, poster, imageThumb,
      lightProxy, proxies, proxy, optimizing, proxyFailed, missing, ...media } = item;
    // Retain the graphic's alpha-capable playback copy along with its lossless render and recipe.
    return item.graphic ? { ...media, proxy, proxies } : media;
  });
  const assetDir = path.join(bundle.dir, 'media');
  await fs.promises.mkdir(assetDir);
  const references = [];
  visitProjectAssets(project, (object, key, label) => references.push({ object, key, label }));
  const media = new Set(project.media);
  const copies = new Map();
  for (const { object, key, label } of references) {
    signal.throwIfAborted();
    const file = object[key];
    try {
      const sourcePath = await fs.promises.realpath(file);
      let copy = copies.get(sourcePath);
      if (!copy) {
        const stat = await fs.promises.stat(sourcePath);
        if (!stat.isFile()) throw Error('The source is not a file.');
        const ext = path.extname(file);
        const name = `${copies.size + 1}-${cleanName(path.basename(file, ext))}${/^\.[a-z0-9]{1,12}$/i.test(ext) ? ext : ''}`;
        copy = { sourcePath, name, size: stat.size };
        copies.set(sourcePath, copy);
      }
      object[key] = `media/${copy.name}`;
      if (key === 'path' && media.has(object)) object.size = copy.size;
    } catch (error) {
      throw Error(`${label || path.basename(file)}: ${error.message}`);
    }
  }
  const total = [...copies.values()].reduce((bytes, file) => bytes + file.size, 0);
  let copied = 0, reportedAt = 0;
  for (const { sourcePath, name, size } of copies.values()) {
    signal.throwIfAborted();
    const input = fs.createReadStream(sourcePath);
    let bytes = 0;
    input.on('data', chunk => {
      bytes += chunk.length;
      const now = Date.now();
      if (total && now - reportedAt >= 200) {
        reportedAt = now;
        onProgress(Math.min(0.99, (copied + bytes) / total));
      }
    });
    await pipeline(input, fs.createWriteStream(path.join(assetDir, name), { flags: 'wx' }), { signal });
    if (bytes !== size) throw Error(`Media changed during export: ${path.basename(sourcePath)}`);
    copied += bytes;
  }
  signal.throwIfAborted();
  const licenses = await bundleLicenses(project, { directory: bundle.dir, listPacks, signal });
  await fs.promises.writeFile(bundle.licensesFile, licenses, { flag: 'wx', signal });
  await fs.promises.writeFile(bundle.projectFile, JSON.stringify(project, null, 2), { flag: 'wx', signal });
  onProgress(1);
  bundle.prepared = true;
}

function publishProjectBundle(bundle) {
  bundle.controller.signal.throwIfAborted();
  if (!bundle.prepared || !fs.statSync(bundle.file).size) throw Error('The project folder export is incomplete.');
  // Reserve a fresh name exclusively. The project file moves last, once all its assets are present.
  let folder;
  for (let n = 1; ; n++) {
    folder = path.join(bundle.parent, n === 1 ? bundle.base : `${bundle.base} (${n})`);
    try { fs.mkdirSync(folder); break; } catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const moved = [];
  try {
    for (const source of [bundle.file, path.join(bundle.dir, 'media'), bundle.licensesFile, bundle.projectFile]) {
      const target = path.join(folder, path.basename(source));
      fs.renameSync(source, target);
      moved.push(target);
    }
  } catch (error) {
    for (const file of moved) fs.rmSync(file, { recursive: true, force: true });
    fs.rmdirSync(folder);
    throw error;
  }
  return { folder, file: moved[0], media_folder: moved[1], licenses_file: moved[2], project_file: moved[3] };
}

module.exports = { beginProjectBundle, prepareProjectBundle, publishProjectBundle };
