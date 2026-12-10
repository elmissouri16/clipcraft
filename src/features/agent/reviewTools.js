import { videoLayout, clipLen, exportDuration, renderable } from '../../state/store.js';
import { stateAtPinned } from '../timeline/track.js';
import { motionQuality } from '../timeline/motionQuality.js';
import { editorialPlanView, ROUGH_CUT_MAX_BEATS } from '../../../shared/editorialPlan.mjs';
import { reviewVisualAudit } from './visualAudit.js';
import { audibleAudioRows, speechAudioRows } from './audioRoles.js';

const N = { type: 'NUMBER' };
const text = maxLength => ({ type: 'STRING', minLength: 1, maxLength });
const BEAT_FIELDS = { id: text(80), start_sec: N, end_sec: N, line: text(300), visual: text(300) };
const VERDICT_FIELDS = { id: text(80), verdict: { type: 'STRING', enum: ['match', 'mismatch', 'supporting'] }, observed: text(400) };
const items = (properties, required = Object.keys(properties), maxItems = ROUGH_CUT_MAX_BEATS) => ({ type: 'ARRAY', minItems: 1, maxItems,
  items: { type: 'OBJECT', properties, required } });
export const REVIEW_DECLARATIONS = [{
  name: 'review_section',
  description: 'Review up to 30s from the encoded edit. For an approved narrated chapter, give chapter_id and its current timeline start/end. This checks all planned cues and finishing together. Use beat_ids only for a targeted recheck. Otherwise supply narration_beats or sample_times_sec. Record verdicts together.',
  parameters: { type: 'OBJECT', properties: { start_sec: N, end_sec: N, sample_times_sec: { type: 'ARRAY', maxItems: 6, items: N },
    chapter_id: text(80), beat_ids: { type: 'ARRAY', minItems: 1, maxItems: ROUGH_CUT_MAX_BEATS, items: text(80) },
    narration_beats: items({ ...BEAT_FIELDS, cue_sec: N }, Object.keys(BEAT_FIELDS)), finishing: { type: 'OBJECT', properties: { music_margin_db: { ...N, minimum: 0, maximum: 30 } } } }, required: ['start_sec', 'end_sec'] },
}, {
  name: 'record_narration_review',
  description: 'Judge each beat from its rendered evidence. Match means the action or detail is visible on cue. Mismatch needs a repair and fresh samples. Supporting means deliberate context, reaction or illustration. Describe the visible evidence and why it works.',
  parameters: { type: 'OBJECT', properties: { review_id: text(80), verdicts: items(VERDICT_FIELDS) }, required: ['review_id', 'verdicts'] },
}, {
  name: 'review_chapter_join',
  description: 'Render both sides of an adjacent chapter join for sampled picture and audio diagnostics. Use the current timeline boundary (at_sec) or the next chapter’s saved range. Inspect the preview and record timestamped follow-ups in chapter checkpoints.',
  parameters: { type: 'OBJECT', properties: {
    plan_id: { type: 'STRING' }, left_chapter_id: { type: 'STRING' }, right_chapter_id: { type: 'STRING' }, at_sec: N, seconds_each_side: N,
  }, required: ['plan_id', 'left_chapter_id', 'right_chapter_id'] },
}];

function normalizeBeats(value, start, end) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.length || value.length > ROUGH_CUT_MAX_BEATS) throw Error(`Choose one to ${ROUGH_CUT_MAX_BEATS} narration beats per section.`);
  const used = new Set();
  return value.map(beat => {
    const id = beat?.id?.trim(), line = beat?.line?.trim(), visual = beat?.visual?.trim(), cue_sec = beat?.cue_sec;
    if (!id || id.length > 80 || used.has(id) || !line || line.length > 300 || !visual || visual.length > 300 ||
        !Number.isFinite(beat.start_sec) || !Number.isFinite(beat.end_sec) ||
        beat.start_sec < start || beat.end_sec > end || beat.end_sec <= beat.start_sec ||
        (cue_sec !== undefined && (!Number.isFinite(cue_sec) || cue_sec < beat.start_sec || cue_sec >= beat.end_sec))) {
      throw Error('Give distinct beat IDs, timed spoken lines inside the section and the action or detail to show.');
    }
    used.add(id);
    return { id, line, visual, start_sec: beat.start_sec, end_sec: beat.end_sec, ...(cue_sec !== undefined ? { cue_sec } : {}) };
  });
}

