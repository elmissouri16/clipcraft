// Editorial engine and tools: fillers, retakes, highlights, footage log, edit
// plans, critique, completion gate inputs and beat grids, against the real
// reducer with a faked transcription/analysis host.
// Usage: node tests/unit/agents/test-editorial.mjs
import assert from 'node:assert/strict';
import { emptyProject, historyReducer, normalizeProject, exportDuration, videoLayout, newGap, planBeatRevision } from '../../../src/state/store.js';
import { createToolRunner, TOOL_DECLARATIONS } from '../../../src/features/agent/tools.js';
import { TOOL_GROUPS, CORE_TOOLS } from '../../../src/features/agent/toolCatalog.js';
import { transcriptWords, findFillers, findRetakes, sentences, wordCuts, remapWords, hookCandidates, critiqueProject, introducedIssues } from '../../../src/features/agent/editorial.js';
import { textMatcher } from '../../../shared/searchText.mjs';
import { describeToolActivity } from '../../../src/features/agent/toolActivity.js';
import { alignRoughCutPayoffs, normalizeRoughCutRecipe, roughCutBeatTiming, roughCutPayoffIssues } from '../../../shared/editorialPlan.mjs';

const checks = [];
const check = async (name, fn) => { await fn(); checks.push(name); };
const near = (a, b, eps = 0.02) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);
// Words: [text, start, end]; measured timing.
const seg = list => ({ start: list[0][1], end: list.at(-1)[2], text: list.map(w => w[0]).join(' '), word_timing: 'measured', words: list.map(([text, start, end]) => ({ text, start, end, timing: 'measured' })) });

const SEGMENTS = [
  seg([['So', 0.2, 0.4], ['um', 0.5, 0.8], ['today', 0.9, 1.2], ['we', 1.25, 1.4], ['test', 1.45, 1.8], ['this.', 1.85, 2.2]]),
  seg([['The', 3.0, 3.2], ['best', 3.25, 3.5], ['way', 3.55, 3.8], ['is', 3.85, 4.0]]),
  seg([['The', 4.6, 4.8], ['best', 4.85, 5.1], ['way', 5.15, 5.4], ['is', 5.45, 5.6], ['to', 5.65, 5.8], ['cut', 5.85, 6.1], ['retakes.', 6.15, 6.6]]),
  seg([['Why', 7.0, 7.2], ['do', 7.25, 7.4], ['most', 7.45, 7.7], ['edits', 7.75, 8.0], ['fail', 8.05, 8.3], ['in', 8.35, 8.45], ['3', 8.5, 8.7], ['seconds?', 8.75, 9.3]]),
  seg([['uh', 9.6, 9.9], ['I', 10.0, 10.1], ['I', 10.2, 10.3], ['think', 10.35, 10.7], ['so.', 10.75, 11.0]]),
];

await check('fillers are hesitations by default; discourse markers only on request', () => {
  const words = transcriptWords([...SEGMENTS, seg([['you', 12, 12.2], ['know', 12.25, 12.5], ['right.', 12.6, 12.9]])]);
  assert.deepEqual(findFillers(words).map(f => f.text), ['um', 'uh']);
  assert.deepEqual(findFillers(words, { discourse: true }).map(f => f.text), ['um', 'uh', 'you know']);
  // Darija "yes" and Arabic "mother" are words, not fillers.
  const ar = transcriptWords([seg([['آه', 0, 0.3], ['امم', 0.4, 0.8], ['ام', 0.9, 1.1], ['يعني', 1.2, 1.5]])]);
  assert.deepEqual(findFillers(ar, { language: 'ar' }).map(f => f.text), ['امم']);
  assert.deepEqual(findFillers(ar, { language: 'ar', discourse: true }).map(f => f.text), ['امم', 'يعني']);
});

await check('retakes keep the later take; stutters drop the first repeat', () => {
  const words = transcriptWords(SEGMENTS), found = findRetakes(words);
  const restart = found.find(r => r.kind === 'restart');
  assert.equal(restart.removed, 'The best way is'); assert.match(restart.kept, /^The best way is to cut/);
  near(restart.start, 3.0); near(restart.end, 4.6);
  const stutter = found.find(r => r.kind === 'stutter');
  assert.equal(stutter.removed, 'I'); near(stutter.start, 10.0); near(stutter.end, 10.2);
});

// Evenly spaced words of a plain sentence, one per 0.3 s.
const say = (text, at = 0) => transcriptWords([seg(text.split(' ').map((w, i) => [w, at + i * 0.3, at + i * 0.3 + 0.28]))]);
await check('fillers of one language are never cut from another', () => {
  const cut = (text, options) => findFillers(say(text), options).map(f => f.text);
  assert.deepEqual(cut('eu tenho um carro e um gato que não para de miar'), [], 'Portuguese "um" is an article');
  assert.deepEqual(cut('er ist um acht Uhr in der Schule und ich nicht'), [], 'German "er" and "um"');
  assert.deepEqual(cut('er ist um acht Uhr da', { language: 'de' }), []);
  assert.deepEqual(cut('it is 5 mm wide and the gap is um 3 mm'), ['um'], 'a length is not a hum');
  assert.deepEqual(cut('مجلس أمم آسيا امم اليوم', { language: 'ar' }), ['امم'], '"nations" stays');
  assert.deepEqual(cut('אם אתה רוצה אממ לבוא'), ['אממ'], 'Hebrew is recognized by its script');
  assert.deepEqual(cut('I like it and you like the plan', { discourse: true }), []);
  assert.deepEqual(cut('it was, like, the best day of my life', { discourse: true }), ['like,']);
});
await check('finished parallel sentences and deliberate repeats are not retakes', () => {
  const kinds = text => findRetakes(say(text)).map(r => r.kind);
  assert.deepEqual(kinds('We cut the intro. We cut the outro.'), []);
  assert.deepEqual(kinds('This is very very good and no no we stay.'), []);
  assert.deepEqual(kinds("Let's do it again."), []);
  assert.deepEqual(kinds('We cut the intro. We cut the intro and the outro.'), ['restart']);
  assert.deepEqual(kinds('Sorry again. Here is the plan.'), ['restart_cue']);
});
await check('hook words match whole words only, with attached Arabic particles', () => {
  const strong = text => hookCandidates(sentences(say(text)))[0].reasons.includes('strong words');
  assert.equal(strong('وصل القطار سريعا إلى المدينة اليوم'), false); assert.equal(strong('هذا هو السر الذي نبحث عنه'), true);
  assert.equal(strong('please leave a comment below the video'), false); assert.equal(strong('comment faire un bon montage vite'), true);
});
await check('text search folds Arabic, Hebrew and accented spelling', () => {
  const found = (query, text) => textMatcher(query)(text);
  assert.ok(found('الى المدرسه', 'ذهبت إلى المَدْرَسة أمس') && found('שלום', 'שָׁלוֹם') && found('cafe', 'Un CAFÉ noir') && found('٢٠٢٦', 'سنة 2026'));
  assert.ok(!found('가', '각') && !found('مدرس', 'مدينة') && found('', 'anything'));
});

