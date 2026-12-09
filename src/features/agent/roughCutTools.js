import { emptyProject, planBeatRevision, planChapterCutPlacement, roughCutClips } from '../../state/store.js';
import { projectRevision } from './context.js';
import {
  alignRoughCutPayoffs, editorialTimelineSignature, isRoughCutPreviewId, normalizeRoughCutBeats, normalizeRoughCutRecipe, normalizeRoughCutSource, roughCutBeatTiming, roughCutPayoffIssues, roughCutSourceSignature,
  ROUGH_CUT_MAX_BEATS, ROUGH_CUT_MAX_SHOTS, selectChapterRoughCut,
} from '../../../shared/editorialPlan.mjs';

const S = { type: 'STRING' }, N = { type: 'NUMBER' };
const source = { media_id: S, start_sec: N, end_sec: N };
const requiredSource = ['media_id', 'start_sec', 'end_sec'];
const payoffFields = { variant_id: S, beat_id: S, frame_id: S, visible: { type: 'BOOLEAN' }, observed: { ...S, maxLength: 240 } };
const recentComparisons = new Map();
export const ROUGH_CUT_DECLARATION = {
  name: 'propose_chapter_rough_cuts',
  description: 'Compare two 1–30s cuts using inspected source ranges and shared narration. Mark visibility in original footage. While refining, keep the stronger option unchanged to reuse its render and verified cues. Use comparison_id with focus_beat_ids to sample more cues, or alone to rerender both.',
  parameters: { type: 'OBJECT', properties: {
    plan_id: S, chapter_id: S, comparison_id: S,
    align_payoffs: { type: 'BOOLEAN', description: 'Align observed source events to approved cues when available source handles allow it. Preserve total length and narration. Omit when comparing timing intentionally.' },
    narration: { type: 'OBJECT', properties: source, required: requiredSource },
    beats: { type: 'ARRAY', maxItems: ROUGH_CUT_MAX_BEATS, items: { type: 'OBJECT', properties: {
      id: S, kind: { ...S, enum: ['hook', 'reveal'] }, at_sec: N, line: S, visual: S, min_hold_sec: N, payoff_at_sec: N,
    }, required: ['id', 'at_sec', 'line', 'visual', 'min_hold_sec'] } },
    focus_beat_ids: { type: 'ARRAY', maxItems: 6, items: S },
    alternatives: { type: 'ARRAY', minItems: 2, maxItems: 2, items: { type: 'OBJECT', properties: {
      title: S, reason: S, shots: { type: 'ARRAY', minItems: 1, maxItems: ROUGH_CUT_MAX_SHOTS,
        items: { type: 'OBJECT', properties: { ...source, reason: S, mute_source: { type: 'BOOLEAN' }, fit: { ...S, enum: ['fit', 'fill'] },
          focus_x: { ...N, minimum: 0, maximum: 1 }, focus_y: { ...N, minimum: 0, maximum: 1 } }, required: [...requiredSource, 'reason'] } },
      reveals: { type: 'ARRAY', maxItems: ROUGH_CUT_MAX_BEATS, items: { type: 'OBJECT', properties: {
        beat_id: S, shot_index: { type: 'INTEGER', description: 'Zero-based.' }, start_sec: N, end_sec: N,
        payoff_sec: { ...N, description: 'Original source time when the result is first readable, inside the visibility range.' },
      }, required: ['beat_id', 'shot_index', 'start_sec', 'end_sec'] } },
    }, required: ['title', 'reason', 'shots'] } },
  }, required: ['plan_id', 'chapter_id'] },
};
export const ROUGH_CUT_ACTIONS = [
  { name: 'preview_beat_revision', description: 'Compare before and after for one timed beat. Replace or slide that muted picture shot at the same duration, or set a static scale. Both previews include the surrounding cuts. On Review, the user applies in the Agent panel.',
    parameters: { type: 'OBJECT', properties: { plan_id: S, chapter_id: S, beat_id: S, clip_id: S, reason: S,
      scale: N, source: { type: 'OBJECT', properties: { media_id: S, start_sec: N }, required: ['media_id', 'start_sec'] } },
      required: ['plan_id', 'chapter_id', 'beat_id', 'clip_id', 'reason'] } },
  { name: 'apply_beat_revision', description: 'Apply the last previewed beat revision as one edit in Autonomous mode after inspecting payoff and neighboring cuts. Review mode requires the user to apply it.',
    parameters: { type: 'OBJECT', properties: { revision_id: S }, required: ['revision_id'] } },
  { name: 'record_rough_cut_payoff', description: 'Batch encoded target-frame verdicts in reviews. Judge the exact result, not its setup. Compare the preceding sample to distinguish the change. Report a missing result as visible:false. A later image alone does not verify the target.',
    parameters: { type: 'OBJECT', properties: { chapter_id: S, comparison_id: S, ...payoffFields,
      reviews: { type: 'ARRAY', minItems: 1, maxItems: 12, items: { type: 'OBJECT', properties: payoffFields, required: Object.keys(payoffFields) } } },
      required: ['chapter_id', 'comparison_id'] } },
  { name: 'choose_chapter_rough_cut', description: 'Save your choice in Autonomous mode. Resolve marked payoff issues first. If a limitation is unavoidable or a timing difference is intentional, explain it with payoff_exception. In Review mode the user chooses.',
    parameters: { type: 'OBJECT', properties: { plan_id: S, chapter_id: S, comparison_id: S, variant_id: S, reason: S, payoff_exception: { ...S, maxLength: 240 } },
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
  const limit = Math.max(6, 2 * focus.length);
  const add = (frame, beat_id, phase) => {
    if (!frames.has(frame) && frames.size < limit) frames.set(frame, []);
    frames.get(frame)?.push({ beat_id, phase });
  };
  const sample = sec => Math.min(last, Math.ceil(sec * fps - 1e-7));
  const focused = timing.filter(row => focus.some(beat => beat.id === row.beat_id));
  for (const row of focused) {
    if (row.payoff_target_sec !== undefined && row.payoff_sec !== undefined) add(sample(row.payoff_target_sec), row.beat_id, 'payoff_target');
  }
  for (const row of focused) {
    if (row.payoff_target_sec > 0 && row.payoff_sec !== undefined) {
      const target = sample(row.payoff_target_sec), earlier = Math.max(0, target - Math.max(1, Math.round(.17 * fps)));
      if (earlier < target) add(earlier, row.beat_id, 'before_payoff');
    }
  }
  for (const row of focused) {
    if (row.payoff_sec !== undefined) add(sample(row.payoff_sec), row.beat_id, 'payoff');
  }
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
  return new Map([...frames].sort(([a], [b]) => a - b));
}

export function createRoughCutTools({ ctx, project, savePlan, dispatch, packFrames }) {
  const payoffScope = (p, id) => `${p.id}:${ctx.evidenceId || ctx.requestId || ''}:${id}`;
  return {
  async preview_beat_revision(args) {
    const p = project(), state = p.editorialPlan, revision = projectRevision(p);
    const id = crypto.randomUUID(), planned = planBeatRevision(p, { ...args, id });
    if (!ctx.startExport || !ctx.api.agentReviewRendered) throw Error('Restart ClipCraft to render a beat revision.');
    const { edit, start_sec, end_sec, cue_sec, shot_start_sec, shot_end_sec } = planned;
    const stopped = () => ctx.isCanceled?.() || ctx.editActive?.() === false || projectRevision(project()) !== revision || project().editorialPlan !== state;
    const current = () => { if (stopped()) throw Error('The timeline or brief changed during the revision preview.'); };
    const previewIds = [], frames = [];
    for (const [version, snapshot] of [['before', p], ['after', planned.project]]) {
      current();
      const output = await ctx.startExport({ review: true, start_sec, end_sec, name: version, resolution: 720, encoder_preset: 'veryfast' }, {
        requestId: ctx.requestId, revision, previewProject: snapshot, isCanceled: stopped, onProgress: ctx.onToolProgress,
      });
      current();
      const previewId = output?.file?.split(/[\\/]/).at(-1)?.match(/^review-(.+)\.mp4$/)?.[1];
      if (!output?.ok || !isRoughCutPreviewId(previewId)) throw Error(output?.error || 'Could not render the beat revision.');
      const fps = output.metadata.fps || p.fps || 30;
      const gridStart = Math.floor(start_sec * fps + 1e-7);
      const last = Math.max(0, Math.ceil(Math.min(30, output.metadata.duration_sec) * fps - 1e-7) - 1);
      const sample_times = [...new Set([shot_start_sec - 2 / fps, cue_sec, shot_end_sec + 2 / fps].map(time =>
        Math.min(last, Math.max(0, Math.floor(time * fps + 1e-7) - gridStart)) / fps))];
      const evidence = await ctx.api.agentReviewRendered({ file: output.file, requestId: ctx.requestId, revision, sample_times });
      current();
      if (evidence?.error || !evidence?.frames?.length) throw Error(evidence?.error || 'The encoded revision did not return comparison frames.');
      previewIds.push(previewId);
      frames.push(...evidence.frames.map(frame => ({ ...frame, version })));
    }
    const [before_preview_id, after_preview_id] = previewIds;
    const beat_revision = { ...edit, start_sec, end_sec, signature: editorialTimelineSignature(p), result_signature: editorialTimelineSignature(planned.project), before_preview_id, after_preview_id };
    await savePlan(p, () => ({ ...state, beat_revision }));
    return { ok: true, revision_id: id, cue_sec, start_sec, end_sec, frames,
      note: 'Inspect both rendered versions at the cue and joins. Apply only the chosen shot. Narration and other tracks stay in place.' };
  },
  async apply_beat_revision({ revision_id }) {
    if (ctx.getEditorialMode?.() !== 'autonomous') return { error: 'Apply this revision in the Agent panel.', approval_required: true, not_applicable: true };
    const p = project(), saved = p.editorialPlan?.beat_revision;
    if (saved?.id !== revision_id || saved.signature !== editorialTimelineSignature(p)) throw Error('Preview the current beat before applying it.');
    const { project: draft, ...range } = planBeatRevision(p, saved);
    const paths = await ctx.api.agentRoughCutPreviews?.([saved.before_preview_id, saved.after_preview_id]);
    if (!paths?.[saved.before_preview_id] || !paths[saved.after_preview_id]) throw Error('The previews expired. Render the comparison again.');
    dispatch({ type: 'applyBeatRevision', projectId: p.id, id: saved.id }, { coverExport: false });
    await ctx.settle();
    if (editorialTimelineSignature(project()) !== editorialTimelineSignature(draft)) throw Error('The timeline changed before applying the revision.');
    return { ok: true, clip_id: saved.clip_id, start_sec: range.start_sec, end_sec: range.end_sec };
  },
  async propose_chapter_rough_cuts(args) {
    const p = project(), state = p.editorialPlan;
    if (!state?.approved || state.approved.id !== args.plan_id) throw Error('Read get_edit_plan and use the current approved plan ID.');
    if (state.proposal) throw Error('Resolve the proposed brief in the Agent panel before preparing cuts.');
    const chapter = state.approved.plan.story.find(chapter => chapter.chapter_id === args.chapter_id);
    if (!chapter) throw Error('Unknown chapter for this plan.');
    if (!ctx.startExport || !ctx.api.agentRoughCutPreviews) throw Error('Restart ClipCraft to use rough-cut previews.');
    const saved = state.rough_cuts?.[args.chapter_id], previous = saved?.comparison;
    if (args.comparison_id !== undefined && (previous?.id !== args.comparison_id || args.alternatives !== undefined || args.narration !== undefined || args.beats !== undefined || args.align_payoffs !== undefined)) {
      throw Error('To re-render, use the current comparison ID, plan ID and chapter ID. You can choose different focus_beat_ids.');
    }
    const refresh = args.comparison_id !== undefined;
    if (!refresh && (!Array.isArray(args.alternatives) || args.alternatives.length !== 2)) throw Error('Provide exactly two alternatives.');
    const narration = refresh ? previous.narration : normalizeRoughCutSource(args.narration);
    if (!refresh && args.narration !== undefined && !narration) throw Error('Give a valid original source range for shared narration.');
    let recipes = refresh ? previous.variants : args.alternatives.map(normalizeRoughCutRecipe);
    if (recipes.some(recipe => !recipe)) throw Error('Each cut needs a title, a reason, and 1–8 explained shots totaling 1–30 seconds. Reveal ranges must fit in their selected shots.');
    const sequence = recipe => JSON.stringify(recipe.shots.map(shot => [shot.media_id, shot.start_sec, shot.end_sec, shot.mute_source ?? !!narration,
      shot.fit ?? (shot.focus_x !== undefined || shot.focus_y !== undefined ? 'fill' : 'fit'), shot.focus_x ?? .5, shot.focus_y ?? .5]));
    if (sequence(recipes[0]) === sequence(recipes[1])) throw Error('Choose two different shot sequences, timings, or uses of source audio.');
    const beats = normalizeRoughCutBeats(refresh ? previous.beats : chapter.beats || args.beats, narration);
    if (!beats) throw Error('Use shared narration and 1–12 unique beats inside the narration trim, with a line, visual and positive hold. Mark at most one hook.');
    if (!refresh && chapter.beats && args.beats !== undefined && JSON.stringify(normalizeRoughCutBeats(args.beats, narration)) !== JSON.stringify(beats)) {
      throw Error('Use the approved chapter beats. Omit beats to reuse them, or propose an updated plan to change them.');
    }
    const byBeat = new Map(beats.map(beat => [beat.id, beat]));
    if (recipes.some(recipe => recipe.reveals?.some(reveal => !byBeat.has(reveal.beat_id)))) throw Error('Every reveal must name a beat in this comparison.');
    const aligned = args.align_payoffs === true ? recipes.map(recipe => alignRoughCutPayoffs(recipe, beats, p.media, p.fps)) : [];
    if (aligned.length) {
      recipes = aligned.map(item => item.recipe);
      if (sequence(recipes[0]) === sequence(recipes[1])) throw Error('Cue alignment made these cuts identical. Compare different picture choices or deliberately compare timing with align_payoffs omitted.');
    }
    const focusIds = args.focus_beat_ids;
    if (focusIds !== undefined && (!Array.isArray(focusIds) || !focusIds.length || focusIds.length > 6
      || new Set(focusIds).size !== focusIds.length || focusIds.some(id => !byBeat.has(id)))) throw Error('Choose 1–6 distinct focus_beat_ids from this comparison.');
    if (beats.length && !ctx.api.agentReviewRendered) throw Error('Restart ClipCraft to review the encoded narration beats.');
    const focus = focusIds ? focusIds.map(id => byBeat.get(id))
      : [...beats.filter(beat => beat.kind === 'hook'), ...beats.filter(beat => beat.kind !== 'hook')].slice(0, 6);
    const revision = projectRevision(p);
    const stopped = () => ctx.isCanceled?.() || ctx.editActive?.() === false || projectRevision(project()) !== revision || project().editorialPlan !== state;
    const current = () => { if (stopped()) throw Error('The project or brief changed while preparing these previews. Try again from the current chapter.'); };
    const recent = previous && recentComparisons.get(payoffScope(p, previous.id));
    const sameNarration = JSON.stringify(previous?.narration) === JSON.stringify(narration);
    const sameBeats = JSON.stringify(previous?.beats || []) === JSON.stringify(beats);
    const previousVariants = recent?.revision === revision && sameNarration && sameBeats && (!refresh || focusIds)
      ? previous.variants : [];
    const sourceSignatures = recipes.map(recipe => roughCutSourceSignature(p, recipe, narration));
    const reusable = recipes.map((recipe, index) => previousVariants.find(variant =>
      variant.source_signature === sourceSignatures[index] && recent.outputs.has(variant.preview_id) &&
      sequence(variant) === sequence(recipe) && JSON.stringify(variant.reveals || []) === JSON.stringify(recipe.reveals || [])));
    const reusableIds = reusable.filter(Boolean).map(variant => variant.preview_id);
    const cached = reusableIds.length ? await ctx.api.agentRoughCutPreviews(reusableIds) : {};
    const variants = [], frames = [], sheets = [], imageIds = [], timings = new Map(), outputs = new Map();
    const reusedEvidence = new Map();
    for (const [index, recipe] of recipes.entries()) {
      current();
      const prior = reusable[index];
      const reuse = prior && cached?.[prior.preview_id] && recent.outputs.get(prior.preview_id);
      const output = reuse || await ctx.startExport({
        review: true, start_sec: 0, end_sec: recipe.duration_sec, name: recipe.title,
        quality: 'medium', codec: 'h264', resolution: 720, encoder_preset: 'veryfast',
      }, {
        requestId: ctx.requestId, revision, previewProject: buildRoughCutPreview(p, recipe, narration), isCanceled: stopped,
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
      outputs.set(preview_id, output);
      const id = refresh ? recipe.id : crypto.randomUUID();
      const { payoff_reviews: _reviews, ...unreviewed } = recipe;
      const variant = { ...unreviewed, id, preview_id, source_signature: sourceSignatures[index],
        ...(reuse && prior.payoff_reviews?.length ? { payoff_reviews: prior.payoff_reviews } : {}) };
      variants.push(variant);
      if (focus.length) {
        const timing = roughCutBeatTiming(variant, beats);
        timings.set(id, timing);
        const fps = output.metadata.fps || p.fps || 30;
        const duration = Math.min(30, recipe.duration_sec, output.metadata.duration_sec);
        const verified = new Set();
        if (reuse && !refresh) {
          for (const row of timing) {
            const target = row.payoff_target_sec ?? row.payoff_sec;
            if (row.payoff_review && target !== undefined && Math.abs(row.payoff_review.time_sec - target) <= 1 / fps + 1e-6) {
              verified.add(row.beat_id);
            }
          }
          reusedEvidence.set(id, focus.filter(beat => verified.has(beat.id)).map(beat => beat.id));
        }
        const pending = focus.filter(beat => !verified.has(beat.id));
        if (!pending.length) continue;
        const samples = evidenceTimes(pending, timing, fps, duration);
        const evidence = await ctx.api.agentReviewRendered({ file: output.file, requestId: ctx.requestId, revision,
          sample_times: [...samples.keys()].map(frame => frame / fps), ...(samples.size > 6 ? { chapter_samples: true } : {}) });
        current();
        if (evidence?.canceled) return { error: 'Rough-cut review stopped.', canceled: true };
        if (evidence?.error || !evidence?.frames?.length) throw Error(evidence?.error || 'The encoded cut did not return narration-beat frames.');
        const checkpoints = new Map();
        const last = (evidence.video?.decoded_frames ?? Infinity) - 1;
        for (const [frame, phases] of samples) {
          const key = Math.min(last, frame);
          checkpoints.set(key, [...(checkpoints.get(key) || []), ...phases]);
        }
        const samplesWithContext = evidence.frames.map(frame => {
          const key = Math.round((frame.render_time_sec ?? frame.time_sec) * fps);
          return { ...frame, variant_id: id, variant_title: recipe.title, checkpoints: checkpoints.get(key) || [] };
        });
        const packed = await packFrames({ frames: samplesWithContext, revision });
        current();
        if (packed.sheet_id || packed.sheet_ids?.length) {
          frames.push(...samplesWithContext);
          imageIds.push(...(packed.sheet_ids || [packed.sheet_id]));
          for (const sheet of packed.sheets || [{ id: packed.sheet_id, cells: packed.sheet_cells }]) {
            sheets.push({ variant_id: id, image_id: sheet.id, cells: sheet.cells.map(({ cell, id: frame_id }) => ({ cell, frame_id })) });
          }
        } else {
          const targetFrames = samplesWithContext.filter(frame => frame.checkpoints.some(point => point.phase === 'payoff_target'));
          const fallback = [...new Set([...targetFrames, ...samplesWithContext])].slice(0, 3);
          frames.push(...fallback);
          imageIds.push(...fallback.map(frame => frame.id));
        }
      }
    }
    if (imageIds.length > 6) throw Error('The encoded comparison images could not be combined. Review fewer beats at a time.');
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
    recentComparisons.set(payoffScope(p, comparison.id), { revision, outputs, frames: new Map(frames.map(frame => [frame.id, frame])) });
    if (recentComparisons.size > 24) recentComparisons.delete(recentComparisons.keys().next().value);
    return { ok: true, chapter_id: args.chapter_id, comparison_id: comparison.id, narration,
      ...(beats.length ? { beats, frames, ...(sheets.length ? { sheet_ids: imageIds, sheets } : {}),
        ...(frames.length ? { timing_note: 'Compare before_payoff and payoff_target on the numbered sheets. Check the result itself. Record new target-frame verdicts together.' } : {}) } : {}),
      variants: variants.map(({ id, title, reason, duration_sec, preview_id }, index) => ({ id, title, reason, duration_sec, preview_path: cache[preview_id],
        ...(aligned[index]?.adjustments.length ? { aligned_shots: aligned[index].adjustments } : {}),
        ...(reusedEvidence.has(id) ? { reused_preview: true, reviewed_beat_ids: reusedEvidence.get(id) } : {}),
        ...(timings.has(id) ? { beat_timing: timings.get(id) } : {}) })),
      note: ctx.getEditorialMode?.() === 'autonomous'
        ? 'Both previews are available. Choose the cut that best serves the approved brief with choose_chapter_rough_cut, then continue.'
        : 'Both previews are available in the Agent panel. Ask the user to choose before applying this cut.' };
  },
  async record_rough_cut_payoff({ chapter_id, comparison_id, reviews, ...single }) {
    const p = project(), state = p.editorialPlan, saved = state?.rough_cuts?.[chapter_id];
    const comparison = saved?.comparison, pending = reviews ?? [single], seen = new Set();
    if (!Array.isArray(pending) || !pending.length || pending.length > 12 || (reviews && Object.keys(single).length)) throw Error('Give 1–12 distinct payoff verdicts, using either reviews or a single verdict.');
    const proof = recentComparisons.get(payoffScope(p, comparison_id))?.frames;
    const decisions = pending.map(({ variant_id, beat_id, frame_id, visible, observed }) => {
      const variant = comparison?.variants.find(item => item.id === variant_id), frame = proof?.get(frame_id);
      if (!variant || state.proposal || comparison.id !== comparison_id ||
        variant.source_signature !== roughCutSourceSignature(p, variant, comparison.narration) || frame?.variant_id !== variant_id ||
        !frame.checkpoints.some(point => point.beat_id === beat_id && ['payoff', 'payoff_target'].includes(point.phase))) {
        throw Error('Use a payoff sample from the current comparison and beat. Render this beat in focus if needed.');
      }
      const key = JSON.stringify([variant_id, beat_id]);
      if (seen.has(key) || typeof visible !== 'boolean' || typeof observed !== 'string' || !observed.trim() || observed.length > 240) throw Error('Give one verdict for each variant and beat and describe the encoded frame.');
      seen.add(key);
      return { variant_id, beat_id, time_sec: frame.render_time_sec ?? frame.time_sec, visible, observed: observed.trim() };
    });
    const variants = comparison.variants.map(variant => {
      const next = decisions.filter(row => row.variant_id === variant.id).map(({ variant_id, ...row }) => row);
      if (!next.length) return variant;
      return { ...variant, payoff_reviews: [...(variant.payoff_reviews || []).filter(row => !next.some(item => item.beat_id === row.beat_id)), ...next] };
    });
    const chosen = saved.selection?.comparison_id === comparison_id && variants.find(variant => variant.id === saved.selection.variant.id);
    const selection = chosen ? { ...saved.selection, variant: chosen } : saved.selection;
    await savePlan(p, () => ({ ...state, rough_cuts: { ...state.rough_cuts, [chapter_id]: { selection, comparison: { ...comparison, variants } } } }));
    return reviews ? { ok: true, reviews: decisions } : { ok: true, ...decisions[0] };
  },
  async choose_chapter_rough_cut({ plan_id, chapter_id, comparison_id, variant_id, reason, payoff_exception }) {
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
    const choice = next.rough_cuts[chapter_id].selection;
    const issues = roughCutPayoffIssues(choice.variant.beat_timing || [], p.fps);
    if (issues.length && (typeof payoff_exception !== 'string' || !payoff_exception.trim() || payoff_exception.length > 240)) {
      return { error: 'Review the marked payoffs and fix timing, or give the reason for the remaining exception.', payoff_issues: issues, not_applicable: true };
    }
    if (issues.length) choice.reason = [reason.slice(0, 100), payoff_exception.trim()].join(' · ');
    await savePlan(p, () => next);
    return { ok: true, variant_id, chapter_id, selected_by: 'autonomous', ...(issues.length ? { payoff_issues: issues } : {}) };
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
