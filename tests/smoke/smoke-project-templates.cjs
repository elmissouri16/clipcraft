const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { dialog, nativeImage } = require('electron');
const { ffmpegPath, probe } = require('../../electron/media/ffmpeg.cjs');
const ai = require('../../electron/agents/ai.cjs');
const settings = require('../../electron/system/settings.cjs');

module.exports = async (win, app, dir) => {
  const q = code => win.webContents.executeJavaScript(code);
  const read = () => q('window.__fve.rawProject()');
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async code => {
    for (const end = Date.now() + 15000; Date.now() < end; await wait(50)) if (await q(code)) return;
    throw Error('Timed out waiting for ' + code);
  };
  const click = selector => q(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const menu = async label => {
    await click('.project-menu-btn');
    const item = `[...document.querySelectorAll('.ctx-menu button')].find(b => b.textContent.trim() === ${JSON.stringify(label)})`;
    await until('!!(' + item + ')');
    await q(item + '.click()');
  };
  const change = (selector, value) => q(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', {bubbles: true}));
    input.dispatchEvent(new Event('change', {bubbles: true}));
  })()`);
  const goHome = async () => {
    await menu('Projects');
    await until('!!document.querySelector(".home-library-tabs")');
    await click('.home-library-tabs button:nth-child(2)');
    await until('!!document.querySelector(".home-template-card")');
    await wait(220);
  };
  const result = { checks: [] };
  const check = (condition, message) => { assert.ok(condition, message); result.checks.push(message); };
  const openDialog = dialog.showOpenDialog;
  const agentStep = ai.agentStep;
  let mcp;
  try {
    win.webContents.setBackgroundThrottling(false);
    const projectFile = path.join(dir, 'slideshow.clipcraft.json');
    const source = path.join(dir, 'landscape.png');
    const portrait = path.join(dir, 'portrait.png');
    for (const [file, width, height, color] of [[source, 320, 180, 'red'], [portrait, 180, 320, 'lime']]) {
      const img = Buffer.alloc(width * height * 4);
      for (let i = 0; i < img.length; i += 4) {
        img[i + (color === 'red' ? 2 : 1)] = 255;
        img[i + 3] = 255;
      }
      fs.writeFileSync(file, nativeImage.createFromBitmap(img, { width, height }).toPNG());
    }
    const sample = { id: 'sample', path: source, type: 'image', name: 'Landscape', width: 320, height: 180, orientation: 1 };
    const picture = id => ({ id, mediaId: sample.id, in: 0, out: 1, speed: 1, slot: true });
    const fixture = {
      id: 'template-smoke-source', name: 'Slideshow template', width: 320, height: 180, ratio: '16:9', fps: 24,
      media: [sample, { ...sample, id: 'unused', path: path.join(dir, 'unavailable.png') }], audioClips: [], effectClips: [],
      videoClips: Array.from({ length: 4 }, (_, index) => picture('picture-' + index)),
      overlayClips: [{ ...picture('overlay'), start: 1.5, transform: { x: 0.06, scale: 0.6 } }],
      textClips: [{ id: 'title', start: 0, duration: 1, text: 'Headline', size: 22, slot: true },
        { id: 'subtitle', start: 3, duration: 0.8, text: 'End title', size: 18, slot: true }],
    };
    Object.assign(fixture.videoClips[1], {
      in: 0.3, out: 1.3, transition: { type: 'fade', duration: 0.25, placement: 'cut' },
      keyframes: { scale: [{ t: 0.3, v: 1 }, { t: 1.2, v: 1.1 }] },
    });
    fs.writeFileSync(projectFile, JSON.stringify(fixture));
    dialog.showOpenDialog = async (_win, options) => ({
      canceled: false, filePaths: [options.filters?.some(filter => filter.extensions.includes('png')) ? portrait : projectFile],
    });

    await until('!!window.__fve && !!document.querySelector(".home-top")');
    await click('.home-actions .home-action');
    await until('window.__fve.rawProject().id === "template-smoke-source"');
    await wait(250);
    const duration = await q('window.__fve.duration()');
    await menu('Save as Template');
    await until('document.querySelectorAll(".template-candidate input:checked").length === 7');
    await change('.template-candidate:nth-of-type(3) input:not([type=checkbox])', 'Transition photo');
    await change('.template-candidate:nth-of-type(4) input:not([type=checkbox])', 'Overlay photo');
    await click('.project-template-modal button[type="submit"]');
    await until('!document.querySelector(".project-template-modal")');
    await goHome();
    fs.renameSync(source, source + '.moved');
    await click('.home-template-card .home-card-open');
    await until('document.querySelectorAll(".ts-field").length === 7');
    await wait(250);
    const starter = await read();
    check(starter.id !== fixture.id && starter.media[0].path !== source && fs.existsSync(starter.media[0].path),
      'Template opens from its managed photo after the original moves');
    check(starter.media.length === 1 && starter.videoClips.every(clip => clip.mediaId === 'sample'), 'Template copies shared timeline sources once and skips unused library items');
    const overlayField = await q(`[...document.querySelectorAll('.ts-field')].findIndex(field => field.querySelector('.ts-label')?.textContent === 'Overlay photo')`);
    check(overlayField >= 0, 'Custom field label persists');
    const replace = '.ts-field:nth-child(' + (overlayField + 1) + ') .ts-replace';
    await click(replace);
    await until('!!document.querySelector(".project-template-modal[open]")');
    await click('.project-template-modal .modal-actions button:nth-child(2)');
    await until('window.__fve.rawProject().overlayClips[0].mediaId !== "sample"');
    const edited = await read();
    const overlay = edited.overlayClips[0];
    check(edited.videoClips.every(clip => clip.mediaId === 'sample') && edited.media.length === 2,
      'Only the selected clip changes when it shares an asset');
    check(overlay.crop.t > 0.3 && overlay.crop.b > 0.3 && overlay.transform.scale === 0.6 &&
      overlay.start === 1.5 && overlay.out === 1 && await q('window.__fve.duration()') === duration,
    'Portrait crop preserves overlay geometry and timeline timing');
    await q('window.__fve.dispatch({type:"undo"})');
    await until('window.__fve.rawProject().media.length === 1');
    await q('window.__fve.dispatch({type:"redo"})');
    await until('window.__fve.rawProject().media.length === 2');
    result.checks.push('Photo import and replacement undo and redo together');

    await q('window.__fve.select(null); window.__fve.seek(1.8)');
    await until(`[...document.querySelectorAll('.stage img[src]')].some(img => img.complete && img.naturalWidth > 0 && new URL(img.src).pathname.endsWith('/portrait.png'))`);
    await wait(200);
    const point = await q(`(() => {
      const stage = document.querySelector('.stage').getBoundingClientRect();
      return { x: Math.floor(stage.x + stage.width * .75), y: Math.floor(stage.y + stage.height * .5), width: 1, height: 1 };
    })()`);
    const previewPixel = (await win.capturePage(point)).toBitmap();
    check(previewPixel[1] > 190 && previewPixel[2] < 80, 'The real preview fills the authored overlay width');

    await click('button[aria-label="Replace Transition photo"]');
    await change('.project-template-modal select', overlay.mediaId);
    await click('.project-template-modal .btn-primary');
    await until('window.__fve.rawProject().videoClips[1].mediaId !== "sample"');
    const updatedMain = (await read()).videoClips[1];
    const originalMain = starter.videoClips[1];
    check(updatedMain.in === originalMain.in && updatedMain.out === originalMain.out &&
      JSON.stringify(updatedMain.transition) === JSON.stringify(originalMain.transition) &&
      JSON.stringify(updatedMain.keyframes) === JSON.stringify(originalMain.keyframes) && (await read()).media.length === 2,
    'Reusing a project photo preserves source handles and animation without importing it again');
    await q('window.__fve.dispatch({type:"undo"})');
    await until('window.__fve.rawProject().videoClips[1].mediaId === "sample"');

    await q('window.__fve.dispatch({type:"delete",track:"overlay",id:"overlay"})');
    await until('document.querySelector(".ts-list").textContent.includes("Clip unavailable")');
    await q('window.__fve.dispatch({type:"undo"})');
    await until('window.__fve.rawProject().overlayClips.length === 1');
    result.checks.push('A deleted field reports the missing clip and recovers on undo');

    await q('window.__fve.dispatch({type:"setLayerState",track:"overlay",layer:0,patch:{locked:true}})');
    await until(`document.querySelector(${JSON.stringify(replace)}).disabled`);
    check((await read()).overlayClips[0].mediaId === overlay.mediaId, 'A locked field refuses replacement');
    await q('window.__fve.dispatch({type:"setLayerState",track:"overlay",layer:0,patch:{locked:false}})');
    await change('textarea[aria-label="Headline"]', 'Long title\n'.repeat(20).trim());
    await click('.ts-text-form button[type="submit"]');
    await until('!!document.querySelector(".template-overflow")');
    check((await read()).textClips[0].size === 22, 'Overflow warning appears in preview and title styling survives');
    await change('textarea[aria-label="Headline"]', 'New headline');
    await click('.ts-text-form button[type="submit"]');
    await until('window.__fve.rawProject().textClips[0].text === "New headline"');
    await goHome();
    await click('.home-template-card .home-card-open');
    await until(`!!document.querySelector('.topbar') && window.__fve.rawProject().id !== ${JSON.stringify(starter.id)}`);
    check((await read()).textClips[0].text === 'Headline' && (await read()).overlayClips[0].mediaId === 'sample',
      'A second project starts with the original template values');
    await wait(220);
    await goHome();
    await click('.home-template-card .home-card-x');
    await click('.project-template-modal .btn-danger');
    await until('!document.querySelector(".home-template-card")');
    await click('.home-library-tabs button:first-child');
    await q(`[...document.querySelectorAll('.home-recents .home-card-open')].at(1).click()`);
    await until(`window.__fve.rawProject().id === ${JSON.stringify(starter.id)}`);
    check((await read()).textClips[0].text === 'New headline' && (await read()).overlayClips[0].mediaId === overlay.mediaId &&
      fs.existsSync(starter.media[0].path), 'Template removal keeps the saved instance and its media');

    const exported = await q('window.__fve.exportNow()');
    check(exported.ok, 'The edited template exports through the real app');
    const output = path.join(dir, 'ui-export.mp4');
    const info = await probe(output);
    const rgb = execFileSync(ffmpegPath, ['-v', 'error', '-ss', '1.8', '-i', output, '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-']);
    const pixel = (x, y) => [...rgb.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)];
    // At x=240 the green overlay is visible only when the portrait has the authored landscape fit.
    const right = pixel(240, 90);
    const edge = pixel(20, 90);
    check(Math.abs(info.duration - duration) < 0.1 && right[1] > 190 && right[0] < 80 && edge[0] > 190,
      'Decoded MP4 retains the cropped overlay width and slideshow duration');

    await q(`[...document.querySelectorAll('.modal-actions button')].find(button => button.textContent.trim() === 'OK')?.click()`);
    const soundtrack = { id: 'music', name: 'Bossa Antigua - Kevin MacLeod.mp3', path: path.join(dir, 'missing.mp3'),
      type: 'audio', hasAudio: true, duration: 20 };
    const missingVideo = { id: 'missing-video', name: 'Fixed footage', path: path.join(dir, 'missing.mp4'),
      type: 'video', width: 320, height: 180, duration: 20, hasAudio: true };
    const placeholderSource = {
      ...fixture, id: 'template-placeholder-source', name: 'Placeholder slideshow',
      media: [{ ...sample, name: 'c8f60f1c6eb0ba0be1bc5faa-agent-frame.png' }, soundtrack, missingVideo],
      videoClips: fixture.videoClips.map((clip, index) => ({
        ...clip, slot: false, ...(index === 3 ? { mediaId: missingVideo.id } : {}),
      })),
      overlayClips: fixture.overlayClips.map(clip => ({ ...clip, slot: false })),
      audioClips: [{ id: 'sound', mediaId: soundtrack.id, start: 0, in: 10, out: 14, speed: 1 }],
      textClips: [],
    };
    await q(`window.alert = message => { window.placeholderNotice = message };
      window.__fve.load(${JSON.stringify(placeholderSource)})`);
    await wait(200);
    await menu('Save as Template');
    await until('!!document.querySelector(".template-photo-placeholders input")');
    check(await q('document.querySelector(".template-save-actions .btn-primary").disabled'), 'A fresh template has no preselected fields');
    await click('.template-photo-placeholders input');
    check(await q('document.querySelectorAll(".template-candidate input:checked").length === 4'),
      'One click selects all eligible photos for placeholders');
    await click('.template-save-actions .btn-primary');
    await until('!document.querySelector(".project-template-modal") && typeof window.placeholderNotice === "string"');
    check((await q('window.placeholderNotice')).includes(soundtrack.name), 'The save notice identifies the missing soundtrack');
    check((await read()).audioClips[0].mediaId === soundtrack.id &&
      (await read()).media.find(item => item.id === soundtrack.id).path === soundtrack.path,
    'Template saving leaves the open source project unchanged');

    await goHome();
    await click('.home-template-card .home-card-open');
    await until('document.querySelectorAll(".ts-field").length === 4');
    const filled = await read();
    const fields = filled.template.fields;
    const stills = filled.media.filter(item => item.type === 'image');
    check(stills.length === 5 && stills.every(item => item.templatePlaceholder && fs.existsSync(item.path)) &&
      fields.some(field => field.label === 'Photo 1') && filled.videoClips[3].mediaId === missingVideo.id,
    'The saved project uses generated stills for selected photos and missing fixed footage');
    const silent = filled.media.find(item => item.id === soundtrack.id);
    const slate = (await probe(stills[0].path));
    check(slate.width === 320 && slate.height === 180 && silent.templatePlaceholder &&
      (await probe(silent.path)).duration >= 14 && filled.audioClips[0].in === 10 && filled.audioClips[0].out === 14,
    'Placeholders preserve image aspect and the soundtrack trim range');
    await wait(300); // Allow the Home-to-editor project creation hooks to finish before exporting.
    const placeholderExport = await q('window.__fve.exportNow()');
    check(placeholderExport.ok, placeholderExport.error || 'The placeholder project exports without the original files');
    const wave = execFileSync(ffmpegPath, ['-v', 'error', '-i', output, '-map', '0:a:0', '-ac', '1', '-f', 's16le', '-']);
    check(wave.length > 0 && wave.every(byte => byte === 0) && Math.abs((await probe(output)).duration - duration) < 0.1,
      'The exported soundtrack is silent and the timeline duration is preserved');

    await q(`[...document.querySelectorAll('.modal-actions button')].find(button => button.textContent.trim() === 'OK')?.click()`);
    const backdrop = { ...sample, id: 'backdrop', name: 'Background #FF0000.png', path: path.join(dir, 'backdrop.png') };
    fs.copyFileSync(source + '.moved', backdrop.path);
    const pictureInput = { ...sample, id: 'portrait-input', width: 180, height: 320, path: portrait };
    const code = `export default function render({width,height,inputs,kit}) {
      const photo = kit.image(inputs.cards[0].portrait);
      return kit.svg` + '`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">' +
      '<image href="${photo?.href || \'\'}" width="${width/2}" height="${height}" preserveAspectRatio="none"/></svg>`' + ' }';
    const inputs = { cards: [{ portrait: pictureInput.id }] };
    const graphic = await q(`window.api.renderGraphic(${JSON.stringify({
      code, inputs, images: [{ id: pictureInput.id, path: pictureInput.path }], width: 320, height: 180, fps: 24, duration_sec: 1,
    })})`);
    check(graphic.ok, 'The source project renders an opening from a nested library image reference');
    const graphicSource = {
      ...fixture, id: 'template-with-graphic', name: 'Graphic template',
      media: [backdrop, pictureInput, {
        ...graphic.media, id: 'opening', name: 'Opening', fps: 24, path: graphic.file,
        proxy: graphic.preview, proxies: { high: graphic.preview, medium: graphic.preview, low: graphic.preview },
        graphic: { code, inputs, key: graphic.key },
      }],
      videoClips: [{ ...picture('background-clip'), mediaId: backdrop.id, out: 2, slot: false }],
      overlayClips: [
        { ...picture('opening-clip'), mediaId: 'opening', start: 0, slot: false },
        { ...picture('photo-clip'), mediaId: pictureInput.id, start: 1, slot: false },
      ],
      textClips: [],
    };
    await q(`window.__fve.load(${JSON.stringify(graphicSource)})`);
    await wait(200);
    await menu('Save as Template');
    await until('!!document.querySelector(".template-photo-placeholders input")');
    await click('.template-photo-placeholders input');
    check(await q('document.querySelectorAll(".template-candidate input:checked").length === 1 && !document.querySelector(".template-candidate input").checked'),
      'Bulk placeholders leave the generated scene background fixed');
    await click('.template-save-actions .btn-primary');
    await until('!document.querySelector(".project-template-modal")');
    const { id: templateId } = await q('window.api.listProjectTemplates().then(list => list.find(t => t.title === "Graphic template"))');
    const manifest = path.join(dir, 'project-templates', templateId, 'template.json');
    const bundle = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    const bundledGraphic = bundle.project.media.find(item => item.id === 'opening');
    const bundledPortrait = bundle.project.media.find(item => item.id === pictureInput.id);
    check(bundledPortrait.path !== portrait && fs.readFileSync(bundledPortrait.path).equals(fs.readFileSync(portrait)) &&
      bundle.project.overlayClips[1].mediaId !== pictureInput.id && fs.readFileSync(bundledGraphic.path).equals(fs.readFileSync(graphic.file)) &&
      fs.readFileSync(bundledGraphic.proxy).equals(fs.readFileSync(graphic.preview)),
    'The template owns the exact opening render, alpha preview, and original portrait independently of the photo slot');

    // Simulate a pre-fix template that kept the lossless render but lost its player copy.
    fs.rmSync(bundledGraphic.proxy);
    delete bundledGraphic.proxy;
    delete bundledGraphic.proxies;
    fs.writeFileSync(manifest, JSON.stringify(bundle));
    await goHome();
    await click('button[aria-label="Use template Graphic template"]');
    await until('window.__fve.rawProject().name === "Graphic template" && !!document.querySelector(".stage")');
    await q('window.__fve.seek(0.5)');
    await until(`[...document.querySelectorAll('.stage video[src]')].some(video => video.readyState >= 2 && new URL(video.src).pathname.endsWith('.preview.webm'))`);
    const reopenedGraphic = (await read()).media.find(item => item.id === 'opening');
    check(reopenedGraphic?.proxy && fs.existsSync(reopenedGraphic.proxy),
      'Opening an older template rebuilds the alpha preview without replacing its graphic');
    const stagePixels = await q(`(() => {
      const stage = document.querySelector('.stage').getBoundingClientRect();
      return [.25,.75].map(fraction => ({x:Math.floor(stage.x + stage.width * fraction),
        y:Math.floor(stage.y + stage.height * .5), width:1, height:1}));
    })()`);
    const leftPreview = (await win.capturePage(stagePixels[0])).toBitmap();
    const rightPreview = (await win.capturePage(stagePixels[1])).toBitmap();
    check(leftPreview[1] > 150 && leftPreview[2] < 100 && rightPreview[2] > 150 && rightPreview[1] < 100,
      'The reopened preview shows the portrait and the fixed backdrop through alpha');

    const timedGraphic = { code: 'export default ({ frame, frames, time }) => `<svg viewBox="0 0 320 180"><path fill="${frame === 13 && frames === 48 && time === 13/24 ? "lime" : "red"}" d="M0 0H160V180H0Z"/></svg>`',
      width: 320, height: 180, fps: 24, duration_sec: 2 };
    const timedStill = await q(`window.api.renderGraphicStill(${JSON.stringify({ ...timedGraphic, at: .51 })})`);
    assert.ok(timedStill.ok, timedStill.error);
    const stillImage = nativeImage.createFromPath(timedStill.file);
    const stillBitmap = stillImage.toBitmap();
    check(stillImage.getSize().width === 320 && stillImage.getSize().height === 180 &&
      stillBitmap[1] === 255 && stillBitmap[2] === 0 && stillBitmap[319 * 4 + 3] === 0 &&
      !fs.existsSync(path.join(dir, 'graphics', timedStill.key)),
    'A nonzero frozen frame preserves frame timing, full resolution and transparency without creating a video cache entry');

    const declaredCode = 'export const inputs = {cards:{type:"array",default:[],itemLabel:"name",items:{type:"object",fields:{portrait:{type:"image",label:"Portrait"}}}}};\n' + code;
    const declaredInputs = { cards: [{ name: 'First', portrait: pictureInput.id }, { name: 'Second', portrait: pictureInput.id }] };
    const declaredGraphic = await q(`window.api.renderGraphic(${JSON.stringify({
      code: declaredCode, inputs: declaredInputs, images: [{ id: pictureInput.id, path: portrait }],
      width: 320, height: 180, fps: 24, duration_sec: 1,
    })})`);
    assert.ok(declaredGraphic.ok);
    const { agentFrameKey } = require('../../electron/agents/editorMedia.cjs');
    const frozenPath = path.join(dir, agentFrameKey(declaredGraphic.file, fs.statSync(declaredGraphic.file), 0) + '-agent-frame.png');
    execFileSync(ffmpegPath, ['-v', 'error', '-i', declaredGraphic.file, '-frames:v', '1', frozenPath]);
    const frozenClip = { ...picture('legacy-freeze'), mediaId: 'frozen-card', start: 0, slot: false,
      layer: 0, transform: { x: 0.02 }, keyframes: { x: [{ t: 0, v: 0.02 }, { t: .9, v: 0.05 }] } };
    const photoFieldsSource = {
      ...graphicSource, id: 'template-graphic-photo-fields', name: 'Graphic photo fields', overlayClips: [frozenClip],
      textClips: [{ id: 'headline', start: 0, duration: 0.9, text: 'Original headline', size: 22, color: '#ffffff' }],
      media: [backdrop, pictureInput,
        { ...sample, id: 'frozen-card', name: 'Frozen card', path: frozenPath, origin: 'freeze' },
        { ...declaredGraphic.media, id: 'source-component', name: 'Editable cards', path: declaredGraphic.file, fps: 24,
          proxy: declaredGraphic.preview, proxies: { high: declaredGraphic.preview, medium: declaredGraphic.preview, low: declaredGraphic.preview },
          graphic: { code: declaredCode, inputs: declaredInputs, schema: declaredGraphic.schema, key: declaredGraphic.key } }],
    };
    await q(`window.__fve.load(${JSON.stringify(photoFieldsSource)})`);
    await menu('Save as Template');
    await until('!!document.querySelector(".template-photo-placeholders input")');
    await click('.template-photo-placeholders input');
    check(await q('document.querySelectorAll(".template-candidate input:checked").length === 2'),
      'The original graphic is recovered for an older freeze and exposes both nested photos');
    await click('.template-candidate label[title="Original headline"] input');
    await q(`(() => {
      window.templateSaveProgress = [];
      const dialog = document.querySelector('.project-template-modal');
      const observer = new MutationObserver(() => {
        const text = dialog.querySelector('.template-save-progress')?.textContent.trim();
        if (text) window.templateSaveProgress.push(text);
      });
      observer.observe(dialog, { subtree: true, childList: true, characterData: true });
    })()`);
    await click('.template-save-actions .btn-primary');
    await until('!document.querySelector(".project-template-modal")');
    check(await q('window.templateSaveProgress.includes("Preparing graphics 0 of 1") && window.templateSaveProgress.includes("Writing template files…")'),
      'Save as Template reports progress while preparing graphics and writing template files');
    await goHome();
    await click('button[aria-label="Use template Graphic photo fields"]');
    await until('window.__fve.rawProject().template?.title === "Graphic photo fields"');
    const initial = await read();
    const initialMedia = initial.media.find(item => item.id === initial.overlayClips[0].mediaId);
    check(initialMedia.type === 'image' && initialMedia.frozenGraphic.graphic.inputs.cards.every(card => card.portrait === ''),
      'The placeholder render stays a still and clears only the graphic’s portrait inputs');
    check(!fs.existsSync(path.join(dir, 'graphics', initialMedia.frozenGraphic.graphic.key)), 'Saving a frozen placeholder does not bake a full video');
    await click('button[aria-label="Replace First · Portrait"]');
    await until('!!document.querySelector(".project-template-modal[open]")');
    await q(`[...document.querySelectorAll('.project-template-modal button')].find(button => button.textContent === 'Browse files').click()`);
    await until('window.__fve.rawProject().overlayClips[0].filledGraphicPhotos');
    const updated = await read();
    const updatedClip = updated.overlayClips[0];
    const updatedMedia = updated.media.find(item => item.id === updatedClip.mediaId);
    check(updatedMedia.frozenGraphic.graphic.inputs.cards[0].portrait &&
      updatedMedia.frozenGraphic.graphic.inputs.cards[0].name === 'First' &&
      updatedMedia.frozenGraphic.graphic.inputs.cards[1].portrait === '' &&
      JSON.stringify(updatedClip.keyframes) === JSON.stringify(frozenClip.keyframes) &&
      updatedClip.out === frozenClip.out &&
      await q('document.querySelectorAll(".ts-field.filled").length === 1'),
    'Only the selected portrait and its completion status change, with the original keyframes and trim intact');
    await q('window.__fve.dispatch({type:"undo"})');
    await until('!window.__fve.rawProject().overlayClips[0].filledGraphicPhotos');
    check((await read()).overlayClips[0].mediaId === initial.overlayClips[0].mediaId, 'The portrait replacement is one undo step');

    const replacement = (fields, mediaId, title) => fields.map(field => ({
      field_id: field.field_id, ...(field.kind === 'text' ? { text: title } : { media_id: mediaId }),
    }));
    const preservedGraphic = (project, title) => {
      const clip = project.overlayClips[0], media = project.media.find(item => item.id === clip.mediaId);
      const before = initialMedia.frozenGraphic.graphic, after = media.frozenGraphic.graphic;
      return media.type === 'image' && before.code === after.code &&
        after.inputs.cards.every((card, index) => card.portrait && card.name === declaredInputs.cards[index].name) &&
        JSON.stringify(clip.keyframes) === JSON.stringify(frozenClip.keyframes) && clip.out === frozenClip.out &&
        project.textClips[0].text === title && project.textClips[0].size === 22;
    };

    settings.save({ provider: 'ollama' });
    const steps = [
      () => ['load_tools', { groups: ['templates', 'files'] }],
      () => ['list_project_templates', { query: 'Graphic photo fields' }],
      () => ['create_project_from_template', { template_id: savedTemplate.id, name: 'CraftAI portrait project' }],
      () => ['list_template_fields', {}],
      () => ['import_media', { paths: [portrait] }],
      () => ['fill_template_fields', { fields: replacement(agentFields, imported.media[0].media_id, 'CraftAI headline') }],
    ];
    let phase = 0, savedTemplate, agentFields, imported;
    ai.agentStep = async (_config, request) => {
      const previous = request.contents.at(-1)?.parts.find(part => part.functionResponse)?.functionResponse.response.result;
      if (previous?.error) throw Error(previous.error);
      if (phase === 2) savedTemplate = previous.templates[0];
      if (phase === 4) agentFields = previous.fields;
      if (phase === 5) imported = previous;
      const next = steps[phase++]?.();
      const calls = next ? [{ name: next[0], args: next[1] }] : [];
      const message = 'Filled the template portraits and headline.';
      return { calls, text: next ? '' : message, content: { role: 'model', parts: next ? calls.map(functionCall => ({ functionCall })) : [{ text: message }] } };
    };
    await click('.pilot-fab');
    await until('!!document.querySelector(".pilot-input textarea")');
    await change('.pilot-input textarea', 'Create a project from the graphic template and fill it.');
    await until('document.querySelector("button[aria-label=Send]")?.disabled === false');
    await click('button[aria-label=Send]');
    await until('window.__fve.rawProject().name === "CraftAI portrait project"');
    await until('window.__fve.rawProject().textClips[0].text === "CraftAI headline"');
    await until('document.querySelector(".pilot-panel").textContent.includes("Filled the template portraits and headline.")');
    const craftCopy = await read();
    check(craftCopy.id !== initial.id && preservedGraphic(craftCopy, 'CraftAI headline'),
      'CraftAI discovers a template, switches projects, and fills two graphic photos and a title in one request');
    await q('window.__fve.dispatch({type:"undo"})');
    await until('window.__fve.rawProject().textClips[0].text === "Original headline"');
    check((await read()).overlayClips[0].mediaId === initial.overlayClips[0].mediaId,
      'Undo clears the CraftAI field edits in the new project');

    await goHome();
    // Use the isolated profile's port, seeded before Electron starts.
    const { port } = settings.getExternalAgents();
    const enabled = await q('window.api.externalSetEnabled(true)');
    assert.ok(enabled.ok, enabled.error);
    const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
    const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
    mcp = new Client({ name: 'Template smoke agent', version: '1.0' });
    await mcp.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${settings.externalToken()}` } },
    }));
    const call = async (name, args = {}) => {
      const response = await mcp.callTool({ name, arguments: args }, undefined, { timeout: 120000 });
      return JSON.parse(response.content.find(part => part.type === 'text').text);
    };
    const pendingList = call('list_project_templates', { query: 'Graphic photo fields' });
    await until('!!document.querySelector(".external-approve")');
    await q(`[...document.querySelectorAll('.external-approve button')].find(button => button.textContent === 'Allow').click()`);
    const listing = await pendingList;
    check(listing.templates[0]?.id === savedTemplate.id, 'The MCP client discovers the saved template from Home');
    const created = await call('create_project_from_template', { template_id: savedTemplate.id, name: 'MCP portrait project' });
    check(created.status.project.name === 'MCP portrait project' && created.created !== craftCopy.id,
      'The MCP client opens a separate project from the same template');
    const { fields: mcpFields } = await call('list_template_fields');
    check(mcpFields.every(field => !field.filled) && mcpFields.find(field => field.kind === 'text').text === 'Original headline',
      'The second copy starts from the original template values');
    const bad = await call('fill_template_fields', { fields: replacement(mcpFields, 'unknown-image', 'Should not apply') });
    check(bad.error && (await read()).textClips[0].text === 'Original headline', 'An invalid field batch leaves the title unchanged');
    const { media: mcpMedia } = await call('import_media', { paths: [portrait] });
    const fill = await call('fill_template_fields', { fields: replacement(mcpFields, mcpMedia[0].media_id, 'MCP headline'), retry_of: bad.failed_operation_id });
    check(fill.filled?.length === 3 && preservedGraphic(await read(), 'MCP headline'),
      'MCP fills graphic photos and text while preserving the authored graphic');
    let validation;
    for (let attempt = 0; attempt < 8 && !validation?.ready; attempt++) {
      validation = await call('complete_edit');
      if (validation.error) throw Error(validation.error);
    }
    check(validation.ready && validation.visual_samples_checked, 'MCP validates the filled project using rendered samples');
    result.ok = true;
  } catch (error) {
    result.error = error.stack;
    result.ok = false;
    try { fs.writeFileSync(path.join(dir, 'failure.png'), (await win.capturePage()).toPNG()); } catch { /* test result still required */ }
  } finally {
    dialog.showOpenDialog = openDialog;
    ai.agentStep = agentStep;
    await mcp?.close().catch(() => {});
    fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result, null, 2));
    app.exit(result.ok ? 0 : 1);
  }
};
