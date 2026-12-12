import {projectCustomTimeline,customTimelineDuration} from './customTimeline.mjs';
// Pure project rendering and main-track timing shared by the editor and shipped host.
// No renderer, Node or Electron dependencies. Keep the store exports as compatibility aliases.

export const newGap = (id, len) => ({ id, gap: true, in: 0, out: len, speed: 1 });

export const clipLen = (c) => (c.out - c.in) / (c.speed || 1);

// Keep clip-local motion and effects on the editable clip's clock. During a
// source handle, use the state at the nearest edge of the editable clip.
export function authoredClipTime(clip, localTime, length = clipLen(clip)) {
  const handles = clip.renderHandles;
  if (!handles) return localTime;
  return Math.max(0, Math.min(length - handles.before - handles.after, localTime - handles.before));
}

export function clipEffectTime(clip, localTime) {
  if (Number.isFinite(clip.frozenEffectTime)) return clip.frozenEffectTime;
  return authoredClipTime(clip, localTime) + (clip.effectTimeOffset || 0);
}

export const layerOf = (c) => c.layer ?? 0;

// These overlay effects can render on the project background without a picture.
export const OVERLAY_EFFECT_IDS = Object.freeze({
  snow: 'fx_snow', limelight: 'fx_limelight', fire: 'fx_fire', burning: 'fx_burning',
  snowlight: 'fx_snowlight', blizzard: 'fx_blizzard', rain: 'fx_rain', downpour: 'fx_downpour',
  dust: 'fx_dust', golddust: 'fx_golddust', sparkles: 'fx_sparkles', embers: 'fx_embers',
  ash: 'fx_ash', fog: 'fx_fog', confetti: 'fx_confetti', fireflies: 'fx_fireflies',
});
const overlayEffectIds = new Set(Object.values(OVERLAY_EFFECT_IDS));
export const isOverlayEffect = id => overlayEffectIds.has(id);

export const LAYER_STATE_DEFAULTS = { locked: false, hidden: false, muted: false, solo: false };
export const layerKey = (track, layer) => `${track}:${layer}`;
export function layerStateOf(p, track, layer) {
  return { ...LAYER_STATE_DEFAULTS, ...((p.layerState || {})[layerKey(track, layer)] || {}) };
}
export const isLayerLocked = (p, track, layer) => layerStateOf(p, track, layer).locked;
export const AUDIO_LANES = { video: true, overlay: true, audio: true };

// True when any audio-capable layer is soloed (solo then decides what sounds at all).
export function anySolo(p) {
  const ls = p.layerState || {};
  return Object.entries(ls).some(([k, s]) => s && s.solo && AUDIO_LANES[k.split(':')[0]]);
}
// Does this layer's sound reach the mix? Mute silences it; once anything is soloed,
// only soloed layers sound.
export function layerSounds(p, track, layer) {
  const st = layerStateOf(p, track, layer);
  if (st.muted) return false;
  return !anySolo(p) || st.solo;
}

export function transitionOverlap(t, length, previousLength, previousOverlap = 0) {
  if (!t || t.type === 'none' || t.placement === 'cut') return 0;
  const available = previousLength - previousOverlap;
  // Range edits preserve the retained overlap, even when a surviving piece is
  // shorter than twice that overlap. Ordinary UI transitions retain their cap.
  if (Number.isFinite(t.timelineOverlap)) return Math.max(0, Math.min(t.timelineOverlap, length, available));
  return Math.max(0, Math.min(t.duration, length / 2, previousLength / 2, available));
}

function layoutVideoClips(videoClips, lengthOf, separateTransitions) {
  let end = 0;
  let previousEnd = 0;
  let previousLength = 0;
  return videoClips.map((clip, index) => {
    const length = lengthOf(clip);
    const overlap = index ? transitionOverlap(clip.transition, length, previousLength) : 0;
    const requestedStart = Math.max(0, end - overlap);
    const start = separateTransitions ? Math.max(requestedStart, previousEnd) : requestedStart;
    const trans = start === requestedStart ? overlap : Math.max(0, end - start);
    const item = { clip, index, start, end: start + length, trans };
    previousEnd = end;
    previousLength = length;
    end = item.end;
    return item;
  });
}

