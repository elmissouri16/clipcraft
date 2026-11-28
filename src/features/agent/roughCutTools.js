import { emptyProject, planChapterCutPlacement, roughCutClips } from '../../state/store.js';
import { projectRevision } from './context.js';
import {
  isRoughCutPreviewId, normalizeRoughCutBeats, normalizeRoughCutRecipe, normalizeRoughCutSource, roughCutBeatTiming, roughCutSourceSignature,
  ROUGH_CUT_MAX_BEATS, ROUGH_CUT_MAX_SHOTS, selectChapterRoughCut,
} from '../../../shared/editorialPlan.mjs';

const S = { type: 'STRING' }, N = { type: 'NUMBER' };
const source = { media_id: S, start_sec: N, end_sec: N };
const requiredSource = ['media_id', 'start_sec', 'end_sec'];
export const ROUGH_CUT_DECLARATION = {
  name: 'propose_chapter_rough_cuts',
  description: 'Render two 1–30s cuts for an approved chapter. Give reasons and use inspected source ranges. Images start at 0. Shared narration starts at the opening and mutes shot audio by default. For beats, at_sec is relative to the narration trim; mark when the intended visual is visible in each shot using original source times. Compare reported timing and encoded images. Re-render via comparison_id.',
  parameters: { type: 'OBJECT', properties: {
    plan_id: S, chapter_id: S, comparison_id: S,
    narration: { type: 'OBJECT', properties: source, required: requiredSource },
    beats: { type: 'ARRAY', maxItems: ROUGH_CUT_MAX_BEATS, items: { type: 'OBJECT', properties: {
      id: S, kind: { ...S, enum: ['hook', 'reveal'] }, at_sec: N, line: S, visual: S, min_hold_sec: N,
    }, required: ['id', 'at_sec', 'line', 'visual', 'min_hold_sec'] } },
    focus_beat_ids: { type: 'ARRAY', maxItems: 3, items: S },
    alternatives: { type: 'ARRAY', minItems: 2, maxItems: 2, items: { type: 'OBJECT', properties: {
      title: S, reason: S, shots: { type: 'ARRAY', minItems: 1, maxItems: ROUGH_CUT_MAX_SHOTS,
        items: { type: 'OBJECT', properties: { ...source, reason: S, mute_source: { type: 'BOOLEAN' } }, required: [...requiredSource, 'reason'] } },
      reveals: { type: 'ARRAY', maxItems: ROUGH_CUT_MAX_BEATS, items: { type: 'OBJECT', properties: {
        beat_id: S, shot_index: { type: 'INTEGER', description: 'Zero-based.' }, start_sec: N, end_sec: N,
      }, required: ['beat_id', 'shot_index', 'start_sec', 'end_sec'] } },
    }, required: ['title', 'reason', 'shots'] } },
  }, required: ['plan_id', 'chapter_id'] },
};
export const ROUGH_CUT_ACTIONS = [
  { name: 'choose_chapter_rough_cut', description: 'Save your creative choice when the user has enabled Autonomous editing. Pick an existing comparison variant and give the reason. In Review mode the choice belongs to the user.',
    parameters: { type: 'OBJECT', properties: { plan_id: S, chapter_id: S, comparison_id: S, variant_id: S, reason: S },
      required: ['plan_id', 'chapter_id', 'comparison_id', 'variant_id', 'reason'] } },
  { name: 'apply_chapter_rough_cut', description: 'Place the saved choice as editable shots and narration at a timeline start. Use a gap or the end of Main. Existing picture is protected. Return the placed range and clip IDs.',
    parameters: { type: 'OBJECT', properties: { plan_id: S, chapter_id: S, variant_id: S, start_sec: N },
      required: ['plan_id', 'chapter_id', 'variant_id', 'start_sec'] } },
];

export function buildRoughCutPreview(project, recipe, narration) {
  return { ...emptyProject(), ...roughCutClips(project, recipe, narration, 'rough-preview'),
    name: recipe.title, width: project.width, height: project.height, fps: project.fps,
    ratio: project.ratio, resolution: project.resolution, background: project.background };
}

function evidenceTimes(focus, timing, fps, duration) {
  const last = Math.max(0, Math.ceil(duration * fps - 1e-7) - 1), frames = new Map();
  const add = (frame, beat_id, phase) => {
    if (!frames.has(frame) && frames.size < 3) frames.set(frame, []);
    frames.get(frame)?.push({ beat_id, phase });
  };
  for (const beat of focus) add(Math.min(last, Math.floor(beat.at_sec * fps + 1e-7)), beat.id, 'cue');
  for (const beat of focus) {
    const row = timing.find(row => row.beat_id === beat.id);
    if (row.offset_sec > 0) {
      const onset = Math.ceil(row.visible_start_sec * fps - 1e-7);
      if (onset <= last && onset / fps < row.visible_end_sec) add(onset, beat.id, 'reveal');
    }
    const holdEnd = beat.at_sec + beat.min_hold_sec;
    if (holdEnd <= duration + 1e-6) add(Math.min(last, Math.ceil(holdEnd * fps - 1e-7) - 1), beat.id, 'hold');
  }
  return frames;
}

