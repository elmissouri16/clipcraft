// The FFmpeg this platform bundles can run the exports ClipCraft builds: joins drawn by xfade, overlays
// that start late, and the text filter of the agent's contact sheets. Linux once shipped a build that
// failed all three, the overlays without any error. Also covers the script that pins the Linux build.
// Usage: node tests/unit/export/test-bundled-ffmpeg.cjs
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { ffmpegPath, probe, runExport } = require('../../../electron/media/ffmpeg.cjs');
const { pinLinuxFfmpeg } = require('../../../scripts/pin-linux-ffmpeg.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipcraft-bundled-ffmpeg-'));
const ff = (...args) => execFileSync(ffmpegPath, ['-v', 'error', '-y', ...args], { maxBuffer: 1 << 24 });

function pinning() {
  const good = Buffer.from('pinned build'), sums = { x64: createHash('sha256').update(good).digest('hex') };
  const home = path.join(dir, 'package'), binary = path.join(home, 'ffmpeg');
  fs.mkdirSync(home); fs.writeFileSync(binary, 'other build');
  let runs = 0, body = good, status = 0;
  const spawn = (_node, _args, { env }) => { runs++; assert.equal(env.FFMPEG_BINARY_RELEASE, 'b6.0'); fs.writeFileSync(env.FFMPEG_BIN, body); fs.writeFileSync(env.FFMPEG_BIN + '.LICENSE', 'license'); return { status }; };
  const pin = (options) => pinLinuxFfmpeg({ env: {}, directory: home, platform: 'linux', arch: 'x64', sums, spawn, ...options });
  for (const skipped of [{ platform: 'darwin' }, { platform: 'win32' }, { arch: 'ia32' }, { env: { FFMPEG_BIN: '/opt/ffmpeg' } }]) assert.equal(pin(skipped), 'not needed');
  assert.equal(runs, 0);
  body = Buffer.from('tampered'); assert.throws(() => pin(), /expected checksum/);
  body = good; status = 1; assert.throws(() => pin(), /could not be downloaded/);
  assert.equal(fs.readFileSync(binary, 'utf8'), 'other build', 'a failed download leaves the current file alone');
  status = 0; assert.equal(pin(), 'pinned');
  assert.deepEqual(fs.readFileSync(binary), good); assert.equal(fs.readFileSync(binary + '.LICENSE', 'utf8'), 'license');
  assert.equal(pin(), 'already pinned'); assert.equal(runs, 3);
  assert.deepEqual(fs.readdirSync(home).sort(), ['ffmpeg', 'ffmpeg.LICENSE'], 'no staging folder is left behind');
}

(async () => {
  try {
    pinning();
    assert.match(ff('-hide_banner', '-filters').toString(), /\bdrawtext\b/, 'the bundled FFmpeg draws the numbers on contact sheets');

    const media = [];
    for (const [id, color] of [['blue', 'blue'], ['green', '0x00ff00'], ['red', 'red']]) {
      const file = path.join(dir, `${id}.mp4`);
      ff('-f', 'lavfi', '-i', `color=${color}:s=320x180:r=30:d=2`, '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-shortest', '-pix_fmt', 'yuv420p', file);
      media.push({ ...await probe(file), id, path: file });
    }
    const clip = (id, mediaId, extra) => ({ id, mediaId, in: 0, out: 2, speed: 1, volume: 1, muted: false, filter: 'none', adjust: {}, effects: [], transition: null, ...extra });
    const render = async (name, project) => {
      const file = path.join(dir, `${name}.mp4`);
      await runExport({ width: 320, height: 180, fps: 30, crf: 23, background: '#000000', media, overlayClips: [], audioClips: [], textClips: [], ...project }, file, () => {}).promise;
      return file;
    };
    const strongest = (file, at) => { const [r, g, b] = ff('-ss', String(at), '-i', file, '-frames:v', '1', '-vf', 'crop=2:2:160:90,scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'); return r > 150 && g < 100 && b < 100 ? 'red' : g > 150 && r < 100 && b < 100 ? 'green' : b > 150 && r < 100 && g < 100 ? 'blue' : `${r},${g},${b}`; };

    // One of each way a join is drawn: a plain xfade, the two fades through a colour, the circle.
    for (const type of ['fade', 'slideleft', 'fadeblack', 'fadewhite', 'circleopen']) {
      const file = await render(type, { videoClips: [clip('a', 'blue'), clip('b', 'green', { transition: { type, duration: 0.5 } })] });
      assert.ok(Math.abs((await probe(file)).duration - 3.5) < 0.05, `${type}: the clips overlap for the transition`);
      assert.deepEqual([strongest(file, 0.5), strongest(file, 3)], ['blue', 'green'], `${type}: both clips are in the file`);
    }
    const late = clip('o', 'red', { start: 0.5, out: 1 });
    const over = await render('overlay', { videoClips: [clip('a', 'blue')], overlayClips: [late] });
    assert.deepEqual([0.2, 1, 1.8].map((at) => strongest(over, at)), ['blue', 'red', 'blue'], 'an overlay that starts late shows for exactly its own time');
    const gap = await render('gap', { videoClips: [{ id: 'g', gap: true, in: 0, out: 2 }], overlayClips: [late] });
    assert.equal(strongest(gap, 1), 'red', 'an overlay over a gap shows');
    console.log(`BUNDLED FFMPEG OK (${ff('-version').toString().split('\n')[0].slice(0, 60)})`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
