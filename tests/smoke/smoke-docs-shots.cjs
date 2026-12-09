// FVE_SMOKE_MODE=docs-shots: screenshots of the real app for the README and the docs site.
// Builds a demo project from the bundled preview photos (public/preview) and generated audio, adds
// titles and a 3D scene through the same tools CraftAI uses, then captures each surface into
// <dir>/shots/. scripts/docs-screenshots.cjs runs it and copies the pictures into docs/screenshots.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

module.exports = async function docsShots(win, app, dir) {
  const { ffmpegPath, probe } = require('../../electron/media/ffmpeg.cjs');
  const { nativeImage } = require('electron');
  const q = js => win.webContents.executeJavaScript(js);
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (js, ms = 30000) => { for (let t = 0; t < ms; t += 80) { if (await q(js)) return; await wait(80); } throw Error('Timeout: ' + js); };
  const out = path.join(dir, 'shots');
  fs.mkdirSync(out, { recursive: true });
  const result = { shots: [], errors: [] };
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 3) result.errors.push(message); });
  // Pictures are saved at the 1440 × 900 layout size so they stay light in the repository.
  const rectOf = selector => q(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:Math.round(r.left),y:Math.round(r.top),width:Math.round(r.width),height:Math.round(r.height)}})()`);
  const snap = async (name, settle = 500, selector) => {
    await wait(settle);
    const image = selector ? await win.capturePage(await rectOf(selector)) : await win.capturePage();
    const { width } = image.getSize();
    const limit = selector ? Math.round(width / (image.getSize().width / (await rectOf(selector)).width)) : 1440;
    const scaled = width > limit ? image.resize({ width: limit, quality: 'best' }) : image;
    fs.writeFileSync(path.join(out, name + '.png'), scaled.toPNG());
    result.shots.push(name);
  };
  const clickText = (selector, text) => q(`(()=>{const e=[...document.querySelectorAll(${JSON.stringify(selector)})].find(x=>x.textContent.trim()===${JSON.stringify(text)});if(e){e.click();return true}return false})()`);
  const escape = () => q('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));true');
  try {
    win.webContents.setBackgroundThrottling(false);
    win.setContentSize(1440, 900); win.show(); win.focus();
    const repo = path.resolve(__dirname, '../..');
    const photos = ['p1015', 'p1018', 'p1016', 'p1060'].map(id => path.join(repo, 'public/preview', id + '.jpg'));
    for (const photo of photos) if (!fs.existsSync(photo)) throw Error('Missing ' + photo + '. Run npm run assets:preview.');
    const music = path.join(dir, 'Ambient bed.m4a');
    execFileSync(ffmpegPath, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=16', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=16',
      '-filter_complex', '[0][1]amix=inputs=2,volume=0.6,tremolo=f=0.5:d=0.7,afade=t=in:d=1,afade=t=out:st=14:d=2', '-c:a', 'aac', music]);
    const names = ['River valley', 'Mountain lake', 'Canyon light', 'Base camp café'];
    const media = photos.map((file, i) => {
      const picture = nativeImage.createFromPath(file).getSize();
      return { id: 'p' + i, type: 'image', path: file, poster: file, name: names[i], width: picture.width, height: picture.height };
    });
    media.push({ ...await probe(music), id: 'music', path: music, name: 'Ambient bed' });
    const project = {
      id: 'docs-demo', name: 'Alpine Journal', ratio: '16:9', width: 1920, height: 1080, fps: 30,
      media,
      videoClips: media.slice(0, 4).map((m, i) => ({ id: 'v' + i, mediaId: m.id, in: 0, out: 3.5, kenburns: true })),
      overlayClips: [], effectClips: [],
      audioClips: [{ id: 'a0', mediaId: 'music', start: 0, in: 0, out: 14, volume: 0.8 }],
      textClips: [
        { id: 't0', text: 'ALPINE JOURNAL', start: 0.3, duration: 3, y: 0.44, template: 'big-title' },
        { id: 't1', text: 'Day one · the river trail', start: 3.6, duration: 3, y: 0.84 },
        { id: 't2', text: 'Above the tree line', start: 7.1, duration: 3, y: 0.84 },
      ],
      markers: [{ id: 'm1', time: 3.5, label: 'Trail' }, { id: 'm2', time: 7, label: 'Lake' }],
    };

    await until('!!window.__fve && !!document.querySelector(".home-frame-card")');
    await q('document.querySelector(".home-frame-card").click()');
    await until('!!document.querySelector(".topbar")');
    await q('document.querySelector(".welcome-go")?.click()');
    await q(`window.__fve.load(${JSON.stringify(project)})`);
    await until('!!document.querySelector(".timeline .clip")');
    await q('window.__fve.applyTemplates?.()');

    // A 3D scene placed through the same tool CraftAI calls.
    await q(`(async()=>{const {createToolRunner}=await import('/src/features/agent/tools.js');
      window.docsTools=createToolRunner({getProject:()=>window.__fve.rawProject(),dispatch:window.__fve.dispatch,
      settle:()=>new Promise(r=>setTimeout(r,60)),api:window.api,requestId:'docs-shots'});})()`);
    const scene = {
      camera: { position: [4.2, 2.6, 6.2], target: [0, 1.1, 0], orbit: 14 },
      light: { environment: 'studio', shadows: true },
      objects: [
        { id: 'floor', shape: 'box', body: 'fixed', size: [60, .2, 60], position: [0, -.1, 0], color: '#1d1830' },
        { id: 'wall', shape: 'box', body: 'fixed', size: [60, 24, .2], position: [0, 11, -4], color: '#2a2147' },
        { id: 'plinth', shape: 'cylinder', body: 'fixed', size: [2.6, .5, 2.6], position: [0, .25, 0], color: '#825cfb' },
        { id: 'ball', shape: 'sphere', body: 'dynamic', size: [1.1, 1.1, 1.1], position: [-.2, 4.2, 0], bounce: .55, color: '#ff6b3d' },
        { id: 'cube', shape: 'box', body: 'dynamic', size: [.9, .9, .9], position: [1.5, 2.6, .9], rotation: [20, 30, 10], color: '#f4c95d' },
        { id: 'pillar', shape: 'cylinder', body: 'fixed', size: [.6, 1.6, .6], position: [-2, .8, -.8], color: '#3fd0b0' },
      ],
    };
    const placed = await q(`window.docsTools.run('add_3d_graphic', ${JSON.stringify({ scene, start_sec: 10.6, duration_sec: 3.4, name: 'Summit marker' })})`);
    if (!placed?.ok) throw Error('3D scene: ' + (placed?.error || 'not placed'));
    await q('window.__fve.select(null)');
    await q(`window.__fve.tab('media'); window.__fve.seek(1.6)`);
    await snap('editor', 1500);

    // The Graphic inspector for the 3D scene.
    await q(`window.__fve.seek(12.4); window.__fve.select({ track: 'overlay', id: ${JSON.stringify(placed.clip_id)} })`);
    await until('!!document.querySelector("[data-graphic-renderer=three]")', 20000).catch(() => {});
    await snap('graphics-3d', 2500);
    await q('window.__fve.select(null)');

    // Libraries.
    for (const tab of ['effects', 'transitions', 'text', 'audio']) {
      await q(`window.__fve.tab(${JSON.stringify(tab)}); window.__fve.seek(1.6)`);
      // Online results depend on the network, so the audio shot shows the project's own sound.
      if (tab === 'audio') { await wait(600); await clickText('button', 'This project'); }
      await snap('tab-' + tab, 1200);
    }
    // Text inspector on a caption.
    await q(`window.__fve.tab('text'); window.__fve.seek(4.4); window.__fve.select({ track: 'text', id: 't1' })`);
    await snap('inspector-text', 900);
    await q('window.__fve.select(null)');

    // Agent workspace.
    if (await clickText('.workspace-switch button', 'Agent')) await snap('agent', 1500);
    await clickText('.workspace-switch button', 'Edit');

    // Export dialog.
    await q('document.querySelector(".top-export > button:first-child").click()');
    await until('!!document.querySelector(".export-modal")');
    await snap('export', 900);
    await escape(); await wait(300);
    if (await q('!!document.querySelector(".export-modal")')) await q('document.querySelector(".export-modal button[aria-label=Close]")?.click();true');

    // Settings pages.
    await q('document.querySelector("button[aria-label=Settings]").click()');
    await until('!!document.querySelector(".settings2")');
    const sections = await q('[...document.querySelectorAll(".set2-rail button[data-section]")].map(b => b.dataset.section)');
    for (const id of sections) {
      await q(`document.querySelector('.set2-rail button[data-section="${id}"]').click()`);
      await snap('settings-' + id, 700, '.settings2');
    }
    await q('document.querySelector(\'button[aria-label="Close settings"]\')?.click();true');
    await wait(300);
    // Home, with this project in the list.
    win.webContents.send('app:command', 'home');
    await until('!!document.querySelector(".home-frame-card")', 15000);
    await snap('home', 1500);
    result.ok = true;
  } catch (error) {
    result.error = error.stack || String(error);
  }
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result, null, 2));
  app.exit(result.ok ? 0 : 1);
};
