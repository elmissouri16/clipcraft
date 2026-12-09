const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
module.exports = async (win, app, dir) => {
  const q = code => win.webContents.executeJavaScript(code), wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const untilFn = async (fn, name) => { for (let i = 0; i < 500; i++) { if (await fn()) return; await wait(50); } throw Error('Timeout: ' + name); };
  const until = code => untilFn(() => q(code), code);
  const click = selector => q(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const type = text => q(`(()=>{const e=document.querySelector('.pilot-input textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,${JSON.stringify(text)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  const result = { checks: [], formats: [], errors: [] }, check = (name, value) => { assert.ok(value, name); result.checks.push(name); };
  const shot = async name => fs.writeFileSync(path.join(dir, name + '.png'), (await win.capturePage()).toPNG());
  const settings = require('../../electron/system/settings.cjs'), local = require('../../electron/agents/localAgents.cjs'), { clipboard, dialog, nativeImage } = require('electron');
  const { ffmpegPath } = require('../../electron/media/ffmpeg.cjs');
  const original = { run: local.runEditorNative, status: local.status, dialog: dialog.showOpenDialog, write: clipboard.write };
  let createdWindows = 0;
  const countWindow = () => { createdWindows++; };
  const source = path.join(dir, 'reference.png');
  execFileSync(ffmpegPath, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x4376bb:s=320x180', '-frames:v', '1', source]);
  const formats = ['png', 'jpg', 'webp', 'gif', 'bmp', 'tiff', 'avif', 'ico'];
  for (const extension of formats.filter(ext => ext !== 'png')) {
    const file = path.join(dir, 'reference.' + extension);
    execFileSync(ffmpegPath, ['-v', 'error', '-i', source, '-vf', extension === 'ico' ? 'scale=64:64' : 'hue=h=' + formats.indexOf(extension) * 20, '-frames:v', '1', ...(extension === 'avif' ? ['-c:v', 'libaom-av1', '-cpu-used', '8', '-still-picture', '1'] : []), file]);
  }
  fs.writeFileSync(path.join(dir, 'reference.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160"><rect width="240" height="160" fill="#8457d9"/><circle cx="120" cy="80" r="40" fill="#f2b34c"/></svg>');
  formats.push('svg');
  // A valid, uncompressed RGB PSD exercises the layered-image decoder.
  const psd = Buffer.alloc(26 + 12 + 2 + 3 * 16 * 16); psd.write('8BPS'); psd.writeUInt16BE(1, 4); psd.writeUInt16BE(3, 12); psd.writeUInt32BE(16, 14); psd.writeUInt32BE(16, 18); psd.writeUInt16BE(8, 22); psd.writeUInt16BE(3, 24); psd.fill(160, 40); fs.writeFileSync(path.join(dir, 'reference.psd'), psd); formats.push('psd');
  if (process.platform === 'darwin') { execFileSync('/usr/bin/sips', ['-s', 'format', 'heic', source, '--out', path.join(dir, 'reference.heic')], { stdio: 'pipe' }); formats.push('heic'); }
  fs.writeFileSync(path.join(dir, 'brief.txt'), 'Not an image');
  const transparent = path.join(dir, 'transparent.png'), rgba = Buffer.alloc(40 * 40 * 4);
  for (let y = 10; y < 30; y++) for (let x = 10; x < 30; x++) rgba[(y * 40 + x) * 4 + 3] = 255;
  fs.writeFileSync(transparent, require('electron').nativeImage.createFromBitmap(rgba, { width: 40, height: 40 }).toPNG());
  let selected = [], pickerResolve;
  dialog.showOpenDialog = async () => selected === 'delay' ? new Promise(resolve => { pickerResolve = resolve; }) : { canceled: false, filePaths: selected };
  const runs = [];
  local.status = async () => ({ ok: true, authenticated: true });
  local.runEditorNative = async (_config, options) => {
    let release; const entry = { options, done: false, gate: new Promise(resolve => { release = resolve; }) }; entry.release = release; runs.push(entry);
    for (const image of options.images) { const bytes = fs.readFileSync(image.path); assert.equal(bytes[0], 255); assert.equal(bytes[1], 216); }
    await Promise.race([entry.gate, new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(Error('Stopped')), { once: true }))]);
    const output = await options.onTool('complete_edit', {}); assert.ok(JSON.parse(output.content[0].text).ready);
    entry.done = true; return { text: 'The attached reference images were received.' };
  };
  settings.setFirstRun({ tourSeen: true, packPromptSeen: true }); settings.save({ provider: 'codex-sdk' });
  win.webContents.setBackgroundThrottling(false); win.setContentSize(1400, 900);
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 3) result.errors.push(message); });
  try {
    await until('!!window.__fve&&!!document.querySelector(".home-frame-card")'); await click('.home-frame-card');
    await until('!!document.querySelector(".topbar")'); await q('document.querySelector(".welcome-go")?.click()'); await click('.workspace-switch button:last-child');
    await until('!document.querySelector(".pilot-input textarea").disabled');
    selected = formats.slice(0, 6).map(ext => path.join(dir, 'reference.' + ext)); await click('button[aria-label="Attach images or reference videos"]');
    await until('document.querySelectorAll(".pilot-image-attachments .pilot-image img").length===6');
    check('picker attaches six image formats with real thumbnails', await q('!document.querySelector(".pilot-image-error")'));
    result.formats.push(...formats.slice(0, 6));
    check('reference-only drafts qualify for project autosave', await q('window.__fve.rawProject().craftAI.sessions[0].images.length===6'));
    await type('Use these image references'); await click('.pilot-input .send'); await untilFn(() => runs.length === 1, 'first image request');
    check('native provider receives six decoded JPEG image files', runs[0].options.images.length === 6);
    check('sent messages keep image thumbnails and clear pending attachments', await q('document.querySelectorAll(".pilot-msg.user .pilot-image").length===6&&!document.querySelector(".pilot-image-attachments")'));
    selected = formats.slice(6).map(ext => path.join(dir, 'reference.' + ext)); await click('button[aria-label="Attach images or reference videos"]');
    await until(`document.querySelectorAll('.pilot-image-attachments .pilot-image img').length===${selected.length}&&!document.querySelector('.pilot-image-loading')`);
    check('AVIF, ICO, SVG, PSD and platform HEIC decode successfully', await q('!document.querySelector(".pilot-image-error")'));
    result.formats.push(...formats.slice(6));
    await click('.pilot-input .send'); await until('document.querySelectorAll(".pilot-queue-item").length===1');
    check('image-only messages can be queued while the agent runs', await q('document.querySelector(".pilot-queue-item").textContent.includes("Review the attached images")'));
    const queuedCount = selected.length;
    check('each queued message keeps its image references', await q(`document.querySelectorAll('.pilot-queue-item .pilot-image').length===${queuedCount}`));
    runs[0].release(); await untilFn(() => runs.length === 2, 'queued image request');
    check('queue sends its own images and receives prior visual context separately', runs[1].options.images.length === queuedCount && runs[1].options.historyImages.length === 6 - queuedCount);
    runs[1].release(); await until('!document.querySelector("button[aria-label=Stop]")');
    // Clipboard and drag/drop use actual renderer File bytes and real main-process decoding.
    const base64 = fs.readFileSync(source).toString('base64');
    const transfer = name => `(()=>{const bytes=Uint8Array.from(atob(${JSON.stringify(base64)}),c=>c.charCodeAt(0)),d=new DataTransfer();d.items.add(new File([bytes],${JSON.stringify(name)},{type:'image/png'}));return d})()`;
    await q(`document.querySelector('.pilot-input textarea').dispatchEvent(new ClipboardEvent('paste',{clipboardData:${transfer('Pasted.png')},bubbles:true,cancelable:true}))`);
    await until('document.querySelectorAll(".pilot-image-attachments .pilot-image").length===1&&!document.querySelector(".pilot-image-loading")');
    check('pasted screenshot is attached with a preview', await q('!!document.querySelector(".pilot-image-attachments img")'));
    await click('.pilot-image-attachments .pilot-image-remove');
    await q(`(()=>{const d=${transfer('Dropped.png')},p=document.querySelector('.pilot-panel');p.dispatchEvent(new DragEvent('dragover',{dataTransfer:d,bubbles:true,cancelable:true}));p.dispatchEvent(new DragEvent('drop',{dataTransfer:d,bubbles:true,cancelable:true}));})()`);
    await until('document.querySelectorAll(".pilot-image-attachments .pilot-image img").length===1&&!document.querySelector(".pilot-image-loading")');
    check('dropping an image into chat does not import timeline media', await q('window.__fve.rawProject().media.length===0&&!document.querySelector(".drop-overlay")'));
    await click('.workspace-switch button:first-child'); await click('.pilot-fab'); await click('button[title="Expand to Agent mode"]');
    check('image drafts survive changing workspaces', await q('document.querySelectorAll(".pilot-image-attachments .pilot-image").length===1'));
    await q('window.__imageProject=structuredClone(window.__fve.rawProject());window.__fve.load(window.__imageProject)');
    await until('!!document.querySelector(".pilot-image-attachments img")');
    check('image-only draft restores from project data', await q('document.querySelectorAll(".pilot-image-attachments .pilot-image").length===1'));
    selected = [path.join(dir, 'brief.txt')]; await click('button[aria-label="Attach images or reference videos"]'); await until('!!document.querySelector(".pilot-image-error")');
    check('non-images are rejected without losing existing attachments', await q('document.querySelector(".pilot-image-error").textContent.includes("not supported")&&document.querySelectorAll(".pilot-image-attachments .pilot-image").length===1'));
    await click('button[aria-label="Dismiss attachment error"]');
    selected = [transparent]; await click('button[aria-label="Attach images or reference videos"]'); await until('document.querySelectorAll(".pilot-image-attachments .pilot-image").length===2&&!document.querySelector(".pilot-image-loading")');
    const transparentId = await q('window.__fve.rawProject().craftAI.sessions[0].images.find(image=>image.name==="transparent.png").id');
    const pixel = require('electron').nativeImage.createFromPath(path.join(dir, 'chat-images', transparentId, 'image.jpg')).toBitmap();
    check('transparent references retain visible artwork on a white preview', pixel[0] > 240 && pixel[1] > 240 && pixel[2] > 240 && pixel[(20 * 40 + 20) * 4] < 20);
    await click('button[aria-label="Remove image transparent.png"]');
    // Fill all attachment slots, queue a second image message and keep a tall draft.
    selected = formats.slice(0, 6).map(ext => path.join(dir, 'reference.' + ext)); await click('button[aria-label="Attach images or reference videos"]');
    await until('document.querySelectorAll(".pilot-image-attachments .pilot-image").length===6&&!document.querySelector(".pilot-image-loading")');
    await type('Hold this request'); await click('.pilot-input .send'); await untilFn(() => runs.length === 3, 'layout request');
    await click('button[aria-label="Attach images or reference videos"]'); await until('document.querySelectorAll(".pilot-image-attachments .pilot-image").length===6&&!document.querySelector(".pilot-image-loading")'); await type('Queued image edit'); await click('.pilot-input .send');
    await click('button[aria-label="Attach images or reference videos"]'); await until('document.querySelectorAll(".pilot-image-attachments .pilot-image").length===6&&!document.querySelector(".pilot-image-loading")'); await type('A multiline draft\n'.repeat(8));
    for (const [w, h] of [[1400, 900], [1000, 640]]) {
      win.setContentSize(w, h); await wait(200);
      const geometry = await q('(()=>{const p=document.querySelector(".pilot-panel").getBoundingClientRect(),i=document.querySelector(".pilot-input").getBoundingClientRect(),s=document.querySelector(".pilot-input .send").getBoundingClientRect(),l=document.querySelector(".pilot-list").getBoundingClientRect();return {panel:p.toJSON(),input:i.toJSON(),send:s.toJSON(),listHeight:l.height,overflow:document.documentElement.scrollWidth>innerWidth}})()');
      (result.geometry ||= []).push({ w, ...geometry });
      check('images, queue and composer stay on screen at ' + w, !geometry.overflow && geometry.input.bottom <= geometry.panel.bottom && geometry.send.right <= geometry.panel.right && geometry.listHeight > 50);
      await shot('chat-images-' + w);
    }
    const saved = await q('JSON.stringify(window.__fve.rawProject().craftAI)');
    check('saved projects retain image IDs without embedding image bytes', !saved.includes('base64') && !saved.includes('inlineData') && saved.includes('chatImage'));
    await click('button[aria-label=Stop]'); await until('!document.querySelector("button[aria-label=Stop]")');
    const project = await q('window.__fve.rawProject()'); const chat = project.craftAI.sessions.find(s => s.id === project.craftAI.activeSessionId); const imageId = chat.images[0].id;
    await q(`window.__fve.load({...window.__fve.rawProject(),craftAI:{version:1,activeSessionId:'missing',sessions:[{id:'missing',title:'Missing image',images:[{id:'${'f'.repeat(64)}',name:'Missing.png',bytes:10,width:1,height:1}],messages:[],contents:[],draft:'Use this missing image'}]}})`);
    await until('!!document.querySelector(".pilot-image.is-unavailable")'); await click('.pilot-input .send'); await until('!!document.querySelector(".pilot-context-error")');
    check('missing images block sending with a removable reference', await q('document.querySelector(".pilot-context-error").textContent.includes("no longer available")&&!document.querySelector("button[aria-label=Stop]")'));
    selected = 'delay'; await click('.pilot-image-remove'); await click('button[aria-label="Attach images or reference videos"]'); await untilFn(() => !!pickerResolve, 'delayed chooser');
    await q('window.__fve.load({id:"new-image-project",name:"Another project",media:[],videoClips:[],textClips:[],audioClips:[]})');
    pickerResolve({ canceled: false, filePaths: [source] }); await wait(300);
    check('late attachment results cannot reach another project', await q('!document.querySelector(".pilot-image-attachments")'));
    check('originals and prepared images stay in durable attachment storage', fs.existsSync(path.join(dir, 'chat-images', imageId, 'image.jpg')) && fs.existsSync(source));

    // Intercept only the OS write so the test can verify the actual image without changing the user's clipboard.
    let copied;
    clipboard.write = async ([item]) => {
      const png = await item.getType('image/png');
      copied = nativeImage.createFromBuffer(Buffer.from(await png.arrayBuffer()));
    };
    app.on('browser-window-created', countWindow);
    const fixture = { id: 'annotation-test', name: 'Annotation project', width: 320, height: 180, fps: 24, ratio: '16:9',
      media: [{ id: 'still', name: 'Picture', path: source, type: 'image', width: 320, height: 180 }],
      videoClips: [{ id: 'picture', mediaId: 'still', in: 0, out: 4, speed: 1 }],
      textClips: [{ id: 'caption', start: 0, duration: 4, text: 'Capture me', size: 30, color: '#ffffff' },
        { id: 'hidden-caption', layer: 1, start: 0, duration: 4, text: 'Hidden text', size: 30 }],
      layerState: { 'text:1': { hidden: true } } };
    const startAnnotation = 'button[aria-label="Annotate frame"]';
    const capture = async () => {
      await click(startAnnotation);
      await until('!document.querySelector(".annotation-toolbar button[aria-label=Pen]")?.disabled && !!document.querySelector(".stage > .annotation-canvas")');
    };
    const draw = async (x0, y0, x1, y1) => {
      const rect = await q('document.querySelector(".annotation-canvas").getBoundingClientRect().toJSON()');
      const point = (x, y) => ({ x: Math.round(rect.left + rect.width * x), y: Math.round(rect.top + rect.height * y) });
      const from = point(x0, y0), to = point(x1, y1);
      win.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...from });
      win.webContents.sendInputEvent({ type: 'mouseMove', button: 'left', ...to });
      win.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...to });
      await until('document.querySelector(".annotation-actions .btn-primary")?.disabled === false');
    };
    const pixelAt = (x, y) => [...copied.toBitmap().subarray((y * copied.getSize().width + x) * 4, (y * copied.getSize().width + x) * 4 + 4)];
    const nearPixel = (x, y, test) => [-2, -1, 0, 1, 2].some(offset => test(pixelAt(x, y + offset)));
    const copy = async () => {
      copied = null;
      await q('[...document.querySelectorAll(".annotation-actions button")].find(b=>b.textContent.trim()==="Copy Image").click()');
      await untilFn(() => !!copied, 'clipboard image');
      await until('document.querySelector(".annotation-actions [role=status]").textContent==="Image copied"');
    };
    await q(`window.__fve.load(${JSON.stringify(fixture)})`);
    await until('!document.querySelector(".pilot-input textarea")?.disabled && !!document.querySelector(".pilot-input textarea")');
    await type('Please adjust this region');
    await q('window.__fve.seek(2.25)');
    const historyBefore = await q('window.__fve.history().past.length');
    const windowsBefore = createdWindows;
    await capture();
    await draw(.15, .2, .45, .2);
    await until(`!document.querySelector('button[aria-label="Undo mark"]').disabled`);
    check('marks are immediately drawable over the visible player without creating a capture window',
      createdWindows === windowsBefore && await q('document.querySelector(".stage-wrap").getBoundingClientRect().height > 0'));
    await click('button[aria-label="Undo mark"]');
    check('drawing Undo removes the last mark without creating a timeline edit', await q(`document.querySelector('button[aria-label="Undo mark"]').disabled && window.__fve.history().past.length===${historyBefore}`));
    await draw(.15, .2, .45, .2);
    await click('button[aria-label="Arrow"]'); await click('button[aria-label="Green"]'); await draw(.15, .4, .45, .4);
    await click('button[aria-label="Box"]'); await click('button[aria-label="Yellow"]'); await draw(.6, .6, .85, .82);
    win.setContentSize(1160, 720);
    await copy();
    const composed = copied.toBitmap();
    let whiteTitle = false;
    for (let i = 0; i < composed.length; i += 4) {
      if (composed[i] > 230 && composed[i + 1] > 230 && composed[i + 2] > 230) { whiteTitle = true; break; }
    }
    check('Copy captures the composed picture and title only when sharing starts', whiteTitle && createdWindows === windowsBefore + 1);
    check('resizing preserves pen, arrow and box placement in the flattened clipboard image',
      copied.getSize().width === 320 && copied.getSize().height === 180 &&
      nearPixel(96, 36, ([b, g, r]) => r > 200 && r > b + 80 && g < 110) &&
      nearPixel(96, 72, ([b, g, r]) => g > 185 && g > r + 70 && g > b + 50) &&
      nearPixel(224, 108, ([b, g, r]) => r > 200 && g > 170 && b < 140));
    await click('.annotation-actions .btn-primary');
    await until('!!document.querySelector(".pilot-image-attachments img") && !document.querySelector(".annotation-canvas")');
    check('attaching reuses the captured frame for the same preview', createdWindows === windowsBefore + 1);
    const attached = await q('window.__fve.rawProject().craftAI.sessions[0].images[0]');
    const attachedImage = nativeImage.createFromPath(path.join(dir, 'chat-images', attached.id, 'original.png'));
    check('the image attaches to the existing unsent draft with its frozen timecode',
      /02\.25/.test(attached.name) && runs.length === 3 && attachedImage.toBitmap().equals(copied.toBitmap()) &&
      await q('document.querySelector(".pilot-input textarea").value==="Please adjust this region"'));
    const exported = await q('window.__fve.exportNow()');
    assert.ok(exported.ok, exported.error);
    const [r, , b] = execFileSync(ffmpegPath, ['-v', 'error', '-ss', '2.25', '-i', exported.file, '-vf', 'format=rgb24,crop=1:1:96:36', '-frames:v', '1', '-f', 'rawvideo', 'pipe:1']);
    check('the exported frame keeps the original pixels underneath the annotation', b > r + 55);
    await q('[...document.querySelectorAll(".modal-backdrop button")].find(b=>b.textContent.trim()==="OK")?.click()');
    await q('window.__fve.load(window.__fve.rawProject())');
    await until('document.querySelector(".pilot-image-attachments .pilot-image")?.title.includes("Capture me")');
    await q('window.__fve.dispatch({type:"setProject",patch:{name:"Edited after capture"}})');
    await until('document.querySelector(".pilot-input .send")?.disabled === false');
    await click('.pilot-input .send');
    await untilFn(() => runs.length === 4, 'annotated native request');
    const { prompt, images } = runs[3].options;
    const context = JSON.parse(prompt.split('\n').find(line => line.startsWith('{"image_id":')));
    check('the native request pairs the image with the captured frame and its active clip IDs', images.length === 1 &&
      context.image_id === attached.id && context.time_sec === 2.25 && context.frame_index === 54 &&
      context.width === 320 && context.height === 180 && context.fps === 24 &&
      context.layers.map(layer => layer.clip_id).join(',') === 'picture,caption' &&
      context.changed_since_capture === true && prompt.startsWith('Please adjust this region'));
    await click('button[aria-label=Stop]');
    await until('!document.querySelector("button[aria-label=Stop]")');

    await q(`window.__fve.load(${JSON.stringify({ ...fixture, craftAI: project.craftAI })})`);
    await capture();
    await draw(.2, .2, .5, .2);
    await click('.annotation-actions .btn-primary');
    await until('document.querySelector(".annotation-feedback")?.textContent.toLowerCase().includes("six images")');
    check('a full draft retains its six images and leaves the markup open', await q('window.__fve.rawProject().craftAI.sessions[0].images.length===6'));

    const external = { id: 'outside', title: 'External session', external: 'Outside', draft: '', images: [], messages: [], contents: [] };
    const portrait = { ...fixture, id: 'annotation-portrait', width: 180, height: 320, ratio: '9:16',
      craftAI: { activeSessionId: external.id, sessions: [external] } };
    await q(`window.__fve.load(${JSON.stringify(portrait)})`);
    await click('.workspace-switch button:first-child');
    await capture();
    await draw(.25, .2, .65, .2);
    await until(`document.querySelector('button[aria-label="Clear marks"]').disabled === false`);
    await click('button[aria-label="Clear marks"]');
    await until('document.querySelector(".annotation-actions .btn-primary").disabled');
    await draw(.25, .2, .65, .2);
    await copy();
    check('portrait annotation keeps the composition aspect ratio', copied.getSize().width === 180 && copied.getSize().height === 320);
    await click('.annotation-actions .btn-primary');
    await until('!!document.querySelector(".pilot-image-attachments img") && !document.querySelector(".annotation-canvas")');
    check('attaching from an external transcript opens an editable built-in draft', await q(`(() => {
      const chat = window.__fve.rawProject().craftAI, target = chat.sessions.find(s => s.id === chat.activeSessionId);
      return chat.sessions.find(s => s.id === 'outside').images.length === 0 && !target.external && target.images.length === 1;
    })()`));
    win.showInactive();
    await click('.transport .play-btn');
    await until('window.__fve.currentTime() >= .15');
    await capture();
    check('activating annotation during playback captures an advanced playhead', await q('document.querySelector(".annotation-time").textContent!=="00:00.00"'));
    await click('button[aria-label="Close annotation"]');
    check('closing annotation leaves playback paused', await q('document.querySelector(".transport .play-btn").getAttribute("aria-label").startsWith("Play")'));
    await q(`window.__fve.load(${JSON.stringify({ ...fixture, media: [{ ...fixture.media[0], path: path.join(dir, 'missing-annotation.png') }] })})`);
    await capture();
    await draw(.2, .2, .5, .2);
    await click('.annotation-actions .btn-primary');
    await until('!!document.querySelector(".annotation-feedback button")');
    check('a failed frame capture offers Retry', await q('document.querySelector(".annotation-feedback button").textContent==="Retry capture"'));
    await click('button[aria-label="Close annotation"]');
    await q(`window.__fve.load(${JSON.stringify(fixture)});`);
    await capture();
    await draw(.2, .2, .5, .2);
    await q(`document.querySelector('.annotation-actions .btn-primary').click(); window.__fve.load(${JSON.stringify(fixture)});`);
    await wait(500);
    check('late captures cannot reopen markup over a replacement project', await q('!document.querySelector(".frame-annotation")'));
    check('no unexpected renderer errors', result.errors.every(error => error.includes('ERR_FILE_NOT_FOUND')));
  } catch (error) { result.error = error.stack; await shot('failure'); }
  finally { local.runEditorNative = original.run; local.status = original.status; dialog.showOpenDialog = original.dialog; clipboard.write = original.write; app.off('browser-window-created', countWindow); }
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result, null, 2)); app.exit(result.error ? 1 : 0);
};
