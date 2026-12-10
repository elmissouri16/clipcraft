// A multi-track movie may put commentary before its default program audio.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { probe, ffmpegPath, runExport, exportAudio, renderTimelineAudio, makeProxy } = require('../../../electron/media/ffmpeg.cjs');
const { refreshMediaSizes } = require('../../../electron/project/projectfile.cjs');
const { detach } = require('../../../electron/media/detach.cjs');
const { reverse } = require('../../../electron/media/reverse.cjs');
const { enhance } = require('../../../electron/media/enhance.cjs');
const { stabilize } = require('../../../electron/media/stabilize.cjs');

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipcraft-default-track-'));
  const file = path.join(dir, 'source.mp4');
  const ff = args => execFileSync(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
  function tone(input) {
    const pcm = ff(['-ss', '0.3', '-i', input, '-t', '0.5', '-map', '0:a:0', '-ac', '1', '-ar', '48000', '-f', 's16le', '-']);
    let cycles = 0;
    for (let i = 2; i < pcm.length; i += 2) {
      if (pcm.readInt16LE(i) > 0 && pcm.readInt16LE(i - 2) <= 0) cycles++;
    }
    return cycles * 2;
  }
  const check = (input, hz) => assert.ok(Math.abs(tone(input) - hz) <= 4, path.basename(input) + ' should play ' + hz + ' Hz');
  try {
    ff(['-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=24:d=1', '-f', 'lavfi', '-i', 'sine=f=440:d=1',
      '-f', 'lavfi', '-i', 'sine=f=880:d=1', '-map', '0:v', '-map', '1:a', '-map', '2:a',
      '-c:v', 'libx264', '-c:a', 'aac', '-ac:a:0', '2', '-ac:a:1', '1', '-disposition:a:0', '0', '-disposition:a:1', 'default', file]);
    const item = { ...await probe(file), path: file, id: 'media' };
    assert.equal(item.audioStream, 1);
    assert.equal(item.channels, 1);
    const clip = { id: 'picture', mediaId: item.id, in: 0, out: 1, start: 0, speed: 1 };
    const gap = { id: 'gap', gap: true, in: 0, out: 1 };
    const project = { width: 160, height: 90, fps: 12, media: [item], videoClips: [clip], audioClips: [], overlayClips: [], textClips: [], effectClips: [] };
    for (const lane of ['videoClips', 'overlayClips', 'audioClips']) {
      const p = { ...project, videoClips: [gap], [lane]: [clip] };
      const wav = path.join(dir, lane + '.wav'), video = path.join(dir, lane + '.mp4');
      await exportAudio(p, wav, 'wav');
      await runExport(p, video).promise;
      check(wav, 880);
      check(video, 880);
      await renderTimelineAudio(p, wav);
      check(wav, 880);
    }
    const options = { from: 0, to: 1, ffmpegPath, cacheDir: dir };
    check(await detach(item, options), 880);
    check(await reverse(item, options), 880);
    check((await enhance(item, options)).path, 880);
    check(await stabilize(item, { ...options, level: 'minimal' }), 880);
    const correctProxy = await makeProxy(item, dir);
    check(correctProxy, 880);

    const enhanced = path.join(dir, 'enhanced.wav');
    ff(['-f', 'lavfi', '-i', 'sine=f=660:d=1', enhanced]);
    const wav = path.join(dir, 'enhanced-export.wav');
    await exportAudio({ ...project, videoClips: [{ ...clip, enhance: { path: enhanced, on: true, from: 0, to: 1 } }] }, wav, 'wav');
    check(wav, 660);

    const legacy = { ...item, channels: 2 };
    delete legacy.audioStream;
    delete legacy.audioStreamStamp;
    legacy.proxy = await makeProxy(legacy, dir);
    check(legacy.proxy, 440);
    const reopened = { media: [legacy] };
    await refreshMediaSizes(reopened, probe);
    assert.equal(reopened.media[0].audioStream, 1);
    assert.equal(reopened.media[0].channels, 1);
    assert.equal(reopened.media[0].proxy, undefined);
    assert.notEqual(legacy.proxy, correctProxy);
    let probes = 0;
    await refreshMediaSizes(reopened, async source => { probes++; return probe(source); });
    assert.equal(probes, 0, 'unchanged stream metadata is reused');

    const replacement = path.join(dir, 'replacement.mp4');
    ff(['-i', file, '-map', '0', '-c', 'copy', '-disposition:a:0', 'default', '-disposition:a:1', '0', replacement]);
    fs.renameSync(replacement, file);
    await refreshMediaSizes(reopened, probe);
    assert.equal(reopened.media[0].audioStream, 0);
    assert.equal(reopened.media[0].channels, 2);
    console.log('Default audio program verified in all timeline lanes, rendered exports, derived files and reopened projects.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
