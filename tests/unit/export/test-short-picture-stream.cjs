const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const ff = require('../../../electron/media/ffmpeg.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipcraft-short-picture-'));
const run = (...args) => execFileSync(ff.ffmpegPath, ['-hide_banner', '-v', 'error', '-y', ...args]);
const at = (file, t, x) => [...run('-ss', String(t), '-i', file, '-frames:v', '1', '-vf', `crop=2:2:${x}:44`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-').subarray(0, 3)];
const expect = (rgb, color) => assert.ok(color.every((v, i) => Math.abs(rgb[i] - v) < 12), JSON.stringify({ rgb, color }));
const red = [255, 0, 0], green = [0, 255, 0], blue = [0, 0, 255];
const gap = seconds => ({ id: 'gap', gap: true, in: 0, out: seconds });

(async () => {
  const encode = async (name, filters) => {
    const file = path.join(dir, name + '.mov');
    run(...filters, file);
    return { ...await ff.probe(file), path: file, id: name };
  };
  const audio = ['-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=8', '-c:a', 'pcm_s16le'];
  const short = await encode('short', ['-f', 'lavfi', '-i', 'color=red:s=160x90:r=30:d=1', ...audio, '-c:v', 'libx264']);
  const clear = await encode('alpha', ['-f', 'lavfi', '-i', 'color=red:s=80x90:r=30:d=1,format=rgba,pad=160:90:0:0:color=black@0', ...audio, '-c:v', 'qtrle', '-pix_fmt', 'argb']);
  const next = await encode('next', ['-f', 'lavfi', '-i', 'color=blue:s=160x90:r=30:d=1', '-c:v', 'libx264']);
  const picture = (media, inPoint = 0, outPoint = media.duration) => ({ id: media.id, mediaId: media.id, in: inPoint, out: outPoint });
  const project = (videoClips, overlayClips = []) => ({ width: 160, height: 90, fps: 30, background: '#00ff00',
    media: [short, clear, next], videoClips, overlayClips, audioClips: [], textClips: [], effectClips: [] });
  const render = (p, name, e = {}) => {
    const out = path.join(dir, name + '.mp4');
    run(...ff.buildExportArgs(p, out, { encoder: 'libx264', ...e }).args);
    return out;
  };
  const streams = file => JSON.parse(execFileSync(ff.ffprobePath, ['-v', 'error', '-show_entries', 'stream=codec_type,duration,nb_frames', '-of', 'json', file])).streams;
  assert.equal(short.duration, 8);
  const full = render(project([picture(short), picture(next)]), 'full');
  assert.deepEqual(streams(full).map(s => Number(s.duration)), [9, 9]);
  expect(at(full, 6, 80), red);
  expect(at(full, 8.5, 80), blue);
  // Both the input seek and the trimmed source window are past the last picture packet.
  const trimmed = render(project([picture(short, 3, 7), picture(next)]), 'tail');
  expect(at(trimmed, 2, 80), red);
  expect(at(trimmed, 4.5, 80), blue);
  assert.deepEqual(streams(trimmed).map(s => Number(s.duration)), [5, 5]);

  const tail = picture(clear, 3, 7);
  const layered = render(project([tail, picture(next)]), 'alpha-main', { range: { start: 1.5, end: 4.5 } });
  expect(at(layered, 1, 40), red);
  expect(at(layered, 1, 120), green);
  expect(at(layered, 2.75, 80), blue);
  const overlay = render(project([gap(6)], [{ ...tail, start: 1 }]), 'alpha-overlay');
  expect(at(overlay, .5, 40), green);
  expect(at(overlay, 4.8, 40), red);
  expect(at(overlay, 4.8, 120), green);
  expect(at(overlay, 5.3, 40), green);
  console.log('Short picture streams preserve cuts, source tails and alpha in the encoded file.', dir);
})().catch(error => { console.error(error); process.exitCode = 1; });
