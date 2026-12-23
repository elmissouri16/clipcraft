// The timeline thumbnails come from a quick keyframe pass, then an exact one. When every frame is a
// keyframe the quick pass decodes the whole file too, so only the exact pass runs.
// Usage: node tests/unit/media/test-visuals-passes.cjs
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { execFileSync } = require('node:child_process');
const ff = require('../../../electron/media/ffmpeg.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipcraft-visuals-passes-'));
const visuals = async (name, codec) => {
  const file = path.join(dir, name), cache = path.join(dir, `${name}-cache`), shown = [];
  execFileSync(ff.ffmpegPath, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=160x96:r=10:d=1', ...codec, file]);
  const out = await ff.makeVisuals({ ...(await ff.probe(file)), path: file }, cache, (patch) => { if (patch.thumb) shown.push(path.basename(patch.thumb).replace(/^[^-]+-/, '')); });
  assert.ok(fs.existsSync(out.thumb), `${name} has its thumbnails`);
  assert.equal(out.thumbCount, 8);
  return shown;
};
(async () => {
  try {
    assert.deepEqual(await visuals('camera.mp4', ['-c:v', 'libx264', '-pix_fmt', 'yuv420p']), ['sprite-fast.jpg', 'sprite.jpg'], 'quick thumbnails first, exact ones after');
    assert.deepEqual(await visuals('master.mov', ['-c:v', 'prores_ks']), ['sprite.jpg'], 'all-keyframe footage is decoded once');
    console.log('visuals passes: all-keyframe footage is decoded once, other footage still shows quick thumbnails first');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
