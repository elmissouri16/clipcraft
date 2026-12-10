const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { dialog, shell } = require('electron');
const { ffmpegPath, probe } = require('../../electron/media/ffmpeg.cjs');
const ai = require('../../electron/agents/ai.cjs');
const settings = require('../../electron/system/settings.cjs');

module.exports = async (win, app, dir) => {
  const result = { checks: [] };
  const check = (name, value) => { assert.ok(value, name); result.checks.push(name); };
  const run = code => win.webContents.executeJavaScript(code);
  const click = selector => run(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const clickText = (selector, text) => run(`[...document.querySelectorAll(${JSON.stringify(selector)})].find(node => node.textContent.trim() === ${JSON.stringify(text)}).click()`);
  const until = async code => {
    for (let n = 0; n < 1200; n++) {
      if (await run(code)) return;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    throw Error(`Timed out waiting for ${code}`);
  };
  const ffmpeg = args => execFileSync(ffmpegPath, ['-v', 'error', '-y', ...args]);
  const originalOpen = dialog.showOpenDialog;
  const originalOpenPath = shell.openPath;
  const originalStep = ai.agentStep;
  try {
    const inputs = path.join(dir, 'inputs');
    const a = path.join(inputs, 'a', 'same.png');
    const b = path.join(inputs, 'b', 'same.png');
    for (const [file, color] of [[a, 'red'], [b, 'blue']]) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      ffmpeg(['-f', 'lavfi', '-i', `color=${color}:s=320x180`, '-frames:v', '1', file]);
    }
    const sound = path.join(inputs, 'sound.wav');
    const enhanced = path.join(inputs, 'enhanced.wav');
    for (const [file, frequency] of [[sound, 220], [enhanced, 440]]) {
      ffmpeg(['-f', 'lavfi', '-i', `sine=frequency=${frequency}:duration=1`, file]);
    }
    const lut = path.join(inputs, 'grade.cube');
    fs.copyFileSync(path.resolve(__dirname, '../../shared/luts/slay-01-amber.cube'), lut);

    await until('!!window.__fve && !!document.querySelector(".home-frame-card")');
    await click('.home-frame-card');
    await until('!!document.querySelector(".topbar")');
    await run('document.querySelector(".welcome-go")?.click()');
    const code = 'export default function render({ kit }) { return kit.svg`<svg viewBox="0 0 320 180"><rect width="100" height="100" fill="white"/></svg>`; }';
    const graphic = await run(`window.api.renderGraphic(${JSON.stringify({ code, inputs: { photo: 'photo' }, width: 320, height: 180, fps: 24, duration_sec: 1, requestId: 'bundle-test' })})`);
    assert.ok(graphic.ok, graphic.error);
    const mainCredit = { title: 'Red test card', creator: 'Fixture Artist', creatorUrl: 'https://example.com/artist', license: 'by', licenseName: 'CC BY 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/4.0/', landing: 'https://example.com/red-card', line: 'Red test card by Fixture Artist.' };
    const project = {
      id: 'original-bundle-test', name: 'Bundle check', width: 320, height: 180, ratio: '16:9', fps: 24,
      media: [
        { ...await probe(a), id: 'main', path: a, name: 'Main', thumb: path.join(inputs, 'stale.jpg'), credit: mainCredit },
        { ...await probe(a), id: 'alternate', path: a, name: 'Alternate ID', credit: mainCredit },
        { ...await probe(b), id: 'photo', path: b, name: 'Recipe photo', credit: { title: 'Blue recipe image', license: 'cc0', licenseName: 'CC0' } },
        { ...await probe(sound), id: 'audio', path: sound, name: 'Sound', credit: { license: 'soundza', licenseName: 'Soundza Standard License', licenseUrl: 'https://soundza.com/license' } },
        { ...graphic.media, id: 'graphic', type: 'video', path: graphic.file, proxy: graphic.preview, name: 'Graphic',
          graphic: { code, inputs: { photo: 'photo' }, fonts: [], key: graphic.key } },
        { id: 'unused', type: 'image', path: path.join(inputs, 'unused.png'), name: 'Offline unused media', credit: { title: 'Unreferenced license fixture', license: 'by' } },
      ],
      videoClips: [{ id: 'v', mediaId: 'main', in: 0, out: 1, speed: 1, reversed: { mediaId: 'alternate' },
        grade: { lut: { name: 'Grade', intensity: 15, ref: { path: lut } } }, filter: 'lut:slay-02-fade.cube', filterIntensity: 15 }],
      overlayClips: [{ id: 'g', mediaId: 'graphic', start: 0, in: 0, out: 1, speed: 1 }],
      audioClips: [{ id: 'a', mediaId: 'audio', start: 0.5, in: 0, out: 1, volume: 1, enhance: { on: true, path: enhanced, from: 0, to: 1 } }],
      textClips: [{ id: 'title', text: 'Bundle title', start: 0, duration: 1.5 }], effectClips: [], exportSettings: { preset: 'low' },
    };
    await run(`window.__fve.load(${JSON.stringify(project)})`);
    const existing = path.join(dir, project.name);
    fs.mkdirSync(existing);
    fs.writeFileSync(path.join(existing, 'keep.txt'), 'Existing folder');
    const openBundleExport = async (checkDefault = false) => {
      await click('.btn-export');
      await until('!!document.querySelector(".export-ready button[aria-label=Output]")');
      if (checkDefault) check('the Export dialog defaults to video only', await run('document.querySelector(".export-ready button[aria-label=Output]").textContent === "Video only"'));
      await click('.export-ready button[aria-label=Output]');
      await clickText('.export-ready [role=option]', 'Video and project folder');
      await click('.export-dialog-note input[type=checkbox]');
      await clickText('.export-ready button', 'Browse…');
      await until(`document.querySelector(".export-ready .x-path").textContent === ${JSON.stringify(fs.realpathSync(dir))}`);
      await click('.export-ready .x-foot .btn-primary');
      await until('!!document.querySelector(".modal-icon.ok, .modal-icon.error")');
    };
    fs.renameSync(b, `${b}.offline`);
    await openBundleExport(true);
    check('a missing graphic input fails with the name of the source', await run('document.querySelector(".error-log")?.textContent.includes("Recipe photo")'));
    check('a failed bundle export publishes no new folder', !fs.existsSync(path.join(dir, 'Bundle check (2)')) && !fs.readdirSync(dir).some(name => name.startsWith('.clipcraft-bundle-')));
    fs.renameSync(`${b}.offline`, b);
    // Change external sources after capture, before the color and encoding passes.
    const send = win.webContents.send;
    let replaced = false;
    try {
      win.webContents.send = function (channel, ...args) {
        if (!replaced && channel === 'export:progress' && args[0] === 1 && args[1]?.phase === 'bundle') {
          fs.copyFileSync(b, a);
          fs.copyFileSync(sound, enhanced);
          fs.renameSync(lut, lut + '.offline');
          replaced = true;
        }
        return send.call(this, channel, ...args);
      };
      await clickText('.modal-actions button', 'Try again…');
      await until('!!document.querySelector(".modal-icon.ok")');
    } finally { win.webContents.send = send; }
    check('the original picture was replaced after the editable assets were copied', replaced);
    check('the project folder export completes in the editor', await run('!!document.querySelector(".modal-icon.ok")'));
    check('completion offers the folder and video separately', await run(`['Open folder', 'Open video'].every(label => [...document.querySelectorAll('.modal-actions button')].some(button => button.textContent.trim() === label))`));
    check('an existing destination folder is preserved', fs.readFileSync(path.join(existing, 'keep.txt'), 'utf8') === 'Existing folder');

    const folder = path.join(dir, 'Bundle check (2)');
    const docName = 'Bundle check.clipcraft.json';
    const document = JSON.parse(fs.readFileSync(path.join(folder, docName)));
    const video = path.join(folder, 'Bundle check.mp4');
    const sample = file => ffmpeg(['-ss', '0.5', '-i', file, '-vf', 'scale=2:2', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
    const publishedPixels = sample(video);
    const toneCycles = file => {
      const pcm = ffmpeg(['-ss', '0.75', '-i', file, '-t', '0.25', '-map', '0:a:0', '-ac', '1', '-ar', '16000', '-f', 's16le', '-']);
      let cycles = 0;
      for (let i = 2; i < pcm.length; i += 2) {
        if (pcm.readInt16LE(i - 2) <= 0 && pcm.readInt16LE(i) > 0) cycles++;
      }
      return cycles;
    };
    const publishedCycles = toneCycles(video);
    const media = Object.fromEntries(document.media.map(item => [item.id, item]));
    const licensesFile = path.join(folder, 'LICENSES.txt');
    const credits = fs.readFileSync(licensesFile, 'utf8');
    check('LICENSES.txt includes each copied asset’s recorded credit once', credits.split(mainCredit.line).length === 2 && [media.main.path, mainCredit.creatorUrl, mainCredit.licenseUrl, mainCredit.landing].every(value => credits.includes(value)));
    check('license records cover graphic-input photos, audio, and uncredited media', ['Blue recipe image', 'CC0', 'Soundza Standard License', media.audio.path, 'Media without a recorded license', media.graphic.path].every(value => credits.includes(value)) && !credits.includes('Unreferenced license fixture'));
    check('licenses include notices from imported and built-in LUTs', ['slay Amber', 'slay Fade', document.videoClips[0].grade.lut.ref.path].every(value => credits.includes(value)));
    let openedLicenses;
    shell.openPath = async file => { openedLicenses = file; return ''; };
    await clickText('.modal-actions button', 'Open licenses');
    for (let n = 0; n < 100 && !openedLicenses; n++) await new Promise(resolve => setTimeout(resolve, 40));
    check('Open licenses opens the delivered document', fs.realpathSync(openedLicenses) === fs.realpathSync(licensesFile));
    shell.openPath = originalOpenPath;
    check('the document has its own ID and the editable timeline', document.id !== project.id && document.textClips[0].text === 'Bundle title');
    check('original media paths stay unchanged in the editor', await run(`window.__fve.rawProject().media.find(item => item.id === 'main').path === ${JSON.stringify(a)}`));
    check('referenced sources are copied once and same-named sources stay distinct', media.main.path === media.alternate.path && media.main.path !== media.photo.path && !media.unused);
    check('per-clip audio and color assets and the graphic preview use relative paths', [document.audioClips[0].enhance.path, document.videoClips[0].grade.lut.ref.path, media.graphic.proxy, ...document.media.map(item => item.path)].every(file => file.startsWith('media/') && fs.existsSync(path.join(folder, file))));
    const meta = await probe(video);
    check('the selected tail extends only the editable copy and its video', meta.duration === 1.5 &&
      document.videoClips.at(-1).gap && document.videoClips.at(-1).out === 0.5 &&
      await run('window.__fve.rawProject().videoClips.length === 1'));
    check('the delivered video has the expected dimensions and audio', meta.width === 320 && meta.height === 180 && meta.hasAudio);
    ffmpeg(['-i', video, '-f', 'null', '-']);
    check('the delivered video fully decodes', true);
    await clickText('.modal-actions button', 'OK');

    const relocated = path.join(dir, 'Relocated project');
    fs.renameSync(folder, relocated);
    fs.renameSync(inputs, path.join(dir, 'offline-inputs'));
    const projectFile = path.join(relocated, docName);
    dialog.showOpenDialog = async () => ({ filePaths: [projectFile], canceled: false });
    await click('.project-menu-btn');
    await clickText('[role=menuitem]', 'Open project…');
    await until(`window.__fve.rawProject().id === ${JSON.stringify(document.id)}`);
    const reopened = await run('window.__fve.rawProject()');
    check('the editor reopens the moved folder with the originals offline', reopened.media.every(item => item.path.startsWith(path.join(relocated, 'media') + path.sep) && fs.existsSync(item.path) && !item.missing));
    await run(`window.__fve.dispatch({type:'setProject', patch:{name:'Edited after move'}})`);
    for (let n = 0; n < 200; n++) {
      if (JSON.parse(fs.readFileSync(projectFile)).name === 'Edited after move') break;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    const autosaved = JSON.parse(fs.readFileSync(projectFile));
    check('autosaving edits keeps the project portable', autosaved.name === 'Edited after move' && autosaved.media.every(item => item.path.startsWith('media/')));
    await run('window.__fve.exportNow()');
    check('the reopened timeline renders successfully from the bundled assets', await run('!!document.querySelector(".modal-icon.ok")'));
    check('ordinary export from the reopened timeline preserves the delivered tail',
      (await probe(path.join(dir, 'ui-export.mp4'))).duration === meta.duration);
    const reopenedPixels = sample(path.join(dir, 'ui-export.mp4'));
    check('the delivered picture matches the reopened project after an external source edit',
      publishedPixels.length === 12 && reopenedPixels.length === 12 && publishedPixels.every((value, i) => Math.abs(value - reopenedPixels[i]) <= 3));
    check('the delivered and reopened videos use the captured 440 Hz enhanced soundtrack',
      [publishedCycles, toneCycles(path.join(dir, 'ui-export.mp4'))].every(cycles => Math.abs(cycles - 110) <= 2));
    await clickText('.modal-actions button', 'OK');

    settings.save({ provider: 'ollama' });
    let agentResult;
    const calls = [
      { name: 'load_tools', args: { groups: ['export'] } },
      { name: 'export_project_folder', args: { name: 'CraftAI delivery', quality: 'high', destination_folder: dir } },
    ];
    ai.agentStep = async (_config, request) => {
      for (const part of request.contents.at(-1)?.parts || []) {
        if (part.functionResponse?.name === 'export_project_folder') agentResult = part.functionResponse.response.result;
      }
      const call = calls.shift();
      if (call) return { ok: true, provider: 'ollama', calls: [call], content: { role: 'model', parts: [{ functionCall: call }] } };
      return { ok: true, provider: 'ollama', calls: [], text: 'Project folder exported.', content: { role: 'model', parts: [{ text: 'Project folder exported.' }] } };
    };
    await click('.pilot-fab');
    await until('!!document.querySelector(".pilot-input textarea")');
    await run(`(() => { const input = document.querySelector('.pilot-input textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, 'Export this project as a folder.');
      input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await until('!!document.querySelector("button[aria-label=Send]:not(:disabled)")');
    await click('button[aria-label=Send]');
    await until(`!document.querySelector('button[aria-label=Stop]') && [...document.querySelectorAll('.pilot-msg.assistant .bubble')].some(node => node.textContent.includes('Project folder exported.'))`);
    check('CraftAI returns verified paths for the project folder, video, document, media, and licenses', agentResult?.ok && [agentResult.folder, agentResult.file, agentResult.project_file, agentResult.media_folder, agentResult.licenses_file].every(file => fs.existsSync(file)));
    check('re-export through CraftAI retains the saved credits', fs.readFileSync(agentResult.licenses_file, 'utf8').includes(mainCredit.line));
    const agentDocument = JSON.parse(fs.readFileSync(agentResult.project_file));
    check('CraftAI saves its render settings in the copy and keeps the live settings and project binding', agentDocument.exportSettings.preset === 'high' && !agentDocument.craftAI && await run(`window.__fve.rawProject().exportSettings.preset === 'low' && window.__fve.rawProject().id === ${JSON.stringify(document.id)}`));
    check('CraftAI shows the bundle output inline', await run('!!document.querySelector(".pilot-output-actions") && !document.querySelector(".export-modal")'));
    check('no staging folder is left behind', !fs.readdirSync(dir).some(name => name.startsWith('.clipcraft-bundle-')));
  } catch (error) {
    result.error = error.stack;
    result.dialog = await run('document.querySelector(".modal-backdrop")?.innerText');
  } finally {
    dialog.showOpenDialog = originalOpen;
    shell.openPath = originalOpenPath;
    ai.agentStep = originalStep;
    fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result, null, 2));
    app.exit(result.error ? 1 : 0);
  }
};
