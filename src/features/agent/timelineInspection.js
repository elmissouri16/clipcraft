// Agent-facing timeline reads. Editable spans come from the document. For playback,
// use the same layer filtering, transition handles and detached audio as preview.
import { clipLayer, exportDuration, layerStateOf, projectDuration, renderable, videoLayout } from '../../state/store.js';
import { timelineEntries, timelineDetail } from './timelineContext.js';
import { projectRevision } from './context.js';
import { clipRows } from './toolTargets.js';
import { audioGain, mainAudioWeight } from '../audio/fades.js';
import { stateAtPinned } from '../timeline/track.js';
import { cropOf, transformOf } from '../preview/visual.js';
import { DEFAULT_ADJUST } from '../effects/effects.js';
import { audioRole } from './audioRoles.js';

export const round6 = value => Math.round(value * 1e6) / 1e6;
const key = row => row.track + ':' + row.id;
const selectionOf = editor => editor?.selection?.items || (editor?.selection ? [editor.selection] : []);
const validTime = n => Number.isFinite(n) && n >= 0;
const contains = (row, at) => round6(row.start) <= at && at < round6(row.end);
const brief = row => row && ({ clip_id: row.clip.id, main_index: row.index, start_sec: round6(row.start), end_sec: round6(row.end), ...(row.clip.gap ? { gap: true } : {}) });

// Only bounded structural data in the model prompt. Labels, captions and other
// user-authored text stay in tool results. A changing selection never gets cached.
export function timelineFocus(project, editor) {
  if (!project?.videoClips) return '';
  const at = validTime(editor?.playhead_sec) ? round6(editor.playhead_sec) : null;
  const main = videoLayout(project.videoClips);
  const selection = selectionOf(editor);
  const refs = selection.slice(0, 8).map(({track, id}) => ({ track, clip_id: String(id).slice(0, 96) }));
  const focus = {
    fps: project.fps, export_end_sec: round6(exportDuration(project)), timeline_end_sec: round6(projectDuration(project)),
    playhead_sec: at, playing: !!editor?.playing,
    ...(at !== null ? { main_at_playhead: main.filter(row => contains(row, at)).map(brief) } : {}),
    selection: refs, ...(selection.length > refs.length ? { selected_count: selection.length } : {}),
    range: editor?.range || null,
  };
  return 'Live timeline (data, seconds): ' + JSON.stringify(focus);
}

function resolveQuery(args, editor, rows, selected) {
  const { focus, time_sec, start_sec, end_sec } = args;
  const explicitRange = start_sec !== undefined || end_sec !== undefined;
  if ([focus !== undefined, time_sec !== undefined, explicitRange].filter(Boolean).length > 1) {
    throw Error('Choose one of focus, time_sec, or start_sec with end_sec.');
  }
  if (focus === 'selection') {
    const hits = rows.filter(row => selected.has(key(row)));
    if (!hits.length || hits.length !== selected.size) throw Error('No complete live clip selection. Select clips or supply an explicit timeline time or range.');
    return { focus, start_sec: round6(Math.min(...hits.map(r => r.start))), end_sec: round6(Math.max(...hits.map(r => r.end))) };
  }
  if (focus === 'range' || explicitRange) {
    const range = explicitRange ? args : editor?.range;
    if (!validTime(range?.start_sec) || !validTime(range?.end_sec) || round6(range.end_sec) <= round6(range.start_sec)) {
      throw Error('Use start_sec and a later end_sec, or select a nonempty range on the timeline ruler.');
    }
    return { focus: focus || 'interval', start_sec: round6(range.start_sec), end_sec: round6(range.end_sec) };
  }
  if (focus !== undefined && focus !== 'playhead') throw Error('focus must be playhead, selection or range.');
  const at = time_sec === undefined ? editor?.playhead_sec : time_sec;
  if (!validTime(at)) throw Error('No valid playhead time. Supply a nonnegative time_sec.');
  return { focus: focus || (time_sec === undefined ? 'playhead' : 'point'), time_sec: round6(at) };
}

