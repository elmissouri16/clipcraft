// Video stabilization: FFmpeg's vid.stab, in two passes over the clip's part of the file. Pass 1
// (vidstabdetect) measures the camera shake frame by frame; pass 2 (vidstabtransform) moves each frame against it
// along a smoothed path and zooms in just enough to hide the moving borders. The result is a new video file (the
// clip's range only, full quality), cached by file, range and level, that the clip then plays; the original
// stays untouched, so turning stabilization off gives the clip its original back.
const crypto = require('crypto');
const { videoStreamSpec, audioStreamSpec, mayHaveAlpha, alphaDecoderArgs, sourceKey } = require('./quality.cjs');
// Temporary names carry this process's tag: two running instances never write the same partial file.
const PART_TAG = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
const fs = require('fs');
const path = require('path');
const { spawn } = require('../system/childProcesses.cjs');
const { prepareStabilizationMotions } = require('./stabilizationMotions.cjs');
const { t } = require('../system/i18n.cjs');

// smoothing: frames averaged on each side for the camera path (more = steadier, more zoom); shakiness / accuracy
// of the analysis; zoom: extra zoom in percent on top of the automatic one; optzoom: 2 lets the transform pick
// the best per-frame zoom instead of one static zoom for the whole clip.
//
// Tuned 2026-11-01 against a ground-truth fixture (a still detailed scene shaken by a known analytic path;
// jitter = RMS frame-step of the recovered camera path via sub-pixel NCC, 720p, baseline 3.94 px): the old
// recommended (shakiness 7 / smoothing 20 / optzoom 1) left 0.12 px of jitter; shakiness 10 + smoothing 30 +
// optzoom 2 leaves 0.05 px, and adding the 3% static zoom 0.04 px. Heavier smoothing (60) is WORSE (0.14 px):
// the virtual camera lags the shake and the lag itself reads as jitter. Minimal (measured 0.66 px) stays the
// gentle option. For reference ffmpeg's deshake leaves 1.26 px on the same fixture. The old suite's
// "~25-36%" was its metric — mean frame difference over testsrc2, whose own content moves — not the
// stabilizer; tests/unit/media/test-stabilize.cjs now measures the camera path itself.
const LEVELS = {
  minimal: { name: 'Minimal crop', smoothing: 10, shakiness: 5, accuracy: 12, zoom: 0, optzoom: 1 },
  recommended: { name: 'Recommended', smoothing: 30, shakiness: 10, accuracy: 15, zoom: 0, optzoom: 2 },
  most: { name: 'Most stable', smoothing: 30, shakiness: 10, accuracy: 15, zoom: 3, optzoom: 2 },
};

const num = (v) => Number(v.toFixed(3)).toString();

function outFile(item, from, to, level, cacheDir) {
  const st = fs.statSync(item.path);
  const key = sourceKey(item, st, `stab2|${num(from)}|${num(to)}|${level}`);
  return path.join(cacheDir, `${key}-stab.${mayHaveAlpha(item) ? 'mov' : 'mp4'}`);
}

// Runs FFmpeg in `cwd`; onTime(seconds done) from its progress output; isCanceled() stops it.
function run(ffmpegPath, args, cwd, onTime, isCanceled) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath, ['-hide_banner', '-nostats', '-progress', 'pipe:1', ...args], { cwd, windowsHide: true });
    let err = '';
    const timer = setInterval(() => { if (isCanceled()) p.kill(); }, 200);
    p.stdout.on('data', (d) => {
      const m = /out_time_us=(\d+)/.exec(String(d));
      if (m) onTime(Number(m[1]) / 1e6);
    });
    p.stderr.on('data', (d) => { err = (err + d).slice(-3000); });
    p.on('error', reject);
    p.on('close', (code) => {
      clearInterval(timer);
      if (isCanceled()) {
        const e = new Error('Canceled.');
        e.canceled = true;
        reject(e);
      } else if (code === 0) resolve();
      else {
        const memory = /malloc|cannot allocate memory|out of memory/i.test(err);
        reject(new Error(memory ? t('main.not_enough_memory_to_stabilize')
          : t('main.stabilization_failed', { reason: err.trim().split('\n').pop() || t('main.ffmpeg_exited_with', { code }) })));
      }
    });
  });
}