await check('word cuts never clip neighbouring words and align to frames', () => {
  const words = transcriptWords(SEGMENTS), { cuts } = wordCuts(findFillers(words), words, { total: 11, fps: 30, handle_sec: 0.04 });
  assert.equal(cuts.length, 2);
  for (const c of cuts) {
    assert.ok(Math.abs(c.start * 30 - Math.round(c.start * 30)) < 1e-6 && Math.abs(c.end * 30 - Math.round(c.end * 30)) < 1e-6);
    assert.ok(!words.some(w => !['um', 'uh'].includes(w.text) && w.start < c.end && w.end > c.start), 'a kept word overlaps a cut');
  }
  const estimated = wordCuts([{ start: 1, end: 2, estimated: true }], words, { total: 11 });
  assert.equal(estimated.cuts.length, 0); assert.equal(estimated.skipped[0].reason, 'estimated word timing');
});

await check('remapped words follow ripple cuts', () => {
  const words = [{ text: 'a', start: 0, end: 1 }, { text: 'b', start: 2, end: 3 }, { text: 'c', start: 4, end: 5 }];
  const out = remapWords(words, [{ start: 1.5, end: 3.5 }]);
  assert.deepEqual(out.map(w => w.text), ['a', 'c']); near(out[1].start, 2); near(out[1].end, 3);
});

await check('hook candidates prefer questions, numbers and strong words', () => {
  const ranked = hookCandidates(sentences(transcriptWords(SEGMENTS)));
  assert.match(ranked[0].text, /^Why do most edits fail/); assert.ok(ranked[0].reasons.includes('question'));
});

// ---------- Tools against the real reducer ----------
const base = () => ({ past: [], future: [], present: { ...normalizeProject({}), fps: 30, ratio: '16:9', width: 1920, height: 1080,
  media: [{ id: 'm', name: 'talk.mp4', type: 'video', duration: 20, width: 1920, height: 1080, hasAudio: true, path: '/tmp/talk.mp4' },
    { id: 'song', name: 'song.mp3', type: 'audio', duration: 20, path: '/tmp/song.mp3' }],
  videoClips: [{ id: 'v', mediaId: 'm', in: 0, out: 12, speed: 1, volume: 1 }],
  textClips: [{ id: 'c1', caption: true, text: 'Why do most edits fail', start: 7, duration: 2.3, y: 0.8 }] } });
let state = base(), transcriptions = 0, loudnessCalls = 0;
const captionOptions = [];
const ctx = { getProject: () => state.present, dispatch: a => { state = historyReducer(state, a); }, settle: async () => {},
  api: {
    runCaptions: async (_p, options) => { transcriptions++; captionOptions.push(options); return { ok: true, segments: structuredClone(SEGMENTS) }; },
    agentLoudness: async () => { loudnessCalls++; return { ok: true, integrated_lufs: -9.5, true_peak_db: -0.2 }; },
    agentBeats: async (_p, opts) => ({ ok: true, bpm: 120, tempo_confidence: 0.8, beats: [0.5, 1, 1.5, 2], downbeats: [0.5, 2.5], accents: [0.5], downbeat_method: 'estimated', analyzed_sec: opts.end_sec ? opts.end_sec - (opts.start_sec || 0) : 20 }),
  } };
const runner = createToolRunner(ctx);

await check('editorial tools are declared, grouped and the plan/guide are core', () => {
  for (const name of ['log_footage', 'remove_fillers', 'remove_retakes', 'find_highlights', 'propose_edit_plan', 'edit_guide', 'critique_edit', 'get_beats'])
    assert.ok(TOOL_DECLARATIONS.some(t => t.name === name), name);
  assert.ok(TOOL_GROUPS.editorial.includes('log_footage') && TOOL_GROUPS.audio.includes('get_beats'));
  // Editorial tools live in their group: the always-loaded core stays small for free-tier providers.
  assert.ok(!CORE_TOOLS.includes('edit_guide') && TOOL_GROUPS.editorial.includes('edit_guide') && TOOL_GROUPS.editorial.includes('propose_edit_plan'));
});

await check('edit_guide returns the workflow and genre recipes', async () => {
  const flow = await runner.run('edit_guide', { topic: 'workflow' });
  assert.match(flow.guide, /log_footage/); assert.match((await runner.run('edit_guide', { topic: 'tiktok' })).guide, /9:16/);
  assert.ok((await runner.run('edit_guide', { topic: 'nope' })).error);
});

await check('log_footage lists sentences with shot-free flags from one transcription', async () => {
  const log = await runner.run('log_footage', { include_scenes: false });
  assert.equal(log.error, undefined); assert.equal(log.changed, undefined);
  assert.equal(log.fillers.count, 2); assert.equal(log.retakes.length, 1); assert.equal(log.stutters, 1);
  assert.ok(log.sentences.find(s => s.text.startsWith('The best way is')).flags.some(f => /false start/.test(f)));
  assert.ok(log.hook_candidates.length > 0);
  assert.equal(transcriptions, 1);
});

await check('remove_fillers dry run edits nothing; apply ripples captions and reuses the transcript', async () => {
  const before = state.present;
  const dry = await runner.run('remove_fillers', { dry_run: true });
  assert.equal(dry.cuts, 2); assert.equal(state.present, before);
  const applied = await runner.run('remove_fillers', {});
  assert.equal(applied.status, 'applied'); assert.equal(applied.removed_count, 2);
  // Each cut takes the filler plus up to 0.25 s of the pause around it.
  assert.ok(applied.removed_sec > 0.6 && applied.removed_sec < 1.1, String(applied.removed_sec));
  near(exportDuration(state.present), 12 - applied.removed_sec, 0.006); // removed_sec is rounded to 0.01
  // Only the first filler (0.5–0.8 s) precedes the caption at 7 s.
  assert.ok(state.present.textClips[0].start > 6.55 && state.present.textClips[0].start < 6.7, String(state.present.textClips[0].start));
  assert.equal(transcriptions, 1, 'remapped words, no second transcription');
  assert.equal((await runner.run('remove_fillers', {})).removed_count, 0);
});

