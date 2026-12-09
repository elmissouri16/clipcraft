const { createHash } = require('node:crypto');
const path = require('node:path');

const DOWNLOAD = 'https://dl.polyhaven.org';
const MAX_GLB = 24 * 1024 * 1024;
const MAX_GLTF = 1024 * 1024;
const USER_AGENT = 'ClipCraft-Poly-Haven/1.0';

async function readBytes(address, origin, limit, signal) {
  const url = new URL(address);
  if (url.origin !== origin || url.username || url.password) throw Error('Unexpected Poly Haven download host.');
  const timeout = AbortSignal.timeout(20000);
  const response = await fetch(url, {
    redirect: 'error',
    headers: { 'User-Agent': USER_AGENT },
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw Error(`Poly Haven request failed (HTTP ${response.status}).`);
  }
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > limit) throw Error('Poly Haven file exceeds the allowed size.');
      chunks.push(chunk);
    }
  } catch (error) {
    if (!response.body.locked) await response.body.cancel().catch(() => {});
    throw error;
  }
  return Buffer.concat(chunks, size);
}

async function downloadFile(file, limit, signal) {
  if (!file || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > limit) throw Error('Poly Haven file is missing or exceeds the model size limit.');
  const bytes = await readBytes(file.url, DOWNLOAD, file.size, signal);
  if (bytes.length !== file.size || !/^[a-f0-9]{32}$/i.test(file.md5 ?? '') ||
      createHash('md5').update(bytes).digest('hex') !== file.md5.toLowerCase()) throw Error('Poly Haven download failed its integrity check.');
  return bytes;
}

const aligned = size => Math.ceil(size / 4) * 4;

async function modelBytes(files, signal) {
  const variant = files?.gltf?.['1k']?.gltf ?? files?.gltf?.['2k']?.gltf;
  if (!variant) throw Error('Poly Haven does not provide a 1K or 2K glTF for this model.');
  const recipe = JSON.parse((await downloadFile(variant, MAX_GLTF, signal)).toString('utf8'));
  if (recipe?.asset?.version !== '2.0' || recipe.buffers?.length !== 1 || !Array.isArray(recipe.bufferViews)) {
    throw Error('This Poly Haven model needs one glTF 2.0 geometry buffer.');
  }
  const geometry = recipe.buffers[0];
  function dependency(uri) {
    if (typeof uri !== 'string' || !Object.hasOwn(variant.include ?? {}, uri)) throw Error('Poly Haven model dependency is missing from its manifest.');
    return variant.include[uri];
  }
  const original = await downloadFile(dependency(geometry.uri), MAX_GLB, signal);
  if (geometry.byteLength !== original.length) throw Error('Poly Haven geometry size does not match the glTF.');
  const chunks = [original];
  let length = original.length;
  for (const image of recipe.images ?? []) {
    const suffix = path.extname(image.uri ?? '').toLowerCase();
    const mimeType = suffix === '.png' ? 'image/png' : ['.jpg', '.jpeg'].includes(suffix) ? 'image/jpeg' : null;
    if (!mimeType || image.bufferView !== undefined) throw Error('Poly Haven models need external PNG or JPEG textures.');
    const offset = aligned(length);
    const bytes = await downloadFile(dependency(image.uri), MAX_GLB - offset, signal);
    chunks.push(Buffer.alloc(offset - length), bytes);
    image.bufferView = recipe.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length }) - 1;
    image.mimeType = mimeType;
    delete image.uri;
    length = offset + bytes.length;
  }
  recipe.buffers = [{ byteLength: length }];
  const json = Buffer.from(JSON.stringify(recipe), 'utf8');
  const jsonLength = aligned(json.length), binLength = aligned(length);
  const total = 28 + jsonLength + binLength;
  if (jsonLength > MAX_GLTF || total > MAX_GLB) throw Error('The combined Poly Haven model exceeds ClipCraft’s GLB size limit.');
  const header = Buffer.alloc(20);
  header.write('glTF', 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(total, 8);
  header.writeUInt32LE(jsonLength, 12);
  header.write('JSON', 16);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(binLength, 0);
  binHeader.write('BIN', 4);
  return Buffer.concat([header, json, Buffer.alloc(jsonLength - json.length, 0x20), binHeader, ...chunks, Buffer.alloc(binLength - length)], total);
}

module.exports = { modelBytes, readBytes };
