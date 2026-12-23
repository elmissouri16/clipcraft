import { clipLen, projectDuration, renderable, videoLayout } from './projectRender.mjs';

const PLATFORMS = ['tiktok', 'reels', 'shorts', 'youtube', 'podcast', 'tutorial', 'vlog', 'ad', 'other'];
export const CHAPTER_STATUSES = ['planned', 'in_progress', 'blocked', 'ready_for_review', 'reviewed'];
const clean = (value, max = 400) => typeof value === 'string' ? value.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : '';
const list = (value, max, len = 200) => Array.isArray(value) ? value.slice(0, max).map(v => clean(v, len)).filter(Boolean) : [];
const seconds = v => Number.isFinite(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER / 1e6 ? Math.round(v * 1e6) / 1e6 : undefined;
const range = (value) => {
  const start = seconds(value?.start_sec), end = seconds(value?.end_sec);
  return start !== undefined && end > start ? { start_sec: start, end_sec: end } : null;
};
const evidence = value => (Array.isArray(value) ? value.slice(0, 8) : []).flatMap(row => {
  const media_id = clean(row?.media_id, 160), source = range(row);
  return media_id && source ? [{ media_id, ...source, note: clean(row.note, 200) }] : [];
});

const ACTION_FIRST_V1 = Object.freeze({
  id: 'action-first', version: 1,
  pacing: 'Open on visible action. Keep setup, movement and payoff readable. Cut after the payoff or to a clearer view.',
  captions: 'Group by meaning. Move captions and titles clear of the subject and its movement.',
  picture: 'Use a stable crop that keeps every part needed to understand the action. Use a title, graphic or zoom when it improves comprehension.',
  audio: 'Keep narration clear, keep useful source sound, and use a quiet music bed when it supports the scene.',
});

export const EDITORIAL_STYLE_FIELDS = ['pacing', 'captions', 'picture', 'graphics', 'audio'];

export function normalizeStyleProfile(value) {
  if (value === ACTION_FIRST_V1.id || (value?.id === ACTION_FIRST_V1.id && value.version === ACTION_FIRST_V1.version)) return ACTION_FIRST_V1;
  if (typeof value?.id !== 'string' || !/^style-[a-f0-9-]{36}$/.test(value.id) || !Number.isSafeInteger(value.version) || value.version < 1) return null;
  const name = clean(value.name, 80);
  const rules = Object.fromEntries(EDITORIAL_STYLE_FIELDS.map(key => [key, clean(value[key], 280)]));
  return name && Object.values(rules).some(Boolean) ? { id: value.id, version: value.version, name, ...rules } : null;
}

export function editorialStyleContext(project) {
  const profile = normalizeStyleProfile(project?.editorialStyle);
  return profile ? `User-selected style for new plans. Follow the current brief. Use this style ID in propose_edit_plan. ${JSON.stringify(profile)}` : '';
}

export function normalizePlan(a = {}) {
  const style = normalizeStyleProfile(a.style_profile);
  return {
    goal: clean(a.goal, 300), audience: clean(a.audience, 240), promise: clean(a.promise, 300),
    platform: PLATFORMS.includes(a.platform) ? a.platform : undefined, target_duration_sec: seconds(a.target_duration_sec),
    hook: clean(a.hook, 300),
    ...(style ? { style_profile: style } : {}),
    story: (Array.isArray(a.story) ? a.story : []).slice(0, 20).flatMap(s => {
      const note = clean(s?.note, 240);
      const window = range(s);
      const beats = normalizePlannedBeats(s);
      return note ? [{ title: clean(s.title, 100), note,
        ...(window || {}), evidence: evidence(s.evidence), ...(beats?.length ? { beats } : {}) }] : [];
    }).map((chapter, i) => ({ chapter_id: 'chapter-' + (i + 1), ...chapter })),
    cuts: list(a.cuts, 12), visuals: list(a.visuals, 12), audio: list(a.audio, 8),
    captions: clean(a.captions, 240), questions: list(a.questions, 4, 240),
  };
}

export const validPlan = plan => !!(plan.goal && plan.hook && plan.story.length);
const signature = value => typeof value === 'string' && /^[0-9a-f]{16}$/.test(value);
const validId = value => typeof value === 'string' && /^[\w-]{1,100}$/.test(value);
const TRACKS = ['video', 'overlay', 'audio', 'text', 'effect'];
const CHECKPOINT_CLIP_LIMIT = 48;
export const ROUGH_CUT_MAX_SHOTS = 8;
export const ROUGH_CUT_MAX_SECONDS = 30;
export const ROUGH_CUT_MAX_BEATS = 12;
export const isRoughCutPreviewId = id => typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);

