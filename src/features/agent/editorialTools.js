// Editorial tools: footage logging, transcript-driven cleanup, highlight
// finding, edit plans, genre guides, self-critique and beat grids. Edits use
// the same ripple range cuts as remove_silences, so every track follows and
// the whole request stays one Undo step.
import { cutRanges, exportDuration, renderable } from '../../state/store.js';
import { audioRevision } from './context.js';
import { transcriptWords, sentences, findFillers, findRetakes, wordCuts, remapWords, hookCandidates, critiqueProject } from './editorial.js';
import { audibleAudioRows, speechAudioRows } from './audioRoles.js';
import { EDIT_GUIDE, EDIT_WORKFLOW, GUIDE_TOPICS } from './editGuide.js';
import { CHAPTER_STATUSES, ROUGH_CUT_MAX_BEATS, chapterRoughCuts, editorialPlanView, normalizePlan, normalizePlannedBeats, normalizeStyleProfile, resolveEditorialPlan, updateChapterCheckpoint, validPlan } from '../../../shared/editorialPlan.mjs';

const S = { type: 'STRING' }, N = { type: 'NUMBER' }, B = { type: 'BOOLEAN' }, I = { type: 'INTEGER' };
const SPEECH = { language: { ...S, description: 'en, ar, fr, es...; default auto' }, source: { ...S, enum: ['all', 'video', 'overlay', 'audio'] }, clip_ids: { type: 'ARRAY', items: S } };
const RANGE = { start_sec: N, end_sec: N };
const r2 = n => Math.round(n * 100) / 100;
const PLATFORMS = ['tiktok', 'reels', 'shorts', 'youtube', 'podcast', 'tutorial', 'vlog', 'ad', 'other'];

// A short id bound to a retake candidate's content (see remove_retakes).
function retakeIds(list, words) {
  const hash = (text) => { let h = 0x811c9dc5; for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(36); };
  const norm = (text) => String(text || '').toLocaleLowerCase().replace(/\s+/g, ' ').trim();
  const seen = new Map();
  return list.map(r => {
    const before = words.filter(w => w.end <= r.start + 1e-6).slice(-3).map(w => norm(w.text)).join(' ');
    const base = `rt_${hash([r.kind, norm(r.removed), norm(r.kept), before].join('|'))}`, n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    return { id: n > 1 ? `${base}_${n}` : base, ...r };
  });
}