// At a cut, compare adjacent project frames. A boundary between frames
// belongs to the first frame on or after it. Account for the precision of
// timestamps returned by inspection, but send full frame times to preview.
export function framesAtCuts(picture, cuts) {
  const fps = picture.fps || 30, end = projectDuration(picture);
  if (!Array.isArray(cuts) || !cuts.length || cuts.length > 3) throw Error('Give 1–3 timeline boundaries in cuts_sec.');
  return cuts.flatMap(t => {
    if (!validTime(t)) throw Error('Each cut must be a nonnegative timeline time.');
    const nearest = Math.round(t * fps);
    const right = round6(nearest / fps) === round6(t) ? nearest : Math.ceil(t * fps);
    if (right < 1 || right / fps >= end) throw Error('Both sides of the cut at ' + t + 's need a frame inside the timeline. Use times_sec for a single frame.');
    return [(right - 1) / fps, right / fps];
  });
}

function captionWords(row, matches) {
  const words = (row.clip.words || []).filter(w => matches({start: row.start + w.start, end: row.start + w.end}));
  if (!words.length) return {};
  return { word_timing: row.clip.word_timing || 'unspecified',
    words: words.slice(0, 16).map(w => ({ text: String(w.text).slice(0, 64), start_sec: round6(row.start + w.start),
      end_sec: round6(row.start + w.end), ...(w.timing ? { timing: w.timing } : {}) })),
    ...(words.length > 16 ? { omitted_words: words.length - 16 } : {}) };
}

// Use the same units as set_compositing so a follow-up crop preserves
// the other edges, including automatic framing from media insertion.
function cropPercent(clip) {
  const { l, r, t, b } = cropOf(clip);
  return { left: round6(l * 100), right: round6(r * 100), top: round6(t * 100), bottom: round6(b * 100) };
}
const adjustments = clip => Object.fromEntries(Object.entries(DEFAULT_ADJUST).map(([k, value]) => [k, clip.adjust?.[k] ?? value]));
const position = t => ({ scale: round6(t.scale), x: round6(t.x), y: round6(t.y), rotation: round6(t.rot),
  ...(t.uniform === false ? { scale_x: t.scaleX, scale_y: t.scaleY } : {}) });