export function normalizeBeatRevision(value, saved = false) {
  const { id, plan_id, chapter_id, beat_id, clip_id, signature: base, result_signature, before_preview_id, after_preview_id } = value || {};
  if (![id, plan_id, chapter_id, beat_id, clip_id].every(validId)) return null;
  const reason = clean(value.reason, 300);
  const source = value.source && { media_id: clean(value.source.media_id, 160), start_sec: seconds(value.source.start_sec) };
  const { scale } = value;
  if (!reason || (value.source !== undefined && (!source?.media_id || source.start_sec === undefined)) ||
    (scale !== undefined && (!Number.isFinite(scale) || scale < .05 || scale > 10)) || (!source && scale === undefined)) return null;
  const window = range(value);
  if (saved && (!window || window.end_sec - window.start_sec > 30 || !signature(base) ||
    !isRoughCutPreviewId(before_preview_id) || !isRoughCutPreviewId(after_preview_id) || before_preview_id === after_preview_id)) return null;
  return { id, plan_id, chapter_id, beat_id, clip_id, reason, ...(source ? { source } : {}), ...(scale === undefined ? {} : { scale }),
    ...(saved ? { ...window, signature: base, before_preview_id, after_preview_id, ...(signature(result_signature) ? { result_signature } : {}) } : {}) };
}

export function normalizeRoughCutSource(value) {
  const media_id = clean(value?.media_id, 160), window = range(value);
  return media_id && window ? { media_id, ...window } : null;
}

function normalizeCueBeats(value, duration, planned = false) {
  if (!Array.isArray(value) || value.length < 1 || value.length > ROUGH_CUT_MAX_BEATS) return null;
  const beats = value.map(beat => {
    const { id, kind = 'reveal' } = beat || {};
    const at_sec = seconds(beat?.at_sec), min_hold_sec = seconds(beat?.min_hold_sec);
    const line = clean(beat?.line, 160), visual = clean(beat?.visual, 200);
    if (!validId(id) || !line || !visual || !['hook', 'reveal'].includes(kind)
      || !(at_sec < duration) || !(min_hold_sec > 0 && min_hold_sec <= ROUGH_CUT_MAX_SECONDS)) return null;
    const source = planned && normalizeRoughCutSource(beat.source);
    if (planned && (at_sec + min_hold_sec > duration + 1e-6 || (beat.source !== undefined && !source))) return null;
    const payoff_at_sec = seconds(beat.payoff_at_sec);
    if (beat.payoff_at_sec !== undefined && !(payoff_at_sec < duration)) return null;
    return { id, kind, at_sec, min_hold_sec, line, visual, ...(payoff_at_sec !== undefined ? { payoff_at_sec } : {}), ...(source ? { source } : {}) };
  });
  if (beats.some(beat => !beat) || new Set(beats.map(beat => beat.id)).size !== beats.length
    || beats.filter(beat => beat.kind === 'hook').length > 1) return null;
  return beats.sort((a, b) => a.at_sec - b.at_sec);
}

export function normalizePlannedBeats(chapter) {
  if (chapter?.beats === undefined) return [];
  const window = range(chapter);
  return window && clean(chapter.note, 240) ? normalizeCueBeats(chapter.beats, window.end_sec - window.start_sec, true) : null;
}

