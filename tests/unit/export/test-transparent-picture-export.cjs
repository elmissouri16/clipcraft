// A transparent picture on the main track (PNG/WebP logo, sticker) exports over the project background, as the
// preview shows it, at the same fitted size an opaque picture gets. Usage: node tests/unit/export/test-transparent-picture-export.cjs
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { execFileSync } = require('node:child_process');
const ff = require('../../../electron/media/ffmpeg.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipcraft-alpha-export-'));
(async () => {
  try {
    const px = (file, x, y) => { const raw = execFileSync(ff.ffmpegPath, ['-v', 'error', '-ss', '0.5', '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 22 }); const o = (y * 640 + x) * 3; return [raw[o], raw[o + 1], raw[o + 2]]; };
    const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 8);
    // 320x180, fully transparent except an opaque red 100x100 square in the middle; its hidden colour is black.
    const sources = { png: path.join(dir, 'logo.png'), webp: path.join(dir, 'logo.webp') };
    execFileSync(ff.ffmpegPath, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=black:s=320x180,format=rgba', '-vf', "geq=r='if(between(X,110,209)*between(Y,40,139),255,0)':g=0:b=0:a='if(between(X,110,209)*between(Y,40,139),255,0)'", '-frames:v', '1', sources.png]);
    try { execFileSync(ff.ffmpegPath, ['-v', 'error', '-y', '-i', sources.png, '-c:v', 'libwebp', '-lossless', '1', sources.webp]); } catch { delete sources.webp; }
    for (const [kind, file] of Object.entries(sources)) {
      const info = await ff.probe(file), out = path.join(dir, `${kind}.mp4`);
      const project = { width: 640, height: 360, fps: 10, background: '#ffffff', media: [{ id: 'p', path: file, ...info }], videoClips: [{ id: 'c', mediaId: 'p', in: 0, out: 1 }], overlayClips: [], audioClips: [], textClips: [] };
      execFileSync(ff.ffmpegPath, ff.buildExportArgs(project, out, { encoder: 'libx264' }).args.filter((a) => a !== '-progress' && a !== 'pipe:1'), { stdio: ['ignore', 'ignore', 'pipe'] });
      assert.ok(near(px(out, 5, 5), [255, 255, 255]), `${kind}: a transparent corner shows the background (${px(out, 5, 5)})`);
      assert.ok(near(px(out, 320, 180), [255, 0, 0]), `${kind}: the opaque square stays red (${px(out, 320, 180)})`);
      // Fitted 2x into 640x360: the square spans x 220..419, so x 215 is background and x 225 is red.
      assert.ok(near(px(out, 215, 180), [255, 255, 255]) && near(px(out, 225, 180), [255, 0, 0]), `${kind}: same fit as an opaque picture`);
    }
    // White stripes alternating with transparent red must average to neutral
    // gray over black. A straight-RGB resize makes the whole picture turn pink.
    const striped = Buffer.alloc(1280 * 720 * 4, Buffer.from([255, 255, 255, 255, 255, 0, 0, 0]));
    for (const [extension, track, cap] of [['png','main',640], ['mov','overlay',640], ['png','overlay',1280]]) {
      const file = path.join(dir, 'stripes.' + extension), out = path.join(dir, `reduced-${track}-${cap}.mp4`);
      execFileSync(ff.ffmpegPath, ['-v','error','-y','-f','rawvideo','-pix_fmt','rgba','-s','1280x720','-framerate','1','-i','-',
        '-frames:v','1', ...(extension === 'mov' ? ['-c:v','qtrle','-pix_fmt','argb'] : []), file], { input: striped });
      const pic = { id:'pic',mediaId:'m',start:0,in:0,out:1, ...(cap === 1280 ? {transform:{scale:.5}} : {}) };
      const project = { width:1280,height:720,fps:10,export:{outW:cap,outH:cap*9/16,outFps:10,crf:1},
        media:[{...await ff.probe(file),id:'m',path:file}], videoClips:track==='main'?[pic]:[{id:'gap',gap:true,in:0,out:1}],
        overlayClips:track==='overlay'?[pic]:[], audioClips:[],textClips:[] };
      execFileSync(ff.ffmpegPath, ff.buildExportArgs(project,out,{encoder:'libx264'}).args, { stdio:'ignore' });
      const color = execFileSync(ff.ffmpegPath, ['-v','error','-i',out,'-frames:v','1','-vf','format=rgb24,crop=1:1:iw/2:ih/2:exact=1','-f','rawvideo','-']);
      assert.ok(near([...color],[127,127,127]), `${track} ${extension} at ${cap}px: ${[...color]}`);
    }
    // A single fitted PNG can be held before the clip's motion. Timeline frames,
    // including late opacity/position changes, must equal a per-frame fit.
    {
      const media = { ...await ff.probe(sources.png), id: 'logo', path: sources.png };
      const clip = { id: 'moving', mediaId: 'logo', in: 0, out: 1, start: 0.125,
        keyframes: { x: [{ t: 0, v: 0 }, { t: 1, v: .35 }], opacity: [{ t: 0, v: .2 }, { t: 1, v: .9 }] } };
      const project = { width: 128, height: 72, fps: 12, media: [media],
        videoClips: [{ id: 'gap', gap: true, in: 0, out: 1.25 }], overlayClips: [clip], audioClips: [], textClips: [] };
      const { motionDataPinned } = await import('../../../src/features/timeline/track.js');
      project.motion = motionDataPinned(project);
      const raw = (item) => {
        const out = path.join(dir, 'fitted.png.mp4');
        const { args } = ff.buildExportArgs({ ...project, media: [item] }, out, { encoder: 'libx264' });
        execFileSync(ff.ffmpegPath, args, { stdio: 'ignore' });
        return execFileSync(ff.ffmpegPath, ['-v', 'error', '-i', out, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-']);
      };
      const held = raw(media), perFrame = raw({ ...media, container: '' });
      assert.deepEqual(held, perFrame, 'time-dependent opacity and movement must survive holding a fitted PNG');
      const stride = 128 * 72 * 4;
      assert.equal(held.length, stride * 15, 'the PNG retains its exact output frame grid');
      assert.notDeepEqual(held.subarray(3 * stride, 4 * stride), held.subarray(11 * stride, 12 * stride));
    }
    // A chroma matte must retain the original source coverage, including
    // hidden RGB and antialiased foreground. The last band is the key color.
    const keyed = path.join(dir, 'keyed.png');
    const bands = [[255, 0, 0, 0], [200, 0, 0, 100], [255, 0, 0, 255], [0, 255, 0, 255]];
    const rgba = Buffer.alloc(320 * 180 * 4);
    for (let i = 0; i < 320 * 180; i++) rgba.set(bands[Math.floor((i % 320) / 80)], i * 4);
    execFileSync(ff.ffmpegPath, ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', '320x180',
      '-i', '-', '-frames:v', '1', keyed], { input: rgba });
    const media = { ...await ff.probe(keyed), id: 'keyed', path: keyed };
    const clip = { id: 'picture', mediaId: media.id, in: 0, out: 1, chroma: { on: true, color: '#00ff00', intensity: 20, feather: 0, spill: 0 } };
    const expected = [[255, 255, 255], [233, 155, 155], [255, 0, 0], [255, 255, 255]];
    for (const track of ['main', 'overlay']) {
      const out = path.join(dir, `keyed-${track}.mp4`);
      const project = { width: 640, height: 360, fps: 10, background: '#ffffff', media: [media],
        videoClips: track === 'main' ? [clip] : [{ id: 'gap', gap: true, in: 0, out: 1 }],
        overlayClips: track === 'overlay' ? [{ ...clip, start: 0 }] : [], audioClips: [], textClips: [] };
      execFileSync(ff.ffmpegPath, ff.buildExportArgs(project, out, { encoder: 'libx264' }).args.filter(a => a !== '-progress' && a !== 'pipe:1'));
      expected.forEach((rgb, i) => {
        const color = px(out, 80 + i * 160, 180);
        assert.ok(near(color, rgb), `${track} chroma band ${i} exported ${color}, expected ${rgb}`);
      });
    }
    // Each supported key hue uses its own dominant channel for spill. The
    // low-tolerance exact key must disappear and the foreground must retain
    // its two other channels. Include HDR-independent, opaque RGB input.
    const { applyChromaKey } = await import('../../../src/features/preview/visual.js');
    const source = [[225, 150, 80], [200, 10, 245], [80, 180, 120], [255, 0, 0]];
    for (const [i, color] of ['#ff0000', '#00ff00', '#0000ff'].entries()) {
      const colors = source.map(c => c.map((_, j) => c[(j + 3 - i) % 3]));
      const file = path.join(dir, `spill-${i}.png`), out = path.join(dir, `spill-${i}.mp4`);
      for (let p = 0; p < 320 * 180; p++) rgba.set([...colors[Math.floor((p % 320) / 80)], 255], p * 4);
      execFileSync(ff.ffmpegPath, ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', '320x180',
        '-i', '-', '-frames:v', '1', file], { input: rgba });
      const chroma = { on: true, color, intensity: 1, feather: 0, spill: 100 };
      const project = { width: 640, height: 360, fps: 10, background: '#ffffff', media: [{ ...media, path: file }],
        videoClips: [{ ...clip, chroma }], overlayClips: [], audioClips: [], textClips: [] };
      execFileSync(ff.ffmpegPath, ff.buildExportArgs(project, out, { encoder: 'libx264' }).args.filter(a => a !== '-progress' && a !== 'pipe:1'));
      colors.forEach((rgb, j) => {
        const keyed = applyChromaKey(Uint8ClampedArray.from([...rgb, 255]), chroma);
        const expected = Array.from(keyed.slice(0, 3), v => Math.round(v * keyed[3] / 255 + 255 - keyed[3]));
        const actual = px(out, 80 + j * 160, 180);
        assert.ok(near(actual, expected), `${color} spill band ${j} exported ${actual}, expected ${expected}`);
      });
    }
    console.log(`transparent pictures export over the project background (${Object.keys(sources).join(', ')})`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
