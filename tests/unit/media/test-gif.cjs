// Animated GIFs as clips: on the main track and as an overlay (layered path), the export works and
// the GIF animation plays. (R1, 2026-11-01: the GIF-as-sticker placement was removed with the
// Stickers feature.) Usage: node tests/unit/media/test-gif.cjs
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { ffmpegPath, probe, runExport } = require("../../../electron/media/ffmpeg.cjs");

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fve-gif-'));
  const gif = path.join(dir, 'anim.gif');
  // 1 s animation, 10 frames: black, then white for the second half.
  execFileSync(ffmpegPath, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=10:d=0.5', '-f', 'lavfi', '-i', 'color=c=white:s=160x90:r=10:d=0.5',
    '-filter_complex', '[0][1]concat=n=2:v=1', gif]);
  const { gifFrameEnds, gifFrameAt, gifSourceTime, apngFrameEnds, animationFrameAt, isTimelineAnimatedImage } = await import('../../../src/features/preview/gifFrame.js');
  const png = path.join(dir, 'animated.png');
  execFileSync(ffmpegPath, ['-v','error','-i',gif,'-fps_mode','passthrough','-f','apng',png]);
  const apng = fs.readFileSync(png), first = apng.indexOf('fcTL');
  assert.ok(first >= 0);
  const changed = Buffer.from(apng);
  changed.writeUInt16BE(3, first + 24);
  changed.writeUInt16BE(7, first + 26);
  const ticks = apngFrameEnds(changed);
  assert.equal(ticks[0], 42857, 'APNG delays retain the FFmpeg 10-microsecond clock');
  assert.equal(animationFrameAt(ticks,.42856,10), 0);
  assert.equal(animationFrameAt(ticks,.42857,10), 1);
  assert.equal(animationFrameAt(ticks,ticks.at(-1)/100000,10), 0, 'loop restarts at its measured end');
  changed.writeUInt16BE(0, first + 24);
  assert.equal(apngFrameEnds(changed)[0], 6667, 'an unspecified delay defaults to 15 fps');
  changed.writeUInt16BE(1, first + 24);changed.writeUInt16BE(0, first + 26);
  assert.equal(apngFrameEnds(changed)[0], 1000, 'an unspecified denominator is 100');
  assert.throws(() => apngFrameEnds(changed.subarray(0,first+20)), /Invalid APNG/);
  assert.equal(isTimelineAnimatedImage({type:'image',path:png}), false, 'ordinary PNGs stay on the still-image path');
  assert.equal(isTimelineAnimatedImage({type:'image',path:png,vcodec:'apng'}), true);
  assert.equal(isTimelineAnimatedImage({type:'image',path:'test.apng',animationFrames:4}), true);
  const bytes = fs.readFileSync(gif);
  const control = bytes.indexOf(Buffer.from([0x21, 0xf9, 4]));
  assert.ok(control > 0);
  const varied = Buffer.from(bytes);
  varied.writeUInt16LE(40, control + 4); // hold the first frame for 0.4 seconds
  const ends = gifFrameEnds(varied);
  assert.ok(Math.abs(gifSourceTime({ in: 0.4, speed: 2 }, 0.1, 0.215, 30) - 0.6) < 1e-8, 'source clock holds the 0.2-second output frame');
  assert.deepEqual([0, 0.39, 0.4, 1.29, 1.3, 1.7].map(time => gifFrameAt(ends, time)), [0, 0, 1, 9, 0, 1]);
  varied.writeUInt16LE(1, control + 4);
  assert.equal(gifFrameEnds(varied)[0], 10, 'sub-20ms delays match the FFmpeg demuxer default');
  assert.throws(() => gifFrameEnds(varied.subarray(0, control + 10)), /Invalid GIF/);
  const m = { id: 'g', path: gif, name: 'anim.gif', ...(await probe(gif)) };
  assert.equal(m.type, 'image', 'a GIF is a picture in the library');
  const clip = { volume: 1, muted: false, filter: 'none', adjust: {}, effects: [], transition: null, speed: 1 };
  const project = {
    name: 'gif', width: 320, height: 180, fps: 30, background: '#000000', media: [m],
    videoClips: [{ ...clip, id: 'v', mediaId: 'g', in: 0, out: 3 }],
    overlayClips: [{ ...clip, id: 'o', mediaId: 'g', start: 0.5, in: 0, out: 2, transform: { scale: 0.4, x: 0.25, y: -0.25 } }],
    textClips: [], audioClips: [],
  };
  const out = path.join(dir, 'out.mp4');
  await runExport(project, out, () => {}).promise;
  const info = await probe(out);
  assert.ok(Math.abs(info.duration - 3) < 0.15, `duration ${info.duration}`);
  // The GIF plays and loops: black, white, black again (a corner of the main-track picture, away from the overlay).
  const px = (t) => execFileSync(ffmpegPath, ['-v', 'error', '-ss', String(t), '-i', out, '-frames:v', '1', '-vf', 'crop=4:4:20:150', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'])[5];
  const seen = [0.2, 0.75, 1.2, 1.75].map(px);
  assert.ok(seen[0] < 60 && seen[1] > 190 && seen[2] < 60 && seen[3] > 190, `the GIF animates and loops (${seen})`);
  const { runEditorMediaJob } = require('../../../electron/agents/editorMedia.cjs');
  const frozen = await runEditorMediaJob({ action: 'frame', item: m, at: 3.75 }, {
    cacheDir: dir, probeAll: files => Promise.all(files.map(async path => ({ ...await probe(path), path }))),
  });
  assert.equal(path.extname(frozen.path), '.png');
  const still = execFileSync(ffmpegPath, ['-v', 'error', '-i', frozen.path, '-frames:v', '1', '-vf', 'scale=1:1', '-pix_fmt', 'gray', '-f', 'rawvideo', '-']);
  assert.ok(still[0] > 190, 'a freeze beyond the first GIF cycle captures the displayed white frame');
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('GIF OK');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