export function normalizeRoughCutBeats(value, narration) {
  if (value === undefined) return [];
  return narration ? normalizeCueBeats(value, narration.end_sec - narration.start_sec) : null;
}

export function normalizeRoughCutRecipe(value) {
  const title = clean(value?.title, 100), reason = clean(value?.reason, 350);
  if (!title || !reason || !Array.isArray(value.shots) || !value.shots.length || value.shots.length > ROUGH_CUT_MAX_SHOTS) return null;
  const shots = value.shots.map(shot => {
    const source = normalizeRoughCutSource(shot), reason = clean(shot?.reason, 240);
    const { fit, focus_x, focus_y } = shot || {};
    if ((fit !== undefined && !['fill', 'fit'].includes(fit)) || [focus_x, focus_y].some(n => n !== undefined && (!Number.isFinite(n) || n < 0 || n > 1))) return null;
    return source && reason ? { ...source, reason, ...(typeof shot.mute_source === 'boolean' ? { mute_source: shot.mute_source } : {}),
      ...(fit !== undefined ? { fit } : {}), ...(focus_x !== undefined ? { focus_x } : {}), ...(focus_y !== undefined ? { focus_y } : {}) } : null;
  });
  if (shots.some(shot => !shot)) return null;
  let reveals;
  if (value.reveals !== undefined) {
    if (!Array.isArray(value.reveals) || value.reveals.length > ROUGH_CUT_MAX_BEATS) return null;
    reveals = value.reveals.map(reveal => {
      const { beat_id, shot_index } = reveal || {}, visible = range(reveal);
      const shot = Number.isInteger(shot_index) && shots[shot_index];
      const payoff_sec = seconds(reveal?.payoff_sec);
      if (reveal?.payoff_sec !== undefined && !(payoff_sec >= visible?.start_sec && payoff_sec < visible?.end_sec)) return null;
      return validId(beat_id) && shot && visible && visible.start_sec >= shot.start_sec && visible.end_sec <= shot.end_sec
        ? { beat_id, shot_index, ...visible, ...(payoff_sec !== undefined ? { payoff_sec } : {}) } : null;
    });
    if (reveals.some(reveal => !reveal) || new Set(reveals.map(reveal => reveal.beat_id)).size !== reveals.length) return null;
  }
  const duration_sec = seconds(shots.reduce((total, shot) => total + shot.end_sec - shot.start_sec, 0));
  return duration_sec >= 1 && duration_sec <= ROUGH_CUT_MAX_SECONDS ? { title, reason, shots, duration_sec, ...(reveals ? { reveals } : {}) } : null;
}

// Convert annotated visibility in original media into the continuous cut clock.
// This is arithmetic on the agent's marks. Preview frames let the agent check
// whether the intended detail is actually visible.
export function roughCutBeatTiming(recipe, beats = [], timelineStart = 0) {
  let next = timelineStart;
  const starts = recipe.shots.map(shot => {
    const start = next;
    next += shot.end_sec - shot.start_sec;
    return start;
  });
  const marks = new Map((recipe.reveals || []).map(reveal => [reveal.beat_id, reveal]));
  return beats.map(beat => {
    const at = timelineStart + beat.at_sec, mark = marks.get(beat.id);
    const target = beat.payoff_at_sec === undefined ? undefined : seconds(timelineStart + beat.payoff_at_sec);
    const base = { beat_id: beat.id, kind: beat.kind, cue_sec: seconds(at), target_hold_sec: beat.min_hold_sec,
      ...(target !== undefined ? { payoff_target_sec: target } : {}) };
    if (!mark) return { ...base, status: 'unmapped' };
    const start = starts[mark.shot_index] + mark.start_sec - recipe.shots[mark.shot_index].start_sec;
    const end = starts[mark.shot_index] + mark.end_sec - recipe.shots[mark.shot_index].start_sec;
    const hold = Math.max(0, end - Math.max(at, start));
    const delay = Math.round((start - at) * 1e6) / 1e6;
    const payoff = mark.payoff_sec === undefined ? undefined : seconds(start + (mark.payoff_sec - mark.start_sec));
    const review = recipe.payoff_reviews?.find(row => row.beat_id === beat.id);
    return { ...base, shot_index: mark.shot_index, visible_start_sec: seconds(start), visible_end_sec: seconds(end), offset_sec: delay,
      ...(payoff !== undefined ? { payoff_sec: payoff, payoff_offset_sec: Math.round((payoff - (target ?? at)) * 1e6) / 1e6,
        payoff_hold_sec: seconds(end - payoff) } : {}),
      ...(review ? { payoff_review: { ...review, time_sec: seconds(timelineStart + review.time_sec) } } : {}),
      hold_after_cue_sec: seconds(hold), status: end <= at + 1e-6 ? 'ended_before_cue' : delay > 0 ? 'starts_after_cue'
        : hold + 1e-6 < beat.min_hold_sec ? 'short_hold' : 'covers_cue' };
  });
}

