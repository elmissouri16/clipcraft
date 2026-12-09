const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async (win, app, dir) => {
  const { dialog } = require('electron');
  const original = { open: dialog.showOpenDialog, message: dialog.showMessageBox };
  const report = { checks: [] };
  const q = code => win.webContents.executeJavaScript(`(async () => (${code}))()`);
  const until = async code => {
    for (let index = 0; index < 240; index++) {
      if (await q(code)) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw Error('Timed out waiting for ' + code);
  };
  const check = (label, value) => {
    assert.ok(value, label);
    report.checks.push(label);
    fs.writeFileSync(path.join(dir, 'progress.json'), JSON.stringify(report, null, 2));
  };
  const call = (name, args) => q(`window.polyAgent.run(${JSON.stringify(name)}, ${JSON.stringify(args)})`);
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [process.env.FVE_POLY_HAVEN_PLUGIN] });
  dialog.showMessageBox = async () => ({ response: 1 });
  try {
    await until('!!window.__fve && !!document.querySelector(".home-frame-card")');
    await q('document.querySelector(".home-frame-card").click()');
    await until('!!document.querySelector(".topbar")');
    await q('document.querySelector(".welcome-go")?.click()');
    await q('window.__fve.load({width:360,height:640,fps:24,media:[],videoClips:[],overlayClips:[],audioClips:[],textClips:[],effectClips:[]})');
    await q(`(async () => {
      const { createToolRunner } = await import('/src/features/agent/tools.js');
      window.polyAgent = createToolRunner({getProject:()=>window.__fve.rawProject(),dispatch:window.__fve.dispatch,
        settle:()=>new Promise(resolve=>setTimeout(resolve,60)),api:window.api,requestId:'poly-haven-smoke'});
    })()`);
    const sources = async () => (await call('list_options', { what: 'media_sources' })).media_sources;
    const search = () => call('search_3d_assets', { query: 'american football', provider: 'Poly Haven' });
    check('An uninstalled provider is unavailable to the agent', /No enabled media source/.test((await search()).error));
    const inventory = await q('window.api.pluginsInstall()');
    const installed = inventory.find(row => row.manifest.id === 'clipcraft.poly-haven');
    assert.ok(installed?.key, JSON.stringify(inventory));
    check('Installing the archive alone does not activate it', /No enabled media source/.test((await search()).error));
    assert.equal(await q(`window.api.pluginsExtensionTrust(${JSON.stringify(installed.key)})`), true);
    const catalog = await sources();
    check('The trusted plugin advertises its model source', catalog?.some(source => source.name === 'Poly Haven' && source.kinds.includes('model')));
    const result = await search();
    const asset = result.assets?.find(item => item.title === 'American Football');
    check('Live search returns the model, thumbnail, provider and CC0 license', asset?.source?.endsWith('/american_football') && asset?.thumbnail_url && asset?.provider === 'Poly Haven' && asset?.license === 'CC0 1.0');
    check('Import rejects a guessed result ID', /Choose an asset_id/.test((await call('import_3d_asset', { asset_id: 'm-invented' })).error));
    const imported = await call('import_3d_asset', { asset_id: asset.asset_id });
    assert.ok(imported.ok, JSON.stringify(imported));
    const model = await q(`window.__fve.rawProject().media.find(item=>item.id === ${JSON.stringify(imported.model_id)})`);
    const valid = await require('../../electron/graphics/scene3d.cjs').inspectModel(model.path);
    report.model = { title: model.name, size: valid.size, texturePixels: valid.texturePixels };
    check('The host validates embedded textures and writes a project model with provenance', model.credit?.landing === asset.source && valid.texturePixels > 0 && model.type === 'model');
    const repeated = await call('import_3d_asset', { asset_id: asset.asset_id });
    check('Reimport reuses the same project model', repeated.model_id === model.id && repeated.reused === true);
    await q(`window.api.pluginsEnable(${JSON.stringify(installed.key)}, false)`);
    check('Disabling the plugin removes it from discovery and blocks new imports', /No enabled media source/.test((await search()).error) &&
      /media source is unavailable/i.test((await call('import_3d_asset', { asset_id: asset.asset_id })).error));
    const scene = { background:'#202944', camera:{position:[3,2,5],target:[0,0,0],orbit:24}, light:{environment:'studio'},
      objects:[{id:'football',shape:'model',model_id:model.id,size:[2,2,2]}] };
    const draft = await call('preview_3d_graphic', { scene, duration_sec: 1.5, subject_ids: ['football'] });
    assert.ok(draft.ok, JSON.stringify(draft));
    const clip = await call('add_3d_graphic', { draft_id: draft.draft_id, name: 'Poly Haven football' });
    assert.ok(clip.ok, JSON.stringify(clip));
    await q(`window.__fve.select({track:'overlay',id:${JSON.stringify(clip.clip_id)}})`);
    await until('[...document.querySelectorAll(".graphic-group .lib-note")].some(node=>node.textContent.includes("Poly Haven"))');
    check('The Graphic inspector displays Poly Haven and the model license', await q('[...document.querySelectorAll(".graphic-group .lib-note")].some(node=>node.textContent.includes("Poly Haven")&&node.textContent.includes("CC0"))'));
    const projectFile = path.join(dir, 'poly-haven.clipcraft.json');
    const saved = await q(`window.api.saveProjectAgent(JSON.stringify(window.__fve.rawProject()),${JSON.stringify(projectFile)})`);
    assert.equal(saved.file, projectFile);
    const reopened = await q(`window.api.openProjectPath(${JSON.stringify(projectFile)})`);
    assert.ok(!reopened.error, reopened.error);
    await q(`window.__fve.load(${fs.readFileSync(projectFile, 'utf8')})`);
    check('The saved project retains the imported model and its provenance', await q(`window.__fve.rawProject().media.some(item=>item.id===${JSON.stringify(model.id)} && item.credit?.providerName==='Poly Haven' && !item.missing)`));
    const movie = await q('window.__fve.exportEvaluationMovie()');
    check('The imported model renders and exports in ClipCraft with the plugin disabled', movie.ok && fs.existsSync(movie.file));
    report.movie = movie.file;
  } catch (error) {
    report.error = error.stack;
  } finally {
    dialog.showOpenDialog = original.open;
    dialog.showMessageBox = original.message;
    fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(report, null, 2));
    app.exit(report.error ? 1 : 0);
  }
};