function plannedReviewBeats(project, chapterId, ids, start, end) {
  const { proposal, chapters } = editorialPlanView(project);
  const chapter = chapters?.find(item => item.chapter_id === chapterId);
  if (proposal || !chapter?.beats?.length) throw Error('Choose a chapter with timed beats in the current approved plan.');
  if (ids !== undefined && (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length ||
    ids.some(id => !chapter.beats.some(beat => beat.id === id)))) throw Error('Use distinct beat IDs from the approved chapter.');
  return chapter.beats.filter(beat => ids === undefined || ids.includes(beat.id)).map(beat => {
    const cue = start + (beat.payoff_at_sec ?? beat.at_sec), spoken = start + beat.at_sec;
    if (cue >= end || spoken >= end) throw Error('The edited chapter range does not contain every selected cue.');
    return { id: beat.id, line: beat.line, visual: beat.visual, start_sec: Math.min(cue, spoken),
      end_sec: Math.min(end, Math.max(cue, spoken) + beat.min_hold_sec), cue_sec: cue };
  });
}

// Keep reviewed beats when work elsewhere leaves their audible and visual range intact.
function beatSignature(p, beat) {
  const overlaps = (start, end) => start < beat.end_sec && end > beat.start_sec;
  const main = videoLayout(p.videoClips).filter(row => overlaps(row.start, row.end)).map(({ start, clip }) => [start, clip]);
  const timed = [p.overlayClips, p.textClips, p.effectClips, p.stickerClips, p.audioClips].map(track =>
    (track || []).filter(clip => overlaps(clip.start, clip.start + (clip.duration ?? clipLen(clip)))));
  const mediaIds = new Set([...main.map(([, clip]) => clip), ...timed.flat()].map(clip => clip.mediaId));
  const media = p.media.filter(item => mediaIds.has(item.id)).map(({ id, path, width, height, rotation, size, mtime }) =>
    [id, path, width, height, rotation, size, mtime]);
  return JSON.stringify([p.width, p.height, p.fps, p.background, main, timed, media]);
}

