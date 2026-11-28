// Editorial workflow in the real app: plan card + approval, footage log,
// retake/filler/silence cuts, beat grid, critique, completion and Undo.
// The model's decisions are a deterministic fixture; UI, IPC, FFmpeg, the
// reducer and history are real. Speech: a stubbed recognizer over synthetic
// "word" tones by default, or real Whisper on FVE_EDITORIAL_MEDIA (with
// FVE_WHISPER_MODEL pointing at a local ggml-base.bin).
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');

module.exports = async (win, app, dir) => {
  const q = code => win.webContents.executeJavaScript(code), wait = ms => new Promise(r => setTimeout(r, ms));
  const untilFn = async (fn, label, tries = 600) => { for (let i = 0; i < tries; i++) { if (await fn()) return; await wait(100); } throw Error('Timeout: ' + label); };
  const until = code => untilFn(() => q(code), code);
  const result = { checks: [], errors: [], real_speech: !!process.env.FVE_EDITORIAL_MEDIA };
  const check = (label, value) => { assert.ok(value, label); result.checks.push(label); };
  const shot = async name => fs.writeFileSync(path.join(dir, name + '.png'), (await win.capturePage()).toPNG());
  const { ffmpegPath, probe } = require('../../electron/media/ffmpeg.cjs');
  const settings = require('../../electron/system/settings.cjs'), local = require('../../electron/agents/localAgents.cjs'), whisper = require('../../electron/audio/whisper.cjs');
  let mcp;
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 3) result.errors.push(message); });
  try {
    // Footage: real speech when provided, otherwise word-like tone bursts with
    // a known transcript (hesitation, false start, long pause).
    let speechFile = process.env.FVE_EDITORIAL_MEDIA;
    if (speechFile) {
      fs.mkdirSync(path.join(dir, 'whisper-test'), { recursive: true });
      fs.symlinkSync(process.env.FVE_WHISPER_MODEL, path.join(dir, 'whisper-test', 'ggml-base.bin'));
    } else {
      const words = [['So', .3, .6], ['um', .8, 1.3], ['today', 1.5, 1.9], ['we', 2.0, 2.2], ['edit.', 2.3, 2.8],
        ['The', 4.0, 4.2], ['best', 4.3, 4.6], ['way', 4.7, 5.0], ['The', 5.6, 5.8], ['best', 5.9, 6.2], ['way', 6.3, 6.6], ['is', 6.7, 6.9], ['cutting.', 7.0, 7.6],
        ['Why', 10.2, 10.5], ['do', 10.6, 10.8], ['edits', 10.9, 11.3], ['fail?', 11.4, 12.0]];
      // Words at 220 Hz; the hesitation at 140 Hz so the stub recognizer can "hear" it.
      const tone = (list, f) => `0.5*sin(2*PI*${f}*t)*(${list.map(([, a, b]) => `between(t,${a},${b})`).join('+')})`;
      const expr = `${tone(words.filter(w => w[0] !== 'um'), 220)}+${tone(words.filter(w => w[0] === 'um'), 140)}`;
      speechFile = path.join(dir, 'speech.mp4');
      execFileSync(ffmpegPath, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=13', '-f', 'lavfi', '-i', `aevalsrc='${expr}':d=13:s=16000`,
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', speechFile]);
      whisper.install = async () => {};
      // Isolated-clip recognition: a clip is heard as "Um." when its pitch is ~140 Hz.
      whisper.transcribeClips = async (_dir, files) => files.map(file => {
        const b = fs.readFileSync(file), n = (b.length - 44) / 2;let crossings = 0, prev = 0, first = -1, last = -1;
        for (let i = 0; i < n; i++) { const v = b.readInt16LE(44 + i * 2); if (Math.abs(v) > 3000) { if (first < 0) first = i; last = i; if (prev && Math.sign(v) !== Math.sign(prev)) crossings++; prev = v; } }
        return first >= 0 && Math.abs(crossings / 2 / ((last - first) / 16000) - 140) < 20 ? 'Um.' : 'Word.';
      });
      whisper.transcribe = async (_dir, _wav, opts) => { result.verbatim_requested = result.verbatim_requested || !!opts.verbatim;
        return [{ start: .3, end: 12, text: words.map(w => w[0]).join(' '), word_timing: 'measured', words: words.map(([text, start, end]) => ({ text, start, end, timing: 'measured' })) }]; };
    }
    const music = path.join(dir, 'beat.m4a');
    execFileSync(ffmpegPath, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', "aevalsrc='0.8*sin(2*PI*90*t)*exp(-30*mod(t,0.5))':d=16:s=44100", music]);

    const outcomes = {};
    const nativeFile = path.join(dir, 'craftai-edit.clipcraft.json');
    const protectedFile = path.join(dir, 'another-edit.clipcraft.json');
    fs.writeFileSync(protectedFile, 'Other project');
    let turn = 0;
    local.status = async () => ({ ok: true, authenticated: true });
    local.runEditorNative = async (_config, options) => {
      const call = async (name, args) => {
        const { content } = await options.onTool(name, args);
        if (name === 'propose_chapter_rough_cuts') outcomes.nativeCutImages = content.filter(part => part.type === 'image').length;
        return JSON.parse(content[0].text);
      };
      turn++;
      if (turn === 1) {
        outcomes.guide = await call('edit_guide', { topic: 'workflow' });
        outcomes.log = await call('log_footage', { include_scenes: false, language: 'en' });
        outcomes.plan = await call('propose_edit_plan', { goal: 'A tight short that opens on the question', platform: 'tiktok', target_duration_sec: 20,
          audience: 'First-time editors', promise: 'Explain why edits fail', visuals: ['White titles over the original footage'],
          hook: 'Open on “Why do edits fail?”', story: [{ title: 'Opening', start_sec: 0, end_sec: 2, note: 'Hook: the question',
            evidence: [{ media_id: 'mv', start_sec: 10.2, end_sec: 12 }] },
          { title: 'Explanation', start_sec: 2, end_sec: 5, note: 'Setup without the false start' }],
          cuts: ['Remove the false start and hesitations', 'Tighten pauses over 0.8 s'], audio: ['Music bed under speech, cut on the beat'], captions: 'Bold, 3 words per caption' });
        outcomes.blocked = await call('add_text', { text: 'Before approval' });
        return { text: 'Here is my plan. Approve it and I will make the edit.' };
      }
      outcomes.approved = await call('get_edit_plan', {});
      // Beat grid before the ripple cuts: cuts also slice the music bed.
      outcomes.beats = await call('get_beats', { clip_ids: ['music'] });
      outcomes.retakesDry = await call('remove_retakes', { dry_run: true, language: 'en' });
      const restart = outcomes.retakesDry.candidates?.find(c => c.kind === 'restart');
      outcomes.retakes = restart ? await call('remove_retakes', { retake_ids: [restart.id], language: 'en' }) : { skipped: true };
      outcomes.fillersDry = await call('remove_fillers', { language: 'en', dry_run: true });
      outcomes.fillers = await call('remove_fillers', { language: 'en' });
      // Select by track: ripple cuts split the original clip, so its id now names one piece only.
      outcomes.silences = await call('remove_silences', { min_silence_sec: 0.8, keep_padding_sec: 0.1, source: 'video' });
      outcomes.critique = await call('critique_edit', { platform: 'tiktok' });
      for (let i = 0; i < 6; i++) { outcomes.complete = await call('complete_edit', {}); if (outcomes.complete.ready) break; }
      outcomes.openingReview = await call('review_section', { start_sec: 0, end_sec: 2, sample_times_sec: [0, 1.99] });
      if (outcomes.openingReview.ok) outcomes.checkpoint = await call('update_chapter_checkpoint', {
        plan_id: outcomes.approved.approved.plan_id, chapter_id: 'chapter-1', start_sec: 0, end_sec: 2,
        status: 'reviewed', note: 'Checked samples and diagnostics from the rendered opening.',
      });
      const payoff = { media_id: 'mv', start_sec: 10.2, end_sec: 12, reason: 'Open with the question that promises the answer.' };
      const setup = { media_id: 'mv', start_sec: 0.3, end_sec: 1.5, reason: 'Establish the speaker and premise.' };
      outcomes.beforeRoughCuts = await q('JSON.stringify(window.__fve.rawProject().videoClips)');
      outcomes.roughCuts = await call('propose_chapter_rough_cuts', {
        plan_id: outcomes.approved.approved.plan_id, chapter_id: 'chapter-1',
        narration: { media_id: 'mv', start_sec: 10.2, end_sec: 12 },
        beats: [{ id: 'question', kind: 'hook', at_sec: 0, line: 'Why do edits fail?', visual: 'The opening question’s payoff shot', min_hold_sec: .7 }],
        alternatives: [
          { title: 'Question first', reason: 'Put the main question on screen before the setup.', shots: [payoff, setup],
            reveals: [{ beat_id: 'question', shot_index: 0, start_sec: 10.2, end_sec: 11.5 }] },
          { title: 'Setup first', reason: 'Let the viewer orient before the question.', shots: [setup, payoff],
            reveals: [{ beat_id: 'question', shot_index: 1, start_sec: 10.2, end_sec: 11.5 }] },
        ],
      });
      outcomes.unsaved = await call('save_project', {});
      outcomes.nativeSave = await call('save_project', { path: nativeFile });
      outcomes.boundSave = await call('save_project', {});
      outcomes.overwrite = await call('save_project', { path: protectedFile });
      return { text: 'Removed the false start, hesitations and long pauses, and checked the edit.' };
    };
    settings.setFirstRun({ tourSeen: true, packPromptSeen: true }); settings.save({ provider: 'codex-sdk' });
    win.webContents.setBackgroundThrottling(false); win.setContentSize(1400, 900); win.show();
    await until('!!window.__fve&&!!document.querySelector(".home-frame-card")'); await q('document.querySelector(".home-frame-card").click()');
    await until('!!document.querySelector(".topbar")'); await q('document.querySelector(".welcome-go")?.click()');
    const items = await q(`window.api.probePaths(${JSON.stringify([speechFile, music])})`);
    check('footage and music probe', items.every(i => !i.error));
    await q(`(()=>{const [v,m]=${JSON.stringify(items)};window.__fve.load({id:'editorial',name:'Editorial fixture',ratio:'16:9',width:640,height:360,fps:30,
      media:[{...v,id:'mv'},{...m,id:'mm'}],videoClips:[{id:'speech',mediaId:'mv',in:0,out:v.duration,speed:1,volume:1}],
      audioClips:[{id:'music',mediaId:'mm',start:0,in:0,out:Math.min(m.duration,v.duration),speed:1,volume:0.25}],overlayClips:[],textClips:[]});})()`);
    const original = await q('window.__fve.duration()');
    await q('document.querySelector(".workspace-switch button:last-child").click()');
    await until('!!document.querySelector(".pilot-input textarea")');
    await q(`(()=>{const e=document.querySelector('.pilot-input textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,'Make this a tight short');e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await until('!document.querySelector(".pilot-input .send").disabled'); await q('document.querySelector(".pilot-input .send").click()');
    await until('!!document.querySelector(".edit-plan .plan-actions .btn-primary")');
    await shot('plan-card');
    check('footage log found sentences and fillers' + (result.real_speech ? '' : ' and a false start'), outcomes.log.sentences_total >= 2 && outcomes.log.fillers.count >= 1 && (result.real_speech || outcomes.log.retakes.length >= 1));
    if (!result.real_speech) check('editorial transcription asks for verbatim speech', result.verbatim_requested === true);
    check('plan card shows goal, hook and timed story', await q(`(()=>{const c=document.querySelector('.edit-plan');return c.textContent.includes('A tight short')&&c.textContent.includes('Why do edits fail')&&c.querySelectorAll('.plan-story li').length===2&&!!c.querySelector('time')})()`));
    check('planning made no timeline edit', await q('window.__fve.history().past.length===0'));
    check('approval is enforced in the editor host', outcomes.blocked?.approval_required === true);
    const card = await q('(()=>{const c=document.querySelector(".edit-plan").getBoundingClientRect(),l=document.querySelector(".pilot-list").getBoundingClientRect();return {left:c.left>=l.left,right:c.right<=l.right+1,width:c.width}})()');
    check('plan card fits the conversation column', card.left && card.right && card.width > 200);
    await q('document.querySelector(".edit-plan .plan-actions .btn-primary").click()');
    await untilFn(() => turn === 2, 'approved turn');
    check('approval is sent as the next user message', await q('[...document.querySelectorAll(".pilot-msg.user .bubble")].at(-1).textContent.startsWith("Approved.")'));
    await until('!document.querySelector(".pilot-run-status")');
    await wait(400);
    await shot('after-edit');
    const edited = await q('window.__fve.duration()');
    result.durations = { original, edited };
    result.raw = { fillersDry: outcomes.fillersDry, fillersOut: outcomes.fillers, log: { fillers: outcomes.log.fillers, retakes: outcomes.log.retakes, sentences: outcomes.log.sentences?.slice(0, 8) }, fillers: outcomes.fillers, retakes: outcomes.retakes, retakesDry: outcomes.retakesDry?.candidates };
    check('retake and filler cuts applied', outcomes.retakes.status === 'applied' || outcomes.retakes.skipped === true);
    check('fillers removed between real pauses', outcomes.fillers.status === 'applied' && outcomes.fillers.removed_count >= 1);
    // Expected: false start (~1.6 s), hesitation and pauses over 0.8 s out; the spoken words stay.
    check('the edit is shorter but keeps the speech', edited < original - (result.real_speech ? 0.3 : 2.5) && edited > 5);
    result.beats = { bpm: outcomes.beats.bpm, confidence: outcomes.beats.tempo_confidence, error: outcomes.beats.error, first: outcomes.beats.beats?.values?.slice(0, 6) };
    check('beat grid finds the 120 BPM bed', Math.abs(outcomes.beats.bpm - 120) <= 4 && outcomes.beats.downbeats.values.length >= 3);
    check('critique measured real loudness and returned a score', outcomes.critique.checked.loudness === true && Number.isFinite(outcomes.critique.metrics.integrated_lufs) && Number.isFinite(outcomes.critique.score));
    check('completion check passes', outcomes.complete.ready === true);
    check('CraftAI asks for a path when the project has no file', /no file yet/.test(outcomes.unsaved?.error));
    assert.ok(outcomes.nativeSave?.saved, outcomes.nativeSave?.error);
    const savedNativeProject = JSON.parse(fs.readFileSync(nativeFile, 'utf8'));
    check('CraftAI saves the requested editable timeline without exporting video',
      outcomes.nativeSave.file === nativeFile && savedNativeProject.id === 'editorial' &&
      JSON.stringify(savedNativeProject.videoClips) === await q('JSON.stringify(window.__fve.rawProject().videoClips)'));
    check('CraftAI can save again to the newly bound file', outcomes.boundSave?.saved && outcomes.boundSave.file === nativeFile);
    check('CraftAI protects an existing unrelated project file',
      /already exists/.test(outcomes.overwrite?.error) && fs.readFileSync(protectedFile, 'utf8') === 'Other project');
    check('the approved brief and rendered opening checkpoint are saved by CraftAI',
      outcomes.approved.approved.plan_id === outcomes.plan.plan_id && outcomes.checkpoint?.chapter.status === 'reviewed');
    assert.ok(outcomes.roughCuts?.ok, outcomes.roughCuts?.error);
    check('CraftAI receives encoded narration cue frames from both alternatives',
      outcomes.nativeCutImages === outcomes.roughCuts.frames.length && outcomes.nativeCutImages > 1 &&
      outcomes.roughCuts.variants.every(variant => outcomes.roughCuts.frames.some(frame => frame.variant_id === variant.id &&
        frame.checkpoints.some(checkpoint => checkpoint.beat_id === 'question' && checkpoint.phase === 'cue'))));
    check('rough-cut rendering kept the live timeline intact', outcomes.beforeRoughCuts === await q('JSON.stringify(window.__fve.rawProject().videoClips)'));
    await until(`document.querySelectorAll('.rough-cut-option video').length===2 &&
      [...document.querySelectorAll('.rough-cut-option video')].every(video=>video.readyState>=1&&Math.abs(video.duration-3)<.08)`);
    const previews = outcomes.roughCuts.variants.map(variant => variant.preview_path);
    const decodedStarts = previews.map(file => execFileSync(ffmpegPath, ['-v', 'error', '-i', file, '-vf', 'scale=32:18',
      '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1']));
    check('the chapter cache contains two previews with different starting frames and audible tracks',
      previews.every(file => file.includes('agent-chapter-previews') && fs.statSync(file).size > 0) &&
      (await Promise.all(previews.map(file => probe(file)))).every(item => item.hasAudio) &&
      !decodedStarts[0].equals(decodedStarts[1]));
    await q('document.querySelector(".rough-cut-option video").play()');
    await until('document.querySelector(".rough-cut-option video").currentTime>.15');
    await q('document.querySelector(".rough-cut-option:last-child video").play()');
    await until('document.querySelector(".rough-cut-option:last-child video").currentTime>.15');
    check('playing one option pauses the other for clean A/B listening', await q('document.querySelector(".rough-cut-option video").paused'));
    await q('document.querySelector(".rough-cut-option:last-child video").pause()');
    await q("document.querySelectorAll('.rough-cut-beats > summary').forEach(summary => summary.click())");
    check('the comparison shows each cut’s narration cue and planned hold', await q(`(()=>{
      const [first, second] = document.querySelectorAll('.rough-cut-beats');
      return first?.open && second?.open && first.textContent.includes('Visible on cue') &&
        second.textContent.includes('Starts after the cue') && first.textContent.includes('1.30s') &&
        second.textContent.includes('Why do edits fail?');
    })()`));
    await shot('rough-cut-comparison');
    await until(`!document.querySelector('.rough-cut-option:last-child button.btn-primary')?.disabled`);
    await q('document.querySelector(".rough-cut-option:last-child button.btn-primary").click()');
    await until(`window.__fve.rawProject().editorialPlan?.rough_cuts?.['chapter-1']?.selection?.variant?.title==="Setup first"`);
    check('choosing a rough cut saves the decision without rebuilding the live timeline',
      outcomes.beforeRoughCuts === await q('JSON.stringify(window.__fve.rawProject().videoClips)'));
    const beforeApply = await q('window.__fve.history().past.length');
    await q(`window.__fve.seek(${edited});`);
    await until('document.querySelector(".rough-cut-apply button")?.disabled===false');
    await q('document.querySelector(".rough-cut-apply button").click()');
    await until(`Math.abs(window.__fve.duration()-${edited + 3})<.01 || !!document.querySelector('.pilot-context-error')`);
    assert.ok(Math.abs(await q('window.__fve.duration()') - (edited + 3)) < .01, await q('document.querySelector(".pilot-context-error")?.textContent'));
    check('the chosen cut button applies exact editable shots, in order, in one Undo step',
      await q(`window.__fve.history().past.length===${beforeApply + 1} &&
        JSON.stringify(window.__fve.rawProject().videoClips.slice(-2).map(clip=>[clip.in,clip.out]))==='[[0.3,1.5],[10.2,12]]'`));
    await q('window.__fve.dispatch({type:"undo"})');
    await until(`Math.abs(window.__fve.duration()-${edited})<.01`);
    check('plan card stays but is no longer actionable', await q('!!document.querySelector(".edit-plan")&&!document.querySelector(".edit-plan .plan-actions")'));
    if (result.real_speech) {
      // Re-transcribe the delivered edit: fillers gone, every content word still spoken.
      const after = await q(`window.api.runCaptions(window.__fve.exportData().project,{language:'en',source:'all',maxLen:0,verbatim:true})`);
      const norm = t => t.toLowerCase().replace(/[^a-z' ]+/g, ' ').split(/\s+/).filter(Boolean);
      const before = norm(outcomes.log.sentences.map(x => x.text).join(' ')), spoken = norm(after.segments.map(x => x.text).join(' '));
      const fillers = new Set(['um', 'uh', 'umm', 'uhh', 'er']), content = before.filter(w => !fillers.has(w)), kept = new Set(spoken);
      result.speech_after = after.segments.map(x => x.text).join(' ');
      result.lost_words = [...new Set(content.filter(w => !kept.has(w)))];
      result.fillers_after = spoken.filter(w => fillers.has(w)).length;
      // Fillers spoken together with a word are skipped and reported, never cut blindly.
      // Precision first: fillers that could not be confirmed stay (and are reported); none may be added.
      result.filler_recall = `${outcomes.fillers.removed_count || 0}/${outcomes.fillers.found}`;
      check('no more fillers are heard than before', result.fillers_after <= before.filter(w => fillers.has(w)).length);
      // Re-transcripts vary slightly (Whisper can re-hear an untouched word), so allow one difference;
      // with FVE_EDITORIAL_TRUTH (known word positions) the cut audio itself is checked.
      check('content words survive the cuts', result.lost_words.length <= 1);
      if (process.env.FVE_EDITORIAL_TRUTH) {
        const truth = JSON.parse(fs.readFileSync(process.env.FVE_EDITORIAL_TRUTH, 'utf8')), isFiller = c => /^(um|uh)$/.test(c.text);
        const ranges = outcomes.fillersDry.ranges || [];
        result.truth = ranges.map(r => ({ ...r, filler_cover: Math.max(0, ...truth.filter(isFiller).map(c => (Math.min(r.end, c.end) - Math.max(r.start, c.start)) / (c.end - c.start))),
          word_overlap: truth.filter(c => !isFiller(c)).reduce((n, c) => n + Math.max(0, Math.min(r.end, c.end) - Math.max(r.start, c.start)), 0) }));
        check('no filler cut touches a real word (ground truth)', result.truth.every(r => r.word_overlap <= 0.01));
        check('each filler cut removes the whole filler (ground truth)', result.truth.every(r => r.filler_cover >= 0.95));
      }
    }
    await q('document.querySelector(".pilot-undo").click()'); await wait(300);
    check('one Undo restores the original timeline', Math.abs(await q('window.__fve.duration()') - original) < 0.01);
    await q('window.__fve.dispatch({type:"redo"})');
    await until(`Math.abs(window.__fve.duration()-${edited})<0.01`);

    const { port } = settings.getExternalAgents();
    const enabled = await q('window.api.externalSetEnabled(true)');
    assert.ok(enabled.ok, enabled.error);
    const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
    const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
    mcp = new Client({ name: 'Editorial handoff fixture', version: '1.0' });
    await mcp.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${settings.externalToken()}` } },
    }));
    const call = async (name, args = {}) => {
      const response = await mcp.callTool({ name, arguments: args }, undefined, { timeout: 120000 });
      return JSON.parse(response.content.find(part => part.type === 'text').text);
    };
    const first = call('get_status');
    await until('!!document.querySelector(".external-approve")');
    await q(`[...document.querySelectorAll('.external-approve button')].find(button => button.textContent === 'Allow').click()`);
    const initialStatus = await first;
    check('external status includes the same saved brief', initialStatus.context.includes('White titles over the original footage'));
    check('the native save is the open project file', initialStatus.project.file === nativeFile);
    const file = path.join(dir, 'editorial-handoff.clipcraft.json');
    assert.ok((await call('save_project', { path: file })).saved);
    assert.equal((await call('close_project')).status.screen, 'home');
    assert.equal((await call('open_project', { path: file })).status.screen, 'editor');

    const plan = (await call('get_edit_plan')).approved;
    check('MCP reads the approved brief, source evidence and reviewed opening after a real reopen',
      plan.plan_id === outcomes.plan.plan_id && plan.story[0].status === 'reviewed' && plan.story[0].evidence[0].media_id === 'mv');
    const reopening = (await call('get_edit_plan', { chapter_id: 'chapter-1' })).chapter.rough_cut;
    check('MCP resumes from the chosen ordered shots and original narration ranges',
      reopening.selection.variant.title === 'Setup first' && reopening.selection.variant.shots[0].start_sec === 0.3 &&
      reopening.selection.narration.media_id === 'mv' && reopening.selection.narration.start_sec === 10.2 &&
      reopening.selection.beats[0].id === 'question' && reopening.selection.variant.beat_timing[0].visible_start_sec === 1.2);
    const reencoded = await call('propose_chapter_rough_cuts', { plan_id: plan.plan_id, chapter_id: 'chapter-1', comparison_id: reopening.comparison.id });
    assert.ok(reencoded.ok, reencoded.error);
    const refreshed = (await call('get_edit_plan', { chapter_id: 'chapter-1' })).chapter.rough_cut;
    check('the external agent can regenerate both previews and preserve the user decision',
      reencoded.variants.every(variant => fs.statSync(variant.preview_path).size > 0) &&
      refreshed.selection.variant.id === reopening.selection.variant.id && refreshed.selection.variant.preview_id !== reopening.selection.variant.preview_id);
    const added = await call('add_text', { text: 'Why it works', start_sec: 3, duration_sec: 1 });
    assert.ok(added.ok, added.error);
    const checkpoint = await call('update_chapter_checkpoint', { plan_id: plan.plan_id, chapter_id: 'chapter-2', status: 'ready_for_review',
      start_sec: 2, end_sec: 5, note: 'White explanation title added.' });
    assert.equal(checkpoint.chapter?.status, 'ready_for_review', checkpoint.error);
    let accepted;
    for (let i = 0; i < 6 && !accepted?.ready; i++) accepted = await call('complete_edit');
    assert.ok(accepted?.ready, accepted?.error);
    const status = async () => (await call('get_edit_plan')).approved.story.map(chapter => chapter.status);
    check('the MCP edit and checkpoint leave the reviewed opening intact',
      JSON.stringify(await status()) === JSON.stringify(['reviewed', 'ready_for_review']));
    await q(`(()=>{const title=window.__fve.rawProject().textClips.find(item=>item.text==='Why it works');
      window.__fve.dispatch({type:'update',track:'text',id:title.id,patch:{text:'Why it still works'}});})()`);
    await until(`window.__fve.rawProject().textClips.some(item=>item.text==='Why it still works')`);
    check('the human edit makes only the affected chapter need review',
      JSON.stringify(await status()) === JSON.stringify(['reviewed', 'needs_review']));
    const stale = (await call('get_edit_plan', { chapter_id: 'chapter-2' })).chapter;
    check('the external agent can identify the changed title in the stale chapter',
      stale.clip_changes.some(change => change.track === 'text' && change.clip_id === added.clip_id && change.change === 'changed'));
    const revised = await call('propose_edit_plan', {
      goal: 'Revise the explanation for new editors', hook: 'Keep the opening question', story: [{ note: 'Make the explanation clearer' }],
    });
    assert.equal(revised.status, 'awaiting_approval');
    assert.equal((await call('add_text', { text: 'Before external approval' })).approval_required, true);
    await until('!!document.querySelector(".edit-plan .plan-actions .btn-primary")');
    await q('document.querySelector(".edit-plan .plan-actions .btn-primary").click()');
    await until(`window.__fve.rawProject().editorialPlan?.approved?.id===${JSON.stringify(revised.plan_id)}`);
    check('the same approval card works for an external proposal without starting CraftAI', turn === 2);

    const switchToAutonomous = async () => {
      await until('!!document.querySelector(".pilot-approval-mode .dropdown-btn")');
      await q('document.querySelector(".pilot-approval-mode .dropdown-btn").click()');
      await until(`[...document.querySelectorAll('.pilot-approval-mode [role=option]')].some(option=>option.textContent==='Autonomous')`);
      await q(`[...document.querySelectorAll('.pilot-approval-mode [role=option]')].find(option=>option.textContent==='Autonomous').click()`);
      assert.equal((await call('get_status')).editing_mode, 'autonomous');
    };
    await switchToAutonomous();
    const protectedBrief = await call('propose_edit_plan', {
      goal: 'Unrequested replacement of the user brief', hook: 'Different opening', story: [{ note: 'New direction' }],
    });
    check('Autonomous mode still pauses before replacing a user-approved brief', protectedBrief.status === 'awaiting_approval');
    await until(`[...document.querySelectorAll('.edit-plan button')].some(button=>button.textContent==='Dismiss proposal')`);
    await q(`[...document.querySelectorAll('.edit-plan button')].find(button=>button.textContent==='Dismiss proposal').click()`);
    await until('!window.__fve.rawProject().editorialPlan?.proposal');
    await q(`(()=>{const {editorialPlan,...p}=window.__fve.rawProject();
      window.__fve.load({...p,id:'editorial-auto-fixture',name:'Autonomous fixture',videoClips:[],audioClips:[],textClips:[]});})()`);
    await until('window.__fve.rawProject().id==="editorial-auto-fixture"');
    check('a different project starts in Review mode', (await call('get_status')).editing_mode === 'review');
    await switchToAutonomous();
    const auto = await call('propose_edit_plan', { goal: 'Explain the opening', hook: 'Open with the question',
      story: [{ title: 'Hook', note: 'Open on the promise', start_sec: 0, end_sec: 3 }, { title: 'Context', note: 'Explain it', start_sec: 3, end_sec: 6 }] });
    assert.equal(auto.approved_by, 'autonomous', auto.error);
    const shotA = { media_id: 'mv', start_sec: 0, end_sec: 1, reason: 'Set the scene' };
    const shotB = { media_id: 'mv', start_sec: 10, end_sec: 12, reason: 'Show the promise' };
    const hook = { id: 'hook', kind: 'hook', at_sec: .3, line: 'Why do edits fail?', visual: 'The establishing shot', min_hold_sec: .65 };
    const mark = { beat_id: hook.id, start_sec: 10.1, end_sec: 11.4 };
    const { content } = await mcp.callTool({ name: 'propose_chapter_rough_cuts', arguments: {
      plan_id: auto.plan_id, chapter_id: 'chapter-1', narration: { media_id: 'mv', start_sec: 10.2, end_sec: 12 }, beats: [hook], alternatives: [
        { title: 'Promise first', reason: 'Lead with the question', shots: [shotB, shotA], reveals: [{ ...mark, shot_index: 0 }] },
        { title: 'Context first', reason: 'Build the question', shots: [shotA, shotB], reveals: [{ ...mark, shot_index: 1 }] },
      ],
    } }, undefined, { timeout: 120000 });
    const compared = JSON.parse(content[0].text);
    assert.ok(compared.ok, compared.error);
    check('the external agent receives encoded frames and can compare when the reveal lands',
      content.filter(part => part.type === 'image' && part.mimeType === 'image/jpeg').length === compared.frames.length &&
      compared.frames.length > 1 && compared.variants[0].beat_timing[0].status === 'covers_cue' &&
      compared.variants[1].beat_timing[0].status === 'starts_after_cue');
    const variant_id = compared.variants[0].id;
    const chosen = await call('choose_chapter_rough_cut', { plan_id: auto.plan_id, chapter_id: 'chapter-1', comparison_id: compared.comparison_id,
      variant_id, reason: 'The question gives the opening a specific viewer payoff.' });
    assert.equal(chosen.selected_by, 'autonomous', chosen.error);
    const applied = await call('apply_chapter_rough_cut', { plan_id: auto.plan_id, chapter_id: 'chapter-1', variant_id, start_sec: 0 });
    check('the external agent approves, chooses and applies a new opening autonomously',
      applied.ok && applied.start_sec === 0 && applied.end_sec === 3 && applied.beat_timing[0].visible_start_sec === .1);
    const next = await call('add_media', { media_id: 'mv' });
    assert.ok(next.ok, next.error);
    const join = await call('review_chapter_join', { plan_id: auto.plan_id, left_chapter_id: 'chapter-1', right_chapter_id: 'chapter-2', seconds_each_side: 1 });
    assert.ok(join.ok, join.error);
    check('chapter join review examines the rendered timeline on both sides of the cut',
      join.join.at_sec === 3 && join.start_sec === 2 && join.end_sec === 4 &&
      join.frames.some(frame => frame.time_sec < 3) && join.frames.some(frame => frame.time_sec >= 3) && fs.existsSync(join.artifact.path));
    let finalAuto;
    for (let i = 0; i < 8 && !finalAuto?.ready; i++) finalAuto = await call('complete_edit');
    assert.ok(finalAuto?.ready, finalAuto?.error);
    // Exercise the delivered-file review through MCP rather than the review-clip cache.
    for (let i = 0; i < 2; i++) assert.ok((await call('add_media', { media_id: 'mv' })).ok);
    const delivery = await call('export_video', {
      file_path: path.join(dir, 'editorial-delivery.mp4'), quality: 'low', resolution: 480,
    });
    check('export samples the ending beyond the 30-second diagnostics window', delivery.ok &&
      delivery.output_review.reviewed_end_sec === 30 &&
      delivery.frames.at(-1).time_sec > delivery.metadata.duration_sec - .1);

    const movingFile = path.join(dir, 'moving-patch.mp4');
    execFileSync(ffmpegPath, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=black:s=640x360:r=30:d=4',
      '-f', 'lavfi', '-i', 'testsrc2=s=48x40:r=30:d=4',
      '-filter_complex', "[0:v][1:v]overlay=x='24+140*t':y=160", '-c:v', 'libx264', '-pix_fmt', 'yuv420p', movingFile]);
    const barsFile = path.join(dir, 'progress-bars.png'), barsPixels = Buffer.alloc(540 * 960 * 4);
    for (let y = 177; y < 185; y++) for (const left of [177, 216, 255, 294, 333]) {
      for (let x = left; x < left + 30; x++) barsPixels.writeUInt32LE(0xffffce32, (y * 540 + x) * 4);
    }
    fs.writeFileSync(barsFile, require('electron').nativeImage.createFromBitmap(barsPixels, { width: 540, height: 960 }).toPNG());
    const [moving, bars] = await q(`window.api.probePaths(${JSON.stringify([movingFile, barsFile])})`);
    assert.ok(!moving.error && !bars.error);
    const points = Array.from({ length: 121 }, (_, frame) => {
      const t = frame / 30;
      return { t, x: (48 + 140 * t) / 640, y: .5, c: frame < 115 ? .96 : .22 };
    });
    const portrait = { id: 'portrait-review', name: 'Portrait review fixture', ratio: '9:16', width: 540, height: 960, fps: 30,
      media: [{ ...moving, id: 'moving' }, { ...bars, id: 'bars' }],
      videoClips: [{ id: 'subject', mediaId: 'moving', in: 0, out: 4, crop: { l: .3418, r: .3418, t: 0, b: 0 },
        track: { points, box: { w: .075, h: .11 }, fps: 30, method: 'template' } }],
      overlayClips: [{ id: 'collision', mediaId: 'bars', in: 0, out: .2, start: 1.1 },
        { id: 'clear', mediaId: 'bars', in: 0, out: 2, start: 2, transform: { x: 0, y: .13 } }],
      textClips: [{ id: 'title', text: 'HOUSE OF GLASS', start: 0, duration: 4, font: 'lilita', size: 48, x: .5, y: .184,
        animIn: { id: 'none', dur: 0 }, animOut: { id: 'none', dur: 0 } },
      { id: 'subject-caption', caption: true, text: 'MMMMM', start: 1.65, duration: .25, font: 'lilita', size: 94, x: .41, y: .5,
        word_timing: 'measured', words: [{ text: 'MMMMM', start: 0, end: .25, timing: 'measured' }],
        animIn: { id: 'none', dur: 0 }, animOut: { id: 'none', dur: 0 } },
      { id: 'next-caption', caption: true, text: 'NEXT', start: 1.95, duration: .2, font: 'lilita', size: 48, x: .5, y: .55 },
      { id: 'outside-caption', caption: true, text: 'OUTSIDE', start: 2.17, duration: .3, font: 'lilita', size: 38, x: .5, y: .85 }],
    };
    await q(`window.__fve.load(${JSON.stringify(portrait)})`);
    await until('window.__fve.rawProject().id === "portrait-review"');
    const animated = await call('add_graphic', { name: 'Animated progress check', start_sec: 1.4, duration_sec: 1.2, code:
      'export default function render({frame,width,height,kit}) {' +
      'const bar = frame === 4 ? kit.svg`<rect x="177" y="177" width="186" height="8" fill="#ffd134"/>` : "";' +
      'const block = frame >= 20 && frame <= 26 ? kit.svg`<rect x="200" y="406" width="330" height="150" fill="#ff4e91"/>` : "";' +
      'return kit.svg`<svg viewBox="0 0 ${width} ${height}">${bar}${block}</svg>`;}',
    });
    assert.ok(animated.ok, animated.error);
    const visual = await call('review_section', { start_sec: 0, end_sec: 4, sample_times_sec: [0, 2.5] });
    assert.ok(visual.ok, visual.error);
    const { visual_layout: layout, subject_framing: framing } = visual.timeline;
    result.visual_audit = { layout, framing };
    check('review detects a brief transparent progress-bar collision between requested stills',
      layout.available && layout.candidates.some(issue => issue.clips.some(c => c.clip_id === 'collision') && issue.start_sec === 1.1 && issue.end_sec === 1.3));
    check('the same bars placed clear of the title produce no collision', layout.candidates.every(issue => issue.clips.every(c => c.clip_id !== 'clear')));
    const brief = layout.candidates.find(issue => issue.code === 'layout_overlap' && issue.clips.some(c => c.clip_id === animated.clip_id));
    check('review finds a one-frame collision by decoding actual animated graphic alpha',
      layout.motion_graphic_overlays === 1 && Math.abs(brief?.start_sec - 46 / 30) < .001 && Math.abs(brief.end_sec - 47 / 30) < .001);
    check('review detects both the graphic and the caption covering the tracked subject',
      layout.subject_overlap_frames > 0 && [animated.clip_id, 'subject-caption'].every(id => layout.candidates.some(issue =>
        issue.code === 'subject_covered_by_overlay' && issue.subject_clip_id === 'subject' && issue.clips.some(c => c.clip_id === id))));
    check('portrait framing measures both ends, partial crop loss and weak tracking separately',
      framing.measured_clip_frames > 100 &&
      framing.candidates.filter(issue => issue.code === 'subject_center_outside').length === 2 &&
      framing.candidates.some(issue => issue.code === 'subject_patch_clipped') &&
      framing.candidates.some(issue => issue.code === 'subject_tracking_uncertain'));
    const automatic = await call('review_section', { start_sec: 0, end_sec: 4 });
    check('automatic review includes an encoded frame during the flagged collision',
      automatic.ok && automatic.frames.some(frame => frame.time_sec >= 1.1 && frame.time_sec < 1.3)
      && automatic.frames.some(frame => Math.abs(frame.time_sec - 46 / 30) < .002));
    const offGrid = await call('review_section', { start_sec: 1.451, end_sec: 1.61 });
    check('a section starting between frames still attaches the actual collision frame',
      offGrid.ok && offGrid.timeline.visual_layout.candidates.some(issue => issue.clips.some(c => c.clip_id === animated.clip_id))
      && offGrid.frames.some(frame => Math.abs(frame.time_sec - 46 / 30) < .002));
    const captionsBefore = await q('window.__fve.rawProject().textClips');
    const range = { start_sec: 1.65, end_sec: 2.17 };
    const scoped = await call('edit_text', { clip_id: 'captions', range, y: .82 });
    const captionsAfter = await q('window.__fve.rawProject().textClips');
    check('one caption style call moves two cues and preserves their timing and the next shot', scoped.ok && scoped.captions === 2 &&
      JSON.stringify(captionsAfter) === JSON.stringify(captionsBefore.map(c => ['subject-caption', 'next-caption'].includes(c.id) ? { ...c, y: .82 } : c)));
    const scopedReview = await call('review_section', { start_sec: 1.6, end_sec: 2.35, sample_times_sec: [1.75, 2] });
    check('rendered review confirms both moved captions clear the tracked subject', scopedReview.ok && scopedReview.timeline.visual_layout.available &&
      scopedReview.frames.length >= 2 && !scopedReview.timeline.visual_layout.candidates.some(issue => issue.code === 'subject_covered_by_overlay' &&
        issue.clips.some(clip => ['subject-caption', 'next-caption'].includes(clip.clip_id))));
    const multi = { ...portrait, id: 'completion-sheets', overlayClips: [], textClips: Array.from({ length: 13 }, (_, index) => ({
      id: `review-caption-${index}`, caption: true, start: index * .3, duration: .16, text: `Word ${index}`, y: .74,
    })) };
    await q(`window.__fve.load(${JSON.stringify(multi)})`);
    await until('window.__fve.rawProject().id === "completion-sheets"');
    const moveMany = await call('edit_text', { clip_id: 'captions', range: { start_sec: 0, end_sec: 4 }, y: .72 });
    assert.equal(moveMany.captions, 13, moveMany.error);
    const { content: reviewContent } = await mcp.callTool({ name: 'complete_edit', arguments: {} });
    const reviewBatch = JSON.parse(reviewContent[0].text);
    check('one completion pass sends two contact sheets and a standalone frame for thirteen changed captions',
      !reviewBatch.ready && reviewBatch.review_required && reviewBatch.checked_regions === 13 && reviewBatch.total_regions === 13 &&
      reviewContent.filter(part => part.type === 'image' && part.mimeType === 'image/jpeg').length === 3 &&
      JSON.stringify(reviewBatch.review_images.map(image => image.cells?.length || 1)) === '[6,6,1]' &&
      reviewBatch.review_images.flatMap(image => image.cells || [reviewBatch.frames.find(frame => frame.id === image.id)])
        .every((cell, index) => cell.time_sec >= index * .3 && cell.time_sec < index * .3 + .16));
    const completeMany = await call('complete_edit');
    check('completion accepts the same edit after all thirteen timestamps are reviewed', completeMany.ready && completeMany.visual_samples_checked);
    const exactPortrait = { ...multi, id: 'portrait-exact-delivery', width: 1080, height: 1920, resolution: 1080, textClips: [],
      videoClips: [{ id: 'trimmed-subject', mediaId: 'moving', in: .25, out: 3.379, speed: 1 }],
      media: multi.media.filter(item => item.id === 'moving') };
    await q(`window.__fve.load(${JSON.stringify(exactPortrait)})`);
    await until('window.__fve.rawProject().id === "portrait-exact-delivery"');
    const trackArgs = { clip_id: 'trimmed-subject', pick: { x: (48 + 140 * .25) / 640, y: .5 }, reframe: false };
    const lateFrame = await call('inspect_frames', { source: 'clip', clip_id: trackArgs.clip_id, times_sec: [.5] });
    const wrongStart = await call('track_subject', { ...trackArgs, frame_id: lateFrame.frames[0].id });
    check('tracking failure returns a usable raw-start inspection request', wrongStart.error && wrongStart.failed_operation_id &&
      wrongStart.tracking_failure?.code === 'tracking_job_failed' && wrongStart.tracking_failure.retry_inspection.times_sec[0] === 0 &&
      wrongStart.tracking_failure.source_range.start_sec === .25);
    const retry = await call('inspect_frames', wrongStart.tracking_failure.retry_inspection);
    const tracked = await call('track_subject', { ...trackArgs, frame_id: retry.frames[0].id, allow_low_confidence: true, retry_of: wrongStart.failed_operation_id });
    const finalTrack = await q('window.__fve.rawProject().videoClips[0].track');
    result.tracking_retry = { first: finalTrack?.points[0]?.t, last: finalTrack?.points.at(-1)?.t, error: tracked.error };
    check('retrying from the supplied frame tracks a fractional trim without extending past it',
      tracked.ok && finalTrack.points[0].t === .25 && finalTrack.points.at(-1).t <= 3.379 && finalTrack.points.at(-1).t >= 3.30);
    const size = { width: 1080, height: 1920 };
    const outputOptions = { quality: 'low', dimensions: size, encoder_preset: 'ultrafast' };
    const fixedVideo = await call('export_video', { ...outputOptions, file_path: path.join(dir, 'portrait-exact.mp4') });
    const fixedFolder = await call('export_project_folder', { ...outputOptions, name: 'Portrait exact folder', destination_folder: dir });
    const matches = output => output.width === size.width && output.height === size.height;
    result.portrait_delivery = { video: fixedVideo.metadata, folder: fixedFolder.metadata };
    check('exact portrait dimensions match both encoded files and their returned metadata', fixedVideo.ok && fixedFolder.ok &&
      [fixedVideo, fixedFolder].every(output => matches(output.metadata)) &&
      (await Promise.all([probe(fixedVideo.file), probe(fixedFolder.file)])).every(matches));

    const narrated = { ...exactPortrait, id: 'narration-review', width: 640, height: 360, ratio: '16:9', overlayClips: [],
      videoClips: [{ id: 'action', mediaId: 'moving', in: 0, out: 1.2, crop: { l: .65 } },
        { id: 'context', mediaId: 'moving', in: 1.2, out: 3 }] };
    await q(`window.__fve.load(${JSON.stringify(narrated)})`);
    await until('window.__fve.rawProject().id === "narration-review"');
    const actionBeat = { id: 'show-motion', start_sec: .23, end_sec: .97, line: 'The magenta square moves across the frame.',
      visual: 'The square is visible and its position changes across the samples.' };
    const contextBeat = { id: 'explain-background', start_sec: 1.4, end_sec: 2.2, line: 'Now consider the setup.',
      visual: 'A wide view establishes the background and the space around the square.' };
    const { content: beatContent } = await mcp.callTool({ name: 'review_section', arguments: {
      start_sec: .021, end_sec: 2.5, narration_beats: [actionBeat, contextBeat],
    } });
    const beatResult = JSON.parse(beatContent[0].text);
    assert.ok(beatResult.ok, beatResult.error);
    const evidence = beatResult.narration_review;
    check('key spoken beats receive three timestamped encoded images each',
      beatContent.filter(part => part.type === 'image').length === 6 &&
      evidence.beats.every(beat => beat.samples.length === 3 &&
        beat.samples.every(sample => sample.time_sec >= beat.start_sec - 1 / 30 && sample.time_sec <= beat.end_sec &&
          beatResult.frames.some(frame => frame.id === sample.frame_id))));
    const pending = await call('complete_edit');
    check('capturing beat frames alone keeps completion pending',
      !pending.ready && pending.narration_review_pending.every(beat => beat.status === 'awaiting_verdict'));
    const recorded = await call('record_narration_review', { review_id: evidence.review_id, verdicts: [
      { id: actionBeat.id, verdict: 'mismatch', observed: 'The crop shows the background while the moving square is outside the frame.' },
      { id: contextBeat.id, verdict: 'supporting', observed: 'The wide view establishes the stage before explaining the movement.' },
    ] });
    const failedMatch = await call('complete_edit');
    check('completion refuses an observed mismatch and accepts purposeful supporting footage',
      recorded.ok && !failedMatch.ready && failedMatch.pending_count === 1 && failedMatch.narration_review_pending[0].status === 'mismatch');
    const fix = await call('set_transform', { clip_id: 'action', fit: 'fit' });
    assert.ok(fix.ok, fix.error);
    const changedBeat = await call('complete_edit');
    check('the repaired beat needs fresh frames while the reviewed context stays accepted',
      !changedBeat.ready && changedBeat.pending_count === 1 &&
      changedBeat.narration_review_pending[0].status === 'needs_new_frames');
    const repaired = await call('review_section', { start_sec: 0, end_sec: 1.2, narration_beats: [actionBeat] });
    assert.ok(repaired.ok, repaired.error);
    const passed = await call('record_narration_review', { review_id: repaired.narration_review.review_id, verdicts: [
      { id: actionBeat.id, verdict: 'match', observed: 'The square stays visible and shifts right over the cue samples.' },
    ] });
    assert.ok(passed.ok && !passed.pending_count, passed.error);
    let beatDone;
    for (let i = 0; i < 6 && !beatDone?.ready; i++) beatDone = await call('complete_edit');
    check('fresh picture evidence and a matching verdict clear the narration check', beatDone?.ready === true);

    result.outcomes = { log: { sentences: outcomes.log.sentences_total, fillers: outcomes.log.fillers, retakes: outcomes.log.retakes }, fillers: outcomes.fillers.removed_count, retakes: outcomes.retakes.removed_count,
      silences: outcomes.silences.removed_count, bpm: outcomes.beats.bpm, critique: { score: outcomes.critique.score, issues: outcomes.critique.issues.map(i => i.code), lufs: outcomes.critique.metrics.integrated_lufs } };
    check('no renderer exceptions', !result.errors.length);
  } catch (error) { result.error = error.stack; try { await shot('failure'); } catch {} }
  finally { await mcp?.close().catch(() => {}); }
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result, null, 2)); app.exit(result.error ? 1 : 0);
};