await check('remove_retakes previews, rejects stale ids and removes the chosen take', async () => {
  const dry = await runner.run('remove_retakes', { dry_run: true });
  const restart = dry.candidates.find(c => c.kind === 'restart');
  assert.ok(restart && dry.candidates.some(c => c.kind === 'stutter')); assert.deepEqual(dry.selected, []);
  const untouched = state.present, unnamed = await runner.run('remove_retakes', { kinds: ['restart'] });
  assert.equal(state.present, untouched, 'nothing is cut before a retake is named'); assert.deepEqual([unnamed.dry_run, unnamed.candidates.length], [true, 1]);
  assert.match((await runner.run('remove_retakes', { retake_ids: ['r99'] })).error, /unknown/);
  const length = exportDuration(state.present);
  const applied = await runner.run('remove_retakes', { retake_ids: [restart.id] });
  assert.equal(applied.status, 'applied'); assert.ok(exportDuration(state.present) < length - 1.2);
  const again = await runner.run('remove_retakes', { dry_run: true });
  assert.ok(!again.candidates.some(c => c.kind === 'restart'));
  assert.equal(transcriptions, 1);
});

await check('find_highlights returns windows ending on sentence boundaries', async () => {
  const res = await runner.run('find_highlights', { clip_length_sec: 5 });
  assert.match(res.candidates[0].text, /^Why/);
  const w = res.windows[0]; assert.ok(w.end_sec > w.start_sec && w.end_sec <= exportDuration(state.present));
});

await check('a plan persists independently of timeline Undo and resumes across agent runners', async () => {
  const before = state.present;
  const { projectDoc } = await import('../../../src/state/projectFile.js');
  const { projectRevision } = await import('../../../src/features/agent/context.js');
  const { nativeRequestContext } = await import('../../../src/features/agent/runNativeAgent.js');
  const args = { goal: 'A 30 s TikTok', platform: 'tiktok', target_duration_sec: 30, hook: 'Open on the question',
    audience: 'First-time editors', promise: 'Understand the cut', visuals: ['White cards'],
    story: [{ start_sec: 7, end_sec: 9, note: 'Hook\u0000 question', evidence: [{ media_id: 'm', start_sec: 7, end_sec: 9 }] },
      { note: '' }, { title: 'Payoff', note: 'Show the answer' }], cuts: ['Fillers', 3] };
  const past = state.past.length;
  const res = await runner.run('propose_edit_plan', args);
  assert.equal(res.status, 'awaiting_approval');
  assert.equal(state.past.length, past);
  assert.equal(projectRevision(state.present), projectRevision(before));
  const activity = describeToolActivity('propose_edit_plan', args, before, res, before);
  assert.equal(activity.plan.story.length, 2); assert.equal(activity.plan.story[0].note, 'Hook  question'); assert.deepEqual(activity.plan.cuts, ['Fillers']);
  assert.ok((await runner.run('propose_edit_plan', { goal: 'x' })).error);
  const other = createToolRunner({ ...ctx, externalEditor: true });
  assert.equal((await other.run('get_edit_plan', {})).pending.plan_id, res.plan_id);
  assert.equal((await other.run('add_text', { text: 'Too early' })).approval_required, true);
  assert.match((await other.run('update_chapter_checkpoint', { plan_id: res.plan_id, chapter_id: 'chapter-1', status: 'in_progress' })).error, /approved plan/);
  // A reply in the chat answers the plan, but only one the user already had in front of them: the request that
  // proposed it cannot approve it.
  const pending = state;
  assert.match((await runner.run('approve_edit_plan', { plan_id: res.plan_id, decision: 'approve' })).error, /not seen this plan/);
  assert.equal(state.present.editorialPlan.approved || null, null); assert.equal(state.present.editorialPlan.proposal.id, res.plan_id);
  const replying = createToolRunner(ctx);
  assert.equal((await replying.run('add_text', { text: 'Too early' })).approval_tool, 'approve_edit_plan');
  assert.match((await replying.run('approve_edit_plan', { plan_id: 'other', decision: 'approve' })).error, /No plan with this ID/);
  assert.equal((await replying.run('approve_edit_plan', { plan_id: res.plan_id, decision: 'approve' })).status, 'approved');
  assert.deepEqual([state.present.editorialPlan.approved.id, state.present.editorialPlan.approved.approved_by, state.present.editorialPlan.proposal], [res.plan_id, 'user', null]);
  assert.equal((await replying.run('add_text', { text: 'Now it edits' })).changed, true);
  state = pending;
  assert.equal((await createToolRunner(ctx).run('approve_edit_plan', { plan_id: res.plan_id, decision: 'dismiss' })).status, 'dismissed');
  assert.deepEqual([state.present.editorialPlan?.approved || null, state.present.editorialPlan?.proposal || null], [null, null]);
  state = pending;
  const resolve = (planId, approve) => dispatch({ type: 'resolveEditorialPlan', projectId: state.present.id,
    expected: state.present.editorialPlan, planId, approve });
  dispatch({ type: 'setProject', patch: { background: '#333333' } });
  assert.equal((await other.run('get_edit_plan', {})).pending.stale, true);
  resolve(res.plan_id, true);
  assert.ok(!state.present.editorialPlan.approved, 'an intervening manual edit blocks stale approval');
  dispatch({ type: 'undo' });
  resolve(res.plan_id, true);
  assert.ok(state.present.editorialPlan.approved);
  assert.match(nativeRequestContext(projectRevision(state.present), state.present), /White cards/);
  const status = (chapter_id, start_sec, end_sec) => runner.run('update_chapter_checkpoint', {
    plan_id: res.plan_id, chapter_id, start_sec, end_sec, status: 'reviewed', note: 'Reviewed the composition.',
  });
  assert.equal((await status('chapter-1', 0, 2)).chapter.status, 'reviewed');
  assert.equal((await status('chapter-2', 2, 4)).chapter.status, 'reviewed');
  const saved = JSON.parse(JSON.stringify(projectDoc(state.present)));
  const reopened = normalizeProject(saved);
  const read = createToolRunner({ ...ctx, getProject: () => reopened });
  assert.equal((await read.run('get_edit_plan', { chapter_id: 'chapter-1' })).chapter.evidence[0].media_id, 'm');
  assert.deepEqual((await read.run('get_edit_plan', {})).approved.story.map(chapter => chapter.status), ['reviewed', 'reviewed']);
  const { runAgent } = await import('../../../src/features/agent/runAgent.js');
  const response = await runAgent({ contents: [], requestId: 'reopened-plan', onEvent() {}, isCanceled: () => false,
    ctx: { ...ctx, getProject: () => reopened, api: { agentStep: async ({ system }) => {
      assert.match(system, /White cards/);
      assert.match(system, /"chapter_id":"chapter-1","status":"reviewed"/);
      return { ok: true, calls: [], text: 'Plan read.', content: { role: 'model', parts: [{ text: 'Plan read.' }] } };
    } } } });
  assert.equal(response.text, 'Plan read.');
  dispatch({ type: 'addText', clipId: 'chapter-2-title', at: 2.5, patch: { text: 'A later title', duration: 1 } });
  const changed = (await other.run('get_edit_plan', {})).approved.story;
  assert.deepEqual(changed.map(chapter => chapter.status), ['reviewed', 'needs_review']);
  assert.deepEqual(changed[1].clip_changes, [{ track: 'text', clip_id: 'chapter-2-title', change: 'added' }]);
  dispatch({ type: 'undo' });
  assert.equal((await other.run('get_edit_plan', { chapter_id: 'chapter-2' })).chapter.status, 'reviewed');
  const replacement = await other.run('propose_edit_plan', { ...args, goal: 'A different edit' });
  assert.equal((await runner.run('get_edit_plan', {})).approved.goal, args.goal);
  resolve(replacement.plan_id, false);
  assert.equal((await runner.run('get_edit_plan', {})).approved.plan_id, res.plan_id);
});

