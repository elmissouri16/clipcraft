// Same edit through CraftAI API calls, native tool callbacks and HTTP MCP.
// Script the model decisions only. The editor, history, FFmpeg and frames are real.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { nativeImage } = require('electron');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

module.exports = async (win, app, dir) => {
  const ai = require('../../electron/agents/ai.cjs'), local = require('../../electron/agents/localAgents.cjs');
  const settings = require('../../electron/system/settings.cjs'), ffmpeg = require('../../electron/media/ffmpeg.cjs');
  const original = { step: ai.agentStep, run: local.runEditorNative, status: local.status };
  const q = js => win.webContents.executeJavaScript(js);
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const result = { checks: [], samples: {}, calls: [], errors: [] };
  let provider, script, client, scriptError;
  const check = (name, ok) => { assert.ok(ok, provider + ' ' + name); result.checks.push(provider + ' ' + name); };
  const until = async js => {
    for (let n = 0; n < 300; n++) {
      if (scriptError) throw scriptError;
      if (await q(js)) return;
      await wait(80);
    }
    throw Error('Timeout: ' + js);
  };
  const record = (name, value) => {
    result.calls.push({ provider, name, status: value.status, error: value.error, changed: value.changed, failed_step: value.failed_step });
    return value;
  };
  const focus = text => check('receives live playhead and ruler selection',
    text?.includes('Live timeline') && text.includes('"playhead_sec":1.5') && text.includes('"range":{"start_sec":1,"end_sec":3}'));

  function* workflow() {
    const read = yield ['inspect_timeline', { focus: 'range' }];
    check('sees the selected interval and source window', read.query?.start_sec === 1 && read.query.end_sec === 3 &&
      read.clips.some(c => c.clip_id === 'main' && c.selected && c.source_overlap_start_sec === 1 && c.source_overlap_end_sec === 3));
    const { start_sec, end_sec } = read.query;
    const steps = [
      { tool: 'add_media', args: { media_id: 'movie', as: 'overlay', source_in_sec: 4, duration_sec: end_sec - start_sec, start_sec, muted: true } },
      { tool: 'split_at', args: { clip_id: '$1', time_sec: 2 } },
      { tool: 'set_transform', args: { clip_id: '$2', opacity: .5 } },
      { tool: 'set_volume', args: { clip_id: 'main', volume: .65 } },
    ];
    const plan = { steps, expected_revision: read.revision };
    const bad = yield ['edit_timeline', { ...plan, dry_run: true, steps: [...steps, { tool: 'move_clip', args: { clip_id: 'absent', start_sec: 1 } }] }];
    check('reports a failed preview step without applying anything', bad.failed_step === 5 && !bad.changed && !bad.failed_operation_id);
    const rejected = yield ['edit_timeline', { ...plan, expected_revision: 'earlier' }];
    check('blocks an outdated request', rejected.failed_operation_id && !rejected.changed && rejected.revision === read.revision);
    const fresh = yield ['inspect_timeline', { focus: 'range' }];
    check('a blocked request left the selection and footage intact', fresh.revision === read.revision && fresh.total === read.total);
    plan.expected_revision = fresh.revision;
    plan.retry_of = rejected.failed_operation_id;
    const draft = yield ['edit_timeline', { ...plan, dry_run: true }];
    check('preview returns stable references without real edits', !draft.changed && draft.would_change && draft.preview.created === 2 &&
      draft.preview.clips.some(c => c.clip_id === '$2' && c.after.opacity === .5 && c.after.muted) && draft.revision === read.revision);
    if (provider !== 'ollama') {
      const pending = yield ['complete_edit', {}];
      check('a preview cannot satisfy a failed write', !pending.ready &&
        pending.unresolved_operations?.some(op => op.failed_operation_id === rejected.failed_operation_id));
    }
    const applied = yield ['edit_timeline', plan];
    check('applies the complete edit and reports real IDs', applied.changed && applied.changes.created === 2 &&
      applied.steps[1].right_clip_id && applied.steps[0].clip_id === applied.steps[1].left_clip_id);
    const after = yield ['inspect_timeline', { time_sec: 2.5 }];
    check('reads back the exact source time and mix', after.revision === applied.revision &&
      after.clips.some(c => c.clip_id === applied.steps[1].right_clip_id && c.source_time_sec === 5.5 && c.in_picture && !c.in_mix && c.picture_at_time.opacity === .5 && c.mix_gain === 0) &&
      after.clips.some(c => c.clip_id === 'main' && c.volume === .65 && c.in_mix && c.mix_gain === .65));
    const frames = yield ['inspect_frames', { cuts_sec: [1, 2, 3], sheet: false }];
    check('inspects adjacent frames on both sides of each edit', frames.frames?.length === 6 &&
      frames.cut_pairs?.length === 3 && frames.cut_pairs.every(({ cut_sec, before_id, after_id }, i) =>
        frames.frames[2*i].id === before_id && frames.frames[2*i+1].id === after_id &&
        frames.frames[2*i].time_sec === (cut_sec * 24 - 1) / 24 && frames.frames[2*i+1].time_sec === cut_sec));
  }

  // Main is solid red. The selected source excerpt is blue. Its right half is
  // half transparent, so the actual render should be red, blue, purple, red.
  const verifyImages = blocks => {
    const samples = blocks.filter(b => b.type === 'image').map((b, i) => {
      const image = nativeImage.createFromBuffer(Buffer.from(b.data, 'base64'));
      fs.writeFileSync(path.join(dir, provider + '-' + i + '.png'), image.toPNG());
      const [blue, green, red] = image.resize({width: 1, height: 1}).toBitmap();
      return [red, green, blue];
    });
    result.samples[provider] = samples;
    check('frames match the source excerpt, opacity and boundaries', samples.length === 6 &&
      [0, 5].every(i => samples[i][0] > 210 && samples[i][2] < 30) &&
      [1, 2].every(i => samples[i][0] < 30 && samples[i][2] > 210) &&
      [3, 4].every(i => samples[i][0] > 90 && samples[i][0] < 175 && samples[i][2] > 90 && samples[i][2] < 175));
  };
  const callLoop = async call => {
    let next = script.next();
    while (!next.done) {
      const [name, args] = next.value;
      const output = await call(name, args);
      const value = record(name, JSON.parse(output.content.find(b => b.type === 'text').text));
      if (name === 'inspect_frames') verifyImages(output.content);
      next = script.next(value);
    }
    let ready = false;
    for (let i = 0; !ready && i < 8; i++) {
      const output = await call('complete_edit', {});
      const value = record('complete_edit', JSON.parse(output.content[0].text));
      assert.ok(!value.error, value.error);
      ready = value.ready;
    }
    check('completion accepts the verified timeline', ready);
  };
  ai.agentStep = async (_cfg, req) => {
    try {
      const previous = req.contents.at(-1).parts.find(part => part.functionResponse)?.functionResponse;
      const value = previous && record(previous.name, previous.response.result);
      let next;
      if (!previous) {
        focus(req.system);
        check('can inspect immediately', req.tools.some(t => t.name === 'inspect_timeline'));
        next = { value: ['load_tools', { groups: ['sequence', 'media'] }] };
      } else next = script.next(value);
      if (next.done) return { ok: true, provider, calls: [], text: 'Timeline verified.', content: { role: 'model', parts: [{ text: 'Timeline verified.' }] } };
      const [name, args] = next.value;
      check('loaded ' + name, req.tools.some(t => t.name === name));
      const functionCall = { name, args };
      return { ok: true, provider, calls: [functionCall], content: { role: 'model', parts: [{ functionCall }] } };
    } catch (error) { scriptError = error; throw error; }
  };
  local.status = async () => ({ ok: true, authenticated: true, version: 'timeline-fixture' });
  local.runEditorNative = async (_cfg, options) => {
    try {
      focus(options.context);
      check('registers timeline tools', ['inspect_timeline', 'edit_timeline'].every(name => options.tools.some(t => t.name === name)));
      await callLoop(options.onTool);
      check('native session settles', (await options.isComplete()).ready);
      return { text: 'Timeline verified.' };
    } catch (error) { scriptError = error; throw error; }
  };

  try {
    const source = path.join(dir, 'red-blue.mp4');
    execFileSync(ffmpeg.ffmpegPath, ['-v','error','-y','-f','lavfi','-i',
      'color=red:s=320x180:r=24:d=4[red];color=blue:s=320x180:r=24:d=4[blue];[red][blue]concat=n=2:v=1:a=0',
      '-f','lavfi','-i','sine=frequency=440:duration=8','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-c:a','aac',source]);
    const movie = { ...await ffmpeg.probe(source), id: 'movie', name: 'Red and blue', path: source };
    settings.setFirstRun({tourSeen: true, packPromptSeen: true});
    win.setSize(1440, 1000);
    win.webContents.setBackgroundThrottling(false);
    win.webContents.on('console-message', (_e, level, text) => { if (level >= 3) result.errors.push(text); });
    await until('!!window.__fve && !!document.querySelector(".home-frame-card")');
    await q('document.querySelector(".home-frame-card").click()');
    await until('!!document.querySelector(".topbar")');
    await q('document.querySelector(".welcome-go")?.click()');
    for (provider of ['ollama', 'codex-sdk', 'claude-agent-sdk', 'external']) {
      if (provider !== 'external') settings.save({ provider });
      script = workflow();
      const fixture = { id: 'timeline-' + provider, name: 'Timeline edit', fps: 24, width: 320, height: 180, ratio: '16:9',
        media: [movie], videoClips: [{ id: 'main', mediaId: movie.id, in: 0, out: 4, speed: 1, volume: 1 }],
        overlayClips: [], textClips: [], audioClips: [], effectClips: [] };
      await q('window.__fve.load(' + JSON.stringify(fixture) + ')');
      await until('!!document.querySelector("[data-sel-id=main]") && !!document.querySelector(".pilot-fab")');
      if (provider !== 'external') await q('document.querySelector(".pilot-fab").click()');
      await q('window.__fve.seek(1.5); window.__fve.select({track:"video",id:"main"})');
      await until('window.__fve.currentTime() === 1.5');
      await q(`(()=>{
        const scroll=document.querySelector('.tl-scroll'), ruler=document.querySelector('.ruler');
        const left=scroll.getBoundingClientRect().left+document.querySelector('.ruler .tl-head').getBoundingClientRect().width-scroll.scrollLeft;
        const y=ruler.getBoundingClientRect().top+12, pps=parseFloat(document.querySelector('[data-sel-id=main]').style.width)/4;
        ruler.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,shiftKey:true,clientX:left+pps,clientY:y}));
        window.dispatchEvent(new PointerEvent('pointermove',{clientX:left+3*pps,clientY:y}));
        window.dispatchEvent(new PointerEvent('pointerup',{clientX:left+3*pps,clientY:y}));
      })()`);
      await until('!!document.querySelector(".tl-context-range")');
      await q('document.querySelector(".topbar").click()');
      if (provider === 'external') {
        const ext = JSON.parse(fs.readFileSync(path.join(dir, 'settings-test/settings.json'), 'utf8')).externalAgents;
        client = new Client({ name: 'Timeline test', version: '1' });
        await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:' + ext.port + '/mcp'),
          { requestInit: { headers: { Authorization: 'Bearer ' + ext.token } } }));
        const call = (name, args) => client.callTool({ name, arguments: args });
        const pending = call('get_status', {});
        await until('!!document.querySelector(".external-approve")');
        await q('[...document.querySelectorAll(".external-approve button")].find(b=>b.textContent==="Allow").click()');
        const status = JSON.parse((await pending).content[0].text);
        focus(status.context);
        await callLoop(call);
      } else {
        await q(`(()=>{
          const el=document.querySelector('.pilot-input textarea');
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'Use the blue excerpt over the selection. Fade its second half to 50% and lower the original audio.');
          el.dispatchEvent(new Event('input',{bubbles:true}));
        })()`);
        await until('!document.querySelector("button[aria-label=Send]").disabled');
        await q('document.querySelector("button[aria-label=Send]").click()');
        await until('!document.querySelector("button[aria-label=Stop]")&&[...document.querySelectorAll(".pilot-msg.assistant .bubble")].some(e=>e.textContent.includes("Timeline verified."))');
      }
      await until('!window.__fve.history().agentEdit');
      const p = await q('window.__fve.rawProject()');
      check('only the intended footage was placed', p.overlayClips.length === 2 && p.videoClips.length === 1 &&
        p.videoClips[0].volume === .65 && p.videoClips[0].out === 4 && p.overlayClips.every(c => c.muted) &&
        p.overlayClips.some(c => c.start === 1 && c.in === 4 && c.out === 5) &&
        p.overlayClips.some(c => c.start === 2 && c.in === 5 && c.out === 6 && c.opacity === .5));
      check('the whole edit makes one history entry', await q('window.__fve.history().past.length===1'));
      await q("window.__fve.dispatch({type:'undo'})");
      await until('!window.__fve.rawProject().overlayClips.length');
      check('Undo restores original audio and picture', await q('window.__fve.rawProject().videoClips[0].volume===1 && !window.__fve.history().past.length'));
    }
    check('renderer has no runtime errors', !result.errors.length);
  } catch (error) {
    result.error = error.stack;
    result.dom = await q('document.body.innerText.slice(-2000)');
    fs.writeFileSync(path.join(dir,'failure.png'), (await win.capturePage()).toPNG());
  } finally {
    await client?.close().catch(() => {});
    ai.agentStep = original.step; local.runEditorNative = original.run; local.status = original.status;
  }
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result, null, 2));
  app.exit(result.error ? 1 : 0);
};
