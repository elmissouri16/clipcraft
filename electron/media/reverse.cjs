// Reverse playback for a clip's range (context menu → Reverse): FFmpeg's reverse / areverse
// filters render the clip's segment backwards into a cached derivative file. The clip then
// plays that file and remembers the original { mediaId, in, out } in clip.reversed, so choosing
// Reverse again restores the original exactly. The source file is never touched.
//
// The reverse filter holds the whole segment in memory frame by frame, so the range is capped
// at 20 seconds — longer ranges fail with that explanation rather than exhausting RAM.
const crypto = require('crypto');
const { videoStreamSpec, audioStreamSpec, mayHaveAlpha, alphaDecoderArgs, sourceKey } = require('./quality.cjs');
const fs = require('fs');
const path = require('path');
const readline = require('node:readline');
const { spawn } = require('../system/childProcesses.cjs');

const MAX_SECONDS = 20;
const num = (v) => Number(v.toFixed(6)).toString();

function outFile(item, from, to, cacheDir) {
  const st = fs.statSync(item.path);
  const key = sourceKey(item, st, `rev3|${num(from)}|${num(to)}`);
  return path.join(cacheDir, `${key}-rev.${mayHaveAlpha(item) ? 'mov' : 'mp4'}`);
}

function run(ffmpegPath, args, cwd, onTime, isCanceled, onFrameTime) {
  return new Promise((resolve, reject) => {
    const progress = onFrameTime ? [] : ['-progress', 'pipe:1'];
    const p = spawn(ffmpegPath, ['-hide_banner', '-nostats', ...progress, ...args], { cwd, windowsHide: true });
    let err = '';
    const timer = setInterval(() => { if (isCanceled()) p.kill(); }, 200);
    if (onFrameTime) {
      // framecrc rows begin with stream index, DTS and PTS. The time base is 1 µs.
      readline.createInterface({ input: p.stdout }).on('line', line => {
        if (line.startsWith('0,')) onFrameTime(Number(line.split(',')[2]));
      });
    } else {
      p.stdout.on('data', d => {
        const m = /out_time_us=(\d+)/.exec(String(d));
        if (m) onTime(Number(m[1]) / 1e6);
      });
    }
    p.stderr.on('data', (d) => { err = (err + d).slice(-3000); });
    p.on('error', reject);
    p.on('close', (code) => {
      clearInterval(timer);
      if (isCanceled()) {
        const e = new Error('Canceled.');
        e.canceled = true;
        reject(e);
      } else if (code === 0) resolve();
      else reject(new Error(`Reverse failed: ${err.trim().split('\n').pop() || `FFmpeg exited with ${code}`}`));
    });
  });
}

// FFmpeg's reverse filter reverses the pictures but emits them on the original
// timestamp schedule. Mirror the actual display intervals, including partial
// first and last frames. A balanced lookup keeps long VFR expressions shallow.
function timestampExpression(times, lo = 0, hi = times.length - 1) {
  if (lo === hi) return String(times[lo]);
  const mid = Math.floor((lo + hi) / 2);
  return `if(lte(N,${mid}),${timestampExpression(times, lo, mid)},${timestampExpression(times, mid + 1, hi)})`;
}

async function pictureTiming(input, item, len, ffmpegPath, cacheDir, onProgress, isCanceled) {
  const window = `settb=AVTB,setpts='if(eq(N,0),min(0,PTS),PTS)',trim=end=${num(len)},select='isnan(prev_selected_pts)+gt(pts,prev_selected_pts)'`;
  const times = [];
  let first = 0;
  let count = 0;
  // Inspect the same decoded frame sequence used by the render. Packet order can
  // differ from presentation order and some containers have no packet timestamps.
  await run(ffmpegPath, [...input, '-map', videoStreamSpec(0, item), '-an', '-vf', window,
    '-fps_mode', 'passthrough', '-enc_time_base:v', '1:1000000', '-avoid_negative_ts', 'disabled',
    '-c:v', 'wrapped_avframe', '-f', 'framecrc', 'pipe:1'], cacheDir, null, isCanceled, pts => {
      if (pts <= 0) { first = count; times.length = 0; }
      times.push(Math.max(0, pts));
      count++;
    });
  if (!times.length) throw Error('Reverse could not read a picture in this clip.');
  onProgress(.2);
  const end = Math.round(len * 1e6);
  const mirrored = times.map((_, i) => i ? end - times[times.length - i] : 0);
  const sameTiming = times.every((pts, i) => Math.abs(pts - mirrored[i]) <= 1);
  return { window: window + `,trim=start_frame=${first},setpts='max(0,PTS)'`,
    clock: sameTiming ? 'PTS-STARTPTS' : timestampExpression(mirrored),
    last: times.length - 1, lastDuration: end - mirrored[mirrored.length - 1] };
}