await check('planned shots reject invalid source and hold data while preserving unresolved beats', async () => {
  let draft = base();
  const planning = createToolRunner({ ...ctx, getProject: () => draft.present, dispatch: action => { draft = historyReducer(draft, action); } });
  const beat = { id: 'action', at_sec: 0, min_hold_sec: 1, line: 'Watch it open', visual: 'Show the hinge moving' };
  const plan = { goal: 'Show the mechanism', hook: 'Open on the hinge', style_profile: 'action-first' };
  const propose = value => planning.run('propose_edit_plan', { ...plan,
    story: [{ start_sec: 0, end_sec: 3, note: 'The opening', beats: [value] }] });
  assert.match((await propose({ ...beat, at_sec: 2.5 })).error, /hold that fits/);
  assert.match((await propose({ ...beat, source: { media_id: 'm', start_sec: 19, end_sec: 21 } })).error, /original picture range/);
  assert.equal(draft.present.editorialPlan, undefined);
  const result = await propose(beat);
  assert.equal(result.plan.story[0].beats[0].source, undefined);
  assert.equal((await planning.run('get_edit_plan', {})).pending.style_profile.id, 'action-first');
});

await check('a local zoom revision keeps audio and neighboring beats and refuses shots that span two beats', () => {
  const picture = [{ id: 'middle', mediaId: 'm', in: 0, out: 2, keyframes: { scale: [{ t: 0, v: 1.4 }] }, transform: { scale: 1.4 } },
    { id: 'next', mediaId: 'm', in: 2, out: 4 }];
  const beats = [{ id: 'reveal', at_sec: .5, min_hold_sec: .4 }, { id: 'next-beat', at_sec: 2.5, min_hold_sec: .4 }];
  const p = { ...base().present, videoClips: picture, editorialPlan: { checkpoints: {}, approved: { id: 'approved',
    plan: { story: [{ chapter_id: 'chapter-1', start_sec: 0, end_sec: 4, beats }] } } } };
  const request = { id: 'revision', plan_id: 'approved', chapter_id: 'chapter-1', beat_id: 'reveal', clip_id: 'middle', scale: 1, reason: 'Keep the mechanism in frame' };
  const { project } = planBeatRevision(p, request);
  assert.equal(project.videoClips[0].transform.scale, 1);
  assert.equal(project.videoClips[0].keyframes.scale, undefined);
  assert.equal(project.videoClips[1], picture[1]);
  assert.equal(project.audioClips, p.audioClips);
  assert.throws(() => planBeatRevision({ ...p, videoClips: [{ ...picture[0], out: 3 }, picture[1]] }, request), /another beat/);
});

await check('cue alignment can move a join to use source handles without losing action or changing duration', () => {
  const recipe = normalizeRoughCutRecipe({ title: 'Descent', reason: 'Follow the action', shots: [
    { media_id: 'jump', start_sec: 1, end_sec: 6, reason: 'Follow the jump', fit: 'fill', focus_x: .32 },
    { media_id: 'pov', start_sec: 3, end_sec: 8, reason: 'Continue the fall' },
  ], reveals: [
    { beat_id: 'jump', shot_index: 0, start_sec: 3, end_sec: 5, payoff_sec: 3.5 },
    { beat_id: 'water', shot_index: 1, start_sec: 5, end_sec: 7, payoff_sec: 6 },
  ] });
  const beats = [{ id: 'jump', at_sec: 2.3, payoff_at_sec: 2.3, min_hold_sec: .3 }, { id: 'water', at_sec: 8, payoff_at_sec: 8, min_hold_sec: .3 }];
  const media = [{ id: 'jump', type: 'video', duration: 6 }, { id: 'pov', type: 'video', duration: 9 }];
  const aligned = alignRoughCutPayoffs(recipe, beats, media);
  assert.deepEqual(aligned.recipe.shots.map(shot => [shot.start_sec, shot.end_sec]), [[1.2, 6], [2.8, 8]]);
  assert.deepEqual(aligned.recipe.reveals, recipe.reveals);
  assert.equal(aligned.recipe.shots[0].focus_x, .32);
  assert.equal(normalizeRoughCutRecipe(aligned.recipe).duration_sec, 10);
  const [jump] = roughCutBeatTiming(aligned.recipe, beats);
  assert.equal(jump.payoff_sec, 2.3);
  assert.equal(roughCutPayoffIssues([{ ...jump, payoff_review: { time_sec: 2.4, visible: true } }])[0].issue, 'target_unverified');
  assert.deepEqual(roughCutPayoffIssues([{ ...jump, payoff_review: { time_sec: 2.3, visible: true } }]), []);
  assert.equal(alignRoughCutPayoffs(recipe, beats, [{ ...media[0], duration: 6 }, { ...media[1], type: 'image' }]).recipe, recipe);
});

