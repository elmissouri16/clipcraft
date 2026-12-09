// Exercises the feature on real textured assets supplied in the case JSON. Binary source
// models are kept outside the repository and this workspace never opens a user project.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async function showcase(win, app, dir) {
  const testCase = JSON.parse(fs.readFileSync(process.env.FVE_3D_SHOWCASE_CASE, 'utf8'));
  const report = { clips: [], checks: [] };
  const ask = code => win.webContents.executeJavaScript(code);
  const wait = seconds => new Promise(resolve => setTimeout(resolve, seconds * 1000));
  const until = async code => {
    for (let i = 0; i < 160; i++) {
      if (await ask(code)) return;
      await wait(.07);
    }
    throw Error('Showcase editor did not become ready.');
  };
  const { probe } = require('../../electron/media/ffmpeg.cjs');
  const { inspectModel } = require('../../electron/graphics/scene3d.cjs');
  const { AgentFrames } = require('../../electron/agents/agentFrames.cjs');
  const originalSheet = AgentFrames.prototype.sheet;
  let sheetNumber = 0;
  AgentFrames.prototype.sheet = async function (owner, ids, options) {
    const sheet = await originalSheet.call(this, owner, ids, options);
    const record = this.records.get(sheet?.id);
    if (record?.path) fs.copyFileSync(record.path, path.join(dir, `review-${++sheetNumber}.jpg`));
    return sheet;
  };
  try {
    const media = await Promise.all(testCase.media.map(async asset => {
      if (asset.type === 'model') {
        const { size, animations } = await inspectModel(asset.path);
        return { ...asset, size, animations };
      }
      return { ...await probe(asset.path), ...asset };
    }));
    await until('!!window.__fve && !!document.querySelector(".home-frame-card")');
    await ask('document.querySelector(".home-frame-card").click()');
    await until('!!document.querySelector(".topbar")');
    await ask('document.querySelector(".welcome-go")?.click()');
    await ask(`window.__fve.load(${JSON.stringify({ ...testCase.project, media })})`);
    await wait(.5);
    await ask(`(async()=>{const {createToolRunner}=await import('/src/features/agent/tools.js');
      window.showcase3d=createToolRunner({getProject:()=>window.__fve.rawProject(),dispatch:window.__fve.dispatch,
      settle:()=>new Promise(r=>setTimeout(r,70)),api:window.api,requestId:'native-3d-showcase'});
    })()`);
    const run = (tool, args) => ask(`window.showcase3d.run(${JSON.stringify(tool)},${JSON.stringify(args)})`);
    for (const { name, scene, start_sec, duration_sec, subject_ids, sample_times_sec } of testCase.scenes) {
      const draft = await run('preview_3d_graphic', { scene, start_sec, duration_sec, subject_ids, sample_times_sec });
      assert.ok(draft.ok && draft.sheet_id, draft.error || draft.sheet_error);
      const clip = await run('add_3d_graphic', { draft_id: draft.draft_id, name });
      assert.ok(clip.ok && clip.clip_id, clip.error);
      report.clips.push({ name, clip_id: clip.clip_id, framing: draft.framing_warnings, draft_samples: draft.frames.map(frame => frame.time_sec) });
      fs.writeFileSync(path.join(dir, 'showcase-progress.json'), JSON.stringify(report, null, 2));
    }
    for (const title of testCase.titles || []) {
      const result = await run('add_graphic', title);
      assert.ok(result.ok, result.error);
    }
    report.checks.push('3D drafts rendered in the real timeline and committed through the agent tools');
    report.checks.push('SVG titles and 3D clips composited on the same timeline');
    const projectFile = path.join(dir, 'showcase.clipcraft.json');
    const saved = await ask(`window.api.saveProjectAgent(JSON.stringify(window.__fve.rawProject()),${JSON.stringify(projectFile)})`);
    assert.equal(saved?.file, projectFile, saved?.error);
    const edited = await ask('window.__fve.exportEvaluationMovie()');
    assert.ok(edited.ok, edited.error);
    const result = await probe(edited.file);
    assert.equal(result.vcodec, 'h264');
    assert.equal(result.width, testCase.project.width);
    assert.equal(result.height, testCase.project.height);
    assert.ok(Math.abs(result.duration - testCase.project.duration) < .08);
    report.movie = edited.file;
    report.metadata = { width: result.width, height: result.height, fps: result.fps, duration: result.duration, hasAudio: result.hasAudio };
  } catch (error) {
    report.error = error.stack;
    fs.writeFileSync(path.join(dir, 'failure.png'), (await win.capturePage()).toPNG());
  } finally {
    AgentFrames.prototype.sheet = originalSheet;
    fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(report, null, 2));
    app.exit(report.error ? 1 : 0);
  }
};