// item: { path, duration, hdr, hasAudio }; from / to: the clip's range in source seconds.
// Pure-audio items (no video stream) are rendered to an .mp4-shaped audio file the same way
// other derivative renders do it — callers pass hasVideo=false and only areverse runs.
async function reverse(item, { from = 0, to, hasVideo = true, cacheDir, ffmpegPath, toSdr = () => '', onProgress = () => {}, isCanceled = () => false }) {
  const a = Math.max(0, from);
  const b = Math.min(to ?? item.duration, item.duration || Infinity);
  const len = Math.max(0.1, b - a);
  if (len > MAX_SECONDS) {
    throw new Error(`Reverse holds the whole segment in memory, so it works on up to ${MAX_SECONDS} seconds at a time — this clip's range is ${len.toFixed(1)}s. Trim it shorter and reverse the part you need.`);
  }
  fs.mkdirSync(cacheDir, { recursive: true });
  // Older projects can lack pixel format and WebM alpha metadata.
  if (hasVideo && (!item.pixFmt || ['vp8', 'vp9'].includes(item.vcodec) && item.hasAlpha === undefined)) {
    item = { ...item, ...await require('./ffmpeg.cjs').probe(item.path) };
  }
  const out = outFile(item, a, b, cacheDir);
  if (fs.existsSync(out)) return out;
  const ext = path.extname(out);
  const part = path.join(cacheDir, `${path.basename(out, ext)}.${crypto.randomUUID()}.part${ext}`);
  const script = part + '.filters';
  const sdr = toSdr(item);
  const soundInput = ['-ss', num(a), '-t', num(len), '-i', item.path];
  // Reverse the entire timeline window. The first PTS restores a late start as
  // silence, and padding includes the silent tail of an early-ending stream.
  const sound = `aresample=48000:async=1:first_pts=0,apad=whole_dur=${num(len)},atrim=duration=${num(len)},areverse`;
  try {
    let args;
    if (hasVideo) {
      const input = ['-noaccurate_seek', '-ss', num(a), ...alphaDecoderArgs(item), '-i', item.path];
      const timing = await pictureTiming(input, item, len, ffmpegPath, cacheDir, onProgress, isCanceled);
      const alpha = mayHaveAlpha(item);
      const picture = alpha && sdr
        ? `split[p][a];[a]alphaextract[mask];[p]${sdr.slice(1)}[color];[color][mask]alphamerge,`
        : sdr ? `${sdr.slice(1)},` : '';
      const format = alpha ? 'format=argb' : 'crop=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p';
      // A script keeps variable-rate timestamp tables off the OS command line.
      fs.writeFileSync(script, `${timing.window},${picture}${format},reverse,setpts='${timing.clock}'`);
      args = [...input, ...(item.hasAudio ? soundInput : []), '-map', videoStreamSpec(0, item),
        '-filter_script:v', script, '-fps_mode:v', 'passthrough', '-enc_time_base:v', '1:1000000',
        ...(sdr ? ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709'] : []),
        ...(alpha ? ['-c:v', 'qtrle'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-bf', '0']),
        '-bsf:v', `setts=duration='if(eq(N,${timing.last}),${num(timing.lastDuration / 1e6)}/TB,DURATION)'`,
        ...(item.hasAudio ? ['-map', audioStreamSpec(1, item), '-af', sound, '-c:a', 'aac', '-b:a', '192k'] : ['-an'])];
    } else {
      args = [...soundInput, '-map', audioStreamSpec(0, item), '-af', sound, '-c:a', 'aac', '-b:a', '192k'];
    }
    const measured = hasVideo ? .2 : 0;
    await run(ffmpegPath, [...args, '-movflags', '+faststart', '-y', part], cacheDir,
      t => onProgress(Math.min(.99, measured + (1 - measured) * t / len)), isCanceled);
    if (outFile(item, a, b, cacheDir) !== out) throw Error('The source changed during Reverse. Retry with the updated media.');
    fs.renameSync(part, out);
    onProgress(1);
    return out;
  } finally {
    fs.rmSync(script, { force: true });
    fs.rmSync(part, { force: true });
  }
}

module.exports = { reverse, outFile, MAX_SECONDS };