export function reviewTimelineData(p, start, end) {
  const layout = videoLayout(p.videoClips), cuts = layout.filter(row => row.start > start && row.start < end).map(row => ({ time_sec: row.start, clip_id: row.clip.id, transition: row.clip.transition || null }));
  const rows = [...layout.map(row => ({ ...row, track: 'video' })), ...(p.overlayClips || []).map(clip => ({ clip, track: 'overlay', start: clip.start, end: clip.start + clipLen(clip) }))];
  const motion = [];
  for (const row of rows.filter(row => row.start < end && row.end > start && !row.clip.gap).slice(0, 32)) {
    const from = Math.max(start, row.start), to = Math.min(end, row.end), fps = p.fps || 30, len = clipLen(row.clip);
    if (!row.clip.keyframes && !row.clip.anim && !row.clip.pin) continue;
    let previous, maximumStep = 0, maximumScale = 0;const candidates = [];
    for (let i = 0; i <= Math.ceil((to - from) * fps); i++) {
      const time = Math.min(to, from + i / fps), current = stateAtPinned(p, row, time - row.start, len);
      if (previous) {
        const move = Math.hypot(current.transform.x - previous.transform.x, current.transform.y - previous.transform.y), scale = Math.abs(current.transform.scale - previous.transform.scale);
        maximumStep = Math.max(maximumStep, move);maximumScale = Math.max(maximumScale, scale);
        if ((move > .05 || scale > .1 || Math.abs(current.transform.rot - previous.transform.rot) > 12) && candidates.length < 6) candidates.push(time);
      }
      previous = current;
    }
    const clipOffset = from - row.start;
    const q = motionQuality(lt => stateAtPinned(p, row, clipOffset + lt, len), {
      len: to - from, fps, width: p.width || 1920, height: p.height || 1080, start: from,
      entrance: row.track === 'overlay', clipOffset, clipDuration: len,
    });
    const inside = list => list.filter(v => { const t = typeof v === 'number' ? v : v.at_sec; return t >= start && t <= end; });
    motion.push({ clip_id: row.clip.id, maximum_translation_per_frame: maximumStep, maximum_scale_per_frame: maximumScale, abrupt_transform_candidates_sec: candidates,
      smooth: !inside(q.stops).length && !inside(q.jerks).length && !inside(q.rotation_jumps).length, stops_sec: inside(q.stops), jerks_sec: inside(q.jerks), rotation_jumps_sec: inside(q.rotation_jumps),
      reversals: inside(q.reversals), fast: inside(q.fast), peak_pan_frame_widths_per_sec: q.peak_pan_frame_widths_per_sec, peak_zoom_pct_per_sec: q.peak_zoom_pct_per_sec });
  }
  return { expected_cuts: cuts.slice(0, 32), planned_motion: motion, note: 'Transform and cut metadata describe the requested timeline, not proof of rendered quality. Motion smoothness is measured frame by frame from the timeline: stops (stop-and-go at keyframes), jerks (sudden speed changes), rotation jumps and reversals (not after_hold) are defects unless intended; the still images cannot show them.' };
}