await check('optional library annotation cannot block completion of a reviewed edit', () => {
  assert.equal(runner.requiresSuccess('annotate_scene'), false);
  assert.equal(runner.requiresSuccess('review_section'), true);
});

await check('rough-cut comparisons use detached, validated snapshots and keep the user’s saved choice', async () => {
  const plan_id = state.present.editorialPlan.approved.id, chapter_id = 'chapter-1';
  const before = state.present, renders = [], files = {};
  let failSecond = false;
  const review = createToolRunner({ ...ctx, requestId: 'rough-test', externalEditor: true,
    startExport: async (options, request) => {
      if (failSecond && options.name === 'Question first') return { error: 'Draft render failed' };
      const id = crypto.randomUUID(), file = '/tmp/chapter-previews/review-' + id + '.mp4';
      files[id] = file; renders.push(request.previewProject);
      return { ok: true, file, metadata: { duration_sec: options.end_sec, fps: 30 } };
    },
    api: {
      agentRoughCutPreviews: async ids => Object.fromEntries(ids.map(id => [id, files[id]])),
      agentReviewRendered: async ({ file, requestId, revision, sample_times }) => {
        assert.ok(Object.values(files).includes(file));
        assert.equal(requestId, 'rough-test');
        assert.ok(revision);
        return { frames: sample_times.map(render_time_sec => ({ id: `frame-${crypto.randomUUID()}`, render_time_sec })) };
      },
    },
  });
  const first = { media_id: 'm', start_sec: 6, end_sec: 8, reason: 'Open on the answer' };
  const second = { media_id: 'm', start_sec: 0, end_sec: 1, reason: 'Give the setup' };
  const beat = { id: 'detail', kind: 'hook', at_sec: .5, line: 'Look at the detail.', visual: 'The object in the answer shot', min_hold_sec: .6 };
  const reveal = { beat_id: beat.id, start_sec: 6.1, end_sec: 7.4 };
  const args = { plan_id, chapter_id, narration: { media_id: 'song', start_sec: 1, end_sec: 3 }, beats: [beat],
    alternatives: [{ title: 'Answer first', reason: 'Show the payoff', shots: [first, second], reveals: [{ ...reveal, shot_index: 0 }] },
      { title: 'Question first', reason: 'Set up the contrast', shots: [second, first], reveals: [{ ...reveal, shot_index: 1 }] }] };
  assert.match((await review.run('propose_chapter_rough_cuts', { ...args, alternatives: [args.alternatives[0], args.alternatives[0]] })).error, /different/);
  assert.match((await review.run('propose_chapter_rough_cuts', { ...args, narration: { ...args.narration, end_sec: 8 } })).error, /fit inside both/);
  assert.match((await review.run('propose_chapter_rough_cuts', { ...args, beats: [{ ...beat, at_sec: 2 }] })).error, /inside the narration trim/);
  assert.match((await review.run('propose_chapter_rough_cuts', { ...args, focus_beat_ids: ['missing'] })).error, /focus_beat_ids/);
  assert.match((await review.run('propose_chapter_rough_cuts', { ...args, alternatives: [
    { ...args.alternatives[0], reveals: [{ ...reveal, shot_index: 1 }] }, args.alternatives[1],
  ] })).error, /fit in their selected shots/);
  assert.equal(renders.length, 0);
  const proposed = await review.run('propose_chapter_rough_cuts', args);
  assert.ok(proposed.ok, proposed.error);
  assert.equal(renders.length, 2);
  assert.deepEqual(renders.map(p => p.videoClips.map(c => [c.in, c.out, c.muted])), [[[6, 8, true], [0, 1, true]], [[0, 1, true], [6, 8, true]]]);
  assert.deepEqual(renders.map(p => p.audioClips.map(c => [c.mediaId, c.in, c.out])), [[['song', 1, 3]], [['song', 1, 3]]]);
  assert.equal(state.present.videoClips, before.videoClips);
  assert.ok(proposed.variants.every(variant => variant.preview_path.includes('chapter-previews')));
  assert.deepEqual(proposed.variants.map(({ beat_timing: [row] }) => [row.status, row.offset_sec, row.hold_after_cue_sec]),
    [['covers_cue', -.4, .9], ['starts_after_cue', .6, 1.3]]);
  assert.ok(proposed.variants.every(variant => proposed.frames.some(frame => frame.variant_id === variant.id &&
    frame.checkpoints.some(checkpoint => checkpoint.beat_id === beat.id && checkpoint.phase === 'cue'))));
  assert.equal((await review.run('get_edit_plan', { chapter_id })).chapter.rough_cut.selection, undefined);
  const choose = (variantId, comparisonId = proposed.comparison_id) => dispatch({
    type: 'selectChapterRoughCut', projectId: state.present.id, expected: state.present.editorialPlan, chapterId: chapter_id, comparisonId, variantId,
  });
  choose(proposed.variants[1].id);
  assert.equal((await runner.run('get_edit_plan', { chapter_id })).chapter.rough_cut.selection.variant.title, 'Question first');
  const saved = JSON.stringify(state.present.editorialPlan);
  assert.ok(!saved.includes('/tmp/chapter-previews') && !saved.includes(proposed.frames[0].id), 'only portable preview IDs appear in the project');
  const reloaded = normalizeProject(JSON.parse(JSON.stringify(state.present)));
  const read = createToolRunner({ ...ctx, getProject: () => reloaded });
  const reopened = (await read.run('get_edit_plan', { chapter_id })).chapter.rough_cut.selection;
  assert.deepEqual(reopened.variant.shots, [second, first]);
  assert.deepEqual(reopened.beats, [beat]);
  assert.deepEqual(reopened.variant.beat_timing, proposed.variants[1].beat_timing);
  const refreshed = await review.run('propose_chapter_rough_cuts', { plan_id, chapter_id, comparison_id: proposed.comparison_id, focus_beat_ids: [beat.id] });
  assert.ok(refreshed.ok, refreshed.error);
  assert.equal(refreshed.variants[1].id, proposed.variants[1].id);
  assert.equal(refreshed.variants[1].preview_path, proposed.variants[1].preview_path);
  assert.equal(renders.length, 2);
  const rerendered = await review.run('propose_chapter_rough_cuts', { plan_id, chapter_id, comparison_id: proposed.comparison_id });
  assert.ok(rerendered.ok, rerendered.error);
  assert.notEqual(rerendered.variants[1].preview_path, proposed.variants[1].preview_path);
  const updated = (await runner.run('get_edit_plan', { chapter_id })).chapter.rough_cut;
  assert.equal(updated.selection.variant.preview_id, updated.comparison.variants[1].preview_id);
  failSecond = true;
  const changed = { ...args.alternatives[1], shots: [{ ...second, fit: 'fill' }, first] };
  assert.match((await review.run('propose_chapter_rough_cuts', { ...args, alternatives: [args.alternatives[0], changed] })).error, /Draft render failed/);
  assert.deepEqual((await runner.run('get_edit_plan', { chapter_id })).chapter.rough_cut, updated,
    'a partial render cannot replace the visible pair or the saved choice');
  dispatch({ type: 'setProject', patch: { background: '#123456' } });
  choose(proposed.variants[0].id);
  const stale = (await runner.run('get_edit_plan', { chapter_id })).chapter.rough_cut.selection.variant;
  assert.ok(stale.stale);
  assert.equal(stale.id, proposed.variants[1].id, 'a stale preview cannot replace the saved decision');
  dispatch({ type: 'undo' });

  const choice = { plan_id, chapter_id, comparison_id: proposed.comparison_id, variant_id: proposed.variants[0].id, reason: 'Lead with the answer.' };
  assert.equal((await runner.run('choose_chapter_rough_cut', choice)).approval_required, true);
  const auto = createToolRunner({ ...ctx, getEditorialMode: () => 'autonomous' });
  assert.equal((await auto.run('choose_chapter_rough_cut', choice)).approval_required, true, 'a user choice stays authoritative in Autonomous mode');
  const sessionBefore = state.present, priorHistory = state.past.length;
  const placement = { plan_id, chapter_id, variant_id: proposed.variants[1].id, start_sec: 0 };
  assert.match((await runner.run('apply_chapter_rough_cut', placement)).error, /overlaps existing picture/);
  assert.equal(state.present, sessionBefore);
  const appended = await runner.run('apply_chapter_rough_cut', { ...placement, start_sec: exportDuration(sessionBefore) });
  assert.ok(appended.ok, appended.error);
  assert.equal(state.past.length, priorHistory + 1);
  assert.deepEqual(state.present.videoClips.slice(-2).map(c => [c.in, c.out, c.muted]), [[0, 1, true], [6, 8, true]]);
  assert.deepEqual(state.present.audioClips.filter(c => c.id === appended.narration_clip_id).map(c => [c.start, c.in, c.out]),
    [[appended.start_sec, 1, 3]]);
  assert.equal(appended.beat_timing[0].cue_sec, appended.start_sec + .5);
  assert.ok(Math.abs(appended.beat_timing[0].visible_start_sec - (appended.start_sec + 1.1)) < 1e-6);
  dispatch({ type: 'undo' });
  assert.deepEqual(state.present.videoClips, sessionBefore.videoClips);
  assert.ok((await runner.run('get_edit_plan', { chapter_id })).chapter.rough_cut.selection);

  const later = { id: 'kept-shot', mediaId: 'm', in: 10, out: 14, speed: 1 };
  const elsewhere = { past: [], future: [], present: { ...state.present, videoClips: [newGap('empty', 5), later] } };
  let gapState = elsewhere;
  const gapRunner = createToolRunner({ ...ctx, getProject: () => gapState.present, dispatch: action => { gapState = historyReducer(gapState, action); } });
  const filled = await gapRunner.run('apply_chapter_rough_cut', { ...placement, start_sec: 1 });
  assert.ok(filled.ok, filled.error);
  assert.deepEqual(videoLayout(gapState.present.videoClips).map(row => [row.start, row.end]), [[0, 1], [1, 2], [2, 4], [4, 5], [5, 9]]);
  assert.deepEqual(gapState.present.videoClips.at(-1), later);
  const replacement = await auto.run('propose_edit_plan', { goal: 'Replace user-approved brief', hook: 'A new hook', story: [{ note: 'New opening' }] });
  assert.equal(replacement.status, 'awaiting_approval');
  assert.equal((await auto.run('set_project', { name: 'Too early' })).approval_required, true);
  dispatch({ type: 'resolveEditorialPlan', projectId: state.present.id, expected: state.present.editorialPlan, planId: replacement.plan_id, approve: false });
});