export function roughCutPayoffIssues(timing, fps = 30) {
  const tolerance = Math.max(.1, 2 / fps);
  return timing.filter(row => row.payoff_target_sec !== undefined).flatMap(row => {
    const { beat_id, payoff_sec, payoff_target_sec, payoff_offset_sec, payoff_review } = row;
    const issue = payoff_sec === undefined ? 'unmapped' : payoff_offset_sec > tolerance + 1e-6 ? 'late'
      : payoff_offset_sec < -tolerance - 1e-6 ? 'early' : !payoff_review ? 'unreviewed'
        : Math.abs(payoff_review.time_sec - payoff_target_sec) > 1 / fps + 1e-6 ? 'target_unverified'
          : !payoff_review.visible ? 'absent_in_sample' : null;
    return issue ? [{ beat_id, issue, payoff_offset_sec, payoff_sec, payoff_target_sec }] : [];
  });
}

// Align marked action without changing the chapter length, shot order, narration or source evidence.
export function alignRoughCutPayoffs(recipe, beats, media, fps = 30) {
  const timing = roughCutBeatTiming(recipe, beats), sources = new Map(media.map(item => [item.id, item]));
  const original = [0], offsets = [], lower = [0], upper = [0];
  const unchanged = { recipe, adjustments: [] };
  let anchored = false;
  recipe.shots.forEach((shot, index) => {
    const start = original[index], end = start + shot.end_sec - shot.start_sec;
    original.push(end);
    const cues = timing.filter(row => row.shot_index === index && row.payoff_target_sec !== undefined && row.payoff_sec !== undefined);
    const source = sources.get(shot.media_id);
    const video = source?.type === 'video' && Number.isFinite(source.duration);
    const shift = cues.length && video ? Math.round(cues[0].payoff_offset_sec * fps) / fps : 0;
    const offset = shot.start_sec - start + (cues.every(row => Math.abs(row.payoff_offset_sec - shift) <= 1 / fps + 1e-6) ? shift : 0);
    offsets.push(offset);
    anchored ||= Math.abs(offset - (shot.start_sec - start)) > 1e-6;
    const marks = (recipe.reveals || []).filter(mark => mark.shot_index === index);
    lower[index] = Math.max(lower[index], video ? -offset : start);
    upper[index] = Math.min(upper[index], video ? Math.min(...marks.map(mark => mark.start_sec - offset)) : start);
    lower.push(video ? Math.max(...marks.map(mark => mark.end_sec - offset)) : end);
    upper.push(video ? source.duration - offset : end);
  });
  if (!anchored) return unchanged;
  const last = original.length - 1, minShot = 1 / fps;
  lower[last] = Math.max(lower[last], original[last]);
  upper[last] = Math.min(upper[last], original[last]);
  for (let i = last - 1; i >= 0; i--) upper[i] = Math.min(upper[i], upper[i + 1] - minShot);
  const cuts = [0];
  if (lower[0] > 1e-6 || upper[0] < -1e-6) return unchanged;
  for (let i = 1; i <= last; i++) {
    const earliest = Math.max(lower[i], cuts[i - 1] + minShot);
    if (earliest > upper[i] + 1e-6) return unchanged;
    cuts.push(Math.min(upper[i], Math.max(earliest, original[i])));
  }
  const adjustments = [];
  const shots = recipe.shots.map((shot, index) => {
    const start_sec = seconds(Math.max(0, cuts[index] + offsets[index])), end_sec = seconds(cuts[index + 1] + offsets[index]);
    if (Math.abs(shot.start_sec - start_sec) <= 1e-6 && Math.abs(shot.end_sec - end_sec) <= 1e-6) return shot;
    adjustments.push({ shot_index: index, start_sec, end_sec });
    return { ...shot, start_sec, end_sec };
  });
  return { recipe: { ...recipe, shots }, adjustments };
}