export const EDITORIAL_DECLARATIONS = [
  { name: 'edit_guide', description: `Editor playbook. topic: workflow (the step-by-step editing process), principles, or a genre recipe: ${GUIDE_TOPICS.filter(t => t !== 'principles').join(', ')}. Read workflow + the matching genre before any full edit or restructure.`,
    parameters: { type: 'OBJECT', properties: { topic: { ...S, enum: ['workflow', ...GUIDE_TOPICS] } }, required: ['topic'] } },
  { name: 'log_footage', description: 'Log timed sentences, shots, fillers, retakes and potential hooks using cached transcription. Start substantial edits here. Page sentences with offset/limit.',
    parameters: { type: 'OBJECT', properties: { ...SPEECH, include_scenes: B, offset: I, limit: I }, required: [] } },
  { name: 'remove_fillers', description: 'Cut filler words (um, uh, euh, امم…) between the real pauses around them (audio-checked edges), rippling all tracks. Fillers spoken together with a word are skipped with a reason. discourse true also removes discourse markers (you know, I mean, like, يعني…) — only when the user wants a tight edit. Words with estimated timing are skipped unless allow_estimated. dry_run lists cuts without editing.',
    parameters: { type: 'OBJECT', properties: { ...SPEECH, ...RANGE, discourse: B, allow_estimated: B, handle_sec: N, dry_run: B }, required: [] } },
  { name: 'remove_retakes', description: 'Cut retakes and false starts, keeping the later take: restart (a sentence redone by the next one), restart_cue ("sorry, let me start again"), stutter (repeated word). The first call only lists candidates (kinds filters them): read removed against kept, then call again with retake_ids for the real retakes. Nothing is cut without retake_ids.',
    parameters: { type: 'OBJECT', properties: { ...SPEECH, kinds: { type: 'ARRAY', items: { ...S, enum: ['restart', 'restart_cue', 'stutter'] } }, retake_ids: { type: 'ARRAY', items: S }, allow_estimated: B, dry_run: B }, required: [] } },
  { name: 'find_highlights', description: 'Rank sentences that could open the video or stand alone as a short (question, numbers, strong words, clean start). With clip_length_sec, also returns ready keep_ranges windows that start on a candidate and end on a sentence boundary. Heuristic candidates: read their text and judge them before using.',
    parameters: { type: 'OBJECT', properties: { ...SPEECH, limit: I, clip_length_sec: N }, required: [] } },
  { name: 'propose_edit_plan', description: 'Save a brief. For narrated picture-driven edits include timed beats and inspected shot ranges. Follow returned approval. Skip small fixes.',
    parameters: { type: 'OBJECT', properties: {
      goal: S, audience: S, promise: S, platform: { ...S, enum: PLATFORMS }, target_duration_sec: N, hook: S,
      style_profile: { ...S, description: 'Use action-first, the user-selected project style ID, or none if requested. Omit to use the selected style.' },
      story: { type: 'ARRAY', maxItems: 20, items: { type: 'OBJECT', properties: { title: S,
        start_sec: { ...N, description: 'Proposed position in the edited timeline' }, end_sec: N, note: S,
        evidence: { type: 'ARRAY', maxItems: 8, items: { type: 'OBJECT', properties: { media_id: S, ...RANGE, note: S }, required: ['media_id', 'start_sec', 'end_sec'] } },
        beats: { type: 'ARRAY', maxItems: ROUGH_CUT_MAX_BEATS, items: { type: 'OBJECT', properties: {
          id: S, kind: { ...S, enum: ['hook', 'reveal'] }, at_sec: { ...N, description: 'Seconds from the chapter start.' },
          line: S, visual: S, min_hold_sec: N, payoff_at_sec: { ...N, description: 'When the visible result should land, relative to chapter start.' },
          source: { type: 'OBJECT', properties: { media_id: S, ...RANGE }, required: ['media_id', 'start_sec', 'end_sec'] },
        }, required: ['id', 'at_sec', 'line', 'visual', 'min_hold_sec'] } },
      }, required: ['note'] } },
      cuts: { type: 'ARRAY', maxItems: 12, items: S }, visuals: { type: 'ARRAY', maxItems: 12, items: S },
      audio: { type: 'ARRAY', maxItems: 8, items: S }, captions: S, questions: { type: 'ARRAY', maxItems: 4, items: S },
    }, required: ['goal', 'hook', 'story'] } },
  { name: 'approve_edit_plan', description: 'Record the user’s answer to a plan that was already waiting when they wrote. approve: their message says to go ahead, also with changes (approve, then apply the changes). dismiss: they drop it or want a direct edit without it. Never answer for the user.',
    parameters: { type: 'OBJECT', properties: { plan_id: S, decision: { ...S, enum: ['approve', 'dismiss'] } }, required: ['plan_id', 'decision'] } },
  { name: 'get_edit_plan', description: 'Read the saved brief, approval and chapter progress. Use chapter_id for one chapter’s details and optionally plan_id to select a pending or approved plan. Source evidence times refer to the original media.',
    parameters: { type: 'OBJECT', properties: { chapter_id: S, plan_id: S } } },
  { name: 'update_chapter_checkpoint', description: 'Save one chapter’s progress against the approved plan. For ready_for_review or reviewed supply the current timeline range. Use reviewed only after inspecting the chapter and include what was actually reviewed. Use missing to record footage, decisions or review still needed.',
    parameters: { type: 'OBJECT', properties: { plan_id: S, chapter_id: S, status: { ...S, enum: CHAPTER_STATUSES },
      ...RANGE, note: S, missing: { type: 'ARRAY', maxItems: 8, items: S },
    }, required: ['plan_id', 'chapter_id', 'status'] } },
  { name: 'critique_edit', description: 'Score the timeline for gaps, pacing, hook, fillers, retakes, silence, text legibility, speech/music balance, loudness, transitions and duration. Issues include times and fixes. Address high/medium issues.',
    parameters: { type: 'OBJECT', properties: { platform: { ...S, enum: PLATFORMS }, target_duration_sec: N, measure_loudness: B, speech: { ...S, enum: ['cached', 'transcribe', 'none'], description: 'cached (default) reuses this request’s transcript; transcribe refreshes it' } }, required: [] } },
  { name: 'get_beats', description: 'Music BPM, beats, bar starts and accents in timeline seconds. Select music with clip_ids and source audio.',
    parameters: { type: 'OBJECT', properties: { clip_ids: { type: 'ARRAY', items: S }, source: { ...S, enum: ['all', 'video', 'overlay', 'audio'] }, ...RANGE }, required: [] } },
];
export const EDITORIAL_TOOL_NAMES = EDITORIAL_DECLARATIONS.map(t => t.name);