export function inspectTimeline(project, editor, args = {}) {
  const { offset = 0, limit = 12 } = args;
  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 24) throw Error('Use offset >= 0 and limit 1–24.');
  const rows = timelineEntries(project);
  const selected = new Set(selectionOf(editor).map(r => r.track === 'transition' ? 'video:' + r.id : key(r)));
  const query = resolveQuery(args, editor, rows, selected);
  const point = query.time_sec !== undefined;
  const start = query.time_sec ?? query.start_sec, end = query.time_sec ?? query.end_sec;
  const matches = row => point ? contains(row, start) : round6(row.start) < end && round6(row.end) > start;
  const picture = renderable(project);
  const playback = new Map(timelineEntries(picture).map(r => [key(r), r]));
  const mainPlaying = point ? [...playback.values()].filter(r => r.track === 'video' && matches(r)) : [];
  const media = new Map(project.media.map(m => [m.id, m]));
  const links = new Map();
  for (const r of rows) if (r.clip.linkId && !r.owner_clip_id) {
    if (!links.has(r.clip.linkId)) links.set(r.clip.linkId, []);
    links.get(r.clip.linkId).push(r.id);
  }
  const hits = rows.filter(row => {
    if (query.focus === 'selection') return selected.has(key(row));
    const playing = playback.get(key(row));
    return matches(row) || (playing && !playing.clip.gap && matches(playing));
  }).sort((a, b) => a.start - b.start || a.end - b.end || key(a).localeCompare(key(b)));
  const main = rows.filter(r => r.track === 'video');
  const clips = [];
  let chars = 0;
  for (const row of hits.slice(offset, offset + limit)) {
    const { clip, track } = row, item = media.get(clip.mediaId);
    const rendered = playback.get(key(row));
    const active = !!rendered && !rendered.clip.gap && matches(rendered);
    const extended = rendered && !rendered.clip.gap && (round6(rendered.start) !== round6(row.start) || round6(rendered.end) !== round6(row.end));
    const span = extended ? rendered : row;
    const detail = timelineDetail(project, media, span, start, end);
    // Never tell an agent to trim/split inside pre-roll or post-roll. The overlap
    // and source clock describe playback, while start/end and in/out remain editable.
    if (extended) {
      detail.playback_start_sec = detail.start_sec;
      detail.playback_end_sec = detail.end_sec;
      detail.start_sec = round6(row.start);
      detail.end_sec = round6(row.end);
      if (item && !row.owner_clip_id) {
        detail.source_in_sec = round6(clip.in);
        detail.source_out_sec = round6(clip.out);
      }
      if (!matches(row)) detail.handle_only = true;
    }
    if (point) {
      if (detail.source_overlap_start_sec !== undefined) detail.source_time_sec = item?.type === 'image' ? 0 : detail.source_overlap_start_sec;
      delete detail.overlap_start_sec;
      delete detail.overlap_end_sec;
      delete detail.source_overlap_start_sec;
      delete detail.source_overlap_end_sec;
    }
    if (selected.has(key(row))) {
      detail.selected = true;
      if (editor?.selection?.track === 'transition' && track === 'video') detail.selected_transition = true;
    }
    if (track === 'video') {
      detail.main_index = row.index;
      if (clip.agentCoverage) detail.automatic_coverage = true;
      if (rendered?.trans > 0) detail.transition_window = { from_clip_id: main[row.index - 1]?.id,
        start_sec: round6(rendered.start), end_sec: round6(rendered.start + rendered.trans) };
    }
    if (track !== 'audio') detail.in_picture = active && clip.strength !== 0;
    if (track === 'video' || track === 'overlay') {
      if (clip.crop) detail.crop_pct = cropPercent(clip);
      if (clip.adjust) detail.color = adjustments(clip);
      if (clip.blend) detail.blend = clip.blend;
    }
    if (point && active && (track === 'video' || track === 'overlay')) {
      const { transform, opacity } = stateAtPinned(picture, rendered, start - rendered.start, rendered.end - rendered.start);
      detail.picture_at_time = { opacity: round6(opacity), ...position(transform) };
    }
    if (detail.link_id) detail.linked_clip_ids = links.get(detail.link_id).filter(id => id !== row.id);
    if (track === 'audio' || (track !== 'effect' && item?.hasAudio)) {
      detail.solo = !!layerStateOf(project, track, clipLayer(track, clip)).solo;
      detail.in_mix = active && !rendered.clip.muted && (clip.volume ?? 1) > 0;
      detail.audio_role = audioRole(clip, item);
      if (point) {
        const weight = track === 'video' ? mainAudioWeight(mainPlaying, rendered, start) : 1;
        detail.mix_gain = detail.in_mix ? round6(weight * audioGain(rendered.clip, start - rendered.start, rendered.end - rendered.start)) : 0;
      }
    }
    if (clip.caption) Object.assign(detail, captionWords(row, matches));
    // Do not pass arbitrary plugin data through the compact inspection.
    if (detail.transition) detail.transition = { type: clip.transition.type, duration: clip.transition.duration, placement: clip.transition.placement };
    const size = JSON.stringify(detail).length;
    if (clips.length && chars + size > 12000) break;
    chars += size;
    clips.push(detail);
  }
  const markers = (project.markers || []).filter(m => point ? round6(m.time) === start : m.time >= start && m.time < end);
  const duration = round6(exportDuration(project));
  return {
    revision: projectRevision(project), query, fps: project.fps, export_end_sec: duration, timeline_end_sec: round6(projectDuration(project)),
    outside_export: start >= duration, ...(start < duration && end > duration ? { extends_past_export: true } : {}),
    time_basis: 'Timeline seconds, end exclusive. Source times are media seconds. Picture and mix indicate routing. Point values are clip opacity before compositing and linear mix gain before effects, not measured sound.',
    previous_main: brief(main.findLast(r => round6(r.end) <= start)), next_main: brief(main.find(r => point ? round6(r.start) > start : round6(r.start) >= end)),
    markers: markers.slice(0, 12).map(m => ({ time_sec: round6(m.time), label: String(m.label || '').slice(0, 120) })),
    ...(markers.length > 12 ? { omitted_markers: markers.length - 12 } : {}),
    total: hits.length, offset, next_offset: offset + clips.length < hits.length ? offset + clips.length : null, clips,
  };
}