function normalizeRoughCutVariant(value) {
  const recipe = normalizeRoughCutRecipe(value) || normalizeRoughCutRecipe({ ...value, reveals: undefined });
  if (!recipe || !validId(value.id) || !isRoughCutPreviewId(value.preview_id) || !signature(value.source_signature)) return null;
  const seen = new Set();
  const payoff_reviews = (Array.isArray(value.payoff_reviews) ? value.payoff_reviews : []).slice(0, ROUGH_CUT_MAX_BEATS).flatMap(row => {
    const time_sec = seconds(row?.time_sec), observed = clean(row?.observed, 240);
    if (!recipe.reveals?.some(mark => mark.beat_id === row?.beat_id && mark.payoff_sec !== undefined) || seen.has(row.beat_id) ||
      !(time_sec < recipe.duration_sec) || typeof row.visible !== 'boolean' || !observed) return [];
    seen.add(row.beat_id);
    return [{ beat_id: row.beat_id, time_sec, visible: row.visible, observed }];
  });
  return { id: value.id, ...recipe, preview_id: value.preview_id, source_signature: value.source_signature,
    ...(payoff_reviews.length ? { payoff_reviews } : {}) };
}

function normalizeRoughCutChapter(value) {
  const current = value?.comparison, choice = value?.selection;
  const variants = current?.variants?.length === 2 && Array.isArray(current.variants) ? current.variants.map(normalizeRoughCutVariant) : [];
  const annotations = (entry, narration) => {
    const beats = normalizeRoughCutBeats(entry?.beats, narration);
    return beats?.length ? { beats } : {};
  };
  const narration = normalizeRoughCutSource(current?.narration), chosenNarration = normalizeRoughCutSource(choice?.narration);
  const comparison = validId(current?.id) && variants.length === 2 && variants.every(Boolean) && variants[0].id !== variants[1].id
    ? { id: current.id, narration, variants, ...annotations(current, narration) } : null;
  const variant = normalizeRoughCutVariant(choice?.variant);
  const selection = variant && validId(choice.comparison_id)
    ? { comparison_id: choice.comparison_id, narration: chosenNarration, variant, ...annotations(choice, chosenNarration),
      selected_by: choice.selected_by === 'autonomous' ? 'autonomous' : 'user', reason: clean(choice.reason, 350) } : null;
  return comparison || selection ? { comparison, selection } : null;
}

