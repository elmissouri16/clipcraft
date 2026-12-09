const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { Worker } = require('node:worker_threads');
const { SCENE3D_STEP, normalizeScene3d, sceneModelIds } = require('../../shared/scene3d.mjs');

const MAX_MODEL = 24 * 1024 * 1024;
const MAX_MODELS = 4;
const MAX_TOTAL = 48 * 1024 * 1024;
const MAX_TEXTURE_SIDE = 4096;
const MAX_TEXTURE_PIXELS = 64 * 1024 * 1024;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function textureDimensions(bytes, mime) {
  if (mime === 'image/png') {
    if (bytes.length < 24 || bytes.readUInt32BE(0) !== 0x89504e47 ||
        bytes.readUInt32BE(4) !== 0x0d0a1a0a || bytes.toString('ascii', 12, 16) !== 'IHDR') {
      throw Error('GLB contains an invalid PNG texture.');
    }
    return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  }
  if (bytes.length >= 4 && bytes.readUInt16BE(0) === 0xffd8) {
    let at = 2;
    while (at + 3 < bytes.length && bytes[at++] === 0xff) {
      while (bytes[at] === 0xff) at++;
      const marker = bytes[at++];
      if (marker === 0xda || at + 2 > bytes.length) break;
      const length = bytes.readUInt16BE(at);
      if (length < 2 || at + length > bytes.length) break;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && length >= 8) {
        return [bytes.readUInt16BE(at + 5), bytes.readUInt16BE(at + 3)];
      }
      at += length;
    }
  }
  throw Error('GLB contains an invalid JPEG texture.');
}

function inspectTextures(recipe, bytes, chunkStart) {
  if (!recipe.images?.length) return 0;
  if (chunkStart + 8 > bytes.length || bytes.readUInt32LE(chunkStart + 4) !== 0x004e4942) throw Error('GLB texture bytes are missing.');
  const available = bytes.readUInt32LE(chunkStart), dataStart = chunkStart + 8;
  if (dataStart + available > bytes.length) throw Error('GLB texture data is incomplete.');
  let pixels = 0;
  for (const image of recipe.images) {
    const view = recipe.bufferViews[image.bufferView], offset = view.byteOffset ?? 0, length = view.byteLength;
    if (view.buffer !== 0 || !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) ||
        length <= 0 || offset + length > available) throw Error('GLB texture buffer is out of range.');
    const [width, height] = textureDimensions(bytes.subarray(dataStart + offset, dataStart + offset + length), image.mimeType);
    pixels += width * height;
    if (!width || !height || width > MAX_TEXTURE_SIDE || height > MAX_TEXTURE_SIDE || pixels > MAX_TEXTURE_PIXELS) {
      throw Error('GLB textures exceed the size budget. Use textures up to 4096 pixels per side.');
    }
  }
  return pixels;
}

function modelAnimations(recipe) {
  const clips = recipe.animations ?? [];
  if (!Array.isArray(clips) || clips.length > 128) throw Error('Use at most 128 animation clips per GLB.');
  return clips.map((clip, index) => {
    const samplers = Array.isArray(clip.samplers) ? clip.samplers : [];
    const end = samplers.map(sampler => recipe.accessors?.[sampler.input]?.max?.[0]).filter(Number.isFinite);
    return { index, name: String(clip.name || `animation_${index}`).slice(0, 120),
      ...(end.length ? { duration: Math.max(...end) } : {}) };
  });
}