await check('CraftAI can authorize a new brief and edit in the same Autonomous request', async () => {
  let active = base(), step = 0;
  const { runAgent } = await import('../../../src/features/agent/runAgent.js');
  const reply = calls => ({ ok: true, calls, text: calls.length ? '' : 'Done.',
    content: { role: 'model', parts: calls.length ? calls.map(functionCall => ({ functionCall })) : [{ text: 'Done.' }] } });
  const script = [
    [{ name: 'load_tools', args: { groups: ['editorial'] } }],
    [{ name: 'propose_edit_plan', args: { goal: 'Tighten the edit', hook: 'Lead with the question', story: [{ note: 'Open on the strongest line' }] } }],
    [{ name: 'set_project', args: { name: 'Autonomous edit' } }],
    [],
  ];
  const run = await runAgent({ contents: [], requestId: 'auto-craftai', isCanceled: () => false, onEvent() {},
    ctx: { ...ctx, getEditorialMode: () => 'autonomous', getProject: () => active.present,
      dispatch: action => { active = historyReducer(active, action); }, api: { agentStep: async ({ system }) => {
        assert.match(system, /Editorial approval mode: autonomous/);
        return reply(script[step++]);
      } } },
  });
  assert.ok(!run.error, run.error?.error);
  assert.equal(active.present.editorialPlan.approved.approved_by, 'autonomous');
  assert.equal(active.present.editorialPlan.proposal, null);
  assert.equal(active.present.name, 'Autonomous edit');
});