async function finishSection(p, start, end, audit, encoded, margin, measure, current) {
  const rows = audibleAudioRows(p).filter(row => row.start < end && row.end > start);
  const voice = speechAudioRows(rows), music = rows.filter(row => row.role === 'music'), source = rows.filter(row => row.role === 'other');
  const windows = [];
  for (const a of voice) for (const b of [...music, ...source]) {
    const from = Math.max(start, a.start, b.start), to = Math.min(end, a.end, b.end);
    if (to - from >= .7) windows.push({ start_sec: from, end_sec: to });
  }
  windows.sort((a, b) => a.start_sec - b.start_sec);
  const merged = [];
  for (const window of windows) {
    const last = merged.at(-1);
    if (last && window.start_sec <= last.end_sec) last.end_sec = Math.max(last.end_sec, window.end_sec);
    else merged.push(window);
  }
  const fixes = [
    ...audit.subject_framing.candidates.map(row => ({ ...row, fix: 'Check the tracked subject in the source and reframe if important detail leaves the picture.' })),
    ...(audit.visual_layout.candidates || []).filter(row => row.code === 'subject_covered_by_overlay' || row.clips?.some(clip => clip.track === 'text'))
      .map(row => ({ ...row, fix: 'Inspect what the caption or graphic covers. Move or time it around the action.' })),
    ...(encoded.video.black_candidates || []).map(row => ({ code: 'black_candidate', start_sec: row.start_sec + start, end_sec: row.end_sec + start,
      fix: 'Confirm this rendered interval is an intended fade or hold.' })),
  ];
  const levels = [];
  const read = async (group, window) => {
    const clip_ids = group.filter(row => row.start < window.end_sec && row.end > window.start_sec).map(row => row.clip.id);
    if (!clip_ids.length) return { status: 'absent' };
    if (!measure) return { status: 'unavailable', clip_ids };
    const result = await measure({ ...window, clip_ids });
    current();
    const lufs = result?.integrated_lufs;
    return result?.ok && Number.isFinite(lufs) && lufs > -68 ? { status: 'measured', clip_ids, lufs }
      : { status: result?.ok ? 'below_measurement_floor' : 'unavailable', clip_ids };
  };
  for (const window of merged.slice(0, 3)) {
    const narration = await read(voice, window), bed = await read(music, window), ambience = await read(source, window);
    const margin_db = narration.status === 'measured' && bed.status === 'measured' ? Math.round((narration.lufs - bed.lufs) * 10) / 10 : null;
    levels.push({ ...window, narration, music: bed, source_sound: ambience, margin_db });
    if (margin_db !== null && margin_db < margin) fixes.push({ code: 'music_near_narration', ...window, margin_db,
      fix: 'Listen to this passage and duck or lower the music if it masks speech. Keep useful source sound.' });
  }
  const peak = encoded.audio.loudness?.true_peak_db;
  if (encoded.audio.near_clipping_samples > 0 || Number.isFinite(peak) && peak > -1) fixes.push({ code: 'encoded_audio_near_clipping', start_sec: start, end_sec: end,
    ...(Number.isFinite(peak) ? { true_peak_db: peak } : {}),
    fix: 'Listen at the peaks and lower the mix or gains if they clip.' });
  if (voice.length && (encoded.audio.has_audio === false || encoded.audio.rms_dbfs <= -50)) fixes.push({ code: 'expected_voice_is_quiet', start_sec: start, end_sec: end,
    fix: 'Check the rendered narration, its mute/solo state and source level.' });
  return { checked_subject_frames: audit.subject_framing.measured_clip_frames, subjects_needing_review: audit.subject_framing.tracking_candidates,
    layout_measured: audit.visual_layout.available, music_margin_target_db: margin, levels, more_mix_windows: Math.max(0, merged.length - levels.length),
    unclassified_audio_clip_ids: rows.filter(row => row.role === 'unknown' && !voice.includes(row)).map(row => row.clip.id).slice(0, 20),
    findings: fixes.slice(0, 20), more_findings: Math.max(0, fixes.length - 20),
    note: 'Framing checks tracked regions only. Isolated role levels flag mix candidates. Play the encoded preview to judge intelligibility and source sound.' };
}
export function createReviewTools({ project, revision, startExport, api, requestId, isCanceled, editActive, onProgress, packFrames = async r => r, uncheckedVisualSamples }) {
  let documentId, encodedLoudness;
  const reviewed = new Map();
  const currentReviews = () => {
    const p = project();
    if (p.id !== documentId) { reviewed.clear(); documentId = p.id; }
    const planId = p.editorialPlan?.approved?.id;
    for (const [id, record] of reviewed) if (record.planId && record.planId !== planId) reviewed.delete(id);
    return { p, records: reviewed };
  };
  const pendingNarrationReview = () => {
    const { p, records } = currentReviews();
    if (!records.size) return null;
    const live = renderable(p);
    const pending = [...records.values()].flatMap(({ beat, chapter_id, review_id, signature, verdict, observed }) => {
      const status = beatSignature(live, beat) === signature ? verdict || 'awaiting_verdict' : 'needs_new_frames';
      return ['match', 'supporting'].includes(status) ? [] : [{ ...beat, ...(chapter_id ? { chapter_id } : {}), review_id, status, ...(observed ? { observed } : {}) }];
    });
    return pending.length ? { narration_review_pending: pending.slice(0, 8), pending_count: pending.length,
      note: 'Record the verdicts for unjudged samples. Repair mismatches and review again using the same beat IDs. If a direct shot is unavailable, explain how a supporting shot conveys the line.' } : null;
  };

  const tools = {
    async review_section({ start_sec, end_sec, sample_times_sec, narration_beats, finishing, chapter_id, beat_ids }) {
      const p = project(), before = revision(p), total = exportDuration(p);
      if (![start_sec, end_sec].every(n => typeof n === 'number' && Number.isFinite(n)) || start_sec < 0 || end_sec > total + 1e-6 || end_sec <= start_sec || end_sec - start_sec > 30) throw Error('Choose a timeline section of at most 30 seconds inside the video.');
      if (sample_times_sec !== undefined && (!Array.isArray(sample_times_sec) || !sample_times_sec.length || sample_times_sec.length > 6 || sample_times_sec.some(t => !Number.isFinite(t) || t < start_sec || t >= end_sec))) throw Error('Choose one to six sample times inside the review section.');
      if (chapter_id !== undefined && narration_beats !== undefined || beat_ids !== undefined && chapter_id === undefined) {
        throw Error('Use an approved chapter or supply your own narration beats. Beat IDs refer to an approved chapter.');
      }
      const planned = chapter_id !== undefined;
      const planId = planned ? p.editorialPlan?.approved?.id : undefined;
      const beats = normalizeBeats(planned ? plannedReviewBeats(p, chapter_id, beat_ids, start_sec, end_sec) : narration_beats, start_sec, end_sec);
      if (planned && finishing === undefined) finishing = {};
      const margin = finishing?.music_margin_db ?? 12;
      if (finishing !== undefined && (!finishing || typeof finishing !== 'object' || !Number.isFinite(margin) || margin < 0 || margin > 30)) throw Error('Use a narration-to-music margin of 0–30 dB.');
      if (!startExport || !api.agentReviewRendered) throw Error('Restart ClipCraft to load local rendered-section review.');
      const current = () => {
        const live = project();
        if (isCanceled?.() || editActive?.() === false || revision(live) !== before) throw Error('The project changed or review was stopped. Render the current section again.');
        if (planned && (live.editorialPlan?.approved?.id !== planId || live.editorialPlan?.proposal)) throw Error('The approved chapter changed. Review the current plan again.');
      };
      current();
      const output = await startExport({ review: true, start_sec, end_sec, quality: 'medium', resolution: 720, encoder_preset: 'veryfast' }, { requestId, revision: before, isCanceled: () => isCanceled?.() || editActive?.() === false || revision(project()) !== before, onProgress });
      current();
      if (output?.canceled) return { error: 'Section render canceled.', canceled: true };
      if (!output?.ok || !output.file || !output.metadata) throw Error(output?.error || (output?.canceled ? 'Section render canceled.' : 'Section rendering did not return a verified file.'));
      if (Math.abs(output.metadata.duration_sec - (end_sec - start_sec)) > Math.max(.1, 2 / (output.metadata.fps || p.fps || 30))) throw Error('The rendered duration does not match the requested review section.');
      const loadGraphic = api.agentReviewGraphicAlpha && (request => api.agentReviewGraphicAlpha({
        ...request, requestId, file: output.file, revision: before,
      }));
      const audit = await reviewVisualAudit(p, start_sec, end_sec, current, loadGraphic);
      current();
      const findings = [
        ...(audit.visual_layout.candidates || []),
        ...audit.subject_framing.candidates.filter(finding => finding.code !== 'subject_tracking_uncertain'),
        ...audit.source_resolution.candidates,
      ].slice(0, 4);
      const fps = output.metadata.fps || p.fps || 30;
      // The encoder includes the picture already on screen at a non-grid
      // section start, so the first video frame can precede start_sec.
      const requestedFrame = start_sec * fps;
      const gridStart = Math.floor(requestedFrame + Number.EPSILON * Math.max(1, requestedFrame)) / fps;
      const lastSampleTime = Math.max(0, Math.min(30, output.metadata.duration_sec) - 1e-7);
      const rows = videoLayout(p.videoClips).filter(row => !row.clip.gap && row.start < end_sec && row.end > start_sec);
      const shots = rows.flatMap(row => {
        const from = Math.max(start_sec, row.start), to = Math.min(end_sec, row.end);
        return (rows.length <= 2 ? [.12, .5, .88] : [.5]).map(fraction => from + (to - from) * fraction);
      });
      const sampleFrame = (time, cue = false) => {
        const frame = (time - gridStart) * fps;
        return Math.max(0, Math.min(Math.floor(lastSampleTime * fps), cue ? Math.ceil(frame - .001 * fps) : Math.floor(frame + 1e-7)));
      };
      const suggested = rows.length <= 2 ? [...shots, ...findings.map(f => f.at_sec)] : [
        ...findings.map(f => f.at_sec), ...shots.filter((_, i) => shots.length <= 6 || [0, Math.floor(shots.length / 2), shots.length - 1].includes(i)), ...shots,
      ];
      // Reserve a slot for a visual finding in a two-shot section, if none of
      // the six shot samples already land on it.
      if (findings.length && rows.length <= 2) suggested.unshift(findings[0].at_sec);
      const beatFractions = beats.length >= 3 ? [0, .85] : [0, .5, .9];
      const beatSamples = beats.map(beat => {
        const supplied = sample_times_sec?.filter(time => time >= beat.start_sec && time < beat.end_sec) || [];
        const defaults = beatFractions.map(fraction => beat.start_sec + (beat.end_sec - beat.start_sec) * fraction);
        const times = planned
          ? [beat.cue_sec > beat.start_sec + 1 / fps ? Math.max(beat.start_sec, beat.cue_sec - .12) : defaults.at(-1)]
          : supplied.length ? supplied : sample_times_sec ? [beat.start_sec] : defaults;
        return [...new Set([...(beat.cue_sec !== undefined ? [sampleFrame(beat.cue_sec, planned)] : []), ...times.map(time => sampleFrame(time))])];
      });
      const requested = sample_times_sec?.map(time => sampleFrame(time)) || [];
      const reserved = beatSamples.map(frames => frames[0]);
      const coverage = planned ? (uncheckedVisualSamples?.() || []).filter(time => time >= start_sec && time < end_sec).map(time => sampleFrame(time)) : [];
      const limit = planned ? ROUGH_CUT_MAX_BEATS * 2 : Math.max(6, 2 * beats.length);
      const additional = planned ? [...beatSamples.flat(), ...requested, ...coverage]
        : sample_times_sec ? requested : beats.length ? beatSamples.flat() : suggested.map(time => sampleFrame(time));
      const samples = [...new Set([...reserved, ...additional])]
        .slice(0, limit).sort((a,b) => a-b);
      const result = await api.agentReviewRendered({ requestId, file: output.file, revision: before,
        sample_times: samples.length ? samples.map(frame => frame / fps) : undefined,
        ...(samples.length > 6 ? { chapter_samples: true } : {}) });
      current();
      if (result?.error || !result?.frames?.length || !result.video || !result.audio) throw Error(result?.error || 'Local rendered review did not return complete measurements and sampled images.');
      let narration_review;
      if (beats.length) {
        const review_id = crypto.randomUUID();
        const byFrame = new Map(result.frames.map(frame => [Math.round((frame.render_time_sec ?? frame.time_sec - gridStart) * fps), frame]));
        const evidence = beats.map((beat, index) => ({ ...beat, samples: beatSamples[index].flatMap(n => {
          const frame = byFrame.get(n);
          return frame ? [{ frame_id: frame.id, time_sec: frame.time_sec }] : [];
        }) }));
        if (evidence.some(beat => !beat.samples.length)) throw Error('A narration beat did not receive an encoded sample. Try a shorter review range around its cue.');
        narration_review = { review_id, beats: evidence,
          note: 'Judge the action or detail itself using the samples. A related subject alone is insufficient for a direct match. Report any uncertain motion or deliberate supporting shot in record_narration_review.' };
      }
      const finishing_review = finishing && await finishSection(p, start_sec, end_sec, audit, result, margin, api.agentLoudness && (options =>
        api.agentLoudness(renderable(p), { ...options, requestId })), current);
      const response = { ...result, ok: true, revision: before, start_sec, end_sec, timeline: { ...reviewTimelineData(p, start_sec, end_sec), ...audit },
        ...(finishing_review ? { finishing_review } : {}),
        ...(narration_review ? { narration_review } : {}),
        artifact: { type: 'video', path: output.file, bytes: output.size, mime_type: 'video/mp4', ...output.metadata },
        note: 'Inspect the encoded images alongside the diagnostics. Softness candidates use render-relative time. Recheck suspect footage at larger image scale and compare it with raw source. For dense sections or missing shots, use shorter review ranges. Audio measurements do not establish semantic listening.' };
      if (start_sec === 0 && end_sec >= total - 1e-6 && result.audio.loudness) encodedLoudness = { revision: before, ...result.audio.loudness };
      if (!narration_review) return response;
      const packed = await packFrames(response);
      current();
      const { p: live, records } = currentReviews(), visible = renderable(live);
      for (const beat of beats) records.set(JSON.stringify([chapter_id, beat.id]),
        { beat, chapter_id, planId, review_id: narration_review.review_id, signature: beatSignature(visible, beat) });
      return packed;
    },
    record_narration_review({ review_id, verdicts }) {
      const { p, records } = currentReviews(), live = renderable(p);
      const batch = [...records.values()].filter(record => record.review_id === review_id);
      if (p.editorialPlan?.proposal && batch.some(record => record.planId)) throw Error('Resolve the proposed plan before recording a chapter verdict.');
      if (!batch.length || batch.some(record => record.verdict || record.signature !== beatSignature(live, record.beat))) {
        throw Error('Review the current shots again before recording a fresh verdict.');
      }
      if (!Array.isArray(verdicts) || verdicts.length !== batch.length || new Set(verdicts.map(item => item.id)).size !== batch.length ||
          batch.some(({ beat }) => !verdicts.some(item => item.id === beat.id))) throw Error('Give one verdict for each beat in the review.');
      const decisions = verdicts.map(({ id, verdict, observed }) => {
        if (!['match', 'mismatch', 'supporting'].includes(verdict) || typeof observed !== 'string' || !observed.trim() || observed.length > 400) {
          throw Error('Give a verdict and describe what the frames show for each beat.');
        }
        return { id, verdict, observed: observed.trim() };
      });
      const byId = new Map(batch.map(record => [record.beat.id, record]));
      for (const decision of decisions) Object.assign(byId.get(decision.id), decision);
      return { ok: true, verdicts: decisions, ...pendingNarrationReview() };
    },
    async review_chapter_join({ plan_id, left_chapter_id, right_chapter_id, at_sec, seconds_each_side = 6 }) {
      const p = project(), { approved, chapters = [] } = editorialPlanView(p);
      const index = chapters.findIndex(chapter => chapter.chapter_id === left_chapter_id);
      const left = chapters[index], right = chapters[index + 1];
      if (approved?.id !== plan_id || !left || right?.chapter_id !== right_chapter_id) {
        throw Error('Choose two adjacent chapters from the current approved plan.');
      }
      if (!Number.isFinite(seconds_each_side) || seconds_each_side < 1 || seconds_each_side > 15) throw Error('Use 1–15 seconds on each side.');
      const total = exportDuration(p), frame = 1 / (p.fps || 30);
      const time = at_sec ?? (right.status === 'needs_review' ? undefined : right.start_sec);
      if (!Number.isFinite(time) || time < frame - 1e-6 || time > total - frame + 1e-6) {
        throw Error('Supply the current timeline boundary with visible time on both sides.');
      }
      const start_sec = Math.max(0, time - seconds_each_side);
      const end_sec = Math.min(total, time + seconds_each_side, start_sec + 30 - 1e-9);
      const output = await tools.review_section({ start_sec, end_sec,
        sample_times_sec: [(start_sec + time) / 2, Math.max(start_sec, time - frame), time, (time + end_sec) / 2] });
      if (output.error) return output;
      return { ...output, join: { at_sec: time, left_chapter_id, right_chapter_id, left_title: left.title, right_title: right.title },
        note: output.note + ' Check the hook payoff, continuity, style, and level changes around this join. Use timed dialogue for speech continuity and record unresolved timestamped issues in the chapter checkpoint.' };
    },
  };
  return { tools, pendingNarrationReview, currentEncodedLoudness: () => encodedLoudness?.revision === revision(project()) ? encodedLoudness : null };
}