export function createEditorialTools({ project, dispatch, after, api, requestId, speech, sceneData, settle, isCanceled, savePlan, externalEditor, getEditorialMode, currentEncodedLoudness }) {
  // The words this request knows for the current audible timeline. After our
  // own cuts they are remapped instead of transcribing again.
  let known = null;
  const selection = a => ({ source: a.source || 'all', clip_ids: a.clip_ids });
  const revisionFor = a => audioRevision(renderable(project()), selection(a));
  const wordsFor = async (a = {}, { transcribe = true } = {}) => {
    const sel = selection(a), rev = revisionFor(a), requestedLanguage = a.language || 'auto';
    if (known && known.revision === rev && known.source === sel.source && requestedLanguage === known.requestedLanguage && JSON.stringify(known.clip_ids || null) === JSON.stringify(sel.clip_ids || null)) return { words: known.words, language: known.language, cached: true };
    if (!transcribe) return { words: null };
    const res = await speech({ ...a, verbatim: true });
    if (res.error) return res;
    const words = transcriptWords(res.segments || []);
    known = { revision: revisionFor(a), ...sel, words, requestedLanguage, language: a.language && a.language !== 'auto' ? a.language : res.language || 'auto' };
    return { words, language: known.language, cached: !!res.cached };
  };
  const applyCuts = async (cuts, a) => {
    const before = project();
    if (cutRanges(before, cuts, { ripple: true, reportInvalidCustom: true }) === before) return { error: 'The range edit is blocked by a locked related track, has no editable footage, or cuts inside a transition overlap (cut outside it or remove that transition first).' };
    const total = exportDuration(before), kept = known;
    dispatch({ type: 'cutRanges', ranges: cuts, ripple: true });
    await settle();
    if (kept) known = { ...kept, words: remapWords(kept.words, cuts), revision: revisionFor(a) };
    return { removed_sec: r2(total - exportDuration(project())) };
  };
  // Cut ranges for transcript spans. With the host available, each edge is
  // snapped to a real pause in the audio (Whisper word times drift by
  // 0.1–0.3 s); spans without a clean pause are skipped with a reason.
  const cutsFor = async (spans, words, a, { handle_sec = 0.04, allow_estimated = false } = {}) => {
    const total = exportDuration(project()), rate = fps();
    if (!api.agentRefineCuts) return { ...wordCuts(spans, words, { total, fps: rate, handle_sec, allow_estimated }), boundaries: 'transcript' };
    const skipped = spans.filter(s => s.estimated && !allow_estimated).map(s => ({ ...s, reason: 'estimated word timing' }));
    const eligible = spans.filter(s => allow_estimated || !s.estimated);
    if (!eligible.length) return { cuts: [], skipped, boundaries: 'audio' };
    // Snap edges on the speech itself: a music bed fills the pauses between words.
    // Without an explicit selection, prefer identified narration.
    let sel = known ? { source: known.source, clip_ids: known.clip_ids } : selection(a);
    if (sel.source === 'all' && !sel.clip_ids?.length) {
      const speech = speechAudioRows(audibleAudioRows(project())).map(({ clip }) => clip.id);
      if (speech.length) sel = { source: 'all', clip_ids: speech };
    }
    const res = await api.agentRefineCuts(renderable(project()), { requestId, ...sel, language: known?.language, spans: eligible.map(s => ({ start: s.start, end: s.end,
      ...(s.word ? { kind: 'word', prev_end: words.filter(w => w.end <= s.start + 1e-6).at(-1)?.end } : {}) })) });
    if (res?.canceled) return { error: 'Cut analysis stopped.' };
    if (!res?.ok || res.ranges?.length !== eligible.length) return { error: res?.error || 'Audio cut analysis failed.' };
    const cuts = [];
    res.ranges.forEach((r, i) => {
      if (r.skip) { skipped.push({ ...eligible[i], reason: r.skip }); return; }
      const start = Math.max(0, Math.ceil(r.start * rate - 1e-6) / rate), end = Math.min(total, Math.floor(r.end * rate + 1e-6) / rate);
      if (end - start >= 1 / rate - 1e-7) cuts.push({ start, end }); else skipped.push({ ...eligible[i], reason: 'shorter than one frame' });
    });
    const merged = cuts.sort((x, y) => x.start - y.start).reduce((out, c) => { const last = out.at(-1); if (last && c.start <= last.end + 1e-6) last.end = Math.max(last.end, c.end); else out.push({ ...c }); return out; }, []);
    return { cuts: merged, skipped, boundaries: 'audio' };
  };
  const inRange = (a, span) => (a.start_sec === undefined || span.start >= a.start_sec) && (a.end_sec === undefined || span.end <= a.end_sec);
  const fps = () => project().fps || 30;

  // The plan already waiting when this request began: the only one the user's message can answer.
  const openingProposal = project()?.editorialPlan?.proposal?.id;
  return {
    async edit_guide({ topic }) {
      if (topic === 'workflow') return { topic, guide: EDIT_WORKFLOW };
      if (!Object.hasOwn(EDIT_GUIDE, topic)) return { error: `Unknown topic. Use workflow, ${GUIDE_TOPICS.join(', ')}.` };
      return { topic, guide: EDIT_GUIDE[topic], ...(topic !== 'principles' ? { also_read: 'principles' } : {}) };
    },

    async log_footage(a = {}) {
      const offset = Number.isInteger(a.offset) && a.offset >= 0 ? a.offset : 0, limit = Number.isInteger(a.limit) && a.limit > 0 ? Math.min(80, a.limit) : 40;
      let res = await wordsFor(a);
      // A timeline with nothing audible (empty, silent or muted) has no speech to log, not an error.
      const silent = res.error && /^No audible clips/.test(res.error);
      if (res.error && !silent) return res;
      if (silent) res = { words: [], language: 'none', cached: false, note: exportDuration(project()) ? `No speech to log: ${res.error}` : 'The timeline is empty: there is no footage or speech to log yet.' };
      const words = res.words, list = sentences(words), fillers = findFillers(words, { language: res.language }), retakes = findRetakes(words, list);
      const hooks = hookCandidates(list, { limit: 6 });
      let shots = [];
      if (a.include_scenes !== false) {
        try { shots = (await sceneData({})).rows || []; } catch (error) { shots = [{ error: error.message }]; }
      }
      if (isCanceled?.()) return { error: 'Logging stopped.' };
      const shotAt = t => shots.find(s => !s.error && s.start_sec <= t && s.end_sec > t);
      const rows = list.map(s => {
        const flags = [], shot = shotAt((s.start + s.end) / 2);
        const f = fillers.filter(x => x.start >= s.start - 1e-6 && x.end <= s.end + 1e-6).length;
        if (f) flags.push(`${f} filler${f > 1 ? 's' : ''}`);
        const r = retakes.find(x => x.kind !== 'stutter' && x.start < s.end - 1e-6 && x.end > s.start + 1e-6);
        if (r) flags.push(r.kind === 'restart' ? 'contains a false start (later take kept)' : 'restart cue');
        if (hooks.some(h => h.sentence_id === s.id)) flags.push('hook candidate');
        if (s.estimated) flags.push('estimated timing');
        return { id: s.id, start: r2(s.start), end: r2(s.end), text: s.text, ...(shot ? { shot: shot.scene_id, ...(shot.observation ? { shot_note: String(shot.observation.description || shot.observation).slice(0, 160) } : {}) } : {}), ...(flags.length ? { flags } : {}) };
      });
      const total = exportDuration(project()), speechSec = list.reduce((n, s) => n + s.end - s.start, 0);
      return {
        duration_sec: r2(total), speech_sec: r2(speechSec), words: words.length, words_per_min: r2(words.length / Math.max(1 / 60, speechSec / 60)),
        language: res.language, transcript_cached: res.cached, sentences_total: rows.length, offset, next_offset: offset + limit < rows.length ? offset + limit : null,
        sentences: rows.slice(offset, offset + limit),
        fillers: { count: fillers.length, examples: [...new Set(fillers.map(f => f.text.toLocaleLowerCase()))].slice(0, 8) },
        retakes: retakes.filter(r => r.kind !== 'stutter').slice(0, 10).map(r => ({ kind: r.kind, start: r2(r.start), end: r2(r.end), removed: r.removed.slice(0, 120), kept: r.kept.slice(0, 120) })),
        stutters: retakes.filter(r => r.kind === 'stutter').length,
        hook_candidates: hooks,
        shots: shots.some(s => s.error) ? { error: shots[0].error } : { count: shots.length, observed: shots.filter(s => s.observation).length },
        note: res.note || 'Flags are heuristic. Read the sentences, judge the story, then plan. Shot links are visual candidates; inspect frames before describing content.',
      };
    },

    async remove_fillers(a = {}) {
      const res = await wordsFor(a);
      if (res.error) return res;
      const spans = findFillers(res.words, { language: res.language, discourse: !!a.discourse }).filter(s => inRange(a, s)).map(s => ({ ...s, word: s.first === s.last }));
      if (!spans.length) return { ok: true, removed_count: 0, removed_sec: 0, note: 'No filler words found in the transcript.' };
      const handle = Number.isFinite(a.handle_sec) ? Math.min(0.2, Math.max(0, a.handle_sec)) : 0.04;
      const planned = await cutsFor(spans, res.words, a, { handle_sec: handle, allow_estimated: !!a.allow_estimated });
      if (planned.error) return planned;
      const { cuts, skipped } = planned;
      const summary = { found: spans.length, cuts: cuts.length, boundaries: planned.boundaries, examples: [...new Set(spans.map(s => s.text.toLocaleLowerCase()))].slice(0, 8), skipped: skipped.length,
        ...(skipped.length ? { skipped_reasons: [...new Set(skipped.map(s => s.reason))], skipped_at: skipped.slice(0, 12).map(s => ({ text: s.text, at_sec: r2(s.start), reason: s.reason })) } : {}) };
      if (a.dry_run) return { ok: true, dry_run: true, ...summary, ranges: cuts.slice(0, 40).map(c => ({ start: r2(c.start), end: r2(c.end) })) };
      if (!cuts.length) return { ok: true, removed_count: 0, removed_sec: 0, ...summary, note: 'Fillers were found but none could be cut safely.' };
      const out = await applyCuts(cuts, a);
      if (out.error) return out;
      return after({ removed_count: cuts.length, ...out, ...summary, speech_after: 'Transcript words were remapped through the cuts; no new transcription is needed.' });
    },

    // Retake ids name the candidate itself (its kind, text and the words just before it), never its
    // place in the list: after any cut an id remembered from a dry run still names the same sentence,
    // or no candidate at all (then it is refused as unknown).
    async remove_retakes(a = {}) {
      const res = await wordsFor(a);
      if (res.error) return res;
      const ids = Array.isArray(a.retake_ids) ? a.retake_ids : [], kinds = Array.isArray(a.kinds) && a.kinds.length ? a.kinds : null;
      const all = retakeIds(findRetakes(res.words), res.words);
      const chosen = all.filter(r => ids.includes(r.id)), listed = all.filter(r => !kinds || kinds.includes(r.kind) || ids.includes(r.id));
      const view = r => ({ id: r.id, kind: r.kind, start: r2(r.start), end: r2(r.end), removed: r.removed.slice(0, 160), kept: r.kept.slice(0, 160), ...(r.estimated ? { estimated: true } : {}) });
      // Similar sentences can both be meant: only the ones the agent read and named are cut.
      if (a.dry_run || !ids.length) return { ok: true, dry_run: true, candidates: listed.slice(0, 40).map(view), candidates_total: listed.length, selected: chosen.map(r => r.id),
        note: listed.length ? 'Nothing was cut. Read removed against kept, then apply with retake_ids for real retakes only. Sentences that repeat on purpose stay.' : 'No retakes found.' };
      if (ids.some(id => !all.some(r => r.id === id))) return { error: 'Some retake_ids are unknown for the current audio. Run with dry_run true again.' };
      const planned = await cutsFor(chosen.map(r => ({ ...r, word: r.kind === 'stutter' })), res.words, a, { handle_sec: 0.05, allow_estimated: !!a.allow_estimated });
      if (planned.error) return planned;
      const { cuts, skipped } = planned;
      if (!cuts.length) return { ok: true, removed_count: 0, removed_sec: 0, skipped: skipped.length, skipped_reasons: [...new Set(skipped.map(s => s.reason))], note: 'No retake could be cut cleanly. Estimated timings need allow_estimated after checking them.' };
      const out = await applyCuts(cuts, a);
      if (out.error) return out;
      return after({ removed_count: cuts.length, ...out, boundaries: planned.boundaries, removed: chosen.filter(r => !skipped.some(s => s.id === r.id)).slice(0, 12).map(view), skipped: skipped.length, ...(skipped.length ? { skipped_reasons: [...new Set(skipped.map(s => s.reason))] } : {}) });
    },

    async find_highlights(a = {}) {
      const res = await wordsFor(a);
      if (res.error) return res;
      const list = sentences(res.words), limit = Number.isInteger(a.limit) && a.limit > 0 ? Math.min(20, a.limit) : 8;
      const hooks = hookCandidates(list, { limit });
      const len = Number(a.clip_length_sec), total = exportDuration(project());
      const windows = Number.isFinite(len) && len >= 5 ? hooks.map(h => {
        const first = list.findIndex(s => s.id === h.sentence_id);let end = list[first].end, k = first;
        while (k + 1 < list.length && list[k + 1].end - list[first].start <= len * 1.15) end = list[++k].end;
        return { from_sentence: h.sentence_id, start_sec: r2(Math.max(0, list[first].start - 0.15)), end_sec: r2(Math.min(total, end + 0.25)), sentences: k - first + 1, text: list.slice(first, k + 1).map(s => s.text).join(' ').slice(0, 400) };
      }) : undefined;
      return { candidates: hooks, ...(windows ? { windows } : {}), sentences_total: list.length,
        note: 'Signals are heuristic (question, number, strong words, clean start). Judge meaning yourself; for a short, use keep_ranges with a window and then tighten it.' };
    },

    async propose_edit_plan(a = {}) {
      const p = project(), preferred = normalizeStyleProfile(p.editorialStyle);
      const style = a.style_profile === undefined || a.style_profile === preferred?.id ? preferred : normalizeStyleProfile(a.style_profile);
      if (a.style_profile !== undefined && a.style_profile !== 'none' && (typeof a.style_profile !== 'string' || !style)) return { error: 'Use action-first, the selected project style ID, or none.' };
      const plan = normalizePlan({ ...a, style_profile: style });
      if (!validPlan(plan)) return { error: 'A plan needs goal, hook and at least one story step.' };
      if (a.story.some((chapter, index) => chapter?.beats !== undefined && (index >= 20 || !normalizePlannedBeats(chapter)))) {
        return { error: 'Timed beats need a chapter range, unique IDs, a line, a visual and a hold that fits inside the chapter.' };
      }
      if (!savePlan) return { ok: true, status: 'awaiting_approval', plan,
        note: 'Review the proposed plan with the user before editing.' };
      const sources = new Map(p.media.map(m => [m.id, m]));
      for (const chapter of plan.story) for (const source of chapter.evidence) {
        const item = sources.get(source.media_id);
        if (!item || item.type !== 'image' && Number.isFinite(item.duration) && source.end_sec > item.duration + 1e-6) {
          return { error: 'Use project media IDs and source times inside the original media for chapter evidence.' };
        }
      }
      for (const chapter of plan.story) for (const beat of chapter.beats || []) {
        if (!beat.source) continue;
        const { media_id, start_sec, end_sec } = beat.source, item = sources.get(media_id);
        if (!item || !['video', 'image'].includes(item.type) || (item.type === 'image'
          ? start_sec !== 0 : !Number.isFinite(item.duration) || end_sec > item.duration + 1e-6)) {
          return { error: `Use an original picture range for beat ${beat.id}. Omit source if suitable footage is still missing.` };
        }
      }
      const existing = p.editorialPlan?.approved;
      if (existing && JSON.stringify(existing.plan) === JSON.stringify(plan) && !p.editorialPlan.proposal) {
        return { ok: true, status: 'approved', plan_id: existing.id, plan, approved_by: existing.approved_by || 'user' };
      }
      const id = crypto.randomUUID(), protectedBrief = existing && existing.approved_by !== 'autonomous';
      let autonomous = false;
      await savePlan(p, base_signature => {
        autonomous = getEditorialMode?.() === 'autonomous' && !protectedBrief;
        const proposal = { id, base_signature, plan, source: externalEditor ? 'external' : 'craftai' };
        return autonomous ? { version: 1, approved: { ...proposal, approved_by: 'autonomous' }, proposal: null, checkpoints: {} }
          : { ...p.editorialPlan, version: 1, proposal };
      });
      if (autonomous) return { ok: true, status: 'approved', approved_by: 'autonomous', plan_id: id, plan,
        note: 'The user enabled Autonomous editing. Follow the saved brief and continue through chapter edits and review.' };
      if (externalEditor) return { ok: true, status: 'awaiting_approval', plan_id: id, plan, approval_tool: 'approve_edit_plan',
        note: 'Present the proposal and call approve_edit_plan to ask for confirmation in this chat before editing.' };
      return { ok: true, status: 'awaiting_approval', plan_id: id, plan,
        note: protectedBrief
          ? 'The current brief was approved by the user. Ask them to approve this replacement, in the Agent panel or by replying, before editing.'
          : 'The proposal is saved. Ask the user to approve it, in the Agent panel or by replying, before editing.' };
    },

    async approve_edit_plan({ plan_id, decision } = {}) {
      const p = project(), waiting = p.editorialPlan?.proposal;
      if (!waiting || waiting.id !== plan_id) return { error: 'No plan with this ID is waiting for approval. Read get_edit_plan.' };
      // Only a plan the user had in front of them when they wrote can have been answered by their message.
      if (waiting.id !== openingProposal) return { error: 'The user has not seen this plan yet. Present it and end your turn; they can approve it in the Agent panel or by replying.', not_applicable: true };
      if (!['approve', 'dismiss'].includes(decision)) return { error: 'decision must be approve or dismiss.' };
      const next = resolveEditorialPlan(p, plan_id, decision === 'approve');
      await savePlan(p, () => next);
      return decision === 'approve' ? { ok: true, status: 'approved', plan_id, approved_by: 'user', note: 'Read get_edit_plan, carry the plan out with any change the user asked for, and record chapter progress.' }
        : { ok: true, status: 'dismissed', plan_id, note: 'Make the edit the user asked for directly.' };
    },

    get_edit_plan({ plan_id, chapter_id }) {
      const p = project(), { approved, proposal, chapters } = editorialPlanView(p);
      const withCuts = (chapter, detailed) => {
        const cuts = p.editorialPlan?.rough_cuts?.[chapter.chapter_id];
        if (!cuts) return chapter;
        const selection = cuts.selection?.variant;
        return { ...chapter, rough_cut: detailed ? chapterRoughCuts(p, chapter.chapter_id) : {
          comparison_id: cuts.comparison?.id, ...(selection ? { selected_title: selection.title } : {}),
        } };
      };
      if (plan_id || chapter_id) {
        const entry = plan_id ? [approved, proposal].find(item => item?.id === plan_id) : approved || proposal;
        if (!entry) return { error: 'No matching saved edit plan.' };
        const story = entry === approved ? chapters.map(chapter => withCuts(chapter, chapter.chapter_id === chapter_id)) : entry.plan.story;
        const chapter = story.find(item => item.chapter_id === chapter_id);
        if (chapter_id && !chapter) return { error: 'No matching chapter in this plan.' };
        const { story: _story, ...brief } = entry.plan;
        return { ok: true, plan_id: entry.id, approval: entry === approved ? 'approved' : 'pending',
          ...(entry === approved ? { approved_by: entry.approved_by || 'user' } : {}),
          ...(entry === proposal ? { stale: entry.stale } : {}), ...brief, ...(chapter ? { chapter } : { story }) };
      }
      return { ok: true, editing_mode: getEditorialMode?.() || 'review', ...(approved ? { approved: { plan_id: approved.id, approved_by: approved.approved_by || 'user', ...approved.plan, story: chapters.map(chapter => withCuts(chapter, false)) } } : {}),
        ...(proposal ? { pending: { plan_id: proposal.id, stale: proposal.stale, ...proposal.plan } } : {}) };
    },

    async update_chapter_checkpoint(args) {
      const p = project();
      const next = updateChapterCheckpoint(p, args);
      await savePlan(p, () => next);
      return { ok: true, plan_id: args.plan_id, chapter: editorialPlanView(project()).chapters.find(c => c.chapter_id === args.chapter_id) };
    },

    async critique_edit(a = {}) {
      const mode = a.speech || 'cached';
      let words = null, speechNote;
      if (mode !== 'none') {
        // Reuse the speech selection the transcript was made from (e.g. the voice track only).
        const res = await wordsFor(known ? { source: known.source, clip_ids: known.clip_ids, language: known.requestedLanguage } : {}, { transcribe: mode === 'transcribe' });
        if (res.error) speechNote = `Speech checks skipped: ${res.error}`;
        else if (res.words) words = res.words;
        else speechNote = 'Speech checks skipped: no transcript for the current audio in this request (use speech "transcribe" to refresh).';
      }
      let loudness = null, loudNote;
      if (a.measure_loudness !== false) {
        const encoded = currentEncodedLoudness?.();
        if (encoded) {
          loudness = encoded;
          loudNote = 'Measured on the reviewed full encoded picture and audio.';
        } else if (api.agentLoudness) {
          const res = await api.agentLoudness(renderable(project()), { requestId });
          if (res?.ok) {
            loudness = { integrated_lufs: res.integrated_lufs };
            loudNote = 'Loudness was measured on the stereo timeline mix before encoding.';
          } else if (res?.canceled) return { error: 'Review stopped.' };
          else loudNote = `Loudness not measured: ${res?.error || 'unavailable'}`;
        }
      }
      const review = critiqueProject(project(), { words, loudness, target_duration_sec: a.target_duration_sec, platform: a.platform });
      return { score: review.score, issues: review.issues.slice(0, 20), more_issues: Math.max(0, review.issues.length - 20), metrics: review.metrics,
        checked: { speech: !!words, loudness: !!loudness }, ...(speechNote ? { speech_note: speechNote } : {}), ...(loudNote ? { loudness_note: loudNote } : {}),
        note: 'Fix high and medium issues, or tell the user why one is intentional. Re-run after fixing. Heuristic checks do not replace looking at frames.' };
    },

    async get_beats(a = {}) {
      if (!api.agentBeats) return { error: 'Beat analysis requires an updated ClipCraft.' };
      const res = await api.agentBeats(renderable(project()), { requestId, source: a.source || (a.clip_ids?.length ? 'all' : 'audio'), clip_ids: a.clip_ids, start_sec: a.start_sec, end_sec: a.end_sec });
      if (res?.canceled) return { error: 'Beat analysis stopped.' };
      if (!res?.ok) return { error: res?.error || 'Beat analysis failed.' };
      const cap = (xs, n) => xs.length > n ? { values: xs.slice(0, n), more: xs.length - n } : { values: xs };
      return { bpm: res.bpm, tempo_confidence: res.tempo_confidence, beat_sec: res.bpm ? r2(60 / res.bpm) : null,
        beats: cap(res.beats, 240), downbeats: cap(res.downbeats, 80), accents: cap(res.accents, 80), downbeat_method: res.downbeat_method, analyzed_sec: res.analyzed_sec,
        note: res.tempo_confidence < 0.25 ? 'Low tempo confidence: the audio may not have a steady beat; prefer accents.' : 'Timeline seconds. Cut or pop on downbeats for structure, on beats for fast montages.' };
    },
  };
}
