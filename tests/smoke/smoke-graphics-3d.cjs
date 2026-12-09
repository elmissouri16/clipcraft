const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function fixtureGLB(file, texture, external = false, animated = false) {
  const points = [-.5, 0, 0, .5, 0, 0, 0, 1, 0];
  const uvs = [0, 0, 1, 0, .5, 1];
  const positionsSize = points.length * 4, uvsSize = uvs.length * 4, textureOffset = positionsSize + uvsSize;
  const motionOffset = Math.ceil((textureOffset + texture.length) / 4) * 4;
  const motion = animated ? [0, 1, 0, 0, 0, 0, .8, 0, 0, 0, 0, 1.2, 0, 0] : [];
  const bin = Buffer.alloc(motionOffset + motion.length * 4);
  points.forEach((value, i) => bin.writeFloatLE(value, i * 4));
  uvs.forEach((value, i) => bin.writeFloatLE(value, positionsSize + i * 4));
  texture.copy(bin, textureOffset);
  motion.forEach((value, i) => bin.writeFloatLE(value, motionOffset + i * 4));
  const asset = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name: 'Triangle' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 }] }],
    materials: [{ doubleSided: true, pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0 } }],
    textures: [{ source: 0 }],
    images: [external ? { uri: 'external.png' } : { mimeType: 'image/png', bufferView: 2 }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteLength: positionsSize, target: 34962 },
      { buffer: 0, byteOffset: positionsSize, byteLength: uvsSize, target: 34962 },
      { buffer: 0, byteOffset: textureOffset, byteLength: texture.length }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-.5, 0, 0], max: [.5, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' }] };
  if (animated) {
    asset.bufferViews.push(...[8, 24, 24].map((length, i) => ({
      buffer: 0, byteOffset: motionOffset + (i ? 8 + (i - 1) * 24 : 0), byteLength: length,
    })));
    asset.accessors.push({ bufferView: 3, componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [1] },
      ...[4, 5].map(bufferView => ({ bufferView, componentType: 5126, count: 2, type: 'VEC3' })));
    asset.animations = ['Lift', 'Sweep'].map((name, i) => ({ name,
      samplers: [{ input: 2, output: 3 + i, interpolation: 'LINEAR' }],
      channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }],
    }));
  }
  const content = JSON.stringify(asset);
  const json = Buffer.from(content.padEnd(Math.ceil(Buffer.byteLength(content) / 4) * 4));
  const head = Buffer.alloc(20), chunk = Buffer.alloc(8);
  head.write('glTF'); head.writeUInt32LE(2, 4); head.writeUInt32LE(28 + json.length + bin.length, 8);
  head.writeUInt32LE(json.length, 12); head.write('JSON', 16);
  chunk.writeUInt32LE(bin.length); chunk.write('BIN\0', 4);
  fs.writeFileSync(file, Buffer.concat([head, json, chunk, bin]));
}