await check('critique_edit reports loudness, music level, caption speed and pacing', async () => {
  dispatch({ type: 'addToTimeline', mediaId: 'song', clipId: 'music', at: 0 });
  dispatch({ type: 'update', track: 'text', id: 'c1', patch: { text: 'Why do most video edits fail within the first three seconds of play', duration: 1 } });
  const res = await runner.run('critique_edit', { target_duration_sec: 30 });
  const codes = res.issues.map(i => i.code);
  for (const code of ['loudness', 'music_level', 'caption_speed', 'duration']) assert.ok(codes.includes(code), code);
  assert.ok(!codes.includes('clipping'), 'draft analysis peaks do not trigger a clipping fix');
  // Adding music changed the audible mix, so the cached transcript no longer applies.
  assert.equal(res.checked.speech, false); assert.match(res.speech_note, /no transcript/); assert.equal(res.checked.loudness, true); assert.equal(loudnessCalls, 1);
  assert.equal(transcriptions, 1, 'critique never transcribes unless asked');
  assert.ok(res.score < 80);
  const order = { high: 0, medium: 1, low: 2 };
  assert.ok(res.issues.every((issue, i) => !i || order[res.issues[i - 1].severity] <= order[issue.severity]));
});
function dispatch(a) { state = historyReducer(state, a); }

await check('critique flags gaps, a static opening and captions outside the safe area', () => {
  const p = { ...normalizeProject({}), fps: 30, width: 1080, height: 1920, ratio: '9:16', media: [{ id: 'm', type: 'video', duration: 40, width: 1080, height: 1920 }],
    videoClips: [{ id: 'a', mediaId: 'm', in: 0, out: 20, speed: 1 }, { id: 'g', gap: true, in: 0, out: 1, speed: 1 }, { id: 'b', mediaId: 'm', in: 20, out: 30, speed: 1 }],
    textClips: [{ id: 'c', caption: true, text: 'Hi', start: 4, duration: 2, y: 0.9 }] };
  const codes = critiqueProject(p).issues.map(i => i.code);
  for (const code of ['gap', 'hook', 'static', 'caption_safe_area']) assert.ok(codes.includes(code), code);
});

await check('an opening graphic title qualifies; decorative, hidden and off-canvas overlays do not', async () => {
  const { scoreEvalCase } = await import('../../../src/features/agent/evalScore.js');
  const title = { id: 'opening', mediaId: 'graphic', start: .5, in: 0, out: 2 };
  const graphic = { id: 'graphic', type: 'video', name: 'Countdown opening title', graphic: { code: '<svg><text>Opening</text></svg>' } };
  const base = {
    ...emptyProject(), width: 1080, height: 1920,
    media: [{ id: 'footage', type: 'video', duration: 10 }, graphic],
    videoClips: [{ id: 'shot', mediaId: 'footage', in: 0, out: 10 }],
    overlayClips: [title],
  };
  const review = critiqueProject(base);
  assert.deepEqual(review.metrics.opening_title, { clip_id: 'opening', kind: 'graphic', start_sec: .5 });
  assert.ok(!review.issues.some(i => i.code === 'hook'));
  const expect = { hook_title: true };
  assert.equal(scoreEvalCase(base, { expect }).expectations_passed, 1);
  const past = { ...base, media: [base.media[0], { ...graphic, name: 'Channel logo' }] };
  assert.equal(critiqueProject(past).metrics.opening_title, null);
  assert.equal(scoreEvalCase(past, { expect }).expectations_passed, 0);
  for (const patch of [
    { graphicRole: 'decorative' }, { opacity: 0 }, { disabled: true }, { transform: { x: 2, y: 2, scale: 1 } }, { start: 2.9 },
  ]) {
    const review = critiqueProject({ ...base, overlayClips: [{ ...title, ...patch }] });
    assert.equal(review.metrics.opening_title, null);
    assert.ok(review.issues.some(i => i.code === 'hook'));
  }
  assert.equal(critiqueProject({ ...base, layerState: { 'overlay:0': { hidden: true } } }).metrics.opening_title, null);
  assert.equal(critiqueProject({ ...past, overlayClips: [{ ...title, graphicRole: 'title' }] }).metrics.opening_title.kind, 'graphic');
});

await check('completion gate reports only structural issues the request introduced', () => {
  const p = { ...normalizeProject({}), fps: 30, width: 1920, height: 1080, media: [{ id: 'm', type: 'video', duration: 40, width: 1920, height: 1080 }],
    videoClips: [{ id: 'a', mediaId: 'm', in: 0, out: 6, speed: 1 }, { id: 'b', mediaId: 'm', in: 6, out: 9, speed: 1 }], textClips: [{ id: 't', text: 'Hook', start: 0, duration: 2 }] };
  assert.deepEqual(introducedIssues(p, p), []);
  const worse = { ...p, textClips: [...p.textClips, { id: 'c', caption: true, text: 'A caption far too long to read in so little time on screen', start: 3, duration: 0.8, y: 0.8 }] };
  assert.deepEqual(introducedIssues(p, worse).map(i => i.code), ['caption_speed']);
});

await check('one call normalizes every piece of a cut talking head; critique names that call', async () => {
  const ids = state.present.videoClips.filter(c => !c.gap).map(c => c.id);
  assert.ok(ids.length >= 3, 'filler and retake cuts split the main clip');
  const loud = await runner.run('critique_edit', {});
  const fix = loud.issues.find(i => i.code === 'loudness').fix;
  assert.match(fix, /clip_ids/); assert.ok(ids.every(id => fix.includes(id)));
  const before = state.present;
  assert.match((await runner.run('set_audio_effects', { clip_ids: [...ids, 'nope'], loudnorm: true })).error, /nope/);
  assert.equal(state.present, before, 'an invalid id writes nothing');
  const res = await runner.run('set_audio_effects', { clip_ids: ids, loudnorm: true, limit: true });
  assert.equal(res.status, 'applied'); assert.equal(res.clips, ids.length);
  assert.ok(state.present.videoClips.filter(c => !c.gap).every(c => c.audioFx.loudnorm && c.audioFx.limit));
  assert.match((await runner.run('critique_edit', {})).issues.find(i => i.code === 'loudness').fix, /already on every speech clip/);
});

