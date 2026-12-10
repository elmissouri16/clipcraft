// Item 12 proofs B: Reverse round-trip against electron/media/reverse.cjs (the real module main uses).
// A time-varying clip (testsrc2) reversed over its full range: the derivative's first frames
// must match the source's last frames (and vice versa), its length must be preserved, the cache
// must serve the second call, and an over-long range must fail with the memory explanation.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { ffmpegPath, ffprobePath, probe, makeProxy } = require("../../../electron/media/ffmpeg.cjs");
const { reverse, MAX_SECONDS } = require("../../../electron/media/reverse.cjs");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fve-reverse-'));
const fails = [];
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) fails.push(msg); };

const src = path.join(dir, 'src.mp4');
execFileSync(ffmpegPath, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30:duration=4', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', src]);
const frame = (file, t) => execFileSync(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 16 * 1024 * 1024 });
const diff = (a, b) => { let s = 0; const n = Math.min(a.length, b.length); for (let i = 0; i < n; i++) s += Math.abs(a[i] - b[i]); return s / n; };
const dur = (file) => Number(execFileSync(ffprobePath, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString().trim());

(async () => {
  const item = { path: src, duration: 4, hdr: false, hasAudio: false };
  const out = await reverse(item, { from: 0, to: 4, hasVideo: true, cacheDir: dir, ffmpegPath, toSdr: () => '' });
  ok(fs.existsSync(out), 'derivative file created');
  ok(Math.abs(dur(out) - 4) < 0.25, `duration preserved (${dur(out).toFixed(2)}s vs 4s)`);
  const dFirstLast = diff(frame(out, 0.1), frame(src, 3.85));
  const dLastFirst = diff(frame(out, 3.85), frame(src, 0.1));
  const dFirstFirst = diff(frame(out, 0.1), frame(src, 0.1));
  ok(dFirstLast < 6, `reversed first frame matches source last (diff ${dFirstLast.toFixed(2)})`);
  ok(dLastFirst < 6, `reversed last frame matches source first (diff ${dLastFirst.toFixed(2)})`);
  ok(dFirstFirst > 10, `reversed first frame is NOT the source first (diff ${dFirstFirst.toFixed(2)})`);
  const again = await reverse(item, { from: 0, to: 4, hasVideo: true, cacheDir: dir, ffmpegPath, toSdr: () => '' });
  ok(again === out, 'second call is served by the content-hash cache');
  // The tone occupies [0.8,2) of a four-second transparent video, so its
  // reversal should occupy [2,3.2), with the surrounding silence intact.
  const transparent = path.join(dir, 'with-alpha.mov');
  const ff = args => execFileSync(ffmpegPath, ['-v', 'error', '-y', ...args]);
  ff(['-f', 'lavfi', '-i', 'color=red@0.25:s=64x36:r=25:d=4,format=argb',
    '-itsoffset', '0.8', '-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=1.2',
    '-c:v', 'qtrle', '-c:a', 'pcm_s16le', transparent]);
  const reversed = await reverse({ path: transparent, ...(await probe(transparent)) }, { from: 0, to: 4, cacheDir: dir, ffmpegPath });
  const peak = at => {
    const buf = ff(['-ss', String(at), '-i', reversed, '-vn', '-t', '0.1', '-f', 'f32le', '-']);
    let value = 0;
    for (let i = 0; i < buf.length; i += 4) value = Math.max(value, Math.abs(buf.readFloatLE(i)));
    return value;
  };
  ok(peak(.5) < .001 && peak(2.4) > .1 && peak(3.6) < .001, 'late-starting and early-ending audio reverses on the picture clock');
  const proxy = await makeProxy({ path: reversed, ...(await probe(reversed)) }, dir);
  const alpha = (file, decoder = []) => ff([...decoder, '-i', file, '-frames:v', '1', '-pix_fmt', 'rgba', '-f', 'rawvideo', '-'])[3];
  ok(alpha(transparent) === 63 && alpha(reversed) === 63 && alpha(proxy, ['-c:v','libvpx-vp9']) === 63,
    'partial alpha survives the reverse master and its playable proxy');
  // Four frames with display durations 3.0, 0.4, 0.5 and 0.1 seconds, then
  // audio alone. Reverse must mirror intervals, including a cut inside a held frame.
  const sparse = path.join(dir, 'sparse.mov');
  ff(['-f','lavfi','-i','testsrc2=s=64x36:r=10:d=0.4','-f','lavfi','-i','sine=d=7:r=48000',
    '-vf', "setpts='if(eq(N,0),0,if(eq(N,1),30,if(eq(N,2),34,39)))'", '-fps_mode','vfr',
    '-c:v','qtrle','-c:a','pcm_s16le',sparse]);
  const sparseItem = { path: sparse, ...(await probe(sparse)) };
  for (const [from, to, expected] of [
    [0, 4, [[0, .1], [.1, .5], [.6, .4], [1, 3]]],
    [3.15, 3.75, [[0, .35], [.35, .25]]],
    [2.9, 3.1, [[0, .1], [.1, .1]]],
    [4.5, 6, [[0, 1.5]]],
  ]) {
    const output = await reverse(sparseItem, { from, to, cacheDir: dir, ffmpegPath });
    const packets = JSON.parse(execFileSync(ffprobePath, ['-v','error','-select_streams','v:0',
      '-show_entries','packet=pts_time,duration_time','-of','json',output])).packets || [];
    const intervals = packets.map(packet => [Number(packet.pts_time), Number(packet.duration_time)]);
    ok(JSON.stringify(intervals) === JSON.stringify(expected), `reverse of [${from}, ${to}) keeps the displayed picture intervals: ${JSON.stringify(intervals)}`);
  }
  const changing = path.join(dir, 'replaced.mov'), replacement = path.join(dir, 'replacement.mov');
  fs.copyFileSync(sparse, changing);
  fs.copyFileSync(sparse, replacement);
  let changedError = '';
  try {
    await reverse({ ...sparseItem, path: changing }, { from: 0, to: 4, cacheDir: dir, ffmpegPath,
      onProgress: fraction => { if (fraction === .2 && fs.existsSync(replacement)) fs.renameSync(replacement, changing); } });
  } catch (error) { changedError = error.message; }
  ok(/source changed/i.test(changedError), 'a source swapped between measuring and encoding never publishes a mixed render');
  let capError = '';
  try {
    await reverse({ path: src, duration: 999, hdr: false, hasAudio: false }, { from: 0, to: MAX_SECONDS + 5, hasVideo: true, cacheDir: dir, ffmpegPath, toSdr: () => '' });
  } catch (e) { capError = e.message; }
  ok(/memory/i.test(capError), `over-long range refused with the memory explanation ("${capError.slice(0, 60)}…")`);
  console.log(fails.length ? `\n${fails.length} FAILURE(S)` : '\nALL PASS');
  process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.error('ERROR', e.message); process.exit(1); });
