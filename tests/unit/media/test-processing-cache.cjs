// A newly requested media edit must use the current revision at the source path.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { ffmpegPath, probe } = require('../../../electron/media/ffmpeg.cjs');
const { detach } = require('../../../electron/media/detach.cjs');
const { reverse } = require('../../../electron/media/reverse.cjs');
const { stabilize } = require('../../../electron/media/stabilize.cjs');
const { enhance } = require('../../../electron/media/enhance.cjs');
const { trackMotion } = require('../../../electron/media/track.cjs');

function makeSource(file, frequency, flip) {
  const pattern = 'testsrc2=size=160x90:rate=12:duration=1';
  execFileSync(ffmpegPath, ['-y', '-v', 'error', '-f', 'lavfi', '-i', flip ? pattern + ',hflip' : pattern,
    '-f', 'lavfi', '-i', `sine=f=${frequency}:d=1:r=48000`, '-c:v', 'rawvideo', '-pix_fmt', 'rgb24', '-c:a', 'pcm_s16le', file]);
  fs.utimesSync(file, 1700000000, 1700000000);
}

async function render(item, options) {
  const detached = await detach(item, options);
  const reversed = await reverse(item, options);
  const stabilized = await stabilize(item, options);
  const enhanced = await enhance(item, { ...options, strength: 'strong' });
  const tracking = await trackMotion(item, { ...options, pick: { x: 0.5, y: 0.5 }, box: { w: 0.2, h: 0.2 } });
  return { files: [detached, reversed, stabilized, enhanced.path], tracking };
}

async function main() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'clipcraft-processing-cache-'));
  try {
    const source = path.join(directory, 'clip.mov');
    const replacement = path.join(directory, 'alternate.mov');
    makeSource(source, 440, false);
    makeSource(replacement, 880, true);
    const initial = fs.statSync(source);
    const item = { ...(await probe(source)), path: source };
    const options = { ffmpegPath, from: 0, to: 1, cacheDir: path.join(directory, 'cache') };
    const first = await render(item, options);

    fs.renameSync(replacement, source);
    assert.equal(fs.statSync(source).size, initial.size);
    assert.equal(fs.statSync(source).mtimeMs, initial.mtimeMs);
    const updated = await render(item, options);
    for (const [index, file] of updated.files.entries()) {
      assert.notEqual(file, first.files[index], `still using the old derivative at ${file}`);
    }
    assert.ok(!updated.tracking.cached, 'the replacement is tracked afresh');

    const same = await render(item, options);
    assert.deepEqual(same.files, updated.files);
    assert.equal(same.tracking.cached, true);
    assert.deepEqual(same.tracking.points, updated.tracking.points);
    console.log('media processing caches handle source replacement and reuse unchanged sources');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