// Splitting or trimming can preserve an overlap that occupies more than half
// of a clip. The next transition starts after that overlap has ended.
export function videoLayout(videoClips, lengthOf = clipLen) {
  return layoutVideoClips(videoClips, lengthOf, true);
}

// The clock that older project files used to place linked audio.
export function legacyVideoLayout(videoClips) {
  return layoutVideoClips(videoClips, clipLen, false);
}

export function transitionDur(clips, index) {
  return clips[index]?.transition ? videoLayout(clips.slice(0, index + 1)).at(-1).trans : 0;
}

// Project handles onto the render snapshot. The editable clip ranges and cut
// positions stay fixed; only the source windows used in the blend get longer.
export function projectTransitionHandles(project) {
  const clips = project.videoClips;
  if (!clips.some(clip => clip.transition?.placement === 'cut')) return project;
  const layout = videoLayout(clips);
  const media = new Map(project.media.map(item => [item.id, item]));
  const head = Array(clips.length).fill(0), tail = Array(clips.length).fill(0);
  let lastBlendEnd = 0;
  for (let i = 1; i < clips.length; i++) {
    const { clip, start, trans } = layout[i];
    const previous = layout[i - 1];
    if (clip.transition?.placement !== 'cut') {
      if (trans > 0) lastBlendEnd = previous.end;
      continue;
    }
    if (clip.gap || previous.clip.gap || clip.transition.type === 'none') continue;
    const duration = Math.max(0, Math.min(clip.transition.duration || 0, clipLen(clip) / 2, clipLen(previous.clip) / 2));
    const a = previous.clip, aMedia = media.get(a.mediaId);
    // An enhanced source covers only its edited window. Muting it (including
    // during Extract Audio) must keep the same picture and transition timing.
    const preSource = clip.enhance?.on ? 0 : Math.max(0, clip.in / (clip.speed || 1));
    const postSource = a.enhance?.on ? 0
      : aMedia?.type === 'image' ? duration : Math.max(0, ((aMedia?.duration ?? a.out) - a.out) / (a.speed || 1));
    const pre = Math.min(preSource, Math.max(0, start - Math.max(previous.start, lastBlendEnd)));
    const post = Math.min(postSource, Math.max(0, (layout[i + 1]?.start ?? layout[i].end) - start));
    tail[i - 1] = Math.min(post, duration - Math.min(pre, duration / 2));
    head[i] = Math.min(pre, duration - tail[i - 1]);
    if (head[i] || tail[i - 1]) lastBlendEnd = start + tail[i - 1];
  }
  return { ...project, videoClips: clips.map((clip, i) => {
    const before = head[i], after = tail[i];
    const transition = clip.transition && {
      ...clip.transition, placement: undefined,
      timelineOverlap: layout[i].trans + before + (tail[i - 1] || 0),
    };
    if (!transition && !before && !after) return clip;
    const speed = clip.speed || 1;
    return { ...clip, transition,
      ...(before || after ? {
        in: Math.max(0, clip.in - before * speed), out: clip.out + after * speed,
        renderHandles: { before, after },
        ...(before && clip.fadeIn ? { fadeInOffset: (clip.fadeInOffset || 0) - before } : {}),
        ...(after && clip.fadeOut ? { fadeOutOffset: (clip.fadeOutOffset || 0) - after } : {}),
      } : {}),
    };
  }) };
}

// Capture the audio that actually plays through the transitions around this clip.
export function detachedAudioWindow(project, track, clip) {
  if (track !== 'video') return { from: clip.in, to: clip.out, fadeIn: 0, fadeOut: 0 };
  const rows = videoLayout(projectTransitionHandles(project).videoClips);
  const row = rows.find(item => item.clip.id === clip.id);
  return { from: row.clip.in, to: row.clip.out, fadeIn: row.trans, fadeOut: rows[row.index + 1]?.trans || 0 };
}