function normalizeCheckpoint(value) {
  if (!CHAPTER_STATUSES.includes(value?.status)) return null;
  const window = range(value);
  const needsWindow = ['reviewed', 'ready_for_review'].includes(value.status);
  const note = clean(value.note, 500), missing = list(value.missing, 8, 240);
  if (needsWindow && (!window || !signature(value.signature)) || value.status === 'reviewed' && !note) return null;
  const items = (Array.isArray(value.items) ? value.items.slice(0, CHECKPOINT_CLIP_LIMIT) : []).flatMap(row => {
    const clip_id = clean(row?.clip_id, 160);
    return clip_id && TRACKS.includes(row.track) && signature(row.stamp) ? [{ track: row.track, clip_id, stamp: row.stamp }] : [];
  });
  return { status: value.status, ...window, note, missing,
    ...(needsWindow ? { signature: value.signature, items, items_truncated: value.items_truncated === true,
      ...(signature(value.settings_signature) ? { settings_signature: value.settings_signature } : {}) } : {}) };
}

function normalizeEntry(entry) {
  if (!validId(entry?.id) || !signature(entry.base_signature)) return null;
  const plan = normalizePlan(entry.plan || {});
  return validPlan(plan) ? { id: entry.id, base_signature: entry.base_signature, plan, source: entry.source === 'external' ? 'external' : 'craftai',
    ...(entry.approved_by === 'autonomous' || entry.approved_by === 'user' ? { approved_by: entry.approved_by } : {}) } : null;
}

export function normalizeEditorialPlan(value) {
  if (value?.version !== 1) return undefined;
  const approved = normalizeEntry(value.approved), draft = normalizeEntry(value.proposal);
  const proposal = draft?.id !== approved?.id ? draft : null;
  if (!approved && !proposal) return undefined;
  const checkpoints = Object.fromEntries((approved?.plan.story || []).flatMap(({ chapter_id }) => {
    const checkpoint = normalizeCheckpoint(value.checkpoints?.[chapter_id]);
    return checkpoint ? [[chapter_id, checkpoint]] : [];
  }));
  const rough_cuts = Object.fromEntries((approved?.plan.story || []).flatMap(({ chapter_id }) => {
    const cuts = normalizeRoughCutChapter(value.rough_cuts?.[chapter_id]);
    return cuts ? [[chapter_id, cuts]] : [];
  }));
  const beat_revision = normalizeBeatRevision(value.beat_revision, true);
  return { version: 1, approved, proposal, checkpoints, ...(Object.keys(rough_cuts).length ? { rough_cuts } : {}),
    ...(beat_revision && beat_revision.plan_id === approved?.id ? { beat_revision } : {}) };
}

// A portable fingerprint of the visible/audible timeline, excluding chat, cache
// metadata and assets outside the requested range. Deliberate window changes
// need a new checkpoint. Stable key order keeps ordinary saves/reloads comparable.
function digest(value) {
  const json = JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
  let a = 2166136261, b = 0x9e3779b9;
  for (let i = 0; i < json.length; i++) {
    const code = json.charCodeAt(i);
    a = Math.imul(a ^ code, 16777619);
    b = Math.imul(b ^ code, 1597334677);
  }
  return [a, b].map(n => (n >>> 0).toString(16).padStart(8, '0')).join('');
}

function timelineSignatures(project) {
  const p = renderable(project);
  const media = new Map(p.media.map(item => [item.id, item]));
  const rows = videoLayout(p.videoClips).map(({ clip, start, end }) => ({ track: 'video', clip, start, end }));
  for (const [track, clips, duration] of [
    ['overlay', p.overlayClips, clipLen], ['audio', p.audioClips, clipLen],
    ['text', p.textClips, clip => clip.duration], ['effect', p.effectClips, clip => clip.duration],
  ]) for (const clip of clips || []) rows.push({ track, clip, start: clip.start, end: clip.start + duration(clip) });
  const settings_signature = digest([p.width, p.height, p.fps, p.background]);
  const stampedRows = new Map();
  return (start = 0, end = Infinity) => {
    const items = rows.filter(row => row.start < end && row.end > start).map(row => {
      if (!stampedRows.has(row)) {
        const { clip, track, start, end } = row;
        const { layer = 0, ...details } = clip;
        const item = media.get(clip.mediaId);
        const source = item && [item.graphic?.key || item.path, item.missing || false, item.type,
          item.width, item.height, item.duration, item.hasAudio, item.rotation, item.sar];
        stampedRows.set(row, { track, clip_id: clip.id, stamp: digest([track, start, end, layer, details, source]) });
      }
      return stampedRows.get(row);
    });
    return {
      signature: digest([settings_signature, start, end, items.map(item => item.stamp)]),
      settings_signature, items: items.slice(0, CHECKPOINT_CLIP_LIMIT), items_truncated: items.length > CHECKPOINT_CLIP_LIMIT,
    };
  };
}