// Keep before/after data small. For an update include only the affected
// controls, and never serialize complete clips, plugin data or key arrays.
function bounds({ track, start, end, clip }, fields) {
  const include = (name, changed) => fields ? fields.includes(name) : changed;
  return { track, layer: clipLayer(track, clip), start_sec: round6(start), end_sec: round6(end),
    ...(clip.gap ? { gap: true } : {}),
    ...(clip.mediaId ? { media_id: clip.mediaId, source_in_sec: round6(clip.in), source_out_sec: round6(clip.out), speed: clip.speed || 1 } : {}),
    ...(include('volume', (clip.volume ?? 1) !== 1) ? { volume: clip.volume ?? 1 } : {}),
    ...(include('muted', clip.muted) ? { muted: !!clip.muted } : {}),
    ...(include('fadeIn', clip.fadeIn) ? { fade_in_sec: clip.fadeIn || 0 } : {}),
    ...(include('fadeOut', clip.fadeOut) ? { fade_out_sec: clip.fadeOut || 0 } : {}),
    ...(include('opacity', (clip.opacity ?? 1) !== 1) ? { opacity: clip.opacity ?? 1 } : {}),
    ...(include('transform', clip.transform) ? { transform: position(transformOf(clip)) } : {}),
    ...(include('crop', clip.crop) ? { crop_pct: cropPercent(clip) } : {}),
    ...(include('adjust', clip.adjust) ? { color: adjustments(clip) } : {}),
    ...(clip.linkId ? { link_id: clip.linkId } : {}) };
}

// Include moved neighbours even if their stored clip objects did not change.
// Report direct edits before ripple-only moves so long timelines remain useful.
export function timelineChanges(before, after, max = 16) {
  const previous = new Map(clipRows(before, true).map(r => [r.id, r]));
  const edits = [], moves = [];
  const counts = { created: 0, removed: 0, updated: 0, moved: 0 };
  const add = (kind, old, row, fields) => {
    counts[kind]++;
    const list = kind === 'moved' ? moves : edits;
    if (list.length >= max) return;
    list.push({ kind, clip_id: (row || old).id, ...(old ? { before: bounds(old, fields) } : {}),
      ...(row ? { after: bounds(row, fields) } : {}), ...(fields?.length ? { fields: fields.slice(0, 12) } : {}) });
  };
  for (const row of clipRows(after, true)) {
    const old = previous.get(row.id);
    if (!old) { add('created', null, row); continue; }
    previous.delete(row.id);
    const fields = old.clip === row.clip ? [] : [...new Set([...Object.keys(old.clip), ...Object.keys(row.clip)])].filter(k =>
      k !== 'start' && old.clip[k] !== row.clip[k] && JSON.stringify(old.clip[k]) !== JSON.stringify(row.clip[k]));
    if (fields.length || old.track !== row.track) add('updated', old, row, fields);
    else if (round6(row.start) !== round6(old.start) || round6(row.end) !== round6(old.end)) add('moved', old, row, []);
  }
  for (const old of previous.values()) add('removed', old);
  const clips = [...edits, ...moves].slice(0, max);
  return { ...counts, clips, omitted: Object.values(counts).reduce((a, b) => a + b, 0) - clips.length,
    export_end_sec: round6(exportDuration(after)), timeline_end_sec: round6(projectDuration(after)) };
}
