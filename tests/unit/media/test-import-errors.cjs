// What a failed import tells the user, from real FFprobe failures. Usage: node tests/unit/media/test-import-errors.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { importErrorKey } = require('../../../electron/media/importErrors.cjs');
const { probe } = require('../../../electron/media/ffmpeg.cjs');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipcraft-import-errors-'));
  try {
    const failure = async (name, bytes) => {
      const file = path.join(dir, name);
      if (bytes) fs.writeFileSync(file, bytes);
      try { await probe(file); } catch (error) { return error; }
      return assert.fail(`${name} was accepted`);
    };
    // An MP4 whose index was never written: an interrupted copy or recording.
    const header = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
    const cut = Buffer.concat([header, Buffer.from('00010000', 'hex'), Buffer.from('mdat'), Buffer.alloc(65528, 7)]);
    assert.equal(importErrorKey(await failure('cut.mp4', cut)), 'main.import_damaged');
    assert.equal(importErrorKey(await failure('notes.avi', 'just some words')), 'main.import_not_media');
    assert.equal(importErrorKey(await failure('notes.mp3', 'just some words')), 'main.import_not_media');
    assert.equal(importErrorKey(await failure('gone.mp4')), 'main.import_missing');
    assert.equal(importErrorKey(new Error('/x/a.mp4: Permission denied')), 'main.import_no_permission');
    assert.equal(importErrorKey(new Error('spawn /app/ffprobe ENOENT')), null, 'a missing tool is not a missing video');
    assert.equal(importErrorKey(new Error('This file has no audio or video.')), null, 'a message already in plain words is kept');
    console.log('import errors ok');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
})().catch((error) => { console.error(error); process.exit(1); });