export const editorialTimelineSignature = project => timelineSignatures(project)().signature;

export function roughCutSourceSignature(project, recipe, narration) {
  const sources = new Set([...recipe.shots.map(shot => shot.media_id), ...(narration ? [narration.media_id] : [])]);
  const media = new Map(project.media.map(item => [item.id, item]));
  return digest([project.width, project.height, project.fps, project.background, [...sources].map(id => {
    const item = media.get(id);
    return item ? [id, item.path, item.missing || false, item.type, item.duration, item.width, item.height,
      item.hasAudio, item.rotation, item.sar, item.hdr] : [id];
  })]);
}

export function chapterRoughCuts(project, chapterId) {
  const saved = project.editorialPlan?.rough_cuts?.[chapterId];
  if (!saved) return null;
  const view = (variant, narration, beats) => ({ ...variant, stale: variant.source_signature !== roughCutSourceSignature(project, variant, narration),
    ...(beats?.length ? { beat_timing: roughCutBeatTiming(variant, beats) } : {}) });
  const { comparison, selection } = saved;
  return {
    ...(comparison ? { comparison: { ...comparison, variants: comparison.variants.map(variant => view(variant, comparison.narration, comparison.beats)) } } : {}),
    ...(selection ? { selection: { ...selection, variant: view(selection.variant, selection.narration, selection.beats) } } : {}),
  };
}

export function selectChapterRoughCut(project, { comparisonId, chapterId, variantId }, reason) {
  const state = project.editorialPlan, saved = chapterRoughCuts(project, chapterId);
  const comparison = saved?.comparison, variant = comparison?.variants.find(item => item.id === variantId);
  if (!state?.approved || state.proposal || comparison?.id !== comparisonId || !variant) throw Error('This comparison is no longer current.');
  if (variant.stale) throw Error('The source or project format changed. Render the previews again.');
  return { ...state, rough_cuts: { ...state.rough_cuts, [chapterId]: {
    comparison, selection: { comparison_id: comparison.id, narration: comparison.narration, variant, ...(comparison.beats ? { beats: comparison.beats } : {}),
      selected_by: reason ? 'autonomous' : 'user', reason: clean(reason, 350) },
  } } };
}

function chapterChanges(before, after) {
  const key = item => `${item.track}:${item.clip_id}`;
  const from = new Map(before.items.map(item => [key(item), item]));
  const to = new Map(after.items.map(item => [key(item), item]));
  const truncated = before.items_truncated || after.items_truncated;
  const clip_changes = [];
  for (const [id, { track, clip_id, stamp }] of to) {
    const old = from.get(id);
    if (old ? stamp !== old.stamp : !truncated) clip_changes.push({ track, clip_id, change: old ? 'changed' : 'added' });
  }
  if (!truncated) for (const [id, { track, clip_id }] of from) {
    if (!to.has(id)) clip_changes.push({ track, clip_id, change: 'removed' });
  }
  return { settings_changed: before.settings_signature !== after.settings_signature,
    clip_changes: clip_changes.slice(0, 8), changes_truncated: truncated || clip_changes.length > 8 };
}

