// Placed clips, including the isolated overlay used by Export clip audio, keep their full edit span.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { ffmpegPath, probe, exportAudio } = require('../../../electron/media/ffmpeg.cjs');

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipcraft-audio-span-'));
  const ffmpeg = args => execFileSync(ffmpegPath, ['-v', 'error', '-y', ...args]);
  const rate = 48000;
  try {
    const source = path.join(dir, 'short-stream.mov');
    ffmpeg(['-f', 'lavfi', '-i', 'color=red:s=64x36:r=10:d=3',
      '-f', 'lavfi', '-i', 'aevalsrc=0.25|-0.25:c=stereo:s=48000:d=0.5', '-c:v', 'libx264', '-c:a', 'pcm_s16le', source]);
    const media = [{ ...await probe(source), id: 'm', path: source }];
    const clip = { id: 'clip', mediaId: 'm', in: 0, out: 3, start: 0, speed: 1 };
    for (const [lane, edited, toneStart, toneEnd, end] of [
      ['videoClips', clip, 0, .5, 3],
      ['overlayClips', { ...clip, start: .25 }, .25, .75, 3.25],
      ['audioClips', clip, 0, .5, 3],
      ['overlayClips', { ...clip, in: 1, out: 1.234375 }, 0, 0, .234375],
      ['overlayClips', { ...clip, out: .234375 }, 0, .234375, .234375],
    ]) {
      const project = { media, videoClips: [], overlayClips: [], audioClips: [], [lane]: [edited] };
      const out = path.join(dir, 'audio.wav');
      await exportAudio(project, out, 'wav');
      const samples = ffmpeg(['-i', out, '-c:a', 'pcm_s16le', '-f', 's16le', '-']);
      assert.equal(samples.length / 4, Math.round(end * rate), lane);
      for (let index = 0; index < samples.length / 4; index++) {
        const level = index >= rate * toneStart && index < rate * toneEnd ? 8192 : 0;
        assert.equal(samples.readInt16LE(index * 4), level, `${lane} sample ${index}`);
        assert.equal(samples.readInt16LE(index * 4 + 2), -level || 0);
      }
    }
    console.log('audio-only exports preserve the selected sample range and fill short streams with silence');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