module.exports = async (win, app, dir) => {
  const { ffmpegPath, probe } = require('../../electron/media/ffmpeg.cjs');
  const { bakeScene, inspectModel } = require('../../electron/graphics/scene3d.cjs');
  const { createLiveGraphic } = require('../../electron/graphics/render.cjs');
  const { normalizeScene3d } = require('../../shared/scene3d.mjs');
  const { dialog, nativeImage, webContents } = require('electron');
  const q = js => win.webContents.executeJavaScript(js);
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async js => { for (let i = 0; i < 400; i++) { if (await q(js)) return; await wait(40); } throw Error('Timeout: ' + js); };
  const report = { checks: [] };
  const check = (label, value) => { assert.ok(value, label); report.checks.push(label); };
  const ground = { id: 'ground', shape: 'box', body: 'fixed', visible: false, size: [30, .2, 50], position: [0, -.1, 0] };
  const ball = { camera: { position: [4, 2.8, 7], target: [0, 1.5, 0] }, objects: [ground,
    { id: 'ball', shape: 'sphere', body: 'dynamic', size: [1, 1, 1], position: [0, 3, 0], bounce: .78, color: '#175dff' }] };
  const car = { camera: { position: [8, 7, 12], target: [0, 1, 4], orbit: -15 },
    objects: [{ ...ground, visible: true, color: '#465b68' },
      { id: 'ramp', shape: 'box', body: 'fixed', position: [0, -.08, 4], rotation: [-10, 0, 0], size: [4, .18, 3], color: '#9caab3' },
      { id: 'car', shape: 'car', position: [0, .6, 0], color: '#f55222', controls: [
        { at: 0, throttle: .85 }, { at: 1.45, throttle: .5, steer: .2 }, { at: 1.9, brake: 1 },
      ] }] };
  try {
    const pose = (bake, sec) => Array.from(bake.poses.slice(Math.round(sec * 120) * 7, Math.round(sec * 120) * 7 + 3));
    const bouncing = await bakeScene(normalizeScene3d(ball), 2.5), driving = await bakeScene(normalizeScene3d(car), 2.5);
    report.physics = { ball: [0, .5, .75, 1.25].map(t => pose(bouncing, t)), car: [0, .75, 1.5, 2.45].map(t => pose(driving, t)) };
    check('the ball falls, collides with the floor, and rebounds', pose(bouncing, .5)[1] < 2 && pose(bouncing, 1.25)[1] > pose(bouncing, .75)[1] + .3);
    check('the simulated car moves under throttle and produces wheel travel', Math.abs(pose(driving, 2.45)[2]) > 2 && driving.wheels.some(n => Math.abs(n) > .5));
    const driftCar = { ...car, objects: car.objects.map(object => object.id !== 'car' ? object : { ...object,
      vehicle: { frontGrip: 2.4, rearGrip: .65 }, controls: object.controls.map((cue, i) => i === 1 ? { ...cue, handbrake: .9 } : cue) }) };
    const drift = await bakeScene(normalizeScene3d(driftCar), 2.5);
    check('per-axle grip and the rear handbrake change the measured car trajectory', Math.abs(pose(drift, 2.45)[2] - pose(driving, 2.45)[2]) > .2);

    const modelFile = path.join(dir, 'triangle.glb');
    const texture = nativeImage.createFromBitmap(Buffer.from([12, 130, 255, 255]), { width: 1, height: 1 }).toPNG();
    fixtureGLB(modelFile, texture);
    check('a local self-contained GLB is accepted', (await inspectModel(modelFile)).size > 80);
    const external = path.join(dir, 'external-texture.glb');
    fixtureGLB(external, texture, true);
    await assert.rejects(inspectModel(external), /External files and URLs/);
    check('a GLB that references another file is rejected', true);
    const oversized = Buffer.from(texture);
    oversized.writeUInt32BE(8192, 16);
    const oversizedModel = path.join(dir, 'oversized-texture.glb');
    fixtureGLB(oversizedModel, oversized);
    await assert.rejects(inspectModel(oversizedModel), /textures exceed/);
    check('oversized textures are refused before decoding', true);
    const animatedModel = path.join(dir, 'animated.glb');
    fixtureGLB(animatedModel, texture, false, true);
    const animations = (await inspectModel(animatedModel)).animations;
    check('GLB inspection lists the actual clips and their durations', animations.map(clip => `${clip.name}:${clip.duration}`).join(',') === 'Lift:1,Sweep:1');
    const background = path.join(dir, 'background.mp4');
    execFileSync(ffmpegPath, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x123825:s=480x270:r=24:d=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', background]);
    const fixture = { id: '3d-smoke', name: 'Three-dimensional graphics', width: 480, height: 270, ratio: '16:9', fps: 24,
      media: [{ ...await probe(background), id: 'background', path: background, name: 'Background' },
        { id: 'triangle', type: 'model', path: modelFile, name: 'Triangle' },
        { id: 'animated', type: 'model', path: animatedModel, name: 'Animated triangle', animations }],
      videoClips: [{ id: 'bg', mediaId: 'background', in: 0, out: 6, speed: 1 }], overlayClips: [] };
    win.setContentSize(1360, 900); win.show();
    await until('!!window.__fve && !!document.querySelector(".home-frame-card")');
    await q('document.querySelector(".home-frame-card").click()');
    await until('!!document.querySelector(".topbar")');
    await q('document.querySelector(".welcome-go")?.click()');
    await q(`window.__fve.load(${JSON.stringify(fixture)})`);
    await wait(350);
    await q(`(async()=>{const {createToolRunner}=await import('/src/features/agent/tools.js');
      window.sceneTools=createToolRunner({getProject:()=>window.__fve.rawProject(),dispatch:window.__fve.dispatch,
      settle:()=>new Promise(r=>setTimeout(r,60)),api:window.api,requestId:'scene-tests'});
    })()`);
    const tool = (name, args) => q(`window.sceneTools.run(${JSON.stringify(name)},${JSON.stringify(args)})`);
    ball.objects.push({ id: 'imported', shape: 'model', model_id: 'triangle', position: [1.4, .6, 0], size: [.8, .8, .8] });
    const a = await tool('add_3d_graphic', { scene: ball, duration_sec: 2.5, name: 'Bouncing ball' });
    assert.ok(a.ok, a.error);
    const b = await tool('add_3d_graphic', { scene: car, duration_sec: 2.5, start_sec: 3, name: 'Driving car' });
    assert.ok(b.ok, b.error);
    const svg = await tool('add_graphic', { duration_sec: .5, start_sec: 2.5, name: 'SVG mix',
      code: 'export default ({width,height}) => `<svg viewBox="0 0 ${width} ${height}"><circle fill="#ffcc88" cx="30" cy="30" r="18"/></svg>`' });
    assert.ok(svg.ok, svg.error);
    check('the real editor renders and places both 3D scenes and an SVG on the same timeline', a.frames.length && b.frames.length && svg.frames.length);

    const animated = { camera: { position: [0, .25, 5], target: [0, 0, 0] },
      objects: [{ id: 'acting', shape: 'model', model_id: 'animated', animation: { clip: 'Sweep', start: .1, end: .6, loop: false } }] };
    const liveReq = { owner: 'smoke-recovery', renderer: 'three', inputs: { scene: animated },
      model_refs: [{ id: 'animated', path: animatedModel }], width: 480, height: 270, fps: 24, duration_sec: 1.5 };
    const opened = await q(`window.api.openLiveGraphic(${JSON.stringify(liveReq)})`);
    assert.ok(opened.ok, opened.error);
    const request = (frame, scene = animated) => q(`window.api.drawLiveGraphic(${JSON.stringify({ owner: liveReq.owner, frame, frames: 36, side: 480, inputs: { scene } })})`);
    try {
      const first = await request(0), moved = await request(14), held = await request(33);
      assert.ok(first.ok && moved.ok && held.ok, first.error || moved.error || held.error);
      check('a named animation applies source trim and holds its last pose without looping', first.image !== moved.image && moved.image === held.image);
      const lift = await request(14, { ...animated, objects: [{ ...animated.objects[0], animation: { clip: 'Lift' } }] });
      check('selecting a different GLB animation changes the pictured pose', lift.ok && lift.image !== moved.image);
      webContents.fromId(lift.session).forcefullyCrashRenderer();
      const recovered = await request(14);
      check('a real crashed 3D preview reopens under the same owner and recovers the correct frame',
        recovered.ok && recovered.session !== lift.session && recovered.image === moved.image);
    } finally { await q(`window.api.closeLiveGraphic(${JSON.stringify(liveReq.owner)})`); }

    const beforeReview = await q('JSON.stringify(window.__fve.rawProject().overlayClips)');
    const outOfFrame = { ...animated, objects: [{ ...animated.objects[0], position: [18, 0, 0] }] };
    const { AgentFrames } = require('../../electron/agents/agentFrames.cjs');
    const addRendered = AgentFrames.prototype.addRendered;
    const draftPictures = new Map();
    AgentFrames.prototype.addRendered = function (...args) {
      const frame = addRendered.apply(this, args);
      draftPictures.set(frame.id, nativeImage.createFromBuffer(args[1]));
      return frame;
    };
    let badDraft;
    try { badDraft = await tool('preview_3d_graphic', { scene: outOfFrame, duration_sec: 1.5, start_sec: 5.5 }); }
    finally { AgentFrames.prototype.addRendered = addRendered; }
    assert.ok(badDraft.ok, badDraft.error);
    const picture = draftPictures.get(badDraft.frames[0].id);
    const [blue, green, red] = picture.crop({ x: 100, y: 100, width: 1, height: 1 }).toBitmap();
    report.draftBackgroundRGB = [red, green, blue];
    check('draft frames use the real footage under the proposed graphic', green > red + 24 && green > blue + 10);
    check('draft review flags a subject outside the frame and leaves the timeline untouched',
      badDraft.framing_warnings.some(warning => warning.issue === 'out_of_frame') && beforeReview === await q('JSON.stringify(window.__fve.rawProject().overlayClips)'));
    const goodDraft = await tool('preview_3d_graphic', { draft_id: badDraft.draft_id,
      patch: { camera: { follow: 'acting', keyframes: [{ at: 1.25, position: [1, .35, 5], target: [.3, 0, 0] }] },
        light: { environment: 'studio', shadows: true }, objects: [{ id: 'acting', position: [0, 0, 0] }] } });
    assert.ok(goodDraft.ok, goodDraft.error);
    check('a small draft patch fixes framing and returns a single composed contact sheet', !!goodDraft.sheet_id && !goodDraft.framing_warnings.length);
    const reviewedModel = fs.readFileSync(animatedModel);
    const changedModel = Buffer.from(reviewedModel);
    const nameAt = changedModel.indexOf('"Lift"');
    assert.ok(nameAt >= 20);
    changedModel.write('"LIFT"', nameAt);
    try {
      fs.writeFileSync(animatedModel, changedModel);
      const changed = await tool('add_3d_graphic', { draft_id: goodDraft.draft_id });
      check('a reviewed draft refuses a changed model file', /linked GLB changed/.test(changed.error));
    } finally { fs.writeFileSync(animatedModel, reviewedModel); }
    const detail = await tool('add_3d_graphic', { name: 'Animated detail', draft_id: goodDraft.draft_id });
    assert.ok(detail.ok, detail.error);
    check('committing the reviewed draft performs one placement with no duplicate sample images',
      detail.clip_id && !detail.frames.length && (await q('window.__fve.rawProject().overlayClips.length')) === 4);
    const stale = await tool('add_3d_graphic', { draft_id: goodDraft.draft_id });
    check('a reviewed draft cannot be committed against a changed timeline', /project changed/.test(stale.error));
    const canceled = await q(`(async()=>{const pending=window.api.agentPreview3dGraphic({
      project:window.__fve.rawProject(),requestId:'cancel-scene-review',inputs:{scene:${JSON.stringify(animated)}},
      model_refs:[{id:'animated',path:${JSON.stringify(animatedModel)}}],duration_sec:1.5,start_sec:5.5});
      await new Promise(r=>setTimeout(r,40));await window.api.agentCancel('cancel-scene-review');return await pending;
    })()`);
    check('canceling 3D review leaves the timeline and temporary media clean',
      canceled.canceled && !(await q('window.__fve.rawProject().overlayClips.length!==4')) &&
      !fs.readdirSync(path.join(dir, 'media-cache-test')).some(name => name.startsWith('scene-review-')));

    await q(`window.__fve.select({track:'overlay', id:${JSON.stringify(detail.clip_id)}})`);
    await until(`document.querySelector('select[aria-label="Model animation"]')?.value==="1"`);
    check('the Graphic inspector exposes the selected animation, camera follow and lighting',
      await q(`document.querySelector('select[aria-label="Follow object"]').value==="acting" && document.querySelector('input[aria-label="Shadows"]').checked`));
    await q('[...document.querySelectorAll("[data-graphic-renderer=three] button")].find(b=>b.textContent==="Preview model").click()');
    await until(`document.querySelector('img[alt="3D model preview of Animated triangle"]')?.naturalWidth>0`);
    check('the model inspector shows an actual GLB preview', true);

    const p = await q('window.__fve.rawProject()');
    const item = p.media.find(i => i.id === a.media_id), carItem = p.media.find(i => i.id === b.media_id);
    const snapshot = async at => q(`window.api.renderGraphicStill(${JSON.stringify({ renderer: 'three', inputs: item.graphic.inputs,
      model_refs: [{ id: 'triangle', path: modelFile }], width: 480, height: 270, fps: 24, duration_sec: 2.5, at })})`);
    const early = await snapshot(.25);
    const late = await snapshot(1.25);
    assert.ok(early.ok && late.ok, early.error || late.error);
    const pixels = nativeImage.createFromPath(early.file).toBitmap();
    check('the live still has visible 3D pixels and a transparent background', pixels[3] === 0 && pixels.some((n, i) => i % 4 === 3 && n === 255));
    check('the embedded GLB texture is visible in the render', pixels.some((n, i) => i % 4 === 0 && n < 80 && pixels[i + 2] > 180 && pixels[i + 3] === 255));
    const live = createLiveGraphic({ renderer: 'three', inputs: item.graphic.inputs,
      models: [{ id: 'triangle', bytes: (await inspectModel(modelFile)).bytes }], width: 480, height: 270, fps: 24, frames: 60 });
    const frame = at => live.frame({ frame: at, frames: 60, inputs: item.graphic.inputs, side: 480 });
    try {
      const first = (await frame(6)).image;
      const later = (await frame(30)).image;
      check('uncached live seeks replay the same frame in any order', first !== later && first === (await frame(6)).image);
      const decode = args => execFileSync(ffmpegPath, ['-v', 'error', ...args, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-']);
      const png = decode(['-i', early.file]);
      const mov = decode(['-i', item.path, '-vf', 'select=eq(n\\,6)']);
      check('live still pixels match the lossless export frame', png.length === mov.length && png.every((n, i) => Math.abs(n - mov[i]) <= 1));
    } finally { live.close(); }
    fs.copyFileSync(early.file, path.join(dir, 'ball.png'));
    fs.copyFileSync(late.file, path.join(dir, 'bounce.png'));
    fs.copyFileSync(carItem.path, path.join(dir, 'car-alpha.mov'));

    await q(`window.__fve.select({track:'overlay', id:${JSON.stringify(a.clip_id)}})`);
    await until('!!document.querySelector("[data-graphic-renderer=three]")');
    await q(`(()=>{const e=document.querySelector('input[aria-label="Camera orbit (degrees)"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'35');
      e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await until(`window.__fve.rawProject().media.find(i=>i.id===window.__fve.rawProject().overlayClips.find(c=>c.id===${JSON.stringify(a.clip_id)}).mediaId).graphic.inputs.scene.camera.orbit===35`);
    await q('window.__fve.dispatch({type:"undo"})');
    await until(`window.__fve.rawProject().overlayClips.find(c=>c.id===${JSON.stringify(a.clip_id)}).mediaId===${JSON.stringify(a.media_id)}`);
    check('the Graphic inspector redraws the scene and one Undo restores the original camera', true);
    const scene = (await tool('get_3d_graphic', { clip_id: a.clip_id })).scene;
    const revised = await tool('edit_3d_graphic', { clip_id: a.clip_id, scene: { ...scene, camera: { ...scene.camera, orbit: -5 } } });
    check('CraftAI can revise the original 3D clip in place', revised.ok && revised.clip_id === a.clip_id);
    const openDialog = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [modelFile] });
    try {
      await q(`(()=>{const select = document.querySelector('[aria-label="Scene object"]');
        select.value = 'imported'; select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await q(`[...document.querySelectorAll('[data-graphic-renderer=three] button')].find(b => b.textContent === 'Import or relink GLB').click()`);
      const addedModel = `window.__fve.rawProject().media.find(m => m.type === 'model' && !['triangle','animated'].includes(m.id))`;
      await until(`!!(${addedModel})`);
      const id = (await q(addedModel)).id;
      await until(`window.__fve.rawProject().media.some(m => m.graphic?.inputs.scene?.objects.some(obj => obj.model_id === ${JSON.stringify(id)}))`);
      await q('window.__fve.dispatch({type:"undo"})');
      await until(`!(${addedModel})`);
      check('importing a GLB through the Graphic inspector and Undo update the scene and asset together', true);
    } finally { dialog.showOpenDialog = openDialog; }
    const { beginProjectBundle, prepareProjectBundle } = require('../../electron/export/projectBundle.cjs');
    const bundle = beginProjectBundle(dir, '3d-portable', 'mp4');
    await prepareProjectBundle(bundle, p, () => {}, async () => []);
    const portable = JSON.parse(fs.readFileSync(bundle.projectFile, 'utf8'));
    const glb = portable.media.find(m => m.id === 'triangle');
    check('editable project export keeps the referenced local GLB', glb?.path.endsWith('.glb') && fs.existsSync(path.join(bundle.dir, glb.path)));
    const saved = await q(`window.api.saveProjectAgent(JSON.stringify(window.__fve.rawProject()), ${JSON.stringify(path.join(dir, 'animated-detail.clipcraft.json'))})`);
    assert.ok(saved?.file, saved?.error || JSON.stringify(saved));
    const reopened = await q(`window.api.openProjectPath(${JSON.stringify(saved.file)})`);
    const document = JSON.parse(reopened.json);
    const savedScene = document.media.find(m => m.id === detail.media_id)?.graphic?.inputs.scene;
    check('a saved and reopened project preserves the animation, follow camera and lighting',
      savedScene?.objects[0].animation.clip === 'Sweep' && savedScene.camera.follow === 'acting' && savedScene.light.shadows);
    await q(`window.__fve.load(${JSON.stringify(document)})`);
    fs.unlinkSync(carItem.path);
    const out = await q('window.__fve.exportEvaluationMovie()');
    assert.ok(out.ok, out.error);
    const movie = await probe(out.file);
    check('the real editor exports the mixed project as an H.264 movie', movie.vcodec === 'h264' && movie.duration >= 5.9);
    check('export rebuilds an evicted 3D render from its saved scene', fs.existsSync(carItem.path));
    report.movie = out.file;
  } catch (error) {
    report.error = error.stack;
    fs.writeFileSync(path.join(dir, 'failure.png'), (await win.capturePage()).toPNG());
  }
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(report, null, 2));
  app.exit(report.error ? 1 : 0);
};