await check('imported narration is separate from overlapping music and unidentified audio', async () => {
  const base = {
    ...emptyProject(), media: [
      { id: 'voice', name: 'Puck 01.wav', type: 'audio', duration: 4 },
      { id: 'bed', name: 'Music Bed.m4a', type: 'audio', duration: 4 },
      { id: 'unknown', name: 'Take 02.wav', type: 'audio', duration: 4 },
    ],
  };
  let testState = { past: [], present: base, future: [] };
  const audio = createToolRunner({ getProject: () => testState.present, settle: async () => {},
    dispatch: action => { testState = historyReducer(testState, action); } });
  const placed = await audio.run('add_media', { media_id: 'voice', as: 'audio', audio_role: 'narration' });
  assert.equal(placed.audio_role, 'narration');
  const unknown = await audio.run('add_media', { media_id: 'unknown', as: 'audio', start_sec: 0 });
  const bed = await audio.run('add_media', { media_id: 'bed', as: 'audio', start_sec: 0 });
  const clip = id => testState.present.audioClips.find(c => c.id === id);
  // On a separate audio layer a bed can play beneath the same words.
  const checkMix = project => critiqueProject(project, { loudness: { integrated_lufs: -20 } }).issues;
  const p = { ...testState.present, audioClips: [
    clip(placed.clip_id), { ...clip(bed.clip_id), start: 0, layer: 1 }, { ...clip(unknown.clip_id), start: 0, layer: 2 },
  ] };
  const issues = checkMix(p);
  assert.match(issues.find(i => i.code === 'music_level').message, new RegExp(bed.clip_id));
  const fix = issues.find(i => i.code === 'loudness').fix;
  assert.ok(fix.includes(placed.clip_id) && !fix.includes(unknown.clip_id) && !fix.includes(bed.clip_id));
  assert.ok(!checkMix({ ...p, audioClips: [p.audioClips[0], { ...p.audioClips[1], start: 8 }, p.audioClips[2]] }).some(i => i.code === 'music_level'));
  assert.ok(!checkMix({ ...p, audioClips: p.audioClips.slice(0, 1).concat(p.audioClips[2]) }).some(i => i.code === 'music_level'));
  assert.equal((await audio.run('set_audio_role', { clip_ids: [unknown.clip_id], audio_role: 'other' })).audio_role, 'other');
  assert.equal(clip(unknown.clip_id).audioRole, 'other');
  assert.equal((await audio.run('set_audio_role', { clip_ids: [unknown.clip_id], audio_role: 'auto' })).audio_role, 'auto');
  assert.equal(clip(unknown.clip_id).audioRole, undefined);
});

await check('get_beats passes the selection and bounds long grids', async () => {
  const res = await runner.run('get_beats', { clip_ids: ['music'], end_sec: 8 });
  assert.equal(res.bpm, 120); assert.equal(res.beat_sec, 0.5); assert.deepEqual(res.downbeats.values, [0.5, 2.5]); assert.equal(res.analyzed_sec, 8);
  const missing = createToolRunner({ ...ctx, api: {} });
  assert.match((await missing.run('get_beats', {})).error, /updated ClipCraft/);
});

await check('editorial speech is verbatim and cached apart from caption transcripts', async () => {
  assert.equal(captionOptions[0].verbatim, true);
  const plain = createToolRunner({ ...ctx, api: { ...ctx.api, runCaptions: async (_p, options) => { captionOptions.push(options); return { ok: true, segments: structuredClone(SEGMENTS) }; } } });
  await plain.run('transcribe', {});
  assert.equal(captionOptions.at(-1).verbatim, undefined);
  const { createRequire } = await import('node:module');
  const { TranscriptCache } = createRequire(import.meta.url)('../../../electron/audio/transcriptCache.cjs');
  const cache = new TranscriptCache('/tmp/clipcraft-unused-cache');
  const p = { media: [{ id: 'm', type: 'video', path: new URL(import.meta.url).pathname, hasAudio: true, duration: 5 }], videoClips: [{ id: 'v', mediaId: 'm', in: 0, out: 5, speed: 1 }], audioClips: [], overlayClips: [] };
  assert.notEqual(cache.key(p, { verbatim: true }), cache.key(p, {}));
  assert.equal(cache.key(p, { verbatim: false }), cache.key(p, {}), 'existing caption cache keys are unchanged');
});

await check('eval scoring combines critique and expectations; runs compare by case', async () => {
  const { scoreEvalCase, toolProfile, compareRuns } = await import('../../../src/features/agent/evalScore.js');
  const p = { ...normalizeProject({}), fps: 30, ratio: '9:16', width: 1080, height: 1920, media: [{ id: 'm', type: 'video', duration: 30, width: 1080, height: 1920 }],
    videoClips: [{ id: 'a', mediaId: 'm', in: 0, out: 4, speed: 1 }, { id: 'b', mediaId: 'm', in: 6, out: 10, speed: 1 }],
    textClips: [{ id: 't', text: 'Stop doing this', start: 0, duration: 2.5, y: 0.3 }, { id: 'c', caption: true, text: 'Stop doing this', start: 0, duration: 1.5, y: 0.72 }] };
  const words = transcriptWords([seg([['Stop', 0.1, 0.4], ['doing', 0.45, 0.8], ['this.', 0.85, 1.2]])]);
  const steps = [{ name: 'propose_edit_plan', status: 'done' }, { name: 'remove_fillers', status: 'done' }, { name: 'remove_fillers', status: 'error' }];
  const res = scoreEvalCase(p, { words, expect: { ratio: '9:16', max_duration_sec: 30, captions: true, hook_title: true, max_fillers: 0, plan_proposed: true, music: true }, steps });
  assert.equal(res.expectations_total, 7); assert.deepEqual(res.checks.filter(c => !c.pass).map(c => c.name), ['music bed present']);
  assert.equal(res.score, Math.round(res.critique_score * 0.6 + (6 / 7) * 40));
  assert.deepEqual(toolProfile(steps).remove_fillers, { calls: 2, failed: 1 });
  assert.deepEqual(compareRuns({ cases: [{ id: 'x', score: 70 }] }, { cases: [{ id: 'x', score: 64 }] })[0], { id: 'x', score: 70, previous: 64, delta: 6 });
});

await check('explicit recognition languages have separate transcript results', async () => {
  const calls = [];
  const bilingual = createToolRunner({ ...ctx, api: { ...ctx.api, runCaptions: async (_p, options) => {
    calls.push(options.language);
    return { ok: true, language: options.language, segments: structuredClone(SEGMENTS) };
  } } });
  for (const language of ['en', 'en', 'fr', undefined]) {
    const result = await bilingual.run('log_footage', { language, include_scenes: false });
    assert.equal(result.language, language || 'auto');
  }
  assert.deepEqual(calls, ['en', 'fr', 'auto']);
});
console.log(`${checks.length} editorial checks passed`);