// Detach keeps the editable WAV range aligned with the picture. The full cached
// WAV also contains the source handles of its original crossfade. Splits and
// trims retain a handle only on the piece that still owns its source edge.
function expandDetachedAudio(clip) {
  const h = clip.detachedAudioHandles;
  if (!h) return clip;
  const speed = clip.speed || 1;
  const before = Math.abs(clip.in - h.in) < 1e-8 ? Math.min(clip.start, (clip.in - (h.fileStart || 0)) / speed) : 0;
  const after = Math.abs(clip.out - h.out) < 1e-8 ? (h.fileEnd - h.out) / speed : 0;
  if (!(before > 0 || after > 0)) return clip;
  return { ...clip, start: clip.start - before, in: clip.in - before * speed, out: clip.out + after * speed,
    ...(before && clip.fadeIn ? { fadeInOffset: (clip.fadeInOffset || 0) - before } : {}),
    ...(after && clip.fadeOut ? { fadeOutOffset: (clip.fadeOutOffset || 0) - after } : {}),
    ...(before && clip.transitionFadeIn ? { transitionFadeInOffset: (clip.transitionFadeInOffset || 0) - before } : {}),
    ...(after && clip.transitionFadeOut ? { transitionFadeOutOffset: (clip.transitionFadeOutOffset || 0) - after } : {}),
  };
}

// Total duration of what gets exported (the video track drives the output length).
// This is THE shared duration basis for everything export-facing: it mirrors, step for
// step, the total electron/media/ffmpeg.cjs accumulates in buildExportArgs (each clip starts
// at the previous end minus its clamped transition overlap). The text rasterizer
// (src/features/export/exportText.js) and the Export dialog's Duration + size estimate both read this
// function — never projectDuration(), which also counts text/audio/overlay ends.
export function exportDuration(p) {
  const v = videoLayout(p.videoClips);
  return Math.max(v.length ? v[v.length - 1].end : 0,customTimelineDuration(p));
}

// The editable timeline can outlast the default export. Shared with frame inspection.
export function projectDuration(p) {
  let end = exportDuration(p);
  for (const clip of p.textClips || []) end = Math.max(end, clip.start + clip.duration);
  for (const clips of [p.audioClips, p.overlayClips]) {
    for (const clip of clips || []) end = Math.max(end, clip.start + clipLen(clip));
  }
  if (!layerStateOf(p, 'effect', 0).hidden) {
    for (const clip of p.effectClips || []) {
      if (!clip.disabled && clip.strength !== 0 && isOverlayEffect(clip.fx)) {
        end = Math.max(end, clip.start + clip.duration);
      }
    }
  }
  return end;
}

// What plays and exports: deactivated main clips become gaps (black, silent), other deactivated clips are left out.
// Layer state applies here too — this is the one project both the preview and the export
// pipeline read, so a hidden layer vanishes from both and a muted / non-solo layer is
// silent in both: hidden picture layers are dropped (the main track leaves gaps), a
// silenced picture layer keeps its picture with clip.muted set, silenced audio clips go.
export function renderable(p) {
  p = projectTransitionHandles(p);
  if (p.audioClips?.some(c => c.detachedAudioHandles)) p = { ...p, audioClips: p.audioClips.map(expandDetachedAudio) };
  const main=videoLayout(p.videoClips);p=projectCustomTimeline(p,main.at(-1)?.end??0);
  const hasOff = [p.videoClips, p.overlayClips || [], p.audioClips, p.textClips, p.effectClips || []].some((l) => l.some((c) => c.disabled));
  const ls = p.layerState || {};
  const hasLayerFx = Object.values(ls).some((s) => s && (s.hidden || s.muted || s.solo));
  if (!hasOff && !hasLayerFx) return (p.audioClips || []).some(c => c.muted)
    ? { ...p, audioClips: p.audioClips.filter(c => !c.muted) } : p;
  const hidden = (track, layer) => layerStateOf(p, track, layer).hidden;
  const kept = (track) => (l) => l.filter((c) => !c.disabled && !hidden(track, layerOf(c)));
  return {
    ...p,
    videoClips: p.videoClips.map((c) => (c.disabled || hidden('video', 0)
      ? { ...newGap(c.id, clipLen(c)), transition: c.transition }
      : (!layerSounds(p, 'video', 0) && !c.muted ? { ...c, muted: true } : c))),
    overlayClips: kept('overlay')(p.overlayClips || [])
      .map((c) => (!layerSounds(p, 'overlay', layerOf(c)) && !c.muted ? { ...c, muted: true } : c)),
    audioClips: (p.audioClips || []).filter((c) => !c.disabled && !c.muted && !hidden('audio', layerOf(c)) && layerSounds(p, 'audio', layerOf(c))),
    textClips: kept('text')(p.textClips),
    effectClips: (p.effectClips || []).filter((c) => !c.disabled && !hidden('effect', 0)),
  };
}