export function editorialPlanView(project) {
  const state = project.editorialPlan;
  if (!state) return {};
  let timeline;
  const stamp = (start, end) => (timeline ??= timelineSignatures(project))(start, end);
  const { approved, proposal, checkpoints } = state;
  return {
    ...(proposal ? { proposal: { ...proposal, stale: proposal.base_signature !== stamp().signature } } : {}),
    ...(approved ? { approved, chapters: approved.plan.story.map(chapter => {
      const checkpoint = checkpoints[chapter.chapter_id];
      if (!checkpoint) return { ...chapter, status: 'planned' };
      const { status, start_sec, end_sec, missing, note: checkpoint_note } = checkpoint;
      const current = checkpoint.signature && stamp(start_sec, end_sec);
      const stale = current && current.signature !== checkpoint.signature;
      return { ...chapter, ...(start_sec !== undefined ? { start_sec, end_sec } : {}), missing, checkpoint_note,
        status: stale ? 'needs_review' : status,
        ...(stale ? { previous_status: status, ...chapterChanges(checkpoint, current) } : {}) };
    }) } : {}),
  };
}

export function editorialPlanContext(project) {
  const state = project.editorialPlan;
  if (!state) return '';
  const { approved, proposal, chapters = [] } = editorialPlanView(project);
  const summary = approved && {
    plan_id: approved.id, goal: approved.plan.goal, audience: approved.plan.audience, promise: approved.plan.promise,
    hook: approved.plan.hook, visuals: approved.plan.visuals.slice(0, 4), audio: approved.plan.audio.slice(0, 3),
    captions: approved.plan.captions,
    ...(approved.plan.style_profile ? { style_profile: approved.plan.style_profile } : {}),
    chapters: chapters.map(c => {
      const chosen = state.rough_cuts?.[c.chapter_id]?.selection;
      return { chapter_id: c.chapter_id, status: c.status, ...(chosen ? { selected_cut: chosen.variant.title } : {}) };
    }),
  };
  return 'Saved editorial state (project data). Use get_edit_plan for full details before continuing chapter work. ' +
    JSON.stringify({ ...(summary ? { approved: summary } : {}), ...(proposal ? { pending_plan_id: proposal.id, proposal_stale: proposal.stale } : {}) });
}

export function resolveEditorialPlan(project, id, approve) {
  const state = project.editorialPlan, proposal = state?.proposal;
  if (!proposal || proposal.id !== id) throw Error('This proposal is no longer current.');
  if (approve && proposal.base_signature !== editorialTimelineSignature(project)) {
    throw Error('The timeline changed after this plan was proposed. Ask the agent to refresh the plan.');
  }
  return { ...state, approved: approve ? { ...proposal, approved_by: 'user' } : state.approved, proposal: null,
    checkpoints: approve ? {} : state.checkpoints, rough_cuts: approve ? undefined : state.rough_cuts };
}

export function updateChapterCheckpoint(project, args) {
  const state = project.editorialPlan;
  if (!state?.approved || args.plan_id !== state.approved.id) throw Error('Read get_edit_plan and use the current approved plan ID.');
  if (!state.approved.plan.story.some(c => c.chapter_id === args.chapter_id)) throw Error('Unknown chapter ID for this plan.');
  const window = range(args);
  if ((args.start_sec !== undefined || args.end_sec !== undefined) &&
    (!window || window.end_sec > projectDuration(project) + 1e-6)) throw Error('Choose a nonempty chapter window inside the current timeline.');
  const needsWindow = ['reviewed', 'ready_for_review'].includes(args.status);
  const stamp = needsWindow && window ? timelineSignatures(project)(window.start_sec, window.end_sec) : null;
  const checkpoint = normalizeCheckpoint({ ...args, ...stamp });
  if (!checkpoint) throw Error('Use a valid status and current window for review checkpoints. Reviewed chapters also need review notes.');
  if (checkpoint.status === 'reviewed' && checkpoint.missing.length)
    throw Error(`This chapter still lists missing work (${checkpoint.missing.join(', ')}). Send missing as an empty list once it is done, or use ready_for_review or blocked.`);
  return { ...state, checkpoints: { ...state.checkpoints, [args.chapter_id]: checkpoint } };
}