// item: { path, duration, hdr }; from / to: the clip's range in source seconds. Returns the stabilized file.
// onProgress(fraction 0..1) over both passes.
async function stabilize(item, { from = 0, to, level = 'recommended', cacheDir, ffmpegPath, toSdr = () => '', onProgress = () => {}, isCanceled = () => false }) {
  const L = LEVELS[level] || LEVELS.recommended;
  const a = Math.max(0, from);
  const b = Math.min(to ?? item.duration, item.duration || Infinity);
  const len = Math.max(0.1, b - a);
  fs.mkdirSync(cacheDir, { recursive: true });
  if (!item.pixFmt || ['vp8', 'vp9'].includes(item.vcodec) && item.hasAlpha === undefined) {
    item = { ...item, ...await require('./ffmpeg.cjs').probe(item.path) };
  }
  const out = outFile(item, a, b, level, cacheDir);
  if (fs.existsSync(out)) return out;
  // vid.stab's file options take plain names (a Windows path with "C:" would need filter escaping): FFmpeg runs in
  // the cache folder and the motion file has a simple name there.
  const ext = path.extname(out), stem = path.basename(out, ext);
  const trf = `${stem}.${PART_TAG}.trf`;
  const part = `${stem}.${PART_TAG}.part${ext}`;
  const sdr = toSdr(item);
  const input = ['-ss', num(a), '-t', num(len), ...alphaDecoderArgs(item), '-i', item.path];
  const alpha = mayHaveAlpha(item);
  const color = sdr ? sdr.replace(/^,/, '') + ',' : '';
  try {
    await run(ffmpegPath, [...input, '-map', videoStreamSpec(0, item), '-an', '-vf', `${sdr ? `${sdr.replace(/^,/, '')},` : ''}vidstabdetect=shakiness=${L.shakiness}:accuracy=${L.accuracy}:result=${trf}`,
      '-f', 'null', '-'], cacheDir, (t) => onProgress(Math.min(0.5, (t / len) * 0.5)), isCanceled);
    const motionFile = await prepareStabilizationMotions(path.join(cacheDir, trf), path.join(cacheDir, trf + '.txt'), isCanceled);
    const transform = `vidstabtransform=input=${path.basename(motionFile)}:smoothing=${L.smoothing}:optzoom=${L.optzoom ?? 1}:zoom=${L.zoom}:interpol=bicubic`;
    const sharpen = 'unsharp=5:5:0.6:3:3:0.3';
    // vid.stab operates on color only. Move the original matte by the same measured camera path.
    const filters = alpha
      ? `format=${sdr ? 'yuva444p16le' : 'rgba'},split[p][a];[p]${color}format=yuv444p,${transform},${sharpen}[color];[a]format=rgba,alphaextract,${transform},format=gray[mask];[color][mask]alphamerge,format=argb`
      : `${color}${transform},${sharpen},crop=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p`;
    await run(ffmpegPath, [...input, '-map', videoStreamSpec(0, item), '-map', audioStreamSpec(0, item) + '?',
      '-vf', filters,
      ...(sdr ? ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709'] : []),
      ...(alpha ? ['-c:v', 'qtrle'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17']), '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-y', part],
    cacheDir, (t) => onProgress(Math.min(0.99, 0.5 + (t / len) * 0.5)), isCanceled);
    fs.renameSync(path.join(cacheDir, part), out);
    onProgress(1);
    return out;
  } finally {
    fs.rmSync(path.join(cacheDir, trf), { force: true });
    fs.rmSync(path.join(cacheDir, trf + '.txt'), { force: true });
    fs.rmSync(path.join(cacheDir, part), { force: true });
  }
}

module.exports = { stabilize, LEVELS, outFile };
