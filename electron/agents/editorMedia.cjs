// Request-owned media jobs. Reuse the editor's native processing engines and
// keep generated files in its cache; cancellation never changes source files.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const ffmpeg = require('../media/ffmpeg.cjs');
const { alphaDecoderArgs, sourceKey, videoStreamSpec } = require('../media/quality.cjs');
const { pngDisplayArgs } = require('../media/pngOrientation.cjs');
const { reverse } = require('../media/reverse.cjs');
const { trackMotion } = require('../media/track.cjs');

const stop = signal => { if (signal?.aborted) throw Object.assign(Error('Media job stopped.'), { name: 'AbortError' }); };
// Used by project-template recovery to recognize stills created by older releases.
const agentFrameKey = (source, stat, at) =>
  crypto.createHash('sha256').update(JSON.stringify(['sdr-v1', source, stat.size, stat.mtimeMs, at])).digest('hex').slice(0, 24);
const finite = n => typeof n === 'number' && Number.isFinite(n);
// Resolve the picture already on screen at the requested instant. Seek to a
// preceding keyframe, then keep the last presentation timestamp at or before
// the playhead. The last frame also holds during a trailing audio-only interval.
async function freezeSourceFrame(item, at, before, { cacheDir, signal, probeAll }) {
  const animated = ffmpeg.isAnimatedPicture(item);
  if (!finite(at) || at < 0 || (!animated && (item.type !== 'video' || at >= item.duration))) throw Error('Choose a source time inside a video or animated picture.');
  const time = animated ? ffmpeg.picturePhase(at, item.animationDuration) : at;
  const micros = Math.round(time * 1e6), seek = animated ? 0 : Math.floor(micros / 1e6);
  const key = sourceKey(item, before, `hold-v2-${micros}`);
  const output = path.join(cacheDir, `${key}-frame.png`);
  if (!fs.existsSync(output)) {
    const temporary = path.join(cacheDir, `${key}-${crypto.randomUUID()}.part.png`);
    const filters = ffmpeg.heldFrameFilters(micros - seek * 1e6);
    // A PNG will display with square pixels even when the encoded video did not.
    if (item.sampleAspectRatio !== 1 && item.width && item.height) filters.push(`scale=${item.width}:${item.height}`, 'setsar=1');
    const transform = ffmpeg.toSdr(item);
    try {
      const args = ['-y', '-hide_banner', '-loglevel', 'error', ...(seek ? ['-ss', String(seek), '-noaccurate_seek'] : []),
        ...alphaDecoderArgs(item), ...pngDisplayArgs(item), '-i', item.path, '-map', videoStreamSpec(0, item), '-vf', filters.join(',') + transform, '-frames:v', '1', temporary];
      await new Promise((resolve, reject) => execFile(ffmpeg.ffmpegPath, args, { signal, windowsHide: true }, error => error ? reject(error) : resolve()));
      stop(signal);
      fs.renameSync(temporary, output);
    } finally { fs.rmSync(temporary, { force: true }); }
  }
  const [media] = await probeAll([output]);
  if (!media || media.error) throw Error(media?.error || 'Could not read frozen frame.');
  return media;
}
async function runEditorMediaJob(req, { signal, cacheDir, probeAll, onProgress = () => {} }) {
  stop(signal);
  if (!req || !['reverse', 'frame', 'track'].includes(req.action)) throw Error('Unknown media job.');
  const source = req.item?.path;
  if (typeof source !== 'string' || !path.isAbsolute(source)) throw Error('Provide an absolute local media path.');
  const before = fs.statSync(source);
  if (!before.isFile()) throw Error('The media source must be a file.');
  const item = { ...await ffmpeg.probe(source), path: source };
  stop(signal);
  if (!item || item.error) throw Error(item?.error || 'Could not read source media.');
  fs.mkdirSync(cacheDir, { recursive: true });
  const from = req.from ?? 0, to = req.to ?? item.duration;
  if (req.action !== 'frame' && (!finite(from) || !finite(to) || from < 0 || to <= from || to > item.duration + .05)) throw Error('The processing range must be inside the source media.');
  let result;
  if (req.action === 'reverse') {
    if (!['video', 'audio'].includes(item.type)) throw Error('Reverse requires video or audio.');
    const output = await reverse(item, { from, to, hasVideo: item.type !== 'audio', cacheDir,
      ffmpegPath: ffmpeg.ffmpegPath, toSdr: ffmpeg.toSdr, isCanceled: () => !!signal?.aborted, onProgress });
    stop(signal);
    const [media] = await probeAll([output]);
    if (!media || media.error) throw Error(media?.error || 'Could not read reversed media.');
    result = { ...media, name: `${path.parse(source).name} (reversed)${path.extname(output)}` };
  } else if (req.action === 'frame') {
    result = await freezeSourceFrame(item, req.at, before, { cacheDir, signal, probeAll });
  } else {
    if (item.type !== 'video') throw Error('Motion tracking requires video.');
    const pick = req.pick, box = req.box || { w: .055, h: .095 };
    if (!pick || ![pick.x, pick.y].every(n => finite(n) && n >= 0 && n <= 1)) throw Error('Pick a normalized source point.');
    if (![box.w, box.h].every(n => finite(n) && n >= .01 && n <= .5)) throw Error('Tracking box dimensions must be from 0.01 to 0.5.');
    if (to - from > 600) throw Error('Track a range of at most ten minutes at a time.');
    const tracked = await trackMotion(item, { from, to, pick, box, cacheDir, ffmpegPath: ffmpeg.ffmpegPath,
      isCanceled: () => !!signal?.aborted, onProgress });
    result = { points: tracked.points, fps: tracked.fps, frames: tracked.raw, cached: !!tracked.cached };
  }
  stop(signal);
  const current = fs.statSync(source);
  if (current.dev !== before.dev || current.ino !== before.ino || current.ctimeMs !== before.ctimeMs || current.size !== before.size || current.mtimeMs !== before.mtimeMs) throw Error('The source file changed while processing. Retry using the updated media.');
  return result;
}
module.exports = { runEditorMediaJob, agentFrameKey };
