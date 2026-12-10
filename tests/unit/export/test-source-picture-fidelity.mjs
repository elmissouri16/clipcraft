import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import ff from '../../../electron/media/ffmpeg.cjs';
import fx from '../../../electron/export/fxjobs.cjs';
import { ProjectPersistence } from '../../../electron/project/persistence.cjs';
import { refreshSizes } from '../../../electron/project/projectfile.cjs';
import { historyReducer } from '../../../src/state/store.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipcraft-source-picture-'));
const file = name => path.join(dir, name);
const run = (...args) => execFileSync(ff.ffmpegPath, ['-v', 'error', '-y', ...args], { maxBuffer: 8 * 1024 * 1024 });
const fixture = async name => ({ id: 'm', path: file(name), ...await ff.probe(file(name)) });
const clip = { id: 'clip', mediaId: 'm', in: 0, out: 1 };
const gap = { id: 'gap', gap: true, in: 0, out: 1 };
const makeProject = (media, edits = {}) => ({
  width: 160, height: 90, fps: 10, background: '#ffffff', export: { crf: 0 },
  media: media ? [media] : [], videoClips: [clip], overlayClips: [], audioClips: [], textClips: [], ...edits,
});
function render(project, name, time = 0.2) {
  const target = file('export-' + name + '.mp4');
  run(...ff.buildExportArgs(project, target, { encoder: 'libx264' }).args);
  return run('-ss', String(time), '-i', target, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-');
}
const rgb = (frame, x, y = 45) => [...frame.subarray((160 * y + x) * 3, (160 * y + x + 1) * 3)];
const near = (actual, expected) => assert.ok(actual.every((c, i) => Math.abs(c - expected[i]) < 8),
  'pixel ' + actual + ' should match ' + expected);

const jobs = new fx.FxJobs();
async function effectSegment(project, from, to) {
  const job = jobs.begin(project, { kind: 'clip', track: 'video', clipId: 'clip', from, to });
  for (let frame = 0; frame < job.frames; frame++) {
    await jobs.write(job.id, await jobs.read(job.id));
  }
  await jobs.end(job.id);
  const c = project.videoClips[0];
  return jobs.resolve({ ...project, videoClips: [{ ...c, videoOverride: {
    start: 0, end: (c.out - c.in) / (c.speed || 1), sourceIn: c.in, sourceSpeed: c.speed || 1,
    segments: [{ from, to, job: job.id }],
  } }] });
}

try {
  // Exposed canvas belongs to the project. Dimming or pixelating portrait
  // footage must leave the white side bars and fitted picture width intact.
  run('-f', 'lavfi', '-i', 'color=red:s=80x160:r=10:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file('portrait.mp4'));
  const portrait = await fixture('portrait.mp4');
  for (const dimensionsKnown of [true, false]) {
    const source = dimensionsKnown ? portrait : { ...portrait, width: 0, height: 0 };
    const picture = { ...clip, adjust: { brightness: -.5 }, effects: ['pixel'] };
    const frame = render(makeProject(source, { videoClips: [picture] }), 'letterbox-' + dimensionsKnown);
    near(rgb(frame, 45), [255, 255, 255]);
    near(rgb(frame, 80), [127, 0, 0]);
    near(rgb(frame, 115), [255, 255, 255]);
  }

  // A video frame stays visible until the next source timestamp, both on
  // fractional cuts and when a 13 fps source falls exactly on the output grid.
  run('-f', 'lavfi', '-i', "nullsrc=s=160x90:r=13:d=3,geq=lum='32+mod(N*37,170)':cb=128:cr=128",
    '-c:v', 'libx264', '-qp', '0', '-pix_fmt', 'yuv420p', file('source-clock.mp4'));
  const sourceClock = await fixture('source-clock.mp4');
  const allFrames = input => run('-i', input, '-an', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-');
  const original = allFrames(sourceClock.path), stride = 160 * 90 * 3;
  for (const [from, speed] of [[.3, 1], [3 / 13, 1], [.3, 1.25]]) {
    const target = file('source-clock-export.mp4');
    const project = makeProject(sourceClock, { fps: 13, videoClips: [{ ...clip, in: from, out: from + speed, speed }] });
    run(...ff.buildExportArgs(project, target, { encoder: 'libx264' }).args);
    const output = allFrames(target);
    for (let n = 0; n < 13; n++) {
      const held = Math.floor((from + n * speed / 13) * 13 + 1e-7);
      assert.ok(Math.abs(output[n * stride] - original[held * stride]) < 5, `frame ${n}, trim ${from}, speed ${speed} must hold source frame ${held}`);
    }
  }

  // A source twice the canvas dimensions has one native pixel per output pixel at 200%.
  run('-f', 'lavfi', '-i', "nullsrc=s=320x180,format=rgb24,geq=r='255*mod(X,2)':g='255*mod(X,2)':b='255*mod(X,2)'",
    '-frames:v', '1', file('stripes.png'));
  const stripes = await fixture('stripes.png');
  // The source file and fitted dimensions stay identical when an older photo
  // record learns its horizontal flip. Both kinds of cached effects must rerender.
  const cacheClips = [clip, { ...clip, id:'next', transition:{type:'fade',duration:.2} }];
  const cachePhoto = makeProject(stripes, {videoClips:cacheClips});
  for (const spec of [{kind:'clip',track:'video',clipId:'clip',from:0,to:.2}, {kind:'transition',clipId:'next'}]) {
    const settings = {...spec, cacheKey:'photo-orientation'};
    const job = jobs.begin(cachePhoto, settings);
    for (let i = 0; i < job.frames; i++) {
      const frame = await jobs.read(job.id);
      await jobs.write(job.id, frame.a || frame);
    }
    await jobs.end(job.id);
    assert.equal(jobs.begin(cachePhoto, settings).cached, true);
    const mirrored = jobs.begin({...cachePhoto, media:[{...stripes, orientation:2}]}, settings);
    assert.ok(!mirrored.cached, spec.kind + ' must decode the newly oriented photo');
    for (let i = 0; i < mirrored.frames; i++) {
      const frame = await jobs.read(mirrored.id);
      await jobs.write(mirrored.id, frame.a || frame);
    }
    await jobs.end(mirrored.id);
  }

  const zoom = makeProject(stripes, { videoClips: [{ ...clip, transform: { scale: 2 } }] });
  const contrast = frame => Math.abs(rgb(frame, 80)[0] - rgb(frame, 81)[0]);
  assert.ok(contrast(render(zoom, 'zoom')) > 235, 'native stripe contrast survives a static zoom');
  const animated = { ...zoom, motion: { clip: { s: [[0, 1], [.5, 2]], o: [[0, 1]],
    x: [[0, 0]], y: [[0, 0]], r: [[0, 0]] } } };
  near(rgb(render(animated, 'animated-fit', 0), 80), [128, 128, 128]);
  assert.ok(contrast(render(animated, 'animated-zoom', .7)) > 230, 'keyframed zoom retains detail');
  const baked = await effectSegment(zoom, .3, .7);
  for (const t of [.2, .4]) assert.ok(contrast(render(baked, 'effect-zoom', t)) > 235, 'effect and source retain detail');

  run('-f', 'lavfi', '-i', 'color=white:s=120x90:r=10:d=1', '-vf', 'setsar=4/3', '-c:v', 'libx264', file('wide.mp4'));
  const wide = await fixture('wide.mp4');
  assert.deepEqual([wide.width, wide.height], [160, 90]);
  const old = { ...wide, width: 120 };
  delete old.sampleAspectRatio;
  const refreshed = JSON.parse(await refreshSizes(JSON.stringify({ media: [old] }), ff.probe)).media[0];
  assert.equal(refreshed.width, 160);
  for (const c of [clip, { ...clip, transform: { scale: 1, x: .01 } }]) {
    const frame = render(makeProject(wide, { background: '#000000', videoClips: [c] }), 'wide');
    near(rgb(frame, 5), [255, 255, 255]);
  }

  run('-f', 'lavfi', '-i', "color=red:s=160x90:r=10:d=1,format=rgba,geq=r=255:g=0:b=0:a='if(gt(X,80),255,0)'",
    '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-auto-alt-ref', '0', file('alpha.webm'));
  const alpha = await fixture('alpha.webm');
  assert.equal(alpha.hasAlpha, true);
  const legacy = { ...alpha };
  delete legacy.hasAlpha;
  const overlay = makeProject(alpha, { videoClips: [gap], overlayClips: [{ ...clip, start: 0 }] });
  const segment = await effectSegment(makeProject(alpha), .3, .7);
  for (const [i, [p, t]] of [[makeProject(alpha), .2], [makeProject(legacy), .2], [overlay, .2], [segment, .2], [segment, .4]].entries()) {
    const frame = render(p, 'alpha-' + i, t);
    near(rgb(frame, 40), [255, 255, 255]);
    near(rgb(frame, 120), [255, 0, 0]);
  }

  // The HTML player selects the default video even when a larger stream is first in the file.
  run('-f', 'lavfi', '-i', 'color=red:s=256x144:r=10:d=1', '-f', 'lavfi', '-i', 'color=blue:s=160x90:r=10:d=1',
    '-map', '0:v', '-map', '1:v', '-c:v', 'libx264', '-disposition:v:0', '0', '-disposition:v:1', 'default', file('two.mp4'));
  const multi = await fixture('two.mp4');
  assert.deepEqual([multi.videoStream, multi.width, multi.height], [1, 160, 90]);
  for (const [i, project] of [makeProject(multi), makeProject(multi, { videoClips: [gap], overlayClips: [{ ...clip, start: 0 }] }),
    await effectSegment(makeProject(multi), .3, .7)].entries()) {
    near(rgb(render(project, 'default-' + i, .2), 80), [0, 0, 255]);
    if (i === 2) near(rgb(render(project, 'default-effect', .5), 80), [0, 0, 255]);
  }
  const { videoStream, ...previous } = multi;
  const oldProject = makeProject({ ...previous, width: 256, height: 144 });
  const reopened = JSON.parse(await refreshSizes(JSON.stringify(oldProject), ff.probe));
  assert.deepEqual([reopened.media[0].videoStream, reopened.media[0].width, reopened.media[0].height], [1, 160, 90]);

  const background = render(makeProject(null, { background: '#ff0000', videoClips: [gap] }), 'color');
  near(rgb(background, 80), [255, 0, 0]);

  const gifPixels = Buffer.alloc(160 * 90 * 6);
  for (let pixel = 0; pixel < 160 * 90; pixel++) {
    gifPixels[pixel * 3] = 255;
    gifPixels[(160 * 90 + pixel) * 3 + 2] = 255;
  }
  execFileSync(ff.ffmpegPath, ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', '160x90',
    '-framerate', '1', '-i', '-', '-loop', '0', '-final_delay', '100', file('colors.gif')], { input: gifPixels });
  const gif = await fixture('colors.gif');
  const slots = new ProjectPersistence();
  try {
    const oldGif = { ...gif, id: 'gif' };
    delete oldGif.animationFrames;
    delete oldGif.animationDuration;
    const autosaved = makeProject(old, { id: 'legacy', media: [old, oldGif, { ...legacy, id: 'alpha' }] });
    const root = file('slots');
    await slots.writeSlot(root, { id: autosaved.id, projectJson: JSON.stringify(autosaved), updatedAt: 1 });
    const { slot } = await slots.readSlot(root, autosaved.id, dir);
    const [slotVideo, slotGif, slotAlpha] = slot.project.media;
    assert.equal(slotVideo.width, 160);
    assert.equal(slotVideo.sampleAspectRatio, 4 / 3);
    assert.deepEqual([slotGif.animationFrames, slotGif.animationDuration], [2, 2]);
    assert.equal(slotAlpha.hasAlpha, true);
  } finally {
    await slots.close();
  }
  const full = makeProject(gif, { videoClips: [{ ...clip, out: 2 }] });
  const split = historyReducer({ present: full, past: [], future: [] },
    { type: 'split', track: 'video', id: 'clip', t: 1, newId: 'right' }).present;
  const reference = rgb(render(full, 'unsplit-gif', 1.2), 80);
  assert.ok(reference[2] > 200 && reference[0] < 16, 'reference GIF turns blue at one second');
  near(rgb(render(split, 'split-gif', 1.2), 80), reference);
  // Split during the first held frame; the color must still change on the original clock.
  const held = historyReducer({ present: full, past: [], future: [] },
    { type: 'split', track: 'video', id: 'clip', t: .45, newId: 'later' }).present;
  for (const t of [.6, .9, 1, 1.1]) near(rgb(render(held, 'held-gif', t), 80), rgb(render(full, 'whole-gif', t), 80));
  const repeated = makeProject(gif, { videoClips: [{ ...clip, in: 2.4, out: 3.9 }] });
  const repeatedEffect = await effectSegment(repeated, .3, .9);
  for (const t of [.1, .4, .7, 1.1]) near(rgb(render(repeatedEffect, 'ranged-gif', t), 80),
    rgb(render(full, 'full-gif', t + .4), 80));
  const loop = makeProject(gif, { videoClips: [{ ...clip, in: 3, out: 4 }] });
  const gifFx = await effectSegment(loop, .3, .7);
  for (const t of [.2, .4]) near(rgb(render(gifFx, 'effect-gif', t), 80), reference);
  console.log('Native and effect renders preserve source detail, display aspect, alpha, animated GIF phase and gap color.');
} finally {
  jobs.clear();
  fs.rmSync(dir, { recursive: true, force: true });
}
