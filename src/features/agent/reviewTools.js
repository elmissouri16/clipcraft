import { videoLayout, clipLen, exportDuration, renderable } from '../../state/store.js';
import { stateAtPinned } from '../timeline/track.js';
import { motionQuality } from '../timeline/motionQuality.js';
import { editorialPlanView } from '../../../shared/editorialPlan.mjs';
import { reviewVisualAudit } from './visualAudit.js';

const N = { type: 'NUMBER' };
const text = maxLength => ({ type: 'STRING', minLength: 1, maxLength });
const BEAT_FIELDS = { id: text(80), start_sec: N, end_sec: N, line: text(300), visual: text(300) };
const VERDICT_FIELDS = { id: text(80), verdict: { type: 'STRING', enum: ['match', 'mismatch', 'supporting'] }, observed: text(400) };
const items = properties => ({ type: 'ARRAY', minItems: 1, maxItems: 2,
  items: { type: 'OBJECT', properties, required: Object.keys(properties) } });
export const REVIEW_DECLARATIONS = [{
  name: 'review_section',
  description: 'Render up to 30s and inspect picture, framing, overlays and audio. All times are absolute timeline seconds. For up to two key spoken beats, give the spoken line, its interval and the action/detail the viewer should see. Inspect the encoded samples and call record_narration_review. Reuse beat IDs when rechecking.',
  parameters: { type: 'OBJECT', properties: { start_sec: N, end_sec: N, sample_times_sec: { type: 'ARRAY', maxItems: 6, items: N },
    narration_beats: items(BEAT_FIELDS) }, required: ['start_sec', 'end_sec'] },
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
  if (!Array.isArray(value) || !value.length || value.length > 2) throw Error('Choose one or two narration beats per section.');
  const used = new Set();
  return value.map(beat => {
    const id = beat?.id?.trim(), line = beat?.line?.trim(), visual = beat?.visual?.trim();
    if (!id || id.length > 80 || used.has(id) || !line || line.length > 300 || !visual || visual.length > 300 ||
        !Number.isFinite(beat.start_sec) || !Number.isFinite(beat.end_sec) ||
        beat.start_sec < start || beat.end_sec > end || beat.end_sec <= beat.start_sec) {
      throw Error('Give distinct beat IDs, timed spoken lines inside the section and the action or detail to show.');
    }
    used.add(id);
    return { id, line, visual, start_sec: beat.start_sec, end_sec: beat.end_sec };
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
    // Smoothness, measured over the whole clip and reported inside this section.
    const q = motionQuality(lt => stateAtPinned(p, row, lt, len), { len, fps, width: p.width || 1920, height: p.height || 1080, start: row.start, entrance: row.track === 'overlay' });
    const inside = list => list.filter(v => { const t = typeof v === 'number' ? v : v.at_sec; return t >= start && t <= end; });
    motion.push({ clip_id: row.clip.id, maximum_translation_per_frame: maximumStep, maximum_scale_per_frame: maximumScale, abrupt_transform_candidates_sec: candidates,
      smooth: !inside(q.stops).length && !inside(q.jerks).length && !inside(q.rotation_jumps).length, stops_sec: inside(q.stops), jerks_sec: inside(q.jerks), rotation_jumps_sec: inside(q.rotation_jumps),
      reversals: inside(q.reversals), fast: inside(q.fast), peak_pan_frame_widths_per_sec: q.peak_pan_frame_widths_per_sec, peak_zoom_pct_per_sec: q.peak_zoom_pct_per_sec });
  }
  return { expected_cuts: cuts.slice(0, 32), planned_motion: motion, note: 'Transform and cut metadata describe the requested timeline, not proof of rendered quality. Motion smoothness is measured frame by frame from the timeline: stops (stop-and-go at keyframes), jerks (sudden speed changes), rotation jumps and reversals (not after_hold) are defects unless intended; the still images cannot show them.' };
}
export function createReviewTools({ project, revision, startExport, api, requestId, isCanceled, editActive, onProgress }) {
  let documentId;
  const reviewed = new Map();
  const currentReviews = () => {
    const p = project();
    if (p.id !== documentId) { reviewed.clear(); documentId = p.id; }
    return { p, records: reviewed };
  };
  const pendingNarrationReview = () => {
    const { p, records } = currentReviews();
    if (!records.size) return null;
    const live = renderable(p);
    const pending = [...records.values()].flatMap(({ beat, review_id, signature, verdict, observed }) => {
      const status = beatSignature(live, beat) === signature ? verdict || 'awaiting_verdict' : 'needs_new_frames';
      return ['match', 'supporting'].includes(status) ? [] : [{ ...beat, review_id, status, ...(observed ? { observed } : {}) }];
    });
    return pending.length ? { narration_review_pending: pending.slice(0, 8), pending_count: pending.length,
      note: 'Record the verdicts for unjudged samples. Repair mismatches and review again using the same beat IDs. If a direct shot is unavailable, explain how a supporting shot conveys the line.' } : null;
  };

  const tools = {
    async review_section({ start_sec, end_sec, sample_times_sec, narration_beats }) {
      const p = project(), before = revision(p), total = exportDuration(p);
      if (![start_sec, end_sec].every(n => typeof n === 'number' && Number.isFinite(n)) || start_sec < 0 || end_sec > total + 1e-6 || end_sec <= start_sec || end_sec - start_sec > 30) throw Error('Choose a timeline section of at most 30 seconds inside the video.');
      if (sample_times_sec !== undefined && (!Array.isArray(sample_times_sec) || !sample_times_sec.length || sample_times_sec.length > 6 || sample_times_sec.some(t => !Number.isFinite(t) || t < start_sec || t >= end_sec))) throw Error('Choose one to six sample times inside the review section.');
      const beats = normalizeBeats(narration_beats, start_sec, end_sec);
      if (beats.length && sample_times_sec) throw Error('Use narration_beats to select cue samples, or sample_times_sec to select your own.');
      if (!startExport || !api.agentReviewRendered) throw Error('Restart ClipCraft to load local rendered-section review.');
      const current = () => { if (isCanceled?.() || editActive?.() === false || revision(project()) !== before) throw Error('The project changed or review was stopped. Render the current section again.'); };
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
      const sampleFrame = time => Math.max(0, Math.min(Math.floor(lastSampleTime * fps), Math.floor((time - gridStart) * fps + 1e-7)));
      const suggested = rows.length <= 2 ? [...shots, ...findings.map(f => f.at_sec)] : [
        ...findings.map(f => f.at_sec), ...shots.filter((_, i) => shots.length <= 6 || [0, Math.floor(shots.length / 2), shots.length - 1].includes(i)), ...shots,
      ];
      // Reserve a slot for a visual finding in a two-shot section, if none of
      // the six shot samples already land on it.
      if (findings.length && rows.length <= 2) suggested.unshift(findings[0].at_sec);
      const beatSamples = beats.map(beat => [...new Set([0, .5, .9].map(fraction =>
        sampleFrame(beat.start_sec + (beat.end_sec - beat.start_sec) * fraction)))]);
      const samples = sample_times_sec ? sample_times_sec.map(sampleFrame) : [...new Set(beats.length ? beatSamples.flat() : suggested.map(sampleFrame))]
        .slice(0, 6).sort((a,b) => a-b);
      const result = await api.agentReviewRendered({ requestId, file: output.file, revision: before,
        sample_times: samples.length ? samples.map(frame => frame / fps) : undefined });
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
        const { p: live, records } = currentReviews(), visible = renderable(live);
        for (const beat of beats) records.set(beat.id, { beat, review_id, signature: beatSignature(visible, beat) });
        narration_review = { review_id, beats: evidence,
          note: 'Judge the action or detail itself using the samples. A related subject alone is insufficient for a direct match. Report any uncertain motion or deliberate supporting shot in record_narration_review.' };
      }
      return { ...result, ok: true, revision: before, start_sec, end_sec, timeline: { ...reviewTimelineData(p, start_sec, end_sec), ...audit },
        ...(narration_review ? { narration_review } : {}),
        artifact: { type: 'video', path: output.file, bytes: output.size, mime_type: 'video/mp4', ...output.metadata },
        note: 'Inspect the encoded images alongside the diagnostics. Softness candidates use render-relative time. Recheck suspect footage at larger image scale and compare it with raw source. For dense sections or missing shots, use shorter review ranges. Audio measurements do not establish semantic listening.' };
    },
    record_narration_review({ review_id, verdicts }) {
      const { p, records } = currentReviews(), live = renderable(p);
      const batch = [...records.values()].filter(record => record.review_id === review_id);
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
      for (const decision of decisions) Object.assign(records.get(decision.id), decision);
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
  return { tools, pendingNarrationReview };
}
