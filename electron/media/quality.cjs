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

// FFmpeg numbers the audio tracks within each input independently of its video streams.
function audioStreamSpec(input, item) {
  const track = Number.isInteger(item?.audioStream) && item.audioStream > 0 ? item.audioStream : 0;
  return `${input}:a:${track}`;
}
// FFmpeg's v:N includes attached pictures. The probe chooses an actual video track
// and records its ordinal among all video streams so every picture decoder selects it.
const videoStreamIndex = item => Number.isInteger(item?.videoStream) && item.videoStream > 0 ? item.videoStream : 0;
function videoStreamSpec(input, item) {
  return `${input}:v:${videoStreamIndex(item)}`;
}
const audioStreamStamp = stat => [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
// Proxies and timeline visuals belong to a specific source file and stream selection.
// Keep existing filenames when the selected streams are both the first in the file.
const sourceKey = (item, st, suffix) => {
  const orientation = suffix === MEDIA_CARD_SUFFIX && item.pngExifChecked && item.orientation > 1 ? `-exif${item.orientation}` : '';
  const program = (item.audioStream > 0 ? `-audio${item.audioStream}` : '') + (item.videoStream > 0 ? `-video${item.videoStream}` : '');
  return require('crypto').createHash('sha1').update(`${item.path}|${st.dev}|${st.ino}|${st.size}|${st.mtimeMs}|${st.ctimeMs}|${suffix}${orientation}${program}`).digest('hex').slice(0, 16);
};
// FFprobe's native VPx decoder reports yuv420p even for WebM with a separate alpha plane.
// Older project records omit the alpha tag. Decode them with libvpx so that plane survives.
const vpxCodec = item => item?.vcodec === 'vp8' || item?.vcodec === 'vp9';
function mayHaveAlpha(item) {
  return !!item && (item.hasAlpha === true || vpxCodec(item) && item.hasAlpha !== false
    || /^(?:yuva|gbrap|ya\d|pal8)|rgba|argb|bgra|abgr/.test(item.pixFmt || ''));
}
// Resample associated color and alpha together. Interpolating straight RGB lets
// the invisible color of transparent pixels bleed into a resized logo or matte.
// Sixteen-bit working channels preserve faint antialiased edges on the round trip.
function resampleAlpha(filter) {
  return `format=gbrap16le,premultiply=inplace=1,${filter},format=gbrap16le,unpremultiply=inplace=1,format=rgba`;
}
function pictureScale(item, width, height, sourceWidth = item.width, sourceHeight = item.height) {
  const filter = `scale=${width}:${height}`;
  return mayHaveAlpha(item) && (sourceWidth !== width || sourceHeight !== height) ? resampleAlpha(filter) : filter;
}
function alphaDecoderArgs(item) {
  return vpxCodec(item) && mayHaveAlpha(item) ? ['-c:v:' + videoStreamIndex(item), item.vcodec === 'vp8' ? 'libvpx' : 'libvpx-vp9'] : [];
}
const proxySuffix = (item, quality) => `q${quality}1${item.hdr ? '-sdr' : ''}${mayHaveAlpha(item) ? '-alpha' : ''}`;
const VISUALS_SUFFIX = 'v3';
const MEDIA_CARD_SUFFIX = 'media-card1';
function derivedCurrent(item, file, sourceStat) {
  const m = /^([0-9a-f]{16})-(?:q(full|high|medium|low)\.(?:mp4|webm)|sprite(?:-fast)?\.jpg|poster\.jpg|wave\.png|visuals\.json|(media-card\.png))$/.exec(require('path').basename(String(file || '')));
  if (!m || !item || typeof item.path !== 'string') return true;
  let st = sourceStat;
  if (!st) { try { st = require('fs').statSync(item.path); } catch { return true; } }
  const suffix = m[2] ? proxySuffix(item, m[2]) : m[3] ? MEDIA_CARD_SUFFIX : VISUALS_SUFFIX;
  return m[1] === sourceKey(item, st, suffix);
}

module.exports = { videoStreamSpec, audioStreamSpec, audioStreamStamp, QUALITIES, QUALITY_MAX_SIDE, isQuality, qualityFromStored, mayHaveAlpha, resampleAlpha, pictureScale, alphaDecoderArgs, qualityTargetSize, qualityScaleFilter, sourceKey, proxySuffix, VISUALS_SUFFIX, MEDIA_CARD_SUFFIX, derivedCurrent };