async function inspectModel(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || path.extname(file).toLowerCase() !== '.glb') throw Error('Choose a local GLB 2.0 file.');
  const input = await fs.open(file, 'r');
  try {
    const stat = await input.stat();
    if (!stat.isFile() || stat.size < 20 || stat.size > MAX_MODEL) throw Error('A GLB model must be a file under 24 MB.');
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await input.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw Error('The GLB file changed while it was being read.');
      offset += bytesRead;
    }
    if (bytes.toString('ascii', 0, 4) !== 'glTF' || bytes.readUInt32LE(4) !== 2 ||
      bytes.readUInt32LE(8) !== bytes.length || bytes.toString('ascii', 16, 20) !== 'JSON') throw Error('Invalid GLB 2.0 file.');
    const jsonLength = bytes.readUInt32LE(12);
    if (jsonLength > Math.min(1024 * 1024, bytes.length - 20)) throw Error('GLB scene metadata is too large.');
    const recipe = JSON.parse(bytes.toString('utf8', 20, 20 + jsonLength));
    if (recipe.asset?.version !== '2.0' || [...(recipe.buffers || []), ...(recipe.images || [])].some(item => item.uri !== undefined)) {
      throw Error('The GLB must contain its geometry and textures. External files and URLs are unsupported.');
    }
    const compressed = ['KHR_draco_mesh_compression', 'EXT_meshopt_compression', 'KHR_meshopt_compression', 'KHR_texture_basisu'];
    if (recipe.extensionsRequired?.some(name => compressed.includes(name)) ||
        recipe.images?.some(image => !['image/png', 'image/jpeg'].includes(image.mimeType) || !recipe.bufferViews?.[image.bufferView])) {
      throw Error('Export an uncompressed GLB with embedded PNG or JPEG textures.');
    }
    if ((recipe.nodes?.length || 0) > 512 || (recipe.accessors || []).reduce((n, a) => n + a.count, 0) > 2000000) throw Error('The GLB has too much geometry for a motion graphic.');
    const texturePixels = inspectTextures(recipe, bytes, 20 + jsonLength);
    return { bytes: new Uint8Array(bytes), digest: hash(bytes), size: bytes.length,
      texturePixels, animations: modelAnimations(recipe) };
  } finally { await input.close(); }
}

async function prepareModels(scene, refs = [], signal) {
  const ids = sceneModelIds(scene);
  if (ids.length > MAX_MODELS) throw Error('Use at most four GLB models in a 3D scene.');
  let total = 0, texturePixels = 0;
  const models = [];
  for (const id of ids) {
    signal?.throwIfAborted();
    const file = refs.find(ref => ref.id === id)?.path;
    if (!file) throw Error(`Missing 3D model: ${id}. Relink it in the Graphic inspector.`);
    const model = await inspectModel(file);
    total += model.size;
    if (total > MAX_TOTAL) throw Error('Combined GLB model files exceed 48 MB.');
    texturePixels += model.texturePixels;
    if (texturePixels > MAX_TEXTURE_PIXELS * 1.5) throw Error('Combined model textures exceed the 3D scene budget.');
    models.push({ id, bytes: model.bytes, digest: model.digest });
  }
  return models;
}

const cache = new Map();
async function bakeScene(scene, duration, signal) {
  const objects = scene.objects.filter(obj => obj.body !== 'none').map(({ visible, color, roughness, metalness, model_id, animation, ...obj }) => obj);
  if (!objects.some(obj => obj.body === 'dynamic')) return null;
  const ticks = Math.ceil(duration * SCENE3D_STEP);
  const options = { objects, gravity: scene.gravity, ticks };
  const key = hash(JSON.stringify(options));
  signal?.throwIfAborted();
  if (cache.has(key)) {
    const result = cache.get(key);
    cache.delete(key); cache.set(key, result);
    return result;
  }
  const baked = await new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'scene3dPhysics.cjs'), { workerData: options });
    let finished = false;
    const abort = () => finish(signal.reason || Error('3D simulation canceled.'));
    const timer = setTimeout(() => finish(Error('3D simulation timed out. Simplify the scene.')), 15000);
    function finish(error, result) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      worker.terminate().catch(() => {});
      if (error) reject(error); else resolve(result);
    }
    worker.once('message', result => finish(result.error ? Error(result.error) : null, result));
    worker.once('error', finish);
    worker.once('exit', () => finish(Error('3D simulation stopped.')));
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
  });
  cache.set(key, baked);
  if (cache.size > 4) cache.delete(cache.keys().next().value);
  return baked;
}

module.exports = { inspectModel, prepareModels, bakeScene, normalizeScene3d };