export function createRoughCutTools({ ctx, project, savePlan, dispatch }) {
  return {
  async propose_chapter_rough_cuts(args) {
    const p = project(), state = p.editorialPlan;
    if (!state?.approved || state.approved.id !== args.plan_id) throw Error('Read get_edit_plan and use the current approved plan ID.');
    if (state.proposal) throw Error('Resolve the proposed brief in the Agent panel before preparing cuts.');
    if (!state.approved.plan.story.some(chapter => chapter.chapter_id === args.chapter_id)) throw Error('Unknown chapter for this plan.');
    if (!ctx.startExport || !ctx.api.agentRoughCutPreviews) throw Error('Restart ClipCraft to use rough-cut previews.');
    const saved = state.rough_cuts?.[args.chapter_id], previous = saved?.comparison;
    if (args.comparison_id !== undefined && (previous?.id !== args.comparison_id || args.alternatives !== undefined || args.narration !== undefined || args.beats !== undefined)) {
      throw Error('To re-render, use the current comparison ID, plan ID and chapter ID. You can choose different focus_beat_ids.');
    }
    const refresh = args.comparison_id !== undefined;
    if (!refresh && (!Array.isArray(args.alternatives) || args.alternatives.length !== 2)) throw Error('Provide exactly two alternatives.');
    const narration = refresh ? previous.narration : normalizeRoughCutSource(args.narration);
    if (!refresh && args.narration !== undefined && !narration) throw Error('Give a valid original source range for shared narration.');
    const recipes = refresh ? previous.variants : args.alternatives.map(normalizeRoughCutRecipe);
    if (recipes.some(recipe => !recipe)) throw Error('Each cut needs a title, a reason, and 1–8 explained shots totaling 1–30 seconds. Reveal ranges must fit in their selected shots.');
    const sequence = recipe => JSON.stringify(recipe.shots.map(shot => [shot.media_id, shot.start_sec, shot.end_sec, shot.mute_source ?? !!narration]));
    if (sequence(recipes[0]) === sequence(recipes[1])) throw Error('Choose two different shot sequences, timings, or uses of source audio.');
    const beats = normalizeRoughCutBeats(refresh ? previous.beats : args.beats, narration);
    if (!beats) throw Error('Use shared narration and 1–12 unique beats inside the narration trim, with a line, visual and positive hold. Mark at most one hook.');
    const byBeat = new Map(beats.map(beat => [beat.id, beat]));
    if (recipes.some(recipe => recipe.reveals?.some(reveal => !byBeat.has(reveal.beat_id)))) throw Error('Every reveal must name a beat in this comparison.');
    const focusIds = args.focus_beat_ids;
    if (focusIds !== undefined && (!Array.isArray(focusIds) || !focusIds.length || focusIds.length > 3
      || new Set(focusIds).size !== focusIds.length || focusIds.some(id => !byBeat.has(id)))) throw Error('Choose 1–3 distinct focus_beat_ids from this comparison.');
    if (beats.length && !ctx.api.agentReviewRendered) throw Error('Restart ClipCraft to review the encoded narration beats.');
    const focus = focusIds ? focusIds.map(id => byBeat.get(id))
      : [...beats.filter(beat => beat.kind === 'hook'), ...beats.filter(beat => beat.kind !== 'hook')].slice(0, 3);
    const snapshots = recipes.map(recipe => buildRoughCutPreview(p, recipe, narration));
    const revision = projectRevision(p);
    const stopped = () => ctx.isCanceled?.() || ctx.editActive?.() === false || projectRevision(project()) !== revision || project().editorialPlan !== state;
    const current = () => { if (stopped()) throw Error('The project or brief changed while preparing these previews. Try again from the current chapter.'); };
    const variants = [], frames = [], timings = new Map();
    for (const [index, recipe] of recipes.entries()) {
      current();
      const output = await ctx.startExport({
        review: true, start_sec: 0, end_sec: recipe.duration_sec, name: recipe.title,
        quality: 'medium', codec: 'h264', resolution: 720, encoder_preset: 'veryfast',
      }, {
        requestId: ctx.requestId, revision, previewProject: snapshots[index], isCanceled: stopped,
        onProgress: progress => ctx.onToolProgress?.({ ...progress, step: index + 1, steps: 2,
          progress: (index + (Number.isFinite(progress.progress) ? progress.progress : 0)) / 2, done: index === 1 && progress.done }),
      });
      current();
      if (output?.canceled) return { error: 'Rough-cut rendering stopped.', canceled: true };
      if (!output?.ok) throw Error(output?.error || 'A rough-cut preview could not be rendered.');
      const preview_id = output.file?.split(/[\\/]/).at(-1)?.match(/^review-(.+)\.mp4$/)?.[1];
      if (!isRoughCutPreviewId(preview_id) || !Number.isFinite(output.metadata?.duration_sec) ||
        Math.abs(output.metadata.duration_sec - recipe.duration_sec) > Math.max(.1, 2 / (output.metadata.fps || p.fps || 30))) {
        throw Error('A rendered preview did not match its requested cut.');
      }
      const id = refresh ? recipe.id : crypto.randomUUID();
      variants.push({ ...recipe, id, preview_id, source_signature: roughCutSourceSignature(p, recipe, narration) });
      if (focus.length) {
        const timing = roughCutBeatTiming(recipe, beats);
        timings.set(id, timing);
        const fps = output.metadata.fps || p.fps || 30;
        const samples = evidenceTimes(focus, timing, fps, Math.min(30, recipe.duration_sec, output.metadata.duration_sec));
        const evidence = await ctx.api.agentReviewRendered({ file: output.file, requestId: ctx.requestId, revision,
          sample_times: [...samples.keys()].map(frame => frame / fps) });
        current();
        if (evidence?.canceled) return { error: 'Rough-cut review stopped.', canceled: true };
        if (evidence?.error || !evidence?.frames?.length) throw Error(evidence?.error || 'The encoded cut did not return narration-beat frames.');
        const checkpoints = new Map();
        const last = (evidence.video?.decoded_frames ?? Infinity) - 1;
        for (const [frame, phases] of samples) {
          const key = Math.min(last, frame);
          checkpoints.set(key, [...(checkpoints.get(key) || []), ...phases]);
        }
        frames.push(...evidence.frames.slice(0, 3).map(frame => {
          const key = Math.round((frame.render_time_sec ?? frame.time_sec) * fps);
          return { ...frame, variant_id: id, variant_title: recipe.title, checkpoints: checkpoints.get(key) || [] };
        }));
      }
    }
    const comparison = { id: refresh ? previous.id : crypto.randomUUID(), narration, variants, ...(beats.length ? { beats } : {}) };
    const cache = await ctx.api.agentRoughCutPreviews(variants.map(variant => variant.preview_id));
    current();
    if (variants.some(variant => !cache?.[variant.preview_id])) throw Error('Both previews must be available before saving the comparison.');
    let selection = saved?.selection;
    if (refresh && selection?.comparison_id === comparison.id) {
      const refreshed = variants.find(variant => variant.id === selection.variant.id && variant.source_signature === selection.variant.source_signature);
      if (refreshed) selection = { ...selection, variant: refreshed };
    }
    await savePlan(p, () => ({ ...state, rough_cuts: { ...state.rough_cuts, [args.chapter_id]: { comparison, selection } } }));
    return { ok: true, chapter_id: args.chapter_id, comparison_id: comparison.id, narration,
      ...(beats.length ? { beats, frames, timing_note: 'Times are mapped from marked source ranges. Read the encoded frames by variant ID and checkpoint to judge the visual match. A still cannot prove a detail stayed visible throughout the marked range.' } : {}),
      variants: variants.map(({ id, title, reason, duration_sec, preview_id }) => ({ id, title, reason, duration_sec, preview_path: cache[preview_id],
        ...(timings.has(id) ? { beat_timing: timings.get(id) } : {}) })),
      note: ctx.getEditorialMode?.() === 'autonomous'
        ? 'Both previews are available. Choose the cut that best serves the approved brief with choose_chapter_rough_cut, then continue.'
        : 'Both previews are available in the Agent panel. Ask the user to choose before applying this cut.' };
  },
  async choose_chapter_rough_cut({ plan_id, chapter_id, comparison_id, variant_id, reason }) {
    if (ctx.getEditorialMode?.() !== 'autonomous') {
      return { error: 'Choose this cut in the Agent panel, or enable Autonomous editing.', approval_required: true, not_applicable: true };
    }
    const p = project();
    if (plan_id !== p.editorialPlan?.approved?.id || typeof reason !== 'string' || !reason.trim()) throw Error('Use the current plan and explain the choice.');
    const selected = p.editorialPlan.rough_cuts?.[chapter_id]?.selection;
    if (selected?.selected_by === 'user') {
      if (selected.variant.id === variant_id && selected.comparison_id === comparison_id) return { ok: true, variant_id, chapter_id, selected_by: 'user' };
      return { error: 'The user already chose a cut for this chapter. Ask them to change that decision in the Agent panel.', approval_required: true, not_applicable: true };
    }
    const next = selectChapterRoughCut(p, { comparisonId: comparison_id, chapterId: chapter_id, variantId: variant_id }, reason);
    await savePlan(p, () => next);
    return { ok: true, variant_id, chapter_id, selected_by: 'autonomous' };
  },
  async apply_chapter_rough_cut({ plan_id, chapter_id, variant_id, start_sec }) {
    const action = { type: 'applyChapterCut', planId: plan_id, chapterId: chapter_id, variantId: variant_id, at: start_sec, id: crypto.randomUUID() };
    const { project: _planned, ...placement } = planChapterCutPlacement(project(), action);
    dispatch(action, { coverExport: false });
    await ctx.settle();
    if (!placement.clip_ids.every(id => project().videoClips.some(clip => clip.id === id))) throw Error('The timeline changed before applying the cut.');
    return { ok: true, chapter_id, ...placement };
  },
  };
}
