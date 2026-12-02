// Playback quality: which scaled copy of a video the player uses (the export always reads the
// original file). Pure module (no Electron imports) so it can be tested from plain Node and shared
// by settings.cjs, ffmpeg.cjs and main.cjs. src/state/store.js mirrors the same math for the renderer;
// tests/unit/preview/test-playback-quality.mjs asserts the two agree.
//
// Levels: 'full' plays the original chain (m.proxy || m.path). The other levels cap the LONGEST
// side of the picture; a source that already fits is never upscaled and needs no copy.
const QUALITIES = ['full', 'high', 'medium', 'low'];
const QUALITY_MAX_SIDE = { high: 1280, medium: 960, low: 640 };

const isQuality = (q) => QUALITIES.includes(q);

// Stored-setting resolution, with the legacy migration: an old boolean `proxy: true` (light
// copies on) and no quality yet means 'medium'; proxy off / nothing stored means 'full'.
function qualityFromStored(data) {
  if (data && isQuality(data.quality)) return data.quality;
  return data && data.proxy === true ? 'medium' : 'full';
}

const even = (n) => Math.max(2, Math.round(n / 2) * 2);

// The pixel size a level's copy of a width x height video gets, or null when no copy is needed
// (level 'full', unknown dimensions, or the source already fits inside the level's cap).
function qualityTargetSize(width, height, quality) {
  const max = QUALITY_MAX_SIDE[quality];
  if (!max || !width || !height) return null;
  const long = Math.max(width, height);
  if (long <= max) return null;
  const s = max / long;
  return { width: even(width * s), height: even(height * s) };
}

// ffmpeg scale expression for a level: longest side capped at the level's max, aspect kept,
// dimensions rounded to even by ffmpeg itself (-2). Only used when qualityTargetSize() says a
// copy is needed, so it never upscales in practice. fast_bilinear: these copies are preview-only
// (the export never reads them), and the faster scaler measurably shortens the background build.
function qualityScaleFilter(quality) {
  const max = QUALITY_MAX_SIDE[quality];
  return `scale=w='if(gt(iw,ih),${max},-2)':h='if(gt(iw,ih),-2,${max})':flags=fast_bilinear`;
}

// Derived preview files (the quality copies, which include the compatibility proxy, and the timeline
// visuals) are named after a key of the source's path, size and modification time, so a file
// replaced at the same path gets new ones (ffmpeg.cjs makeQualityProxy / makeVisuals use these).
// derivedCurrent: whether a saved derived path still belongs to the source as it is now. A name this
// scheme does not produce, or a source that cannot be read, is not judged here (true).
const sourceKey = (item, st, suffix) => require('crypto').createHash('sha1').update(`${item.path}|${st.size}|${st.mtimeMs}|${suffix}`).digest('hex').slice(0, 16);
const proxySuffix = (item, quality) => `q${quality}1${item.hdr ? '-sdr' : ''}`;
const VISUALS_SUFFIX = 'v3';
const MEDIA_CARD_SUFFIX = 'media-card1';
function derivedCurrent(item, file) {
  const m = /^([0-9a-f]{16})-(?:q(full|high|medium|low)\.mp4|sprite(?:-fast)?\.jpg|poster\.jpg|wave\.png|visuals\.json|(media-card\.png))$/.exec(require('path').basename(String(file || '')));
  if (!m || !item || typeof item.path !== 'string') return true;
  let st;
  try { st = require('fs').statSync(item.path); } catch { return true; }
  const suffix = m[2] ? proxySuffix(item, m[2]) : m[3] ? MEDIA_CARD_SUFFIX : VISUALS_SUFFIX;
  return m[1] === sourceKey(item, st, suffix);
}

module.exports = { QUALITIES, QUALITY_MAX_SIDE, isQuality, qualityFromStored, qualityTargetSize, qualityScaleFilter, sourceKey, proxySuffix, VISUALS_SUFFIX, MEDIA_CARD_SUFFIX, derivedCurrent };
