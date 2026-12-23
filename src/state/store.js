import { remapGraphicInputs, remapGraphicMedia } from '../../shared/clipMediaReferences.mjs';
import { graphicRecipe } from '../../shared/graphicPhotoInputs.mjs';
import {validateCustomTimeline,customTimelineEdit,customTypesRevision} from '../../shared/customTimeline.mjs';
import {AUTOMATION_OPERATIONS} from '../../shared/pluginAutomation.mjs';
import {effectParameters} from '../../shared/pluginEffects.mjs';
import {fullPreviewPath,supportsFullSeekProxy} from '../../shared/mediaPreview.mjs';
import {PROPERTY_OPERATIONS} from '../../shared/pluginProperties.mjs';
import { editTitleMotion, resolveStyle, sliceTitleMotion } from '../features/text/style.js';
import {frameCrop} from '../features/preview/visual.js';
import {LIFECYCLE_OPERATIONS} from '../../shared/pluginLifecycle.mjs';
import { chapterRoughCuts, editorialPlanView, editorialTimelineSignature, normalizeBeatRevision, normalizeEditorialPlan, normalizeStyleProfile, resolveEditorialPlan, roughCutBeatTiming, selectChapterRoughCut } from '../../shared/editorialPlan.mjs';
import {
  newGap, clipLen, authoredClipTime, clipEffectTime, layerOf, LAYER_STATE_DEFAULTS, layerKey, layerStateOf,
  isLayerLocked, AUDIO_LANES, anySolo, layerSounds, transitionDur, transitionOverlap, videoLayout, detachedAudioWindow,
  exportDuration, projectDuration, renderable, legacyVideoLayout, projectTransitionHandles,
  OVERLAY_EFFECT_IDS, isOverlayEffect,
} from '../../shared/projectRender.mjs';
export {
  newGap, clipLen, authoredClipTime, clipEffectTime, layerOf, LAYER_STATE_DEFAULTS, layerKey, layerStateOf,
  isLayerLocked, AUDIO_LANES, anySolo, layerSounds, transitionDur, transitionOverlap, videoLayout, detachedAudioWindow,
  exportDuration, projectDuration, renderable, legacyVideoLayout, projectTransitionHandles,
  OVERLAY_EFFECT_IDS, isOverlayEffect,
};
import {clipTransaction,EDITABLE_LANES} from '../../shared/pluginEdits.mjs';
import {TEXT_TEMPLATES} from '../features/text/catalog.js';
import {isPluginTransition,pluginTransitionInstance} from '../features/plugins/transitionRegistry.js';
import {isPluginEffect,pluginEffectInstance,pluginEffectDefinition,pluginEffectsRevision} from '../features/plugins/effectRegistry.js';
// Project model + reducer (with undo/redo).
//
// The main (video) track plays clips back to back, so a clip's timeline position is derived from order.
// With the track magnet OFF, deleting or trimming leaves a "gap" clip ({ gap: true }) so later clips stay put;
// with it ON the track closes up the way the main track does. Audio / text clips have a free `start`;
// their magnet snaps drags to neighbours and closes the gap after a delete or trim (ripple).
// Overlay clips (picture-in-picture) are videos / photos with a free `start` drawn above the main track.

import { RATIOS, sizeFor, EFFECTS, FILTERS } from "../features/effects/effects.js";
import { cleanPins, followSplitPins, pinStageSampler, pinTargets, withPinTargets } from "../features/timeline/track.js";
import { sliceAnim } from "../features/timeline/anim.js";
import { normalizeChatSessions } from "../features/agent/chatSessions.js";
import { editWordTiming, cropWordTiming, partitionWords, captionWordTiming, fitSubtitlePreset } from "../features/text/timing.js";
import { clipAudioMix, sliceFades } from "../features/audio/fades.js";
import { markProjectSnapshot } from './projectIdentity.js';

import {validateExtensionSettings} from '../../shared/extensionConfiguration.mjs';
export const uid = () => Math.random().toString(36).slice(2, 10);
export const MIN_CLIP = 0.1;
// Subtracting two frame-aligned times can round an exact 100 ms down.
export const validEditLength = seconds => Number.isFinite(seconds) && seconds >= MIN_CLIP - 1e-9;
const validSplit = (start, end, t) => Number.isFinite(t) && validEditLength(t - start) && validEditLength(end - t);
// Subtracting a sync offset can put an exact file or timeline start just
// below zero. Leave real underflows intact for the bounds check to refuse.
const atOrigin = time => Math.abs(time) < 1e-9 ? 0 : time;

// The project format closest to a width x height picture, or null when its size is unknown.
export function ratioFor(w, h) {
  if (!w || !h) return null;
  const d = (r) => Math.abs(Math.log(w / h) - Math.log(RATIOS[r][0] / RATIOS[r][1]));
  return Object.keys(RATIOS).reduce((best, r) => (d(r) < d(best) ? r : best));
}

export function emptyProject() {
  return {
    // A stable identity for the per-project autosave store (electron/project/autosave.cjs): it is
    // born with the project, survives saves/loads (normalizeProject keeps a stored id and
    // mints one for older files), and keys the project's slot on the Home switchboard.
    id: uid(),
    name: 'Untitled', ratio: '16:9', resolution: 720, width: 1280, height: 720, fps: 30, background: '#000000',
    media: [], videoClips: [], overlayClips: [], textClips: [], audioClips: [], stickerClips: [],
    effectClips: [], // effects on the Effects track: { id, fx, start, duration }
    // Text clips are time-anchored overlays (e.g. captions), so they start with the magnet off.
    magnet: { video: true, overlay: false, audio: true, text: false },
    // Per-layer state (lock / hide / mute / solo), keyed "track:layer" — see layerStateOf.
    // Only layers that differ from the defaults get an entry. NOT part of undo history:
    // toggling a lock must never be an undoable document edit (industry standard).
    layerState: {},
    markers: [], // [{ id, time, label }] timeline flags
    snapping: true, // drags snap to clip edges, the playhead and markers
    // Titles, captions, overlays, effects and sound move with the Main clips they play over.
    // New projects start with it on; a file saved before the switch existed keeps its old behaviour.
    followMain: true,
  };
}

// Clip values the export writes into FFmpeg filter graphs (electron/media/ffmpeg.cjs) must be
// numbers, hex colours or plain names in a project file: free text there could name filters of its
// own (a shared project is not trusted). null stands for the default, as the reducer reads it.
const HEX_COLOR = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
// Transition ids: built-in names, fx_ ids and the extension forms (plugin-transition:<id>@<digest>,
// older plugin:<id>); never spaces, commas, semicolons, brackets, quotes or equals signs.
const TRANSITION_TYPE = /^[\w.:/@+-]{1,300}$/;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const numbersIn = (o, fields) => fields.every((f) => o[f] == null || isNum(o[f]));
function validateRenderFields(item, key, invalid) {
  const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  for (const field of ['volume', 'opacity', 'frozenEffectTime', 'effectTimeOffset', 'fadeIn', 'fadeOut', 'fadeInOffset', 'fadeOutOffset']) if (!numbersIn(item, [field])) invalid(`${key}.${field}`);
  if (!numbersIn(item, ['transitionFadeIn', 'transitionFadeOut', 'transitionFadeInOffset', 'transitionFadeOutOffset'])) invalid(`${key}.transitionFade`);
  const h = item.detachedAudioHandles;
  if (h != null && (!record(h) || ![h.in, h.out, h.fileEnd].every(isNum)
    || !numbersIn(h, ['fileStart']) || (h.fileStart ?? 0) < 0 || h.in < (h.fileStart ?? 0) || h.out < h.in || h.fileEnd < h.out)) invalid(`${key}.detachedAudioHandles`);
  const tr = item.transition;
  if (tr != null && (!record(tr) || (tr.type != null && !(typeof tr.type === 'string' && TRANSITION_TYPE.test(tr.type))) || !numbersIn(tr, ['duration', 'timelineOverlap']))) invalid(`${key}.transition`);
  if (item.blend != null && !(typeof item.blend === 'string' && /^[a-z-]{1,32}$/.test(item.blend))) invalid(`${key}.blend`);
  const ch = item.chroma;
  if (ch != null && (!record(ch) || (ch.color != null && !(typeof ch.color === 'string' && HEX_COLOR.test(ch.color))) || !numbersIn(ch, ['intensity', 'feather', 'spill']))) invalid(`${key}.chroma`);
  const fx = item.audioFx;
  if (fx != null && (!record(fx) || !numbersIn(fx, ['highpass', 'lowpass', 'pitch'])
    || (fx.eq != null && (!record(fx.eq) || !numbersIn(fx.eq, ['low', 'mid', 'high'])))
    || (fx.echo != null && fx.echo !== false && (!record(fx.echo) || !numbersIn(fx.echo, ['delay', 'decay']))))) invalid(`${key}.audioFx`);
  if (item.volumeKeys != null && (!Array.isArray(item.volumeKeys) || !item.volumeKeys.every((k) => record(k) && numbersIn(k, ['t', 'v'])))) invalid(`${key}.volumeKeys`);
  const kf = item.keyframes;
  if (kf != null && (!record(kf) || !['scale', 'x', 'y', 'rot', 'opacity'].every((p) => kf[p] == null || (Array.isArray(kf[p]) && kf[p].every((k) => record(k) && numbersIn(k, ['t', 'v'])))))) invalid(`${key}.keyframes`);
}

// Validate containers before the project reaches the reducer or render tree. Missing
// fields remain legal for older files; unknown fields survive normalization.
export function validateProject(p) {
  const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const invalid = (field) => { throw new Error(`Invalid project field: ${field}`); };
  if (!record(p)) invalid('project');
  validateExtensionSettings(p.extensionSettings);
  const nullable = new Set(['overlayClips', 'effectClips', 'markers']);
  for (const key of ['media', 'videoClips', 'audioClips', 'textClips', ...nullable]) {
    const list = p[key];
    if (list === undefined || (list === null && nullable.has(key))) continue;
    if (!Array.isArray(list)) invalid(key);
    for (const item of list) {
      if (!record(item)) invalid(`${key} entry`);
      for (const field of ['in', 'out', 'start', 'duration', 'speed', 'layer']) {
        if (item[field] !== undefined && (typeof item[field] !== 'number' || !Number.isFinite(item[field]))) invalid(`${key}.${field}`);
      }
      if (item.speed !== undefined && item.speed <= 0) invalid(`${key}.speed`);
      if (item.layer !== undefined && (!Number.isInteger(item.layer) || item.layer < 0)) invalid(`${key}.layer`);
      if (item.effects != null && !Array.isArray(item.effects)) invalid(`${key}.effects`);
      for (const field of ['path', 'text']) {
        if (item[field] !== undefined && typeof item[field] !== 'string') invalid(`${key}.${field}`);
      }
      validateRenderFields(item, key, invalid);
    }
  }
  validateCustomTimeline(p);
  for (const key of ['name', 'id', 'ratio', 'background']) {
    if (p[key] !== undefined && typeof p[key] !== 'string') invalid(key);
  }
  if (p.background !== undefined && !HEX_COLOR.test(p.background)) invalid('background');
  for (const key of ['width', 'height', 'fps', 'resolution']) {
    if (p[key] !== undefined && (typeof p[key] !== 'number' || !Number.isFinite(p[key]) || p[key] <= 0)) invalid(key);
  }
  for (const key of ['magnet', 'layerState', 'layers']) {
    if (p[key] != null && !record(p[key])) invalid(key);
  }
  return p;
}

// Older project files lack the newer fields.
export function normalizeProject(p) {
  validateProject(p);
  const base = emptyProject();
  const without = (item, field) => {
    if (!Object.hasOwn(item, field)) return item;
    const copy = { ...item };
    delete copy[field];
    return copy;
  };
  const normalized = {
    ...base, ...p,
    // A file that names only its size keeps it: the format tools resize from this number.
    resolution: p.resolution ?? (Math.min(p.width, p.height) || base.resolution),
    // R1 (2026-11-01): the Stickers feature was removed. Projects saved before the removal
    // may still carry stickerClips — they are DROPPED here, so an old file loads cleanly
    // with everything else intact and no sticker lane anywhere.
    stickerClips: [],
    // Automatic AI removal was retired; old projects use the original media.
    media: (p.media || []).map(item => without(item, 'matte')),
    videoClips: (p.videoClips || []).map(item => without(item, 'bgRemove')),
    overlayClips: (p.overlayClips || []).map(item => without(item, 'bgRemove')),
    effectClips: p.effectClips || [],
    magnet: { ...base.magnet, ...(p.magnet || {}) },
    markers: p.markers || [],
    snapping: p.snapping ?? true,
    followMain: p.followMain === true,
    craftAI: normalizeChatSessions(p.craftAI),
    ...(Object.hasOwn(p, 'editorialPlan') ? { editorialPlan: normalizeEditorialPlan(p.editorialPlan) } : {}),
    ...(Object.hasOwn(p, 'editorialStyle') ? { editorialStyle: normalizeStyleProfile(p.editorialStyle) } : {}),
  };
  return restoreLegacyLinkedAudio(normalized);
}

function restoreLegacyLinkedAudio(project) {
  if (project.videoClips.length < 3 || !project.audioClips.some(c => c.linkId)) return project;
  const previous = legacyVideoLayout(project.videoClips);
  const changed = new Map();
  for (const { clip, index, start } of videoLayout(project.videoClips)) {
    if (clip.linkId && Math.abs(start - previous[index].start) > 1e-6) {
      changed.set(clip.linkId, { clip, start, previousStart: previous[index].start });
    }
  }
  if (!changed.size) return project;
  const pairs = linkPairs(project);
  let shifted = false;
  const audioClips = project.audioClips.map(sound => {
    const timing = changed.get(sound.linkId);
    const pair = pairs.get(sound.linkId);
    if (!timing || pair?.pic?.clip !== timing.clip || pair?.aud?.clip !== sound) return sound;
    const offset = sound.linkOff || 0;
    // Only move sound that still follows the old picture clock. A project
    // already opened and saved on the new clock needs no further adjustment.
    if (!(Math.abs(sound.start - (timing.previousStart + offset)) <= 1e-6)) return sound;
    shifted = true;
    return { ...sound, start: atOrigin(timing.start + offset) };
  });
  return shifted ? placeLayers({ ...project, audioClips }, project) : project;
}

// A single frame can be shorter than 20 ms. Drop only rounding residue, or
// every later shot drifts relative to the free tracks. Keep automatic coverage
// separate from user gaps so appending footage fills only the automatic part.
function normalizeGaps(list, { keepTrailing = false } = {}) {
  const out = [];
  for (const c of list) {
    if (c.gap) {
      const len = c.out - c.in;
      if (len <= 1e-9) continue;
      const last = out[out.length - 1];
      if (last?.gap && !!last.agentCoverage === !!c.agentCoverage) {
        out[out.length - 1] = { ...last, out: last.out + len };
        continue;
      }
    }
    out.push(c);
  }
  while (!keepTrailing && out.length && out[out.length - 1].gap) out.pop();
  return out;
}

// An id for a new gap on the main track that no clip of p uses: a gap that took a clip's id
// would answer every lookup of that clip (and a second gap with the same id would too).
function timelineIds(p) {
  return new Set([...Object.values(TRACKS).flatMap(key => (p[key] || []).map(c => c.id)),
    ...(p.customClips || []).map(c => c.id), ...(p.customTracks || []).map(c => c.id)]);
}

function freshGapId(p, base, used = timelineIds(p)) {
  let id = `${base}-gap`;
  for (let n = 2; used.has(id); n++) id = `${base}-gap${n}`;
  return id;
}

// Length of a clip on a free track (overlay / audio / text). Audio clips carry a
// constant speed like picture clips do (a detached clip follows its video's speed).
export const freeLen = (track, c) => (track === 'audio' ? (c.out - c.in) / (c.speed || 1) : track === 'overlay' ? (c.out - c.in) / (c.speed || 1) : c.duration);

// Layers: every clip of a free track sits on a layer, 0 being the one next to the main track.
// Clips of one layer never overlap; a clip that would is moved to the first free layer. A higher overlay, text or
// layer is drawn above a lower one. Layers stay when they become empty (project.layers counts them).
export const LAYERED = { overlay: 'overlayClips', text: 'textClips', audio: 'audioClips' };


export function layerCount(p, track) {
  const used = (p[LAYERED[track]] || []).reduce((n, c) => Math.max(n, layerOf(c) + 1), 1);
  return Math.max(used, p.layers?.[track] || 1);
}

// Display name of one layer: the user's rename (project.layerNames) or the lane's default.
const LANE_NAMES = { video: 'Main', overlay: 'Overlay', text: 'Text', audio: 'Audio', effect: 'Effects' };
export function layerName(p, track, layer) {
  return (p.layerNames && p.layerNames[track] && p.layerNames[track][layer]) || `${LANE_NAMES[track] || track} ${layer + 1}`;
}

// ---- Layer state: lock / hide / mute / solo, one entry per layer ("track:layer") ----
// The main track is the single layer video:0; the Effects lane (not a layered lane in the
// model) is effect:0. Lanes whose clips can carry sound — and therefore answer to mute /
// solo — are video (its clips' own sound), overlay (picture clips with sound) and audio.
// The layer a clip sits on: layered lanes read clip.layer; every other track has layer 0.
export const clipLayer = (track, c) => (LAYERED[track] ? layerOf(c) : 0);
export const clipLocked = (p, track, c) => !!c && (track==='custom'?!!p.customTracks?.find(row=>row.id===c.trackId)?.locked:isLayerLocked(p, track, clipLayer(track, c)));
// Keep originals in the library while any reversed clip can restore them.
export function reverseSourceUsed(p, id) {
  return [p.videoClips, p.overlayClips, p.audioClips].some(list => list?.some(c => c.reversed?.mediaId === id));
}
export function stabilizeSourceUsed(p, id) {
  return [p.videoClips, p.overlayClips].some(list => list?.some(c => c.stabilize?.mediaId === id));
}
// removeMedia deletes every clip that uses the item, so it answers to the same lock as a
// delete: the first use of the item that sits on a locked layer, or null. The library UI
// names this layer when it refuses the removal.
export function lockedMediaUse(p, mediaId) {
  const custom=p.customClips?.find(c=>c.mediaId===mediaId&&clipLocked(p,'custom',c));if(custom)return {track:'custom',clip:custom};
  const lists = [['video', p.videoClips], ['overlay', p.overlayClips || []], ['audio', p.audioClips]];
  for (const [track, list] of lists) {
    for (const c of list) {
      if (c.mediaId === mediaId && clipLocked(p, track, c)) return { track, layer: clipLayer(track, c) };
    }
  }
  return null;
}
// Remaps the layerState keys of one track through fn(oldLayer) -> newLayer | null (drop),
// the same permutation a layer operation applies to the clips and their names.
function remapLayerState(p, track, fn) {
  const ls = p.layerState || {};
  const prefix = `${track}:`;
  if (!Object.keys(ls).some((k) => k.startsWith(prefix))) return p.layerState;
  const out = {};
  for (const [k, v] of Object.entries(ls)) {
    if (!k.startsWith(prefix)) { out[k] = v; continue; }
    const n = fn(Number(k.slice(prefix.length)));
    if (n !== null && n !== undefined) out[layerKey(track, n)] = v;
  }
  return out;
}

// True when [start, start + len) is free on that layer (the clip `exceptId` aside).
export function layerFree(p, track, layer, start, len, exceptId) {
  return !(p[LAYERED[track]] || []).some((x) => x.id !== exceptId && layerOf(x) === layer
    && x.start < start + len - 1e-6 && start < x.start + freeLen(track, x) - 1e-6);
}

// A layer an edit may not push a clip onto: locked (it refuses edits), hidden or muted (the clip
// would vanish from the picture or the mix without anyone asking for it).
export const layerBlocked = (p, track, layer) => { const s = layerStateOf(p, track, layer); return s.locked || s.hidden || s.muted; };
// The first layer from `from` up where [start, start + len) is free and that is not blocked, a
// new layer past the last one when none is.
export function openLayer(p, track, start, len, exceptId, from = 0) {
  let l = from;
  while (!layerFree(p, track, l, start, len, exceptId) || layerBlocked(p, track, l)) l++;
  return l;
}

// Gives every clip a layer where it fits, keeps the lists in drawing order (by layer) and the layer counts.
// Returns p itself when nothing changes. Old projects (no layers) get the rows they used to show.
// With `previous` (the project before the edit), the clips the edit added or moved are placed last:
// when one lands on a taken spot it is the one relocated, never an untouched neighbour, and never
// onto a locked, hidden or muted layer (a new layer opens when needed).
function placeLayers(p, previous) {
  let out = p;
  for (const [track, key] of Object.entries(LAYERED)) {
    const list = p[key] || [];
    const old = previous?.[key];
    // Look/text changes cannot alter placement. Preserve the normalized arrays
    // and skip overlap searches on unaffected tracks and geometry-only equals.
    if (old && (p.layers?.[track] || 1) === (previous.layers?.[track] || 1)
      && (list === old || (list.length === old.length && list.every((c, i) => c.id === old[i].id && c.layer === old[i].layer
        && c.start === old[i].start && freeLen(track, c) === freeLen(track, old[i]))))) continue;
    const placed = []; // [layer][]{ start, end }
    const position = (list, start) => {
      let lo = 0, hi = list.length;
      while (lo < hi) { const mid = (lo + hi) >>> 1; if (list[mid].start < start) lo = mid + 1; else hi = mid; }
      return lo;
    };
    const fits = (l, a, b) => {
      const intervals = placed[l] || [], at = position(intervals, a);
      return ![intervals[at - 1], intervals[at]].some(r => r && r.start < b - 1e-6 && a < r.end - 1e-6);
    };
    const oldById = old && new Map(old.map((c) => [c.id, c]));
    const moved = new Set(oldById ? list.filter((c) => { const o = oldById.get(c.id);
      return !o || o.layer !== c.layer || o.start !== c.start || freeLen(track, o) !== freeLen(track, c); }).map((c) => c.id) : []);
    const byStart = (a, b) => (a.layer === undefined) - (b.layer === undefined) || a.start - b.start;
    const order = [...list.filter((c) => !moved.has(c.id)).sort(byStart), ...list.filter((c) => moved.has(c.id)).sort(byStart)];
    const layerById = {};
    for (const c of order) {
      const a = c.start;
      const b = c.start + freeLen(track, c);
      let l = layerOf(c);
      if (moved.has(c.id) && !fits(l, a, b)) do l++; while (!fits(l, a, b) || layerBlocked(p, track, l));
      else while (!fits(l, a, b)) l++;
      const intervals = placed[l] ||= [];
      intervals.splice(position(intervals, a), 0, { start: a, end: b });
      layerById[c.id] = l;
    }
    let changed = false;
    let next = list.map((c) => {
      if (c.layer === layerById[c.id]) return c;
      changed = true;
      return { ...c, layer: layerById[c.id] };
    });
    if (next.some((c, i) => i && layerOf(next[i - 1]) > layerOf(c))) {
      next = next.map((c, i) => [c, i]).sort((x, y) => layerOf(x[0]) - layerOf(y[0]) || x[1] - y[1]).map((x) => x[0]);
      changed = true;
    }
    const count = Math.max(placed.length, p.layers?.[track] || 1);
    if (changed) out = { ...out, [key]: next };
    if ((out.layers?.[track] || 1) !== count) out = { ...out, layers: { ...out.layers, [track]: count } };
  }
  return out;
}

export function videoClipAt(p, t) {
  const hits = videoLayout(p.videoClips).filter((l) => !l.clip.gap && t >= l.start && t < l.end);
  return hits[hits.length - 1] || null;
}

const TRACKS = { video: 'videoClips', overlay: 'overlayClips', text: 'textClips', audio: 'audioClips', effect: 'effectClips' };
const FREE_TRACKS = ['overlay', 'audio', 'text', 'effect'];

export const IMAGE_DEFAULT = 4;

// Choose the window before layer placement, linkage and export coverage.
// A still has an editable hold length but no seekable source clock.
function placedWindow(media, action) {
  const { sourceIn, sourceOut } = action;
  if (sourceIn === undefined && sourceOut === undefined) return {};
  if (!Number.isFinite(sourceIn) || !Number.isFinite(sourceOut) || sourceIn < 0 || sourceOut <= sourceIn) return null;
  if (media.type === 'image' ? sourceIn !== 0 : !Number.isFinite(media.duration) || sourceOut > media.duration) return null;
  return { in: sourceIn, out: sourceOut };
}

export function newVideoClip(id, m) {
  return {
    id, mediaId: m.id, in: 0, out: m.type === 'image' ? IMAGE_DEFAULT : m.duration, speed: 1, volume: 1, muted: false,
    filter: 'none', adjust: {}, effects: [], transition: null,
  };
}

export function roughCutClips(project, recipe, narration, prefix) {
  const fps = project.fps || 30;
  const library = new Map(project.media.map(item => [item.id, item])), used = new Map();
  const mediaFor = (range, forAudio) => {
    const item = library.get(range.media_id);
    const usable = item?.path && !item.missing && !item.graphic && (forAudio
      ? item.type === 'audio' || item.type === 'video' && item.hasAudio
      : item.type === 'image' || item.type === 'video');
    if (!usable) throw Error(`Choose an available ${forAudio ? 'narration' : 'picture'} source. Media ${range.media_id} cannot be used.`);
    if (item.type === 'image' ? range.start_sec !== 0 : !Number.isFinite(item.duration) || range.end_sec > item.duration + 1e-6) {
      throw Error(`The range is outside the original media for ${item.name || item.id}.`);
    }
    if (range.end_sec - range.start_sec < 1 / fps - 1e-6) throw Error('Use at least one project frame per source range.');
    used.set(item.id, item);
    return item;
  };
  const videoClips = recipe.shots.map((shot, index) => {
    const media = mediaFor(shot, false);
    const fill = shot.fit === 'fill' || (shot.fit === undefined && (shot.focus_x !== undefined || shot.focus_y !== undefined));
    return { ...newVideoClip(`${prefix}-shot-${index + 1}`, media), in: shot.start_sec, out: shot.end_sec,
      muted: shot.mute_source ?? !!narration, ...(fill ? { crop: frameCrop(media, project.width, project.height, shot.focus_x, shot.focus_y) } : {}) };
  });
  const audioClips = [];
  if (narration) {
    const item = mediaFor(narration, true);
    if (narration.end_sec - narration.start_sec > recipe.duration_sec + 1e-6) throw Error('The shared narration must fit inside both cuts.');
    audioClips.push({ id: `${prefix}-narration`, mediaId: item.id, start: 0, in: narration.start_sec, out: narration.end_sec,
      speed: 1, volume: 1, layer: 0, audioRole: 'narration' });
  }
  return { media: [...used.values()], videoClips, audioClips };
}

export function planChapterCutPlacement(p, { chapterId, planId, variantId, at, id }) {
  const selection = chapterRoughCuts(p, chapterId)?.selection;
  if (p.editorialPlan?.approved?.id !== planId || p.editorialPlan?.proposal || selection?.variant.id !== variantId || !selection) {
    throw Error('Choose a cut for the current approved chapter first.');
  }
  if (selection.variant.stale) throw Error('The source or canvas changed. Re-render and choose the cut again.');
  if (!Number.isFinite(at) || at < 0 || at > projectDuration(p) + 1e-6 || typeof id !== 'string' || !id) {
    throw Error('Choose a start time inside the current timeline or at its end.');
  }
  if (layerStateOf(p, 'video', 0).hidden || isLayerLocked(p, 'video', 0)) throw Error('Show and unlock the main track before applying the cut.');
  const draft = roughCutClips(p, selection.variant, selection.narration, id);
  const layout = videoLayout(p.videoClips), tail = layout.at(-1)?.end || 0, tolerance = 1e-6;
  const exact = layout.find(row => Math.abs(row.start - at) < tolerance)?.start ?? (Math.abs(tail - at) < tolerance ? tail : at);
  const end = exact + draft.videoClips.reduce((total, clip) => total + clipLen(clip), 0);
  let videoClips = [...p.videoClips];
  if (exact >= tail) {
    if (exact - tail > tolerance) videoClips.push(newGap(`${id}-before`, exact - tail));
    videoClips.push(...draft.videoClips);
  } else {
    const gap = layout.find(row => row.clip.gap && exact >= row.start - tolerance && end <= row.end + tolerance);
    if (!gap) throw Error('This cut overlaps existing picture. Choose a gap large enough or the end of Main.');
    videoClips.splice(gap.index, 1,
      ...(exact - gap.start > tolerance ? [{ ...gap.clip, out: gap.clip.in + exact - gap.start }] : []),
      ...draft.videoClips,
      ...(gap.end - end > tolerance ? [newGap(`${id}-after`, gap.end - end)] : []));
  }
  const positions = new Map(videoLayout(videoClips).map(row => [row.clip.id, row]));
  if (layout.some(row => !row.clip.gap && Math.abs(positions.get(row.clip.id).start - row.start) > tolerance) ||
    Math.abs(positions.get(draft.videoClips[0].id).start - exact) > tolerance ||
    Math.abs(positions.get(draft.videoClips.at(-1).id).end - end) > tolerance) {
    throw Error('A neighboring transition would shift the edit. Choose another placement.');
  }
  const [audio] = draft.audioClips;
  let audioClips = p.audioClips;
  if (audio) {
    const layer = openLayer(p, 'audio', exact, clipLen(audio));
    if (!layerSounds(p, 'audio', layer)) throw Error('Turn off soloed audio before applying the shared narration.');
    audioClips = [...audioClips, { ...audio, start: exact, layer }];
  }
  return { project: { ...p, videoClips, audioClips }, start_sec: exact, end_sec: end,
    clip_ids: draft.videoClips.map(clip => clip.id), ...(audio ? { narration_clip_id: audio.id } : {}),
    ...(selection.beats?.length ? { beat_timing: roughCutBeatTiming(selection.variant, selection.beats, exact) } : {}) };
}

export function planBeatRevision(p, request) {
  const edit = normalizeBeatRevision(request);
  const { approved, proposal, chapters = [] } = editorialPlanView(p);
  const chapter = chapters.find(item => item.chapter_id === edit?.chapter_id);
  const beat = chapter?.beats?.find(item => item.id === edit?.beat_id);
  const layout = videoLayout(p.videoClips), row = layout.find(item => item.clip.id === edit?.clip_id);
  if (!edit || !approved || approved.id !== edit.plan_id || proposal || !beat || !row || row.clip.gap || row.clip.disabled ||
    !Number.isFinite(chapter.start_sec) || !Number.isFinite(chapter.end_sec)) throw Error('Choose a main shot and a timed beat in the current approved plan.');
  if (isLayerLocked(p, 'video', 0) || layerStateOf(p, 'video', 0).hidden) throw Error('Show and unlock the main video track.');
  const { clip, start, end } = row, cue = chapter.start_sec + (beat.payoff_at_sec ?? beat.at_sec);
  const epsilon = 1e-6;
  if (cue < start - epsilon || cue >= end || start < chapter.start_sec - epsilon || end > chapter.end_sec + epsilon ||
    chapters.some(other => other !== chapter && other.start_sec < end - epsilon && other.end_sec > start + epsilon) ||
    chapter.beats.some(other => other !== beat && chapter.start_sec + Math.min(other.at_sec, other.payoff_at_sec ?? Infinity) < end - epsilon &&
      chapter.start_sec + Math.max(other.at_sec + other.min_hold_sec, (other.payoff_at_sec ?? 0) + 1 / (p.fps || 30)) > start + epsilon)) {
    throw Error('This shot reaches another beat or chapter. Select a shot contained in the intended beat’s chapter.');
  }
  let next = clip;
  if (edit.source) {
    const media = p.media.find(item => item.id === edit.source.media_id), previous = p.media.find(item => item.id === clip.mediaId);
    if (!media?.path || media.missing || media.type !== 'video' || !Number.isFinite(media.duration) || clip.linkId ||
      (previous?.hasAudio && !clip.muted && (clip.volume ?? 1) > 0) || clip.pin || clip.track?.points?.length ||
      Object.values(clip.keyframes || {}).some(keys => keys?.length)) {
      throw Error('Use an available video source and a shot with independent narration. Tracked or linked shots need a separate edit.');
    }
    const out = edit.source.start_sec + (clip.out - clip.in);
    if (!(out <= media.duration + epsilon)) throw Error('The replacement source must fit the shot’s existing duration.');
    // Keep every program-time position. An imported alternate must not add source audio.
    next = { ...next, mediaId: media.id, in: edit.source.start_sec, out, muted: true };
  }
  if (edit.scale !== undefined) {
    if (clip.pin || clip.anim) throw Error('This shot has an authored motion or pin. Edit that motion before setting a static zoom.');
    const { scale: _keys, ...keyframes } = next.keyframes || {};
    next = { ...next, transform: { ...next.transform, scale: edit.scale }, keyframes };
  }
  if (JSON.stringify(next) === JSON.stringify(clip)) throw Error('Choose a revision that changes this shot.');
  const updated = { ...p, videoClips: p.videoClips.map(item => item.id === clip.id ? next : item) };
  if (videoLayout(updated.videoClips).some((item, index) => Math.abs(item.start - layout[index].start) > epsilon ||
    Math.abs(item.end - layout[index].end) > epsilon)) throw Error('This revision would move a neighboring cut.');
  const start_sec = Math.max(0, start - .5), end_sec = Math.min(exportDuration(p), end + .5);
  if (end_sec - start_sec > 30) throw Error('Choose a shorter shot so the edited shot and both joins can be previewed.');
  return { edit, project: updated, start_sec, end_sec, cue_sec: cue, shot_start_sec: start, shot_end_sec: end };
}

// The "Original" format: the first picture on an empty main track sets the canvas shape (a tall phone
// video makes a 9:16 project), unless a format was picked by hand. The canvas fields that change, or {}.
export function canvasFor(p, m) {
  const first = !p.ratioLocked && !p.videoClips.some((c) => !c.gap);
  const ratio = first && ratioFor(m.width, m.height);
  return ratio && ratio !== p.ratio ? { ratio, ...sizeFor(ratio, p.resolution) } : {};
}

// Caption sources that regenerating or removing the auto captions (setCaptions) keeps: imported
// .srt files, translations and extension-written tracks.
const CAPTIONS_KEPT = new Set(['srt', 'plugin-translation', 'extension']);
// The group a caption is restyled with: all auto captions together; a kept track (the imported
// .srt cues, one translation, one extension's track) only with the cues of its own source and
// language. Not the layer: placement spreads overlapping cues of one track over several layers.
export function captionGroup(c) {
  return CAPTIONS_KEPT.has(c.source) ? JSON.stringify([c.source, c.extensionId || '', c.language || '']) : 'auto';
}

function textEditPatch(clip, patch, fps) {
  const fitted = clip.source === 'srt' ? fitSubtitlePreset(patch, patch.duration ?? clip.duration, fps) : patch;
  return editTitleMotion(clip, fitted);
}

function trailingCoverage(project) {
  const tail = project.videoClips.at(-1);
  return tail?.gap && tail.agentCoverage === true ? tail : null;
}

// Keep the automatic background under the content it was covering. Changing
// earlier footage changes where the background must start. Editing the gap
// itself takes precedence. Wait for release so a drag can reverse direction.
function resizeAutomaticCoverage(before, after) {
  const tail = trailingCoverage(before);
  if (!tail || trailingCoverage(after) !== tail || isLayerLocked(after, 'video', 0)) return after;
  const mainChanged = before.videoClips !== after.videoClips;
  if (!mainChanged && FREE_TRACKS.every(track => before[TRACKS[track]] === after[TRACKS[track]])) return after;
  const previous = videoLayout(before.videoClips).at(-1);
  const { start, end: currentEnd } = mainChanged ? videoLayout(after.videoClips).at(-1) : previous;
  const { end } = previous;
  let required = start, matched = false;
  for (const track of FREE_TRACKS) {
    const key = TRACKS[track], atEnd = new Set();
    for (const clip of before[key] || []) {
      if (Math.abs(clip.start + freeLen(track, clip) - end) <= 1e-7) atEnd.add(clip.id);
    }
    if (atEnd.size) matched = true;
    for (const clip of after[key] || []) {
      const stop = clip.start + freeLen(track, clip);
      // Only clips that defined the old end may extend it. A long music bed
      // keeps its existing coverage without pulling its unused part into export.
      required = Math.max(required, atEnd.has(clip.id) ? stop : Math.min(end, stop));
    }
  }
  if (!matched || !Number.isFinite(required) || Math.abs(required - currentEnd) <= 1e-7) return after;
  const videoClips = after.videoClips.slice(0, -1);
  if (required > start + 1e-7) videoClips.push({ ...tail, out: tail.in + (required - start) * (tail.speed || 1) });
  const resized = { ...after, videoClips };
  const origins = cutOrigins(after);
  if (origins) cutPieceOrigins.set(resized, origins);
  return resized;
}

// Locate preserves timeline IDs and authored source windows. A sibling found by
// relative path also needs to match its recorded size when the project knows it.
export function canRelinkMedia(project, media, info, automatic = false) {
  if (!info || info.type !== media.type || (media.hasAudio && !info.hasAudio)) return false;
  if (automatic) {
    if (media.size > 0 && media.size !== info.size) return false;
    if (media.duration > 0 && Math.abs(media.duration - info.duration) > LINK_FILE_SLACK) return false;
    if (media.width > 0 && media.width !== info.width || media.height > 0 && media.height !== info.height) return false;
  }
  if (info.type !== 'video' && info.type !== 'audio') return true;
  if (!(info.duration > 0)) return false;
  for (const clips of [projectTransitionHandles(project).videoClips, project.overlayClips, project.audioClips]) {
    for (const clip of clips || []) {
      for (const source of [clip, clip.reversed, clip.stabilize]) {
        const slack = clips === project.audioClips && clip.linkId ? LINK_FILE_SLACK : 1e-6;
        if (source?.mediaId === media.id && source.out > info.duration + slack) return false;
      }
    }
  }
  return !(project.customClips || []).some(clip => clip.mediaId === media.id
    && clip.sourceIn + clip.duration * clip.speed > info.duration + 1e-6);
}

// Run each part through ordinary editing guards. Splitting before insertion lets
// existing link/ripple rules see the right-hand picture and its matching sound.
function insertRecording(project, { at, screen, camera, clipId, camId, cameraPatch }) {
  if (!Number.isFinite(at) || at < 0 || screen?.type !== 'video' || !(screen.duration > 0)
    || isLayerLocked(project, 'video', 0)) return project;
  const apply = (p, action) => historyReducer({ past: [], present: p, future: [] }, action, true).present;
  const tolerance = 1e-7;
  const layout = videoLayout(project.videoClips), tail = layout.at(-1)?.end || 0;
  // An insert at an existing transition would silently change the shots it joins.
  if (layout.some(row => row.clip.transition && at >= row.start - tolerance && at < row.start + row.trans + tolerance)) return project;
  let next = apply(project, { type: 'addMedia', items: camera ? [screen, camera] : [screen] });
  let index = layout.length;
  const row = layout.find(item => item.end > at + tolerance);
  if (row) {
    index = row.index;
    if (at > row.start + tolerance) {
      const rightId = clipId + '~right';
      if (row.clip.gap) {
        const list = [...next.videoClips];
        list.splice(index, 1, newGap(row.clip.id, at - row.start), { ...row.clip, id: rightId, in: 0, out: row.end - at });
        next = { ...next, videoClips: list };
      } else {
        next = apply(next, { type: 'split', track: 'video', id: row.clip.id, newId: rightId, t: at });
        if (next.videoClips[index + 1]?.id !== rightId) return project;
      }
      index++;
    }
  } else if (at > tail + tolerance) {
    next = apply(next, { type: 'extendVideoTo', gapId: clipId + '~gap', end: at });
    index = next.videoClips.length;
  }
  next = apply(next, { type: 'addToTimeline', mediaId: screen.id, clipId, index });
  const placed = videoLayout(next.videoClips).find(item => item.clip.id === clipId);
  if (!placed || Math.abs(placed.start - at) > tolerance) return project;
  if (camera) {
    next = apply(next, { type: 'addOverlayClip', mediaId: camera.id, clipId: camId, at });
    if (!next.overlayClips.some(clip => clip.id === camId && Math.abs(clip.start - at) <= tolerance)) return project;
    next = apply(next, { type: 'update', track: 'overlay', id: camId, patch: cameraPatch });
  }
  return next;
}

function reduceProjectInner(p, a) {
  switch (a.type) {
    case 'insertRecording': return insertRecording(p, a);
    case 'batch':
      // Internal, synchronous compound edits (e.g. a frame hold or caption merge).
      // History, placement, link synchronization and validation see one result.
      if (!Array.isArray(a.actions) || a.actions.length > 512 || a.actions.some(x => !x || ![
        'update', 'updateMany', 'split', 'delete', 'insertAudioClip', 'addText', 'addMedia', 'addToTimeline',
        'addOverlayClip', 'addEffectClip', 'setCaptions', 'renameLayer', 'addLayer', 'removeLayer', 'moveLayer',
        'deleteLayer', 'addMarker', 'removeMarker', 'removeMedia', 'extendVideoTo', 'preparedPluginClips', 'setExtensionSettings',
      ].includes(x.type))) return p;
      return a.actions.reduce((next, action) => reduceProject(next, action), p);
    case 'load':
      return normalizeProject(a.project);
    case 'customTimeline':
      if(a.base&&a.base!==p||a.catalogRevision!==undefined&&a.catalogRevision!==customTypesRevision())return p;
      try{return customTimelineEdit(p,a.operations);}catch{return p;}
    case 'setExtensionSettings':
      validateExtensionSettings(a.settings);
      return { ...p, extensionSettings: a.settings };
    case 'setProject':
      return Object.entries(a.patch || {}).every(([key,value]) => JSON.stringify(p[key]) === JSON.stringify(value)) ? p : { ...p, ...a.patch };
    case 'applyMediaImport': {
      const plan = mediaImportPlans.get(a.plan);
      return plan?.base === p ? plan.project : p;
    }
    case 'applyChapterCut':
      try { return planChapterCutPlacement(p, a).project; } catch { return p; }
    case 'applyBeatRevision': {
      const saved = p.editorialPlan?.beat_revision;
      if (p.id !== a.projectId || saved?.id !== a.id || saved.signature !== editorialTimelineSignature(p)) return p;
      try { return planBeatRevision(p, saved).project; } catch { return p; }
    }
    case 'addMedia':
      return a.items.length ? { ...p, media: [...p.media, ...a.items] } : p;
    case 'relinkMedia': {
      // Locate: re-point media items at their files' new places ({ changes: [{ id, path }] }). The items keep
      // their ids, so every clip using them stays; copies made from the old file are made again. One Undo step.
      const moved = new Map((Array.isArray(a.changes) ? a.changes : []).filter((c) => c && typeof c.id === 'string' && typeof c.path === 'string' && c.path).map((c) => [c.id, c]));
      let changed = false;
      const media = p.media.map((m) => {
        const change = moved.get(m.id);
        if (!change || (change.path === m.path && !m.missing)) return m;
        if (change.info && !canRelinkMedia(p, m, change.info, change.automatic)) return m;
        changed = true;
        const { missing, optimizing, thumb, thumbCount, thumbInterval, thumbW, thumbH, wave, proxy, proxies, lightProxy, poster, imageThumb, hasAlpha, proxyRequired, proxyFailed, ...rest } = m;
        if (change.info) {
          // Optional stream properties disappear when the replacement lacks them.
          for (const key of ['animationDuration', 'animationFrames', 'sampleAspectRatio', 'orientation', 'pngExifChecked', 'videoStream', 'audioStream', 'audioStreamStamp',
            'videoDuration', 'videoFrameCount', 'animations']) delete rest[key];
        }
        return { ...rest, ...change.info, path: change.path, ...(m.type === 'video' ? { optimizing: true } : {}) };
      });
      return changed ? { ...p, media } : p;
    }
    case 'removeMedia': {
      if (reverseSourceUsed(p, a.id) || stabilizeSourceUsed(p, a.id)) return p;
      const mainIds = new Set(p.videoClips.filter(c => c.mediaId === a.id).map(c => c.id));
      return {
        ...p,
        media: p.media.filter((m) => m.id !== a.id),
        videoClips: removeMainClips(p, mainIds),
        audioClips: p.audioClips.filter((c) => c.mediaId !== a.id),
        overlayClips: p.overlayClips.filter((c) => c.mediaId !== a.id),
        ...(p.customClips?{customClips:p.customClips.filter(c=>c.mediaId!==a.id)}:{}),
      };
    }
    case 'addToTimeline': {
      const m = p.media.find((x) => x.id === a.mediaId);
      if (!m || m.type === 'model') return p;
      // A motion graphic is a full-frame overlay drawn over the video, never a main-track shot.
      if (m.graphic) return reduceProject(p, { ...a, type: 'addOverlayClip', at: Number.isFinite(a.at) ? a.at : 0 });
      const window = placedWindow(m, a);
      if (!window || (a.audioOnly && !(m.type === 'video' && m.hasAudio))) return p;
      if (!a.audioOnly && (m.type === 'video' || m.type === 'image')) {
        const picture = { ...newVideoClip(a.clipId, m), ...window };
        const list = [...p.videoClips];
        const coverage = a.index == null ? trailingCoverage(p) : null;
        if (coverage) {
          // Free-track content can leave temporary picture coverage at the end.
          // A default append lays picture over that time.
          const remaining = clipLen(coverage) - clipLen(picture);
          list.pop();
          list.push(picture);
          if (remaining > 1e-7) list.push({ ...newGap(coverage.id, remaining), agentCoverage: true });
        } else list.splice(a.index ?? list.length, 0, picture);
        return { ...p, videoClips: list, ...(a.preserveCanvas ? {} : canvasFor(p, m)) };
      }
      return {
        ...p,
        audioClips: [...p.audioClips, { id: a.clipId, mediaId: m.id, start: a.at, in: 0, out: m.duration, ...window, volume: 1, fadeIn: 0, fadeOut: 0,
          ...(a.layer != null && { layer: a.layer }), ...(a.audioRole && { audioRole: a.audioRole }) }],
      };
    }
    case 'addOverlayClip': {
      // Picture-in-picture: a video or photo above the main track, centred on the canvas at
      // half size by default (Hamza, 2026-11-03: a new overlay lands in the middle, never
      // dropped over a corner). x/y are frame fractions from the centre, so 0/0 is centred.
      const m = p.media.find((x) => x.id === a.mediaId);
      if (!m || m.type === 'audio' || m.type === 'model') return p;
      // A motion graphic is drawn at canvas size: it covers the whole frame.
      const window = placedWindow(m, a);
      if (!window) return p;
      const clip = { ...newVideoClip(a.clipId, m), ...window, start: Math.max(0, a.at), transform: { scale: m.graphic ? 1 : 0.5, x: 0, y: 0 },
        ...(a.layer != null && { layer: a.layer }), ...(m.graphic && a.graphicRole && { graphicRole: a.graphicRole }) };
      return { ...p, overlayClips: [...p.overlayClips, clip] };
    }
    case 'extendVideoTo': {
      // A generated scene may start on an empty timeline or outlast its footage.
      // Pad the main track with background so preview and export cover the scene.
      const end = videoLayout(p.videoClips).at(-1)?.end || 0;
      if (!Number.isFinite(a.end) || a.end <= end) return p;
      const list = [...p.videoClips], last = list.at(-1);
      if (last?.gap) list[list.length - 1] = { ...last, out: last.out + a.end - end };
      else list.push(newGap(a.gapId, a.end - end));
      return { ...p, videoClips: list };
    }
    case 'addEffectClip':
      // A free effect on the Effects track (3 s by default).
      return { ...p, effectClips: [...p.effectClips, { id: a.clipId, fx: a.fx, start: Math.max(0, a.at), duration: a.duration || 3, ...(isPluginEffect(a.fx)?{pluginEffect:pluginEffectInstance(a.fx)}:{}) }] };
    case 'addText':
      return {
        ...p,
        textClips: [
          ...p.textClips,
          // Unset style keys fall back to TEXT_DEFAULTS in src/features/text/render.js.
          { id: a.clipId, text: 'Your text', start: a.at, duration: 3, y: 0.5, ...a.patch, ...(a.layer != null && { layer: a.layer }) },
        ],
      };
    case 'update': {
      const key = TRACKS[a.track], clip = p[key]?.find(c => c.id === a.id);
      if (!clip) return p;
      // Setting a hidden fade to zero is an authored edit too. Discard only
      // that ramp's trim history, so extending the handle respects the edit.
      const authored = a.track === 'text' ? textEditPatch(clip, { ...a.patch }, p.fps) : { ...a.patch };
      if (clip.handleTiming && !Object.hasOwn(authored, 'handleTiming')) {
        for (const field of ['fadeIn', 'fadeOut', 'transitionFadeIn', 'transitionFadeOut']) {
          if (Object.hasOwn(authored, field) && clip.handleTiming[field]) {
            authored.handleTiming ??= { ...clip.handleTiming };
            delete authored.handleTiming[field];
          }
        }
      }
      if (Object.entries(authored).every(([field,value]) => JSON.stringify(clip[field]) === JSON.stringify(value))) return p;
      const patch = a.track === 'text' ? editWordTiming(clip, authored) : authored;
      if (a.track === 'video' && a.preferTransitionHandles && patch.transition && clip.transition?.placement === 'cut') {
        patch.transition = { ...patch.transition, placement: 'cut' };
      } else if (a.track === 'video' && a.preferTransitionHandles && patch.transition && !clip.transition) {
        const transition = { ...patch.transition, placement: 'cut' };
        const candidate = mapClip(p, 'video', clip.id, c => ({ ...c, transition }));
        const projected = projectTransitionHandles(candidate);
        if (projected.videoClips.find(c => c.id === clip.id)?.transition?.timelineOverlap > 1e-6) patch.transition = transition;
      }
      if(patch.transition&&isPluginTransition(patch.transition.type)&&!patch.transition.pluginTransition){
        const instance=pluginTransitionInstance(patch.transition.type);
        if(instance)patch.transition={...patch.transition,pluginTransition:instance};
      }
      if(Array.isArray(patch.effects)) {
        const instances={...(clip.pluginEffects||{}),...(patch.pluginEffects||{})};
        for(const id of patch.effects)if(isPluginEffect(id)&&!instances[id]){const instance=pluginEffectInstance(id);if(instance)instances[id]=instance;}
        if(Object.keys(instances).length)patch.pluginEffects=instances;
      }
      for (const kind of ['In', 'Out']) if (Object.hasOwn(patch, `fade${kind}`) && !Object.hasOwn(patch, `fade${kind}Offset`)) patch[`fade${kind}Offset`] = 0;
      return { ...p, [key]: p[key].map((c) => (c.id === a.id ? { ...c, ...patch } : c)) };
    }
    case 'addLayer':
      return { ...p, layers: { ...p.layers, [a.track]: layerCount(p, a.track) + 1 } };
    case 'removeLayer': {
      // Only an empty layer; the layers above it move down one — clips, names and layer
      // states all follow the same permutation.
      const key = LAYERED[a.track];
      if (!key || p[key].some((c) => layerOf(c) === a.layer) || layerCount(p, a.track) < 2) return p;
      const names = { ...((p.layerNames || {})[a.track] || {}) };
      delete names[a.layer];
      for (const k of Object.keys(names).map(Number).sort((x, y) => x - y)) {
        if (k > a.layer) { names[k - 1] = names[k]; delete names[k]; }
      }
      return {
        ...p, layers: { ...p.layers, [a.track]: layerCount(p, a.track) - 1 },
        [key]: p[key].map((c) => (layerOf(c) > a.layer ? { ...c, layer: layerOf(c) - 1 } : c)),
        layerNames: { ...(p.layerNames || {}), [a.track]: names },
        layerState: remapLayerState(p, a.track, (l) => (l === a.layer ? null : l > a.layer ? l - 1 : l)),
      };
    }
    case 'duplicateLayer': {
      // Layer context menu (item 13): deep-copy every clip of a layer onto a NEW layer placed
      // directly above it — no limit on how many times. Overlay/text draw higher layer
      // indexes above lower ones, so the copy takes layer+1 and higher layers shift up; audio
      // rows run the other way (layer 0 on top), so the copy takes the original's row and the
      // original (and everything below it) shifts down one. Layer names travel with their layer.
      // For the main track ('video', not a layered lane) the copy becomes a new TOP overlay
      // layer holding the same clips at the same times, as free-positioned overlay clips.
      if (a.track === 'video') {
        const target = layerCount(p, 'overlay');
        let i = 0;
        const copies = videoLayout(p.videoClips).filter((l) => !l.clip.gap).map((l) => {
          const copy = structuredClone(l.clip);
          copy.id = a.newIds[i++];
          copy.start = l.start;
          copy.layer = target;
          copy.transition = null;
          // A copy never shares its original's Detach-audio link (the sound would follow the copy).
          delete copy.linkId; delete copy.linkOff; delete copy.linkInOff;
          return copy;
        });
        if (!copies.length) return p;
        return { ...p, overlayClips: [...p.overlayClips, ...copies], layers: { ...p.layers, overlay: target + 1 } };
      }
      const key = LAYERED[a.track];
      if (!key) return p;
      const insertAt = a.track === 'audio' ? a.layer : a.layer + 1;
      let i = 0;
      const copies = p[key].filter((c) => layerOf(c) === a.layer).map((c) => {
        const copy = structuredClone(c);
        copy.id = a.newIds[i++];
        copy.layer = insertAt;
        delete copy.linkId; delete copy.linkOff; delete copy.linkInOff;
        return copy;
      });
      const shifted = p[key].map((c) => (layerOf(c) >= insertAt && !copies.some((x) => x.id === c.id) && (a.track === 'audio' || layerOf(c) !== a.layer)
        ? { ...c, layer: layerOf(c) + 1 } : c));
      const names = { ...((p.layerNames || {})[a.track] || {}) };
      for (const k of Object.keys(names).map(Number).sort((x, y) => y - x)) {
        if (k >= insertAt && (a.track === 'audio' || k !== a.layer)) { names[k + 1] = names[k]; delete names[k]; }
      }
      return {
        ...p, [key]: [...shifted, ...copies],
        layers: { ...p.layers, [a.track]: layerCount(p, a.track) + 1 },
        layerNames: { ...(p.layerNames || {}), [a.track]: names },
        // Layer states travel with their layers exactly like the names do; the fresh
        // copy layer starts from the defaults (no entry).
        layerState: remapLayerState(p, a.track, (l) => (l >= insertAt && (a.track === 'audio' || l !== a.layer) ? l + 1 : l)),
      };
    }
    case 'deleteLayer': {
      // Removes the layer AND its clips (unlike removeLayer, which only takes empty layers);
      // layers above move down one and their names follow. The last remaining layer is cleared
      // but kept, so a lane never drops below one layer. One dispatch = one undo step.
      if (a.track === 'video') return { ...p, videoClips: [] };
      const key = LAYERED[a.track];
      if (!key) return p;
      const rest = p[key].filter((c) => layerOf(c) !== a.layer)
        .map((c) => (layerOf(c) > a.layer ? { ...c, layer: layerOf(c) - 1 } : c));
      const names = { ...((p.layerNames || {})[a.track] || {}) };
      delete names[a.layer];
      for (const k of Object.keys(names).map(Number).sort((x, y) => x - y)) {
        if (k > a.layer) { names[k - 1] = names[k]; delete names[k]; }
      }
      return {
        ...p, [key]: rest,
        layers: { ...p.layers, [a.track]: Math.max(1, layerCount(p, a.track) - 1) },
        layerNames: { ...(p.layerNames || {}), [a.track]: names },
        layerState: remapLayerState(p, a.track, (l) => (l === a.layer ? null : l > a.layer ? l - 1 : l)),
      };
    }
    case 'moveLayer': {
      // Reorder (Stage C): layer `from` ends up at index `to`, the layers in between shift
      // by one. Clips, names and layer states are remapped through the one permutation, so
      // a single dispatch (one undo step) restores the exact prior order. The main track is
      // not in LAYERED and can never be reordered; overlay/text/audio reorder among
      // themselves (their layer 0 included — only 'video' is fixed).
      const key = LAYERED[a.track];
      if (!key) return p;
      const count = layerCount(p, a.track);
      const { from, to } = a;
      if (from === to || from < 0 || to < 0 || from >= count || to >= count) return p;
      const order = [...Array(count).keys()].filter((i) => i !== from);
      order.splice(to, 0, from); // order[newIndex] = oldIndex
      const perm = {};
      order.forEach((oldIdx, newIdx) => { perm[oldIdx] = newIdx; });
      const names = {};
      for (const [k, v] of Object.entries((p.layerNames || {})[a.track] || {})) {
        if (perm[Number(k)] !== undefined) names[perm[Number(k)]] = v;
      }
      return {
        ...p,
        [key]: p[key].map((c) => (perm[layerOf(c)] !== undefined && perm[layerOf(c)] !== layerOf(c) ? { ...c, layer: perm[layerOf(c)] } : c)),
        layerNames: { ...(p.layerNames || {}), [a.track]: names },
        layerState: remapLayerState(p, a.track, (l) => (perm[l] !== undefined ? perm[l] : l)),
      };
    }
    case 'insertAudioClip':
      // A fully-formed audio clip (Detach audio builds it in App: extracted file, timing, link).
      return { ...p, audioClips: [...p.audioClips, a.clip] };
    case 'renameLayer': {
      const forTrack = { ...((p.layerNames || {})[a.track] || {}) };
      if (a.name && a.name.trim()) forTrack[a.layer] = a.name.trim();
      else delete forTrack[a.layer];
      return { ...p, layerNames: { ...(p.layerNames || {}), [a.track]: forTrack } };
    }
    case 'updateMany':
      // Several clips changed together (one undo step): updates [{ track, id, patch }].
      return a.updates.reduce((q, u) => reduceProject(q, { type: 'update', ...u }), p);
    case 'appendCaptionTrack': {
      const layer=layerCount(p,'text');
      if(a.layer!==layer||layer>=128||isLayerLocked(p,'text',layer)||Object.values(layerStateOf(p,'text',layer)).some(Boolean)||typeof a.name!=='string'||!a.name.trim()||a.name.length>160||/[\u0000-\u001f\u007f]/.test(a.name)||typeof a.hidden!=='boolean'||!Array.isArray(a.clips)||!a.clips.length||p.textClips.length+a.clips.length>10000||new Set(a.clips.map(c=>c?.id)).size!==a.clips.length||a.clips.some(c=>!c?.id||!c.caption||c.layer!==layer||p.textClips.some(existing=>existing.id===c.id)))return p;
      const layerState={...p.layerState};if(a.hidden)layerState['text:'+layer]={hidden:true};
      return {...p,textClips:[...p.textClips,...a.clips],layers:{...p.layers,text:layer+1},layerNames:{...p.layerNames,text:{...p.layerNames?.text,[layer]:a.name.trim()}},layerState};
    }
    case 'replaceCaptionCues': {
      // Atomic caption repair/import. Removing cues here never ripples the Text
      // magnet or temporarily relocates the remaining cue to another layer.
      if (!Array.isArray(a.ids) || !Array.isArray(a.clips) || a.clips.length > 10000
        || a.clips.some(c => !c?.id || !c.caption)
        || a.ids.some(id => p.textClips.some(c => c.id === id && !c.caption))) return p;
      const removed = new Set(a.ids);
      return { ...p, textClips: [...p.textClips.filter(c => !removed.has(c.id)), ...a.clips] };
    }
    case 'setMagnet': {
      if (!!p.magnet?.[a.track] === !!a.on) return p;
      const magnet = { ...p.magnet, [a.track]: a.on };
      // Close spaces between shots without removing the background beneath a title or narration.
      if (a.track === 'video' && a.on) {
        const coverage = trailingCoverage(p);
        return { ...p, magnet, videoClips: p.videoClips.filter(c => !c.gap || c === coverage) };
      }
      return { ...p, magnet };
    }
    case 'delete': {
      const key = TRACKS[a.track];
      const c = p[key].find((x) => x.id === a.id);
      if (!c) return p;
      if (a.track === 'video') {
        return { ...p, videoClips: removeMainClips(p, new Set([a.id])) };
      }
      const rest = p[key].filter((x) => x.id !== a.id);
      if (!p.magnet[a.track]) return { ...p, [key]: rest };
      const len = freeLen(a.track, c);
      const end = c.start + len;
      const same = (x) => !LAYERED[a.track] || layerOf(x) === layerOf(c);
      const fixed = pictureLinked(p, a.track);
      return { ...p, [key]: rest.map((x) => (same(x) && !fixed(x) && x.start >= end - 1e-6 ? { ...x, start: Math.max(0, x.start - len) } : x)) };
    }
    case 'preparedPluginClips': {
      const plan=pluginClipArrays.get(a.token);
      return plan&&Object.keys(plan.arrays).every(key=>p[key]===plan.base[key])?{...p,...plan.arrays}:p;
    }
    case 'moveVideo': {
      const list = [...p.videoClips];
      const from = list.findIndex((c) => c.id === a.id);
      if (from < 0) return p;
      const [c] = list.splice(from, 1);
      const to = Math.max(0, Math.min(a.toIndex, list.length));
      if (to === from) return p;
      list.splice(to, 0, c);
      return { ...p, videoClips: normalizeGaps(list, { keepTrailing: true }) }; // gaps that meet after the move merge
    }
    case 'setCaptions': {
      // Replaces previous auto captions with new ones (one undo step).
      // Words keep their spoken timings (relative to the caption) for highlight / karaoke styles.
      const style = { y: 0.8, size: Math.round(Math.min(p.width, p.height) * 0.075), ...a.style };
      const caps = a.segments.map((s) => ({
        ...style,
        id: s.id,
        text: s.text,
        start: s.start,
        duration: Math.max(0.001, s.end - s.start),
        ...captionWordTiming(s),
        caption: true,
      }));
      // Imported .srt subtitles (source: 'srt') are the user's own files: regenerating the
      // auto captions must not delete them, so imported and translated caption tracks are preserved.
      return { ...p, textClips: [...p.textClips.filter((c) => !c.caption || CAPTIONS_KEPT.has(c.source)), ...caps] };
    }
    case 'importSrtCaptions': {
      // Subtitles parsed from an .srt file: exact file timings and text, styled with the
      // currently chosen caption template patch (a.style). One undo step for the whole file.
      const style = { y: 0.8, size: Math.round(Math.min(p.width, p.height) * 0.075), ...a.style };
      const caps = a.segments.map(s => {
        const duration = Math.max(0.001, s.end - s.start);
        return {
          ...fitSubtitlePreset(style, duration, p.fps),
          id: s.id, text: s.text, start: s.start, duration, caption: true, source: 'srt',
        };
      });
      return { ...p, textClips: [...p.textClips, ...caps] };
    }
    case 'removeSrtCaptions':
      return { ...p, textClips: p.textClips.filter((c) => c.source !== 'srt') };
    case 'styleSrtCaptions':
      // Style only the imported .srt subtitles (the Subtitles card's template grid).
      return { ...p, textClips: p.textClips.map(c => c.source === 'srt'
        ? { ...c, ...textEditPatch(c, a.patch, p.fps) } : c) };
    case 'styleCaptions': {
      // Every caption, or with `of` (a caption id) only that caption's group: the inspector's
      // "Apply to all main captions" restyles the auto captions together, or one imported,
      // translated or extension track on its own. Layers do not decide it: the placement rule
      // often puts .srt cues and auto captions on the same text layer.
      const like = a.of === undefined ? null : p.textClips.find((c) => c.id === a.of && c.caption);
      if (a.of !== undefined && !like) return p;
      const group = like && captionGroup(like);
      return { ...p, textClips: p.textClips.map(c => {
        if (!c.caption || (like && captionGroup(c) !== group)) return c;
        return { ...c, ...textEditPatch(c, a.patch, p.fps) };
      }) };
    }
    case 'duplicate': {
      const key = TRACKS[a.track];
      if (!key) return p;
      const i = p[key].findIndex((c) => c.id === a.id);
      if (i < 0 || p[key][i].gap) return p;
      const c = p[key][i];
      const copy = { ...c, id: a.newId };
      if (a.track === 'video') copy.transition = null;
      else copy.start = c.start + freeLen(a.track, c);
      const list = [...p[key]];
      list.splice(i + 1, 0, copy);
      let next = { ...p, [key]: list };
      const partner = findLinkPartner(p, c);
      if (c.linkId && partner) {
        const partnerKey = TRACKS[partner.track];
        const partnerId = `${a.newId}~l`, linkId = `${c.linkId}~${a.newId}`;
        if (Object.values(CLIP_LISTS).some(k => p[k]?.some(x => x.id === partnerId || x.linkId === linkId))) return p;
        const other = { ...partner.clip, id: partnerId, linkId };
        copy.linkId = linkId;
        if (partner.track === 'video') other.transition = null;
        else other.start = partner.clip.start + freeLen(partner.track, partner.clip);
        const others = [...next[partnerKey]], at = others.findIndex(x => x.id === partner.clip.id);
        others.splice(at + 1, 0, other);
        next = { ...next, [partnerKey]: others };
        const pic = a.track === 'audio' ? other : copy;
        const aud = a.track === 'audio' ? copy : other;
        const picTrack = a.track === 'audio' ? partner.track : a.track;
        aud.start = atOrigin(picStart(next, picTrack, pic) + (aud.linkOff || 0));
      } else if (copy.linkId) {
        delete copy.linkId; delete copy.linkOff; delete copy.linkInOff;
      }
      return next;
    }
    case 'removeEffect': {
      // a.id: an effect object key (see effectObjects).
      const { track, clipId, fx } = parseEffectKey(a.id);
      const key = TRACKS[track];
      if (!key) return p;
      return { ...p, [key]: p[key].map((c) => {
        if (c.id !== clipId) return c;
        const fxRegions = { ...(c.fxRegions || {}) };
        delete fxRegions[fx]; // the region belongs to the effect instance; it goes with it
        return { ...c, effects: (c.effects || []).filter((e) => e !== fx), fxRegions };
      }) };
    }
    case 'split':
      return splitLinked(p, a.track, a.id, a.t, a.newId);
    case 'trimAtPlayhead':
      return trimAtPlayhead(p, a);
    case 'moveToOverlay': {
      // Main clip -> overlay track at time `at` (the main track closes up or keeps a gap, per its magnet).
      const c = p.videoClips.find((x) => x.id === a.id);
      if (!c || c.gap) return p;
      // The same target is immediately reinserted on the other track. Keep
      // its follower pins while applying the lane's ordinary removal rules.
      const rest = reduceProjectInner(p, { type: 'delete', track: 'video', id: a.id });
      return { ...rest, overlayClips: [...rest.overlayClips, { ...c, start: Math.max(0, a.at), transition: null }] };
    }
    case 'moveToMain': {
      // Overlay clip -> main track at position `index`.
      const c = p.overlayClips.find((x) => x.id === a.id);
      if (!c) return p;
      const rest = reduceProjectInner(p, { type: 'delete', track: 'overlay', id: a.id });
      const { start, ...clip } = c;
      const list = [...rest.videoClips];
      list.splice(Math.max(0, Math.min(a.index ?? list.length, list.length)), 0, { ...clip, transition: null });
      return { ...rest, videoClips: list };
    }
    case 'extractAudio': {
      // Extract the sound of a video clip onto the audio track as an INDEPENDENT clip
      // (same timing, same media, no linkId — unlike Detach audio, nothing stays in
      // sync afterwards) and mute the clip. The copy carries the clip's speed: audio
      // clips play at a constant rate, so (out - in) / speed matches the picture's
      // timeline length at any speed.
      const key = TRACKS[a.track];
      const c = key && p[key].find((x) => x.id === a.id);
      const m = c && p.media.find((x) => x.id === c.mediaId);
      if (!c || c.gap || !m || m.type !== 'video' || !m.hasAudio || c.muted) return p;
      // Cut-centered transitions also play source handles outside the editable window.
      // Capture the audible window and its two overlap ramps before muting the picture.
      const layout = a.track === 'video' ? videoLayout(projectTransitionHandles(p).videoClips) : [];
      const row = layout.find(l => l.clip.id === c.id);
      const source = row?.clip || c;
      const fadeOut = row && layout[row.index + 1]?.trans;
      const audio = { id: a.newId, mediaId: m.id, start: row?.start ?? c.start, in: source.in, out: source.out,
        speed: source.speed || 1, ...clipAudioMix(source),
        ...(row?.trans ? { transitionFadeIn: row.trans } : {}),
        ...(fadeOut ? { transitionFadeOut: fadeOut } : {}) };
      return { ...p, [key]: p[key].map((x) => (x.id === c.id ? { ...x, muted: true } : x)), audioClips: [...p.audioClips, audio] };
    }
    case 'paste':
      return pasteClips(p, [{ ...a, start: 0 }], a.at);
    case 'pasteSelection':
      return pasteClips(p, a.items, a.at);
    case 'cutRanges':
      return cutRanges(p, a.ranges, { ripple: a.ripple === true });
    case 'retimeVideo':
      return retimeVideoClip(p, a.id, a.speed).project;
    case 'retimeTransition':
      return retimeTransition(p, a.id, a.transition).project;
    case 'addMarker':
      return { ...p, markers: [...p.markers, { id: a.id, time: Math.max(0, a.time), label: a.label || '' }].sort((x, y) => x.time - y.time) };
    case 'removeMarker':
      return { ...p, markers: p.markers.filter((m) => m.id !== a.id) };
    case 'setMarkers':
      return { ...p, markers: a.markers };
    default:
      return p;
  }
}

// Resolve source media and editable graphic inputs against the destination library.
function pasteClips(p, items, at) {
  if (!items?.length || !Number.isFinite(at)) return p;
  let media = p.media;
  const resolve = (id, source, fallback) => {
    const local = media.find(m => m.id === id);
    if (!source) return local?.id;
    if (source.id !== id || !source.path) return null;
    const matches = m => m.path === source.path && m.type === source.type &&
      (m.graphic === source.graphic || JSON.stringify(m.graphic) === JSON.stringify(source.graphic)) &&
      (m.frozenGraphic === source.frozenGraphic || JSON.stringify(m.frozenGraphic) === JSON.stringify(source.frozenGraphic));
    if (local && matches(local)) return id;
    const same = media.find(matches);
    if (same) return same.id;
    let nextId = local ? fallback : id;
    for (let n = 2; media.some(m => m.id === nextId); n++) nextId = fallback + '-' + n;
    media = [...media, { ...source, id: nextId }];
    return nextId;
  };
  const copies = [], links = new Map(), ids = new Map(items.map(item => [item.clip?.id, item.newId]));
  for (const item of items) {
    const { track, newId, clip } = item;
    if (!TRACKS[track] || !clip || clip.gap || clipLocked(p, track, clip)) return p;
    const { linkId, linkOff, linkInOff, ...copy } = clip;
    copy.id = newId;
    if (item.sources?.missing.length) return p;
    const changed = new Map();
    const sources = item.sources?.media || [item.media, item.originalMedia, item.stabilizeMedia].filter(Boolean);
    for (const [i, source] of sources.entries()) {
      const fallback = source.id === clip.mediaId ? item.mediaId || newId + '-media' : newId + '-source-' + i;
      const id = resolve(source.id, remapGraphicMedia(source, changed), fallback);
      if (!id) return p;
      if (id !== source.id) changed.set(source.id, { id, type: source.type });
    }
    const localId = id => changed.get(id)?.id ?? media.find(m => m.id === id)?.id;
    if (clip.mediaId && !(copy.mediaId = localId(clip.mediaId))) return p;
    for (const key of ['reversed', 'stabilize']) {
      if (!clip[key]) continue;
      const id = localId(clip[key].mediaId);
      if (!id) return p;
      copy[key] = { ...clip[key], mediaId: id };
    }
    if (clip.graphicDraft && changed.size) {
      const recipe = graphicRecipe(sources.find(m => m.id === clip.mediaId));
      copy.graphicDraft = { ...clip.graphicDraft, inputs: remapGraphicInputs({ ...recipe, ...clip.graphicDraft }, changed) };
    }
    if (copy.pin) {
      const external = item.projectId && item.projectId !== p.id;
      const targets = pinTargets(copy.pin).map(id => ids.get(id) ?? (external ? null : id)).filter(Boolean);
      const pin = withPinTargets(copy.pin, targets);
      if (pin) copy.pin = pin;
      else delete copy.pin;
    }
    if (linkId) {
      const pair = links.get(linkId) || {};
      pair[track === 'audio' ? 'sound' : 'picture'] = { track, copy, linkOff, linkInOff };
      links.set(linkId, pair);
    }
    copies.push({ track, copy, start: item.start, originalId: clip.id, previousMainId: item.previousMainId });
  }

  const main = copies.filter(item => item.track === 'video').sort((a, b) => a.start - b.start);
  const first = Math.min(...copies.map(item => item.start));
  let delta = Math.max(0, at) - first;
  const next = { ...p, media };
  if (main.length) {
    const index = videoLayout(p.videoClips).filter(row => (row.start + row.end) / 2 < main[0].start + delta).length;
    next.videoClips = [...p.videoClips];
    const sequence = [];
    let end = main[0].start;
    for (const [i, { start, copy, previousMainId }] of main.entries()) {
      const gap = start - end;
      if (gap > 1e-7) sequence.push(newGap(freshGapId(p, copy.id), gap));
      const transition = copy.transition;
      const sameCut = i > 0 && previousMainId === main[i - 1].originalId && Math.abs(gap) <= 1e-7;
      if (transition?.placement === 'cut') copy.transition = sameCut ? transition : null;
      else copy.transition = gap < -1e-7 && transition ? { ...transition, timelineOverlap: -gap } : null;
      sequence.push(copy);
      end = start + clipLen(copy);
    }
    next.videoClips.splice(index, 0, ...sequence);
    delta = picStart(next, 'video', main[0].copy) - main[0].start;
  }
  for (const { track, start, copy } of copies) {
    if (track === 'video') continue;
    const key = TRACKS[track];
    if (next[key] === p[key]) next[key] = [...p[key]];
    copy.start = start + delta;
    next[key].push(copy);
  }
  for (const { picture, sound } of links.values()) {
    if (!picture || !sound) continue;
    sound.copy.linkId = picture.copy.linkId = picture.copy.id + '~link';
    sound.copy.linkOff = sound.linkOff ?? 0;
    sound.copy.linkInOff = sound.linkInOff ?? sound.copy.in - picture.copy.in;
    sound.copy.start = picStart(next, picture.track, picture.copy) + sound.copy.linkOff;
  }
  return next;
}

// Every reduction funnels through here so a motion-tracking pin can never dangle: deleting a clip (or
// a whole layer of clips) or clearing a clip's track takes the pin off every follower that used it.
function reduceProject(p, a) {
  const next = reduceProjectInner(p, a);
  if (next === p) return next;
  if (a.type === 'delete') return cleanPins(next, new Set([a.id]));
  if (a.type === 'deleteLayer' || a.type === 'removeMedia' || a.type === 'load') return cleanPins(next);
  if (a.type === 'update' && 'track' in (a.patch || {}) && !a.patch.track) return cleanPins(next);
  if (a.type === 'updateMany') return cleanPins(next);
  return next;
}

// Main-track transitions keep the overlap they have. The half-clip rule (transitionDur) re-clamps
// a transition whenever a neighbouring clip gets shorter or longer; an edit that changes one clip
// (a trim, a split, a delete leaving a gap) would then move every later clip while captions, music
// and overlays stay. Each surviving transition is pinned to its previous overlap, or to the one
// in `kept` (by clip id) when the edit shortens that transition on purpose.
function keepOverlaps(before, list, kept = new Map()) {
  const old = new Map(videoLayout(before).map(({ clip, trans }) => [clip.id, trans]));
  // Pin in sequence. Correcting one fade can uncover room for the next
  // one, so its overlap on an uncorrected layout is no longer valid.
  let changed = false, previousLength = 0, previousOverlap = 0;
  const out = list.map(c => {
    const length = clipLen(c);
    const keep = kept.get(c.id) ?? old.get(c.id);
    let overlap = transitionOverlap(c.transition, length, previousLength, previousOverlap);
    if (c.transition && !c.gap && keep != null && Math.abs(overlap - keep) >= 1e-9) {
      c = { ...c, transition: { ...c.transition, timelineOverlap: keep } };
      overlap = transitionOverlap(c.transition, length, previousLength, previousOverlap);
      changed = true;
    }
    previousLength = length;
    previousOverlap = overlap;
    return c;
  });
  return changed ? out : list;
}

function removeMainClips(p, ids) {
  const clips = p.videoClips;
  if (!ids.size) return clips;
  // Deleting a gap or a shot with Magnet on closes the space.
  if (p.magnet.video || clips.every(c => !ids.has(c.id) || c.gap)) {
    return clips.filter(c => !ids.has(c.id));
  }
  const used = timelineIds(p);
  // Measure each affected shot on the original clock, before replacing any.
  const list = videoLayout(clips).flatMap(({ clip, trans }) => {
    if (!ids.has(clip.id)) return [clip];
    if (clip.gap) return [];
    const id = freshGapId(p, clip.id, used);
    used.add(id);
    return [newGap(id, clipLen(clip) - trans)];
  });
  const last = clips.at(-1);
  const gaps = normalizeGaps(list, { keepTrailing: last?.gap && !ids.has(last.id) });
  return keepOverlaps(clips, gaps);
}

// On the audio track, the sound of a Detach-audio pair is placed by its picture (link sync), not
// by the track's magnet: a ripple there leaves it alone. Returns a test for such clips.
function pictureLinked(p, track) {
  if (track !== 'audio') return () => false;
  const pictures = new Set([...p.videoClips, ...(p.overlayClips || [])].map((c) => c.linkId).filter(Boolean));
  return (x) => !!x.linkId && pictures.has(x.linkId);
}

function ripplesMain(action, project) {
  if (action.type === 'batch') return action.actions?.some(item => ripplesMain(item, project));
  if (action.type === 'update' && action.track === 'video') {
    return ['in', 'out', 'speed', 'transition'].some(key => Object.hasOwn(action.patch || {}, key));
  }
  if (['delete', 'trimClip', 'trimAtPlayhead', 'setMagnet', 'paste'].includes(action.type)) {
    return action.track === 'video' || action.type === 'trimAtPlayhead' && action.track === 'audio';
  }
  return ['addToTimeline', 'pasteSelection', 'duplicate', 'moveToMain', 'moveToOverlay', 'removeMedia'].includes(action.type)
    || (!!action.followMain || followsByDefault(project, action)) && action.type === 'moveVideo';
}

// The part of a caption still spoken after its shot was trimmed: { clip }, or null when none of it is.
function cropCaption(clip, from, to) {
  if (to - from < 0.1) return null;
  if (from < 1e-7 && to > clip.duration - 1e-7) return clip;
  const next = { ...clip, duration: to - from, ...cropWordTiming(clip, from, to) };
  return clip.words?.length && !next.words.length ? null : next;
}

// Whether a layer's clips move with Main: its own menu choice, else the project's switch.
export const layerFollowsMain = (p, track, layer) => p.layerState?.[layerKey(track, layer)]?.ripple ?? !!p.followMain;
// A manual edit under the project's switch. An agent batch opts out: it times its own pieces.
const followsByDefault = (p, action) => !!p?.followMain && action.followMain === undefined;

// followMain (agent edits): every unlocked free layer follows its picture, whatever its Ripple switch says.
// Captions of footage the edit removed go with it, a caption that is partly cut keeps the part still
// spoken, and content that filled the old length (a music bed) ends with the new one.
// The project's switch does the same for manual edits, except that titles, music and overlays are
// never shortened or removed: only the user decides that.
function rippleWithMain(before, after, action) {
  const follow = !!action.followMain, removes = action.followMain === true; // 'shift': move only
  const byDefault = followsByDefault(before, action);
  // A live speed or range edit is applied step by step, so a caption it dropped could not come back.
  const cropsCaptions = removes || byDefault && action.type !== 'update';
  if (before.videoClips === after.videoClips || !follow && !byDefault && !Object.values(before.layerState || {}).some(state => state?.ripple)) return null;
  // Filling automatic coverage keeps the time of every existing picture and
  // free-track clip. The synthetic tail's new start is not a sync anchor.
  if (action.type === 'addToTimeline' && action.index == null && trailingCoverage(before)) return null;
  const previous = videoLayout(before.videoClips);
  if (!previous.length) return null;
  const layout = videoLayout(after.videoClips);
  const current = new Map(layout.map(row => [row.clip.id, row]));
  if (action.type === 'trimAtPlayhead' && action.side === 'left') {
    if (action.track === 'video') {
      current.set(action.id, current.get(action.newId));
    } else if (action.track === 'audio') {
      const picture = findLinkPartner(before, findClipIn(before, 'audio', action.id));
      if (picture?.track === 'video') current.set(picture.clip.id, current.get(`${action.newId}~l`));
    }
  }
  const oldEnd = previous.at(-1).end;
  const newEnd = layout.at(-1)?.end ?? 0, endShift = newEnd - oldEnd;
  if ((follow || byDefault) && action.type === 'moveToOverlay') {
    // The picture itself moved: what was timed to it moves along.
    const lifted = after.overlayClips.find(c => c.id === action.id);
    if (lifted) current.set(lifted.id, { clip: lifted, start: lifted.start });
  }
  const rowAt = time => {
    let low = 0, high = previous.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (previous[mid].start <= time + 1e-7) low = mid + 1;
      else high = mid;
    }
    return previous[low - 1];
  };
  // A caption belongs to the words of its shot: what is left of it, or null when the edit removed them.
  const spokenPart = clip => {
    const row = clip.start < oldEnd - 1e-7 ? rowAt(clip.start) : null;
    if (!row || row.clip.gap) return clip;
    const kept = current.get(row.clip.id);
    if (!kept) return endShift < -1e-7 ? null : clip;
    if (kept.clip.gap || kept.clip.mediaId !== row.clip.mediaId) return clip;
    const speed = row.clip.speed || 1, head = (kept.clip.in - row.clip.in) / speed, tail = (kept.clip.out - row.clip.in) / speed;
    const at = clip.start - row.start, end = at + clip.duration;
    if (head < 1e-7 && tail > row.end - row.start - 1e-7) return clip; // the shot kept its whole range
    const from = Math.max(0, head - at), to = end > row.end - row.start + 1e-7 && tail > at + 0.1 ? clip.duration - Math.max(0, row.end - row.start - tail) : Math.min(end, tail) - at;
    const part = cropCaption(clip, from, to);
    return part && from > 1e-7 ? { ...part, start: clip.start + from } : part;
  };
  const shiftAt = time => {
    if (time >= oldEnd - 1e-7) return endShift;
    const row = rowAt(time);
    const retained = row && current.get(row.clip.id);
    if (!retained) return 0;
    if (row.clip.gap || retained.clip.gap || row.clip.mediaId !== retained.clip.mediaId) return retained.start - row.start;
    // Keep the same source moment if a left trim or speed change changes
    // its position inside the surviving shot.
    const sourceTime = row.clip.in + (time - row.start) * (row.clip.speed || 1);
    if (sourceTime < retained.clip.in - 1e-7 || sourceTime >= retained.clip.out) return 0;
    return retained.start + (sourceTime - retained.clip.in) / (retained.clip.speed || 1) - time;
  };
  // Music laid under several shots belongs to the video, not to the shot it happens to start on:
  // reordering that shot, or putting one before it, must not leave the opening silent.
  const spansShots = (track, clip) => !clip.caption && (action.type === 'moveVideo' || clip.start < 1e-6)
    && clip.start < oldEnd - 1e-7 && clip.start + freeLen(track, clip) > rowAt(clip.start).end + 1e-6;
  // Automatic coverage is sized from this content, so it never cuts it.
  const endsWithMain = removes && endShift < -1e-7 && trailingCoverage(before) === null;
  let next = after;
  const moved = [];
  for (const track of FREE_TRACKS) {
    const key = TRACKS[track], old = new Map((before[key] || []).map(c => [c.id, c]));
    const linked = pictureLinked(after, track);
    let changed = false;
    const clips = (after[key] || []).flatMap(clip => {
      const state = layerStateOf(after, track, clipLayer(track, clip));
      const rides = follow || (byDefault ? layerFollowsMain(after, track, clipLayer(track, clip)) : state.ripple);
      if (!rides || state.locked || linked(clip) || old.get(clip.id)?.start !== clip.start) return [clip];
      let base = clip;
      if (cropsCaptions && track === 'text' && clip.caption) {
        base = spokenPart(clip);
        if (!base) { changed = true; return []; }
      }
      if (byDefault && spansShots(track, base)) return [clip];
      const delta = shiftAt(base.start);
      let placed = Math.abs(delta) < 1e-7 ? base : { ...base, start: Math.max(0, atOrigin(base.start + delta)) };
      // What played inside the old length and now passes the new end stops there with it.
      const length = freeLen(track, placed), overrun = placed.start + length - newEnd;
      if (endsWithMain && track !== 'custom' && overrun > 1e-6 && clip.start + freeLen(track, clip) <= oldEnd + 1e-6) {
        const kept = length - overrun;
        if (kept < 0.1) { changed = true; return []; }
        if (track === 'text' || track === 'effect') placed = placed.caption ? cropCaption(placed, 0, kept) : { ...placed, duration: kept };
        else { const out = placed.in + kept * (placed.speed || 1); placed = { ...placed, out, ...trimmedTiming(placed, { ...placed, out }) }; }
        if (!placed) { changed = true; return []; }
      }
      if (placed === clip) return [clip];
      changed = true;
      moved.push({ track, clip: placed });
      return [placed];
    });
    if (changed) next = { ...next, [key]: clips };
  }
  return next === after ? null : { project: next, moved };
}

// A handle can uncover a previously discarded edge, even after saving the project.
// Keep only authored values hidden by the handle. Reset a field's reference when
// the user has since changed that field, or changed the source or playback rate.
function trimmedTiming(clip, next) {
  const speed = clip.speed || 1;
  const patch = {};
  const previous = clip.handleTiming;
  const saved = previous?.mediaId === clip.mediaId && previous?.speed === speed ? previous : {};
  const refs = {};

  // Keep the authored ramp even if trimming past it makes the audible ramp zero.
  // Each edge is independent so editing a fade does not resurrect an older value.
  for (const field of ['fadeIn', 'fadeOut', 'transitionFadeIn', 'transitionFadeOut']) {
    if (clip[field] === undefined) continue;
    const incoming = field.endsWith('In'), edge = incoming ? 'in' : 'out';
    const offsetKey = field + 'Offset';
    const distance = (a, b) => (incoming ? b - a : a - b) / speed;
    let base = saved[field];
    const rampAt = (base, edgeTime) => {
      const offset = Math.max(0, base.offset + distance(base.edge, edgeTime));
      return offset < base.duration ? [base.duration, offset] : [0, 0];
    };
    const current = Number.isFinite(base?.edge) && Number.isFinite(base.duration) && Number.isFinite(base.offset) && rampAt(base, clip[edge]);
    if (!current || current[0] !== clip[field] || Math.abs(current[1] - (clip[offsetKey] || 0)) > 1e-8) {
      base = { edge: clip[edge], duration: clip[field], offset: clip[offsetKey] || 0 };
    }
    if (!base.duration) continue;
    const [duration, offset] = rampAt(base, next[edge]);
    if (duration !== clip[field]) patch[field] = duration;
    if (offset !== (clip[offsetKey] || 0)) patch[offsetKey] = offset;
    if (distance(base.edge, next[edge]) > 1e-9) refs[field] = base;
  }

  if (clip.anim) {
    let base = saved.anim;
    const atWindow = (base, lo, hi) => sliceAnim(base.value, (lo - base.in) / speed,
      (hi - base.in) / speed, (base.out - base.in) / speed);
    if (!base?.value || !Number.isFinite(base.in) || !Number.isFinite(base.out) ||
        JSON.stringify(atWindow(base, clip.in, clip.out)) !== JSON.stringify(clip.anim)) {
      base = { in: clip.in, out: clip.out, value: clip.anim };
    }
    // Beyond an authored edge, use the ordinary longer clip's animation. Inside
    // it, always slice the original preset, including fully hidden In/Out moves.
    base = { ...base, in: Math.min(base.in, next.in), out: Math.max(base.out, next.out) };
    patch.anim = atWindow(base, next.in, next.out);
    if (next.in > base.in + 1e-9 || next.out < base.out - 1e-9) refs.anim = base;
  }

  const offsetAtHead = (field, current, sign) => {
    let base = saved[field];
    if (!Number.isFinite(base?.in) || Math.abs((base.offset || 0) + sign * (clip.in - base.in) / speed - (current || 0)) > 1e-9) {
      base = { in: clip.in, offset: current };
    }
    const removed = (next.in - base.in) / speed;
    if (removed <= 1e-9) return base.offset;
    refs[field] = base;
    return (base.offset || 0) + sign * removed;
  };
  if (!Number.isFinite(clip.frozenEffectTime) && (clip.effects?.length || clip.fx || clip.effectTimeOffset)) {
    patch.effectTimeOffset = offsetAtHead('effect', clip.effectTimeOffset, 1);
  }
  if (clip.pin?.to) {
    patch.pin = { ...clip.pin, anchorOffset: offsetAtHead('pin', clip.pin.anchorOffset, -1) };
  }
  if (Object.keys(refs).length) patch.handleTiming = { mediaId: clip.mediaId, speed, ...refs };
  else if (previous) patch.handleTiming = undefined;
  return patch;
}

// The handles and the agent's two-ended trim must sample the same part of
// the original clip. A ripple trim can discard the head without moving start.
export function trimTimingPatch(track, clip, next, from) {
  if (track !== 'text' && track !== 'effect') return trimmedTiming(clip, next);
  from ??= next.start - clip.start;
  if (track === 'effect') return sliceEffectTiming(clip, from);
  const to = from + next.duration;
  const patch = { ...sliceTitleMotion(clip, from, to), ...(from ? slicePin(clip, from) : {}) };
  if (clip.words?.length) {
    const crop = cropWordTiming(clip, from, to);
    if (!crop.words.length) return null;
    Object.assign(patch, crop);
  }
  return patch;
}

// Trims one edge of a clip. `delta` moves the edge into the clip, in timeline seconds.
// Pointer moves are measured from gesture start. With Magnet off, a Main trim leaves
// or consumes a gap, and a free-track trim leaves the opposite edge in place.
// With Magnet on, the clip keeps its start and later clips ripple.
export function trimClip(p, { track, id, edge, delta }) {
  const key = TRACKS[track];
  if (!key || !Number.isFinite(delta) || (edge !== 'left' && edge !== 'right')) return p;
  const idx = p[key].findIndex((c) => c.id === id);
  if (idx < 0 || !(Math.abs(delta) > 1e-9)) return p;
  const c = p[key][idx];
  const len = track === 'video' ? clipLen(c) : freeLen(track, c);
  // A short source or a remnant from a range cut may already be below the
  // trim minimum. Never lengthen it on an inward drag or jump on extension.
  const minimum = Math.min(MIN_CLIP, len);
  if (delta > 0 && len - minimum <= 1e-9) return p;

  if (track === 'video') {
    const list = [...p.videoClips];
    if (c.gap) {
      list[idx] = { ...c, out: Math.max(minimum, len - delta) };
      return { ...p, videoClips: keepOverlaps(p.videoClips, normalizeGaps(list, { keepTrailing: true })) };
    }
    const m = p.media.find((x) => x.id === c.mediaId);
    const sp = c.speed || 1;
    const maxOut = m?.type === 'image' ? (p.magnet.video ? Math.max(c.out, 3600) : Infinity) : m?.duration ?? c.out;
    if (p.magnet.video) {
      // Ripple both edges. The retained source begins at the same edit point
      // and the following cuts move by the change in duration.
      const next = edge === 'left'
        ? { ...c, in: Math.max(0, Math.min(c.in + delta * sp, c.out - minimum * sp)) }
        : { ...c, out: Math.max(c.in + minimum * sp, Math.min(c.out - delta * sp, maxOut)) };
      if (next.in === c.in && next.out === c.out) return p;
      list[idx] = { ...next, ...trimmedTiming(c, next) };
      return { ...p, videoClips: list };
    }
    // A transition overlaps the two clips at the trimmed edge. The removed time comes out of
    // that overlap first (the transition shortens, nothing else moves) and only the rest becomes
    // a gap — so the far edge of the clip, and every later clip, stay where they were.
    const kept = new Map();
    const shrinkTransition = (i, left) => {
      const t = list[i].transition;
      list[i] = { ...list[i], transition: left > 1e-6 ? { ...t, duration: left, timelineOverlap: left } : null };
      kept.set(list[i].id, left > 1e-6 ? left : 0);
    };
    // The transition at the far edge keeps its overlap, so the clip cannot get shorter than it.
    const layout = videoLayout(p.videoClips);
    const incoming = layout[idx].trans;
    const outgoing = list[idx + 1]?.gap ? 0 : layout[idx + 1]?.trans ?? 0;
    let d;
    if (edge === 'left') {
      const prev = list[idx - 1];
      // A transition can already occupy the end of a gap after a deletion.
      // Only its uncovered portion can be consumed without moving another shot.
      const avail = prev?.gap ? Math.max(0, clipLen(prev) - incoming) : 0;
      const limit = Math.max(c.in, c.out - Math.max(minimum, outgoing) * sp);
      const newIn = Math.max(0, c.in - avail * sp, Math.min(c.in + delta * sp, limit));
      d = (newIn - c.in) / sp;
      if (Math.abs(d) <= 1e-9) return p;
      list[idx] = { ...c, in: newIn };
      if (d > 0) {
        const gap = Math.max(0, d - incoming);
        if (incoming > 0) shrinkTransition(idx, incoming - d);
        if (gap > 1e-9) {
          if (prev && prev.gap) list[idx - 1] = { ...prev, out: prev.out + gap };
          else list.splice(idx, 0, newGap(freshGapId(p, `${id}-l`), gap));
        }
      } else if (d < 0 && prev && prev.gap) list[idx - 1] = { ...prev, out: prev.out + d };
    } else {
      const after = list[idx + 1];
      const avail = !after ? Infinity : after.gap ? Math.max(0, clipLen(after) - (layout[idx + 2]?.trans ?? 0)) : 0;
      const limit = Math.min(c.out, c.in + Math.max(minimum, incoming) * sp);
      const newOut = Math.max(limit, Math.min(c.out - delta * sp, maxOut, c.out + avail * sp));
      d = (c.out - newOut) / sp;
      if (Math.abs(d) <= 1e-9) return p;
      list[idx] = { ...c, out: newOut };
      if (d > 0) {
        const gap = Math.max(0, d - outgoing);
        if (outgoing > 0) shrinkTransition(idx + 1, outgoing - d);
        if (gap > 1e-9) {
          if (after && after.gap) list[idx + 1] = { ...after, out: after.out + gap };
          else if (after) list.splice(idx + 1, 0, newGap(freshGapId(p, `${id}-r`), gap));
        }
      } else if (d < 0 && after && after.gap) list[idx + 1] = { ...after, out: after.out + d };
    }
    const index = list.findIndex(clip => clip.id === id);
    list[index] = { ...list[index], ...trimmedTiming(c, list[index]) };
    return { ...p, videoClips: keepOverlaps(p.videoClips, normalizeGaps(list, { keepTrailing: true }), kept) };
  }

  // Free tracks.
  const m = c.mediaId && p.media.find((x) => x.id === c.mediaId);
  let d;
  let next;
  if (track === 'overlay' || track === 'audio') {
    const sp = c.speed || 1;
    if (edge === 'left') {
      const shift = p.magnet[track] ? delta : Math.max(-c.start, delta);
      const newIn = Math.max(0, Math.min(c.in + shift * sp, c.out - minimum * sp));
      d = (newIn - c.in) / sp;
      next = { ...c, in: newIn, start: p.magnet[track] ? c.start : Math.max(0, c.start + d) };
    } else {
      const maxOut = m?.type === 'image' ? Infinity : m?.duration ?? (p.magnet[track] ? Infinity : c.out);
      const newOut = Math.max(c.in + minimum * sp, Math.min(c.out - delta * sp, maxOut));
      d = (c.out - newOut) / sp;
      next = { ...c, out: newOut };
    }
  } else {
    d = Math.min(delta, len - minimum);
    if (edge === 'left' && !p.magnet[track]) d = Math.max(-c.start, d);
    const start = edge === 'left' && !p.magnet[track] ? c.start + d : c.start;
    next = { ...c, start, duration: len - d };
  }
  if (Math.abs(d) <= 1e-9) return p;
  const timing = trimTimingPatch(track, c, next, edge === 'left' ? d : 0);
  if (!timing) return p;
  Object.assign(next, timing);
  const oldEnd = c.start + len;
  const fixed = pictureLinked(p, track);
  const out = p[key].map((x) => {
    if (x.id === id) return next;
    if (p.magnet[track] && x.start >= oldEnd - 1e-6 && !fixed(x) && (!LAYERED[track] || layerOf(x) === layerOf(c))) return { ...x, start: Math.max(0, x.start - d) };
    return x;
  });
  return { ...p, [key]: out };
}

// The marker closest to time t within `eps` seconds, or null.
export function markerNear(markers, t, eps = 0.05) {
  let best = null;
  for (const m of markers) if (Math.abs(m.time - t) <= eps && (!best || Math.abs(m.time - t) < Math.abs(best.time - t))) best = m;
  return best;
}

// Preflight Q/W against the same project the editor will use to select the
// retained clip and its partner. The left trim can replace both clip IDs.
export function preparePlayheadTrim(p, { track, id, t, side, newId }) {
  const key = TRACKS[track];
  const c = key && p[key].find((x) => x.id === id);
  if (!c || c.gap) return null;
  let start;
  let end;
  if (track === 'video') {
    const l = videoLayout(p.videoClips).find((x) => x.clip.id === id);
    start = l.start;
    end = l.end;
  } else {
    start = c.start;
    end = c.start + freeLen(track, c);
  }
  if (!validSplit(start, end, t)) return null;
  const action = { type: 'trimAtPlayhead', track, id, t, side, newId: newId ?? freshGapId(p, id) };
  const prepared = prepareProjectAction(p, action);
  return prepared.project === p ? null : prepared;
}

export function trimActions(p, spec) {
  const prepared = preparePlayheadTrim(p, spec);
  return prepared ? [prepared.action] : [];
}

// An explicit selection owns the edit even if its clips cannot be trimmed.
export function playheadTrimTarget(p, selection, t) {
  if (selection) return selection;
  const hit = videoClipAt(p, t);
  return hit ? { track: 'video', id: hit.clip.id } : null;
}

// A cut project -> Map(piece id -> id of the clip it was cut from), for the pieces that got a new id
// (in this cut or an earlier one: follow the map to walk a piece's ancestry).
// A cut never adds content: export coverage and the assistant's validation use this to tell a piece of
// existing content (say, the rest of a music bed that already ran past the video) from added content.
const cutPieceOrigins = new WeakMap();
export const cutOrigins = (project) => (project && cutPieceOrigins.get(project)) || null;

// A target can become several clips after a range cut or speed change. Every
// follower piece needs all those targets and the same original anchor frame.
// Only the new clip lists in the result are replaced.
function remapMotionPins(before, result, records, mapTime, rippleFree) {
  const oldStart = picStarts(before), newStart = picStarts(result);
  for (const [track, key] of Object.entries(CLIP_LISTS)) {
    if (!result[key].some(clip => clip.pin?.to)) continue;
    const anchors = new Map();
    if (rippleFree || track === 'video') {
      for (const clip of before[key] || []) {
        if (!clip.pin?.to || clip.pin.anchorPosition) continue;
        const time = oldStart(track, clip) + (Number.isFinite(clip.pin.anchorOffset) ? clip.pin.anchorOffset : 0);
        for (const piece of records.get(clip.id) || []) anchors.set(piece.clip.id, time);
      }
    }
    result[key] = result[key].map(clip => {
      const pin = clip.pin;
      if (!pin?.to) return clip;
      const targets = pinTargets(pin);
      const retained = targets.flatMap(id => (records.get(id) || []).filter(row => row.clip.track?.points?.length).map(row => row.clip.id));
      let next = targets.length === retained.length && targets.every((id, i) => id === retained[i])
        ? pin : withPinTargets(pin, retained);
      if (!next) {
        const { pin: removed, ...rest } = clip;
        return rest;
      }
      const originalTime = anchors.get(clip.id);
      if (originalTime !== undefined) {
        const at = mapTime(originalTime);
        const offset = at - newStart(track, clip);
        if (Math.abs(offset - (pin.anchorOffset || 0)) > 1e-9) next = { ...next, anchorOffset: offset };
        // When an edit removes or replaces the anchor frame, retain its stage position.
        const oldPoint = pinStageSampler(before, pin, oldStart)?.(originalTime);
        const newPoint = pinStageSampler(result, next, newStart)?.(at);
        if (oldPoint && newPoint && (Math.abs(oldPoint.x - newPoint.x) > 1e-9 || Math.abs(oldPoint.y - newPoint.y) > 1e-9)) {
          next = { ...next, anchorPosition: oldPoint };
        }
      }
      return next === pin ? clip : { ...clip, pin: next };
    });
  }
}

// Remove timeline intervals with one shared time map. Manual callers keep free
// tracks fixed by default; the agent opts into ripple for captions, audio,
// overlays, effects and markers. Linked audio always follows its picture.
export function cutRanges(p, ranges, { ripple = false, reportInvalidCustom = false } = {}) {
  const total = exportDuration(p);
  if (!Array.isArray(ranges) || ranges.some(r => !r || !Number.isFinite(r.start) || !Number.isFinite(r.end) || r.end <= r.start)) return p;
  const cuts = [];
  for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
    const start = Math.max(0, Math.min(total, range.start)), end = Math.max(0, Math.min(total, range.end));
    if (end - start <= 0.01) continue;
    const last = cuts.at(-1);
    if (last && start <= last.end) last.end = Math.max(last.end, end);
    else cuts.push({ start, end });
  }
  if (!cuts.length || isLayerLocked(p, 'video', 0)) return p;
  const mapped = t => t - cuts.reduce((n, r) => n + Math.max(0, Math.min(t, r.end) - r.start), 0);
  const piecesOf = (start, end) => {
    let pieces = [[start, end]];
    for (const r of cuts) pieces = pieces.flatMap(([a, b]) => {
      if (r.end <= a || r.start >= b) return [[a, b]];
      return [...(r.start > a ? [[a, r.start]] : []), ...(r.end < b ? [[r.end, b]] : [])];
    });
    return pieces.filter(([a, b]) => b - a > 1e-7);
  };
  const used = new Set(Object.values(CLIP_LISTS).flatMap(key => (p[key] || []).flatMap(c => [c.id, c.linkId].filter(Boolean))));
  const fresh = base => {
    let id = base, i = 1;
    while (used.has(id)) id = `${base}-${i++}`;
    used.add(id);
    return id;
  };
  // Earlier cuts' entries stay, so a piece's ancestry can be followed back through successive cuts.
  const records = new Map(), origins = new Map(cutOrigins(p) || []);
  const sliceClip = (track, clip, start, end, shouldRipple) => {
    const spans = shouldRipple ? piecesOf(start, end) : [[start, end]];
    const wordGroups = partitionWords(clip.words, spans, start);
    const parts = spans.map(([a, b], i) => {
      const at = shouldRipple ? mapped(a) : a;
      if (spans.length === 1 && a === start && b === end && at === start) return { clip, start, end, originalStart: a, originalEnd: b };
      const id = i ? fresh(`${clip.id}-c${i}`) : clip.id;
      if (i) origins.set(id, clip.id);
      let next = { ...clip, id, ...sliceEffectTiming(clip, a - start) };
      if (track === 'video' || track === 'overlay' || track === 'audio') {
        const speed = clip.speed || 1;
        next.in = clip.gap ? 0 : clip.in + (a - start) * speed;
        next.out = clip.gap ? b - a : clip.in + (b - start) * speed;
      } else {
        next.duration = b - a;
        if (track === 'custom') next.sourceIn = clip.sourceIn + (a - start) * clip.speed;
        if (clip.words?.length && (a > start || b < end)) {
          Object.assign(next, cropWordTiming(clip, a - start, b - start, wordGroups?.[i]));
          if (clip.caption && !next.words.length) return null;
        }
      }
      if (track !== 'video') next.start = at;
      if (track === 'text') Object.assign(next, sliceTitleMotion(clip, a - start, b - start));
      else if (next.anim) next.anim = sliceAnim(clip.anim, a - start, b - start, end - start);
      if (['video', 'overlay', 'audio'].includes(track)) Object.assign(next, sliceFades(clip, a - start, b - start, end - start));
      // Source-time keyframes are deliberately retained without retiming.
      return { clip: next, start: at, end: shouldRipple ? mapped(b) : b, originalStart: a, originalEnd: b };
    });
    const kept = parts.filter(Boolean);
    records.set(clip.id, kept);
    return kept;
  };
  const mainLayout = videoLayout(p.videoClips);
  const cutStarts = new Map(mainLayout.filter(({ clip }) => clip.transition?.placement === 'cut')
    .map(({ clip, start }) => [clip.id, start]));
  const main = mainLayout.flatMap(l => sliceClip('video', l.clip, l.start, l.end, true));
  let previous;
  for (const item of main) {
    const overlap = previous ? Math.max(0, previous.end - item.start) : 0;
    const keepsCut = previous && Math.abs(previous.originalEnd - item.originalStart) < 1e-7
      && cutStarts.get(item.clip.id) === item.originalStart;
    if (!keepsCut) item.clip = { ...item.clip, transition: overlap > 1e-7 && item.clip.transition?.type && item.clip.transition.type !== 'none'
      ? { ...item.clip.transition, duration: overlap, timelineOverlap: overlap } : null };
    previous = item;
  }
  // Every piece must land where the time map puts it: a cut inside a transition's overlap leaves
  // pieces shorter than the overlap kept between them, the main track would lose less than the
  // captions, sound and markers shift, and nothing could keep them together. Refused whole.
  const placed = videoLayout(main.map(item => item.clip));
  if (placed.some((l, i) => Math.abs(l.start - main[i].start) > 1e-6)) return p;
  const lists = { video: main };
  for (const [track, key] of Object.entries(CLIP_LISTS)) {
    if (track === 'video') continue;
    lists[track] = (p[key] || []).flatMap(c => sliceClip(track, c, c.start, c.start + freeLen(track, c), ripple));
  }
  // A detached pair is sliced from the picture's retained source intervals. Each
  // resulting pair receives its own link, never several pictures to one sound.
  const mainSpan = new Map(mainLayout.map(l => [l.clip.id, [l.start, l.end]]));
  for (const [linkId, pair] of linkPairs(p)) {
    if (!pair.pic || !pair.aud) continue;
    const pictures = records.get(pair.pic.clip.id) || [];
    const audio = pair.aud.clip;
    lists.audio = lists.audio.filter(item => !records.get(audio.id)?.includes(item));
    // A sound placed off its picture (linkOff, as Link records a separately recorded mic) cannot
    // be cut by the picture's source window: the same timeline span holds other words there. When
    // a cut falls on the pair, the sound is cut by its own timeline span, like the picture, and
    // the pieces are no longer linked (no equal-length pieces could keep one offset).
    const picSpan = pair.pic.track === 'video' ? mainSpan.get(pair.pic.clip.id) : [pair.pic.clip.start, pair.pic.clip.start + freeLen(pair.pic.track, pair.pic.clip)];
    const audEnd = audio.start + freeLen('audio', audio), lo = Math.min(picSpan[0], audio.start), hi = Math.max(picSpan[1], audEnd);
    if (Math.abs(audio.linkOff || 0) > 1e-6 && (pair.pic.track === 'video' || ripple) && cuts.some(r => r.start < hi && r.end > lo)) {
      const unlink = c => ({ ...c, linkId: undefined, linkOff: undefined, linkInOff: undefined });
      pictures.forEach(picture => { picture.clip = unlink(picture.clip); });
      for (const piece of sliceClip('audio', audio, audio.start, audEnd, true)) lists.audio.push({ ...piece, clip: unlink(piece.clip) });
      continue;
    }
    pictures.forEach((picture, index) => {
      const nextLink = index ? fresh(`${linkId}~${picture.clip.id}`) : linkId;
      picture.clip = { ...picture.clip, linkId: nextLink };
      const inOffset = audio.linkInOff ?? audio.in - pair.pic.clip.in;
      const at = atOrigin(picture.start + (audio.linkOff || 0));
      const sound = { ...audio, id: index ? fresh(`${audio.id}-c${index}`) : audio.id,
        start: at, in: atOrigin(picture.clip.in + inOffset), out: picture.clip.out + inOffset,
        speed: picture.clip.speed || 1, linkId: nextLink, linkOff: audio.linkOff || 0, linkInOff: inOffset };
      const from = (sound.in - audio.in) / (audio.speed || 1);
      Object.assign(sound, sliceFades(audio, from, from + clipLen(sound), clipLen(audio)));
      if (sound.id !== audio.id) origins.set(sound.id, audio.id);
      lists.audio.push({ clip: sound, start: at, end: at + clipLen(sound) });
    });
  }
  const result = { ...p };
  for (const [track, key] of Object.entries(CLIP_LISTS)) {
    const next = lists[track].map(item => item.clip);
    result[key] = track === 'video' ? normalizeGaps(next, { keepTrailing: ripple || p.videoClips.at(-1)?.gap }) : next;
  }
  remapMotionPins(p, result, records, mapped, ripple);
  for (const [track, key] of Object.entries(CLIP_LISTS)) {
    // Reject atomically if ripple, slicing or link maintenance would touch a
    // locked clip. Unaffected locked layers do not block an unrelated edit.
    for (const old of p[key] || []) {
      if (!clipLocked(p, track, old)) continue;
      const now = result[key].find(c => c.id === old.id);
      if (!now || JSON.stringify(now) !== JSON.stringify(old)) return p;
    }
  }
  if (ripple) result.markers = (p.markers || []).filter(m => !cuts.some(r => m.time >= r.start && m.time < r.end))
    .map(m => ({ ...m, time: mapped(m.time) }));
  if (p.customClips?.length) {
    try { validateCustomTimeline(result); }
    catch (error) {
      if (reportInvalidCustom) throw Error(`Cannot cut the custom track: ${error.message}. Keep each custom clip at least 0.02 seconds long and within project limits.`);
      return p;
    }
  }
  if (origins.size) cutPieceOrigins.set(result, origins);
  return result;
}

// Agent speed changes warp the complete timeline clock over one main clip.
// Media spanning a clock boundary is split into source-continuous constant-rate
// pieces; ordinary manual `update {speed}` retains its existing behavior.
export function retimeVideoClip(p, clipId, speed) {
  const layout = videoLayout(p.videoClips), hit = layout.find(l => l.clip.id === clipId && !l.clip.gap);
  const fail = error => ({ project: p, error });
  if (!hit) return fail('Choose an existing main-track media clip.');
  if (!Number.isFinite(speed) || speed < 0.25 || speed > 4) return fail('speed must be between 0.25 and 4.');
  const factor = (hit.clip.speed || 1) / speed;
  if (Math.abs(factor - 1) < 1e-10) return { project: p };
  if (isLayerLocked(p, 'video', 0)) return fail('The main track is locked.');
  return warpTimeline(p, { from: hit.start, to: hit.end, factor, clipId, speed });
}

// A transition moves the incoming scene's anchor. Compress/expand the clock
// before that anchor (preserving speech rather than deleting it), and shift all
// downstream cues together. Main detached sound follows its picture unchanged.
export function retimeTransition(p, clipId, transition) {
  if(transition&&isPluginTransition(transition.type)&&!transition.pluginTransition){const instance=pluginTransitionInstance(transition.type);if(instance)transition={...transition,pluginTransition:instance};}
  const layout = videoLayout(p.videoClips), index = layout.findIndex(l => l.clip.id === clipId && !l.clip.gap);
  const fail = error => ({ project: p, error });
  if (index < 1) return fail('Choose a main-track clip after the first clip.');
  if (isLayerLocked(p, 'video', 0)) return fail('The main track is locked.');
  if (JSON.stringify(layout[index].clip.transition ?? null) === JSON.stringify(transition ?? null)) return { project: p, time_map: null };
  const videoClips = p.videoClips.map(c => c.id === clipId ? { ...c, transition } : c);
  const next = videoLayout(videoClips), delta = next[index].start - layout[index].start;
  if (Math.abs(delta) < 1e-10) return { project: placeLayers({ ...p, videoClips }), time_map: null };
  const from = layout[index - 1].start, to = layout[index].start;
  // The old transition can cover the previous scene completely, or nearly so: then there is no time
  // to stretch, and what starts with the incoming scene or later simply moves along with it.
  const shift = () => warpTimeline(p, { from, to, factor: 1, shift: delta, videoClips });
  if (to - from < 1e-6) return shift();
  const factor = (to - from + delta) / (to - from);
  if (!(factor > 0)) return fail('The transition leaves no time before the incoming scene.');
  const warped = warpTimeline(p, { from, to, factor, videoClips });
  return warped.error && (factor < 0.25 || factor > 4) ? shift() : warped;
}

function warpTimeline(p, { from, to, factor, shift, clipId, speed, videoClips }) {
  const fail = error => ({ project: p, error });
  const layout = videoLayout(p.videoClips), delta = shift ?? (to - from) * (factor - 1), epsilon = 1e-7;
  const map = shift !== undefined ? t => t < to - epsilon ? t : t + delta : t => t <= from ? t : t < to ? from + (t - from) * factor : t + delta;
  const used = new Set(Object.values(CLIP_LISTS).flatMap(key => (p[key] || []).flatMap(c => [c.id, c.linkId].filter(Boolean))));
  const fresh = base => { let id = base, i = 1; while (used.has(id)) id = `${base}-${i++}`; used.add(id); return id; };
  const records = new Map(), lists = {};
  let error;
  const slice = (track, c, start, end) => {
    if (shift !== undefined) {
      const by = map(start) - start, parts = [{ clip: by ? { ...c, start: atOrigin(c.start + by) } : c, start: start + by, end: end + by, originalStart: start, originalEnd: end }];
      records.set(c.id, parts); return parts;
    }
    // Custom clips have their own source clock too. One rate cannot express
    // a clip that crosses into and out of the retimed part of Main.
    const sourceTimed = ['video', 'overlay', 'audio', 'custom'].includes(track);
    const bounds = sourceTimed ? [start, ...[from, to].filter(t => t > start + epsilon && t < end - epsilon), end] : [start, end];
    if (bounds.length > 2 && c.enhance?.on) { error ||= `Clip ${c.id} has enhanced audio across a speed boundary. Render or split that processed sound before retiming.`; return []; }
    if (bounds.length > 2 && c.anim?.combo) { error ||= `Clip ${c.id} has a continuous combo animation across a speed boundary. Replace it with source keyframes before retiming.`; return []; }
    const parts = [];
    for (let i = 0; i + 1 < bounds.length; i++) {
      const a = bounds[i], b = bounds[i + 1], nextStart = map(a), nextEnd = map(b);
      const rate = sourceTimed ? (a >= from - epsilon && b <= to + epsilon ? factor : 1) : (nextEnd - nextStart) / (b - a);
      if (Math.abs(nextStart - a) < epsilon && Math.abs(rate - 1) < epsilon && bounds.length === 2) {
        parts.push({ clip: c, start, end, originalStart: a, originalEnd: b }); continue;
      }
      const next = { ...c, id: i ? fresh(`${c.id}-s${i}`) : c.id, ...sliceEffectTiming(c, a - start) };
      if (track === 'video' && i && c.transition?.placement === 'cut') next.transition = null;
      const nextSpeed = c.id === clipId ? speed : (c.speed || 1) / rate;
      if (sourceTimed && !c.gap && (nextSpeed < 0.25 - epsilon || nextSpeed > 4 + epsilon)) {
        error ||= `Retiming clip ${c.id} would require ${nextSpeed.toFixed(3)}x playback outside the supported 0.25–4x range.`;
      }
      if (track === 'custom') {
        Object.assign(next, { sourceIn: c.sourceIn + (a - start) * c.speed,
          duration: nextEnd - nextStart, speed: Math.max(.25, Math.min(4, nextSpeed)) });
      } else if (sourceTimed) {
        if (c.gap) Object.assign(next, { in: 0, out: nextEnd - nextStart, speed: 1 });
        else {
          Object.assign(next, { in: a === start ? c.in : c.in + (a - start) * (c.speed || 1),
            out: b === end ? c.out : c.in + (b - start) * (c.speed || 1), speed: nextSpeed });
        }
        if (c.anim) {
          const { in: enter, out: leave, ...rest } = c.anim;
          if ((enter && a > start + epsilon && a < start + (enter.duration || 0.5) - epsilon) ||
              (leave && b < end - epsilon && b > end - (leave.duration || 0.5) + epsilon)) error ||= `A speed boundary crosses clip ${c.id}'s entry or exit animation. Move the boundary outside that animation first.`;
          next.anim = { ...rest,
            ...(enter && a === start ? { in: { ...enter, duration: map(Math.min(end, start + (enter.duration || 0.5))) - map(start) } } : {}),
            ...(leave && b === end ? { out: { ...leave, duration: map(end) - map(Math.max(start, end - (leave.duration || 0.5))) } } : {}) };
        }
        const fades = sliceFades(c, a - start, b - start, end - start);
        for (const key of Object.keys(fades)) fades[key] *= rate;
        Object.assign(next, fades);
      } else {
        next.duration = nextEnd - nextStart;
        if (c.words?.length) next.words = c.words.map(w => ({ ...w, start: map(start + w.start) - nextStart, end: map(start + w.end) - nextStart }));
        for (const key of ['animIn', 'animOut']) if (c[key]?.dur) {
          const duration = c[key].dur;
          next[key] = { ...c[key], dur: key === 'animIn' ? map(Math.min(end, start + duration)) - map(start) : map(end) - map(Math.max(start, end - duration)) };
        }
      }
      if (track !== 'video') next.start = nextStart;
      parts.push({ clip: next, start: nextStart, end: nextEnd, originalStart: a, originalEnd: b });
    }
    records.set(c.id, parts);
    return parts;
  };
  lists.video = videoClips ? videoLayout(videoClips).map(l => {
    const old = layout.find(row => row.clip.id === l.clip.id);
    const item = { clip: l.clip, start: l.start, end: l.end, originalStart: old.start, originalEnd: old.end };
    records.set(l.clip.id, [item]); return item;
  }) : layout.flatMap(l => slice('video', l.clip, l.start, l.end));
  const mainLinks = new Map(videoClips ? lists.video.filter(l => l.clip.linkId).map(l => [l.clip.linkId, l]) : []);
  for (const [track, key] of Object.entries(CLIP_LISTS)) if (track !== 'video') lists[track] = (p[key] || []).flatMap(c => {
    const picture = track === 'audio' && mainLinks.get(c.linkId);
    if (!picture) return slice(track, c, c.start, c.start + freeLen(track, c));
    const start = atOrigin(picture.start + (c.linkOff || 0)), next = { ...c, start };
    const item = { clip: next, start, end: start + clipLen(next), originalStart: c.start, originalEnd: c.start + clipLen(c) };
    records.set(c.id, [item]); return [item];
  });
  if (error) return fail(error);
  for (let i = 0; i < lists.video.length; i++) {
    const item = lists.video[i], previous = lists.video[i - 1];
    const overlap = previous ? Math.max(0, previous.end - item.start) : 0;
    if (overlap > epsilon) {
      if (!item.clip.transition || item.clip.transition.type === 'none' || overlap > Math.min(item.end - item.start, previous.end - previous.start) + epsilon) return fail('The requested speed cannot preserve the adjacent transition overlap.');
      item.clip = { ...item.clip, transition: { ...item.clip.transition, duration: overlap, timelineOverlap: overlap } };
    } else if (item.clip.transition && (!previous || item.clip.transition.placement !== 'cut')) {
      item.clip = { ...item.clip, transition: null };
    }
  }
  for (const [linkId, pair] of linkPairs(p)) {
    if (!pair.pic || !pair.aud) continue;
    const pictures = records.get(pair.pic.clip.id) || [], sounds = records.get(pair.aud.clip.id) || [];
    const inOffset = pair.aud.clip.linkInOff ?? pair.aud.clip.in - pair.pic.clip.in;
    if (pictures.length !== sounds.length) return fail('A time-offset linked pair crosses different speed boundaries. Unlink that pair before retiming.');
    const assigned = new Set();
    for (let i = 0; i < pictures.length; i++) {
      const picture = pictures[i];
      const sound = sounds.find(s => !assigned.has(s) && Math.abs(s.clip.in - picture.clip.in - inOffset) < epsilon && Math.abs(s.clip.out - picture.clip.out - inOffset) < epsilon);
      if (!sound || Math.abs((sound.clip.speed || 1) - (picture.clip.speed || 1)) > epsilon) return fail('A time-offset linked pair cannot retain one shared playback rate across this speed boundary. Unlink it before retiming.');
      assigned.add(sound);
      const nextLink = i ? fresh(`${linkId}~${picture.clip.id}`) : linkId;
      picture.clip = { ...picture.clip, linkId: nextLink };
      sound.clip = { ...sound.clip, linkId: nextLink, linkOff: sound.start - picture.start, linkInOff: inOffset };
    }
  }
  const result = { ...p, markers: (p.markers || []).map(m => ({ ...m, time: map(m.time) })) };
  for (const [track, key] of Object.entries(CLIP_LISTS)) result[key] = lists[track].map(item => item.clip);
  remapMotionPins(p, result, records, map, true);
  if (p.customClips?.length) {
    try { validateCustomTimeline(result); }
    catch (err) { return fail(`Cannot retime the custom track: ${err.message}. Keep each piece at least 0.02 seconds long and within project limits.`); }
  }
  const normalized = placeLayers(result);
  for (const [track, key] of Object.entries(CLIP_LISTS)) for (const c of p[key] || []) if (clipLocked(p, track, c)) {
    const next = normalized[key].find(item => item.id === c.id);
    const before = LAYERED[track] ? { ...c, layer: c.layer ?? 0 } : c;
    if (!next || JSON.stringify(next) !== JSON.stringify(before)) return fail(`Retiming would change locked ${track} clip ${c.id}. Unlock its layer first.`);
  }
  const actual = videoLayout(normalized.videoClips);
  if (actual.length !== lists.video.length || actual.some((l, i) => Math.abs(l.start - lists.video[i].start) > epsilon || Math.abs(l.end - lists.video[i].end) > epsilon)) return fail('The requested speed cannot represent the mapped transition timing exactly.');
  return { project: normalized, time_map: { start_sec: from, end_sec: to, factor, delta_sec: delta } };
}

// A picture clip's data kept in SOURCE time (keyframes, volume keys, the motion-track path) re-expressed
// for a new source window that starts at newIn and plays at newSpeed, so each key keeps its place in the
// clip's own time. For edits that swap what the clip plays (Stabilize, a template slot filled): returns
// the patch fields to merge into the clip's update; nothing for a clip without such data.
export function retimeSourceData(clip, newIn, newSpeed = clip.speed || 1) {
  const oldIn = clip.in || 0, oldSpeed = clip.speed || 1;
  const map = (t) => newIn + ((t - oldIn) / oldSpeed) * newSpeed;
  const keys = (list) => (Array.isArray(list) ? list.map((q) => (q && Number.isFinite(q.t) ? { ...q, t: map(q.t) } : q)) : list);
  const patch = {};
  if (clip.keyframes && typeof clip.keyframes === 'object') patch.keyframes = Object.fromEntries(Object.entries(clip.keyframes).map(([k, list]) => [k, keys(list)]));
  if (Array.isArray(clip.volumeKeys)) patch.volumeKeys = keys(clip.volumeKeys);
  if (clip.track && Array.isArray(clip.track.points)) patch.track = { ...clip.track, points: keys(clip.track.points) };
  return patch;
}

function slicePin(clip, from) {
  if (!clip.pin?.to) return {};
  const offset = Number.isFinite(clip.pin.anchorOffset) ? clip.pin.anchorOffset : 0;
  return { pin: { ...clip.pin, anchorOffset: offset - from } };
}

function sliceEffectTiming(clip, from) {
  if (!from || Number.isFinite(clip.frozenEffectTime) || !(clip.effects?.length || clip.fx || clip.effectTimeOffset)) return {};
  return { effectTimeOffset: Math.max(0, (clip.effectTimeOffset || 0) + from) };
}

function splitAt(p, track, id, t, newId) {
  if (track === 'video') {
    const l = videoLayout(p.videoClips).find((x) => x.clip.id === id);
    if (!l || l.clip.gap || !validSplit(l.start, l.end, t)) return p;
    // A cut inside a transition would leave a half shorter than that transition's overlap:
    // the overlap could not be kept, and every later clip would move. Such a cut is refused.
    const next = p.videoClips[l.index + 1];
    if (t - l.start < l.trans - 1e-9 || (next && !next.gap && l.end - t < transitionDur(p.videoClips, l.index + 1) - 1e-9)) return p;
    const from = t - l.start, length = l.end - l.start;
    const cut = l.clip.in + from * (l.clip.speed || 1);
    const list = [];
    p.videoClips.forEach((c) => {
      if (c.id !== id) return list.push(c);
      list.push({ ...c, out: cut, anim: sliceAnim(c.anim, 0, from, length), ...sliceFades(c, 0, from, length) },
        { ...c, id: newId, in: cut, transition: null, anim: sliceAnim(c.anim, from, length, length),
          ...sliceFades(c, from, length, length), ...sliceEffectTiming(c, from), ...slicePin(c, from) });
    });
    // The transitions on both sides keep their overlap: the shorter halves must not re-clamp
    // them (which would move every later clip).
    const nextProject = { ...p, videoClips: keepOverlaps(p.videoClips, list) };
    return l.clip.track?.points?.length ? followSplitPins(nextProject, id, newId) : nextProject;
  }
  if (track === 'audio') {
    const c = p.audioClips.find((x) => x.id === id);
    const len = c ? freeLen('audio', c) : 0;
    if (!c || !validSplit(c.start, c.start + len, t)) return p;
    const cut = c.in + (t - c.start) * (c.speed || 1);
    return {
      ...p,
      audioClips: p.audioClips.flatMap((x) => (x.id !== id ? [x] : [
        { ...x, out: cut, ...sliceFades(x, 0, t - c.start, len) },
        { ...x, id: newId, start: t, in: cut, ...sliceFades(x, t - c.start, len, len) },
      ])),
    };
  }
  if (track === 'overlay') {
    const c = p.overlayClips.find((x) => x.id === id);
    const len = c ? freeLen('overlay', c) : 0;
    if (!c || !validSplit(c.start, c.start + len, t)) return p;
    const from = t - c.start, cut = c.in + from * (c.speed || 1);
    const nextProject = {
      ...p,
      overlayClips: p.overlayClips.flatMap((x) => (x.id !== id ? [x]
        : [{ ...x, out: cut, anim: sliceAnim(x.anim, 0, from, len), ...sliceFades(x, 0, from, len) },
          { ...x, id: newId, start: t, in: cut, anim: sliceAnim(x.anim, from, len, len),
            ...sliceFades(x, from, len, len), ...sliceEffectTiming(x, from), ...slicePin(x, from) }])),
    };
    return c.track?.points?.length ? followSplitPins(nextProject, id, newId) : nextProject;
  }
  if (track === 'text' || track === 'effect') {
    const key = TRACKS[track];
    const c = p[key].find((x) => x.id === id);
    if (!c || !validSplit(c.start, c.start + c.duration, t)) return p;
    const halves = splitTimed(c, t, newId);
    if (halves.length < 2) return p; // a caption whose words all fall on one side is not split
    if (track === 'effect') Object.assign(halves[1], sliceEffectTiming(c, t - c.start));
    if (track === 'text') {
      const cut = t - c.start;
      Object.assign(halves[0], sliceTitleMotion(c, 0, cut));
      Object.assign(halves[1], sliceTitleMotion(c, cut, c.duration), slicePin(c, cut));
    }
    return {
      ...p,
      [key]: p[key].flatMap((x) => (x.id !== id ? [x] : halves)),
    };
  }
  return p;
}

// Split both sources at the same position within their linked windows. A mic
// linked with a timeline offset reaches that position at a different time.
function splitLinked(p, track, id, t, newId) {
  const out = splitAt(p, track, id, t, newId);
  if (out === p) return out;
  const source = findClipIn(p, track, id);
  const partner = findLinkPartner(p, source);
  if (!partner) return out;
  if ((track === 'audio') === (partner.track === 'audio')) return p;
  const audio = track === 'audio' ? source : partner.clip;
  const offset = audio.linkOff || 0;
  const partnerTime = track === 'audio' ? t - offset : t + offset;
  const partnerNewId = `${newId}~l`;
  if (Object.keys(CLIP_LISTS).some(lane => findClipIn(p, lane, partnerNewId))) return p;
  const both = splitAt(out, partner.track, partner.clip.id, partnerTime, partnerNewId);
  if (both === out) return p;
  const linkId = `${source.linkId}~${newId}`;
  const linked = mapClip(both, track, newId, (c) => ({ ...c, linkId }));
  return mapClip(linked, partner.track, partnerNewId, (c) => ({ ...c, linkId }));
}

function trimAtPlayhead(p, { track, id, t, side, newId }) {
  const source = findClipIn(p, track, id);
  if (!source) return p;
  const trimLeft = side === 'left';
  if (track === 'text' && source.words?.length) {
    const head = t - source.start, tail = source.duration - head;
    if (!validSplit(source.start, source.start + source.duration, t)) return p;
    // Trimming needs words in the retained range. The discarded range can
    // be entirely silent, so it does not need to be a valid split piece.
    const next = trimClip(p, { track, id, edge: side, delta: trimLeft ? head : tail });
    return trimLeft && next !== p ? mapClip(next, track, id, c => ({ ...c, id: newId })) : next;
  }
  const partner = findLinkPartner(p, source);
  let split = splitLinked(p, track, id, t, newId);
  if (split === p) return p;
  const fromSound = track === 'audio' && !!partner;
  const target = fromSound ? partner : { track, clip: source };
  const targetRightId = fromSound ? `${newId}~l` : newId;
  // With Magnet off, the split already accounted for the removed overlap
  // and the retained shot must leave a gap at the old cut.
  if (trimLeft && target.track === 'video' && p.magnet.video && target.clip.transition) {
    split = mapClip(split, 'video', targetRightId, c => ({ ...c, transition: target.clip.transition }));
  }
  const deletion = { type: 'delete', track: target.track, id: trimLeft ? target.clip.id : targetRightId };
  if (!partner) return reduceProject(split, deletion);
  const sound = fromSound ? source : partner.clip;
  const soundRightId = fromSound ? newId : `${newId}~l`;
  const removedSound = trimLeft ? sound.id : soundRightId;
  // Only the picture's magnet controls the pair. Discarding its sound half
  // must not ripple unrelated audio on that layer.
  split = { ...split, audioClips: split.audioClips.filter(c => c.id !== removedSound) };
  const result = reduceProject(split, deletion);
  const keptPicture = findClipIn(result, target.track, trimLeft ? targetRightId : target.clip.id);
  if (!keptPicture) return p;
  const keptStart = picStart(result, target.track, keptPicture);
  return mapClip(result, 'audio', trimLeft ? soundRightId : sound.id, c => ({ ...c, start: atOrigin(keptStart + (c.linkOff || 0)) }));
}

const CLIP_LISTS = { custom:'customClips', video: 'videoClips', overlay: 'overlayClips', text: 'textClips', audio: 'audioClips', effect: 'effectClips' };
export function findClipIn(p, track, id) {
  const key = CLIP_LISTS[track];
  return key ? (p[key] || []).find((c) => c.id === id) : undefined;
}
// The other member of a clip's link pair (a picture clip in video/overlay <-> an audio clip).
export function findLinkPartner(p, clip) {
  if (!clip || !clip.linkId) return null;
  for (const track of ['video', 'overlay', 'audio']) {
    const c = (p[CLIP_LISTS[track]] || []).find((x) => x.id !== clip.id && x.linkId === clip.linkId);
    if (c) return { track, clip: c };
  }
  return null;
}
// "Link clips": one batch that links a picture clip and a sound clip into a synced pair, the
// sound's offsets taken from the current positions and its speed / window matched to the
// picture. A linked sound may not read past its file, and the pair shares one window: when
// the sound has less left than the picture is long, both end where the sound's file ends.
// null when the two cannot form a pair.
export function linkPairBatch(p, pic, aud, linkId) {
  const pc = findClipIn(p, pic.track, pic.id), ac = findClipIn(p, 'audio', aud.id);
  if (!pc || !ac || pc.gap || pc.linkId || ac.linkId || aud.track !== 'audio' || !['video', 'overlay'].includes(pic.track)) return null;
  const vStart = pic.track === 'video' ? videoLayout(p.videoClips).find((l) => l.clip.id === pc.id)?.start ?? 0 : pc.start;
  const dur = p.media.find((m) => m.id === ac.mediaId)?.duration;
  const full = pc.out - pc.in, len = Number.isFinite(dur) ? Math.min(full, dur - ac.in) : full;
  if (!(len > 0)) return null;
  return { type: 'batch', actions: [
    { type: 'update', track: pic.track, id: pc.id, patch: { linkId, ...(len < full ? { out: pc.in + len } : {}) } },
    { type: 'update', track: 'audio', id: ac.id, patch: { linkId, linkOff: ac.start - vStart, linkInOff: ac.in - pc.in, speed: pc.speed || 1, out: ac.in + len } },
  ] };
}
function mapClip(p, track, id, fn) {
  const key = CLIP_LISTS[track];
  if (!key) return p;
  return { ...p, [key]: p[key].map((c) => (c.id === id ? fn(c) : c)) };
}

// Splits a text clip at timeline time t. Caption words go to the half they are spoken in: a word
// straddling the cut goes to the side holding more of it, never to both. When one half would be
// left without words it returns the clip alone (no split).
function splitTimed(x, t, newId) {
  const cut = t - x.start;
  const a = { ...x, duration: cut };
  const b = { ...x, id: newId, start: t, duration: x.duration - cut };
  if (x.words && x.words.length) {
    const [left, right] = partitionWords(x.words, [[0, cut], [cut, x.duration]]);
    if (!left.length || !right.length) return [x];
    Object.assign(a, cropWordTiming(x, 0, cut, left));
    Object.assign(b, cropWordTiming(x, cut, x.duration, right));
  }
  return [a, b];
}

// ---- Lock enforcement (Stage B) ----
// A locked layer's clips cannot be edited at all. The guard lives HERE, at the dispatch
// layer, so every path — pointer drags, menus, shortcuts, the assistant — is blocked the
// same way, not just the visible buttons. It returns true when the action must not run.
// Undo / redo are handled before this is consulted: restoring an earlier project always
// works, locked or not.
export function actionLocked(p, a) {
  const clipOf = (track, id) => findClipIn(p, track, id);
  switch (a.type) {
    case 'appendCaptionTrack': return a.layer!==layerCount(p,'text')||isLayerLocked(p,'text',a.layer);
    case 'replaceCaptionCues': return !Array.isArray(a.ids) || !Array.isArray(a.clips)
      || a.ids.some(id => clipLocked(p, 'text', clipOf('text', id)))
      || a.clips.some(c => !c || typeof c !== 'object' || isLayerLocked(p, 'text', layerOf(c)));
    case 'batch': {
      if (!Array.isArray(a.actions) || a.actions.length > 512 || a.actions.some(x => !x || x.type === 'batch')) return true;
      let current = p;
      for (const action of a.actions) {
        if (actionLocked(current, action)) return true;
        current = reduceProject(current, action);
      }
      return false;
    }
    case 'insertAudioClip': return isLayerLocked(p, 'audio', layerOf(a.clip));
    case 'update':
      // A move onto another layer is also refused when THAT layer is locked.
      return clipLocked(p, a.track, clipOf(a.track, a.id))
        || (a.patch?.layer !== undefined && LAYERED[a.track] && isLayerLocked(p, a.track, a.patch.layer));
    case 'updateMany': return a.updates.some(u => actionLocked(p, { ...u, type: 'update' }));
    case 'duplicate':
    case 'split':
    case 'trimAtPlayhead': {
      // Both halves of a linked pair are cut, so a locked partner refuses the split too.
      const clip = clipOf(a.track, a.id), partner = findLinkPartner(p, clip);
      return clipLocked(p, a.track, clip) || !!(partner && clipLocked(p, partner.track, partner.clip));
    }
    case 'delete': return clipLocked(p, a.track, clipOf(a.track, a.id));
    case 'setMagnet':
      // Turning the main-track magnet on removes its gaps.
      return a.track === 'video' && !!a.on && !p.magnet?.video && p.videoClips.some((c) => c.gap) && isLayerLocked(p, 'video', 0);
    case 'removeSrtCaptions': return p.textClips.some((c) => c.source === 'srt' && clipLocked(p, 'text', c));
    case 'styleSrtCaptions': return p.textClips.some((c) => c.source === 'srt' && clipLocked(p, 'text', c));
    case 'styleCaptions': {
      const like = a.of === undefined ? null : p.textClips.find((c) => c.id === a.of && c.caption);
      return p.textClips.some((c) => c.caption && (!like || captionGroup(c) === captionGroup(like)) && clipLocked(p, 'text', c));
    }
    case 'trimClip': return clipLocked(p, a.track, clipOf(a.track, a.id));
    case 'paste': {
      if (a.track === 'video') return isLayerLocked(p, 'video', 0);
      return isLayerLocked(p, a.track, layerOf(a.clip || {}));
    }
    case 'extendVideoTo': return isLayerLocked(p,'video',0);
    case 'preparedPluginClips': return pluginArraysLocked(p,a.token);
    case 'moveVideo': return isLayerLocked(p, 'video', 0);
    case 'moveToOverlay': return isLayerLocked(p, 'video', 0);
    case 'moveToMain': return clipLocked(p, 'overlay', clipOf('overlay', a.id)) || isLayerLocked(p, 'video', 0);
    case 'extractAudio': return clipLocked(p, a.track, clipOf(a.track, a.id));
    case 'cutRanges':
    case 'retimeVideo':
    case 'retimeTransition': return isLayerLocked(p, 'video', 0);
    case 'removeEffect': {
      const { track, clipId } = parseEffectKey(a.id);
      return clipLocked(p, track, clipOf(track, clipId));
    }
    case 'removeLayer': return isLayerLocked(p, a.track, a.layer);
    case 'deleteLayer': return a.track !== 'video' && isLayerLocked(p, a.track, a.layer);
    case 'setCaptions':
      // Replaces the auto captions wherever they sit (the cues the reducer keeps aside: see
      // CAPTIONS_KEPT), then adds the new ones on layer 0.
      return isLayerLocked(p, 'text', 0) || p.textClips.some((c) => c.caption && !CAPTIONS_KEPT.has(c.source) && clipLocked(p, 'text', c));
    case 'importSrtCaptions': return isLayerLocked(p, 'text', 0);
    case 'addEffectClip': return isLayerLocked(p, 'effect', 0);
    case 'insertAudioClip': return isLayerLocked(p, 'audio', layerOf(a.clip || {}));
    case 'addToTimeline': {
      const m = p.media.find((x) => x.id === a.mediaId);
      return !!m && !a.audioOnly && m.type !== 'audio' && isLayerLocked(p, 'video', 0);
    }
    case 'addMedia':
      return false; // library-level operation with its own confirmation
    case 'removeMedia':
      // Deleting an item deletes every clip that uses it — refused while any of those
      // clips sits on a locked layer (the library flow names the layer to the user).
      return !!lockedMediaUse(p, a.id);
    default: return false;
  }
}

// Adds whose landing layer is only known after placeLayers has run (a clip dropped on a
// full layer is bumped to the next free one) are checked against the RESULT: if the new
// clip ended up on a locked layer, the whole action is reverted.
const PLACEMENT_CHECKED = { addToTimeline: 'clipId', addOverlayClip: 'clipId', addText: 'clipId', moveToOverlay: 'id', extractAudio: 'newId' };
function placementBlocked(before, after, a) {
  if (a.type === 'pasteSelection') return a.items.some(item => clipLocked(after, item.track, findClipIn(after, item.track, item.newId)));
  const idKey = PLACEMENT_CHECKED[a.type];
  if (!idKey || after === before) return false;
  const id = a[idKey];
  for (const track of ['video', 'overlay', 'text', 'audio']) {
    const c = findClipIn(after, track, id);
    if (c) return clipLocked(after, track, c);
  }
  return false;
}

// ---- Link sync (Detach audio pairs) ----
// A linked pair shares clip.linkId; the audio clip also carries linkOff (its start minus
// the picture clip's timeline start) and linkInOff (its source in-point minus the picture
// clip's). After ANY action, the side that did not change is rewritten from the side that
// did — so the pair selects / moves / trims / speeds together no matter which handle the
// user (or a split, or a reorder) touched. Runs inside historyReducer so every edit path
// is covered; returns the input object untouched when every invariant already holds.
function picStart(p, track, clip) {
  if (track === 'video') {
    const l = videoLayout(p.videoClips).find((x) => x.clip.id === clip.id);
    return l ? l.start : null;
  }
  return clip.start;
}
function linkPairs(p) {
  const byId = new Map();
  for (const track of ['video', 'overlay', 'audio']) {
    for (const c of p[CLIP_LISTS[track]] || []) {
      if (!c.linkId) continue;
      const pair = byId.get(c.linkId) || {};
      if (track === 'audio') pair.aud = { track, clip: c };
      else pair.pic = { track, clip: c };
      byId.set(c.linkId, pair);
    }
  }
  return byId;
}
// Main-track starts of one project, computed once per call (the layout is O(clips), and a
// project with many linked pieces would otherwise lay the track out several times per pair).
function picStarts(p) {
  let starts = null;
  return (track, clip) => {
    if (track !== 'video') return clip.start;
    if (!starts) { starts = new Map(); for (const l of videoLayout(p.videoClips)) starts.set(l.clip.id, l.start); }
    return starts.has(clip.id) ? starts.get(clip.id) : null;
  };
}

// An edit must never leave a free-track clip starting before 0 (the export cannot delay a sound
// by a negative time), nor either member of a linked pair reading outside its file.
// A detached WAV can be shorter than its picture, or a mic can have more handles.
// Older projects may already break this; only a newly introduced or worsened breach is refused.
// A file's probed length can fall a few milliseconds short of the range it was rendered for
// (whole samples, container rounding): reading that far past its end is not a breach.
export const LINK_FILE_SLACK = 0.005;
function outOfBounds(before, next) {
  let media = null;
  for (const key of ['videoClips', 'overlayClips', 'audioClips', 'textClips', 'effectClips']) {
    if (next[key] === before[key]) continue;
    const old = new Map((before[key] || []).map((c) => [c.id, c]));
    for (const c of next[key] || []) {
      const o = old.get(c.id);
      if (key !== 'videoClips' && c.start < -1e-6 && !(o && o.start <= c.start + 1e-9)) return true;
      if (!c.linkId || !c.mediaId) continue;
      const sameFile = o && o.mediaId === c.mediaId;
      if (sameFile && o.in === c.in && o.out === c.out) continue;
      if (c.in < -1e-6 && !(sameFile && o.in <= c.in + 1e-9)) return true;
      media ||= new Map(next.media.map((m) => [m.id, m]));
      const source = media.get(c.mediaId);
      if (source?.type === 'image' || !Number.isFinite(source?.duration)) continue;
      if (c.out > source.duration + LINK_FILE_SLACK && !(sameFile && o.out >= c.out - 1e-9)) return true;
    }
  }
  return false;
}

// Keep each detached WAV's captured mix aligned with subsequent changes to
// its picture's transition. Unlinked WAVs retain their last edited envelope.
function syncDetachedTransitions(prev, next) {
  const before = prev.videoClips, after = next.videoClips;
  if (before === after || (before.length === after.length && before.every((a, i) => {
    const b = after[i];
    return a === b || (a.id === b.id && a.mediaId === b.mediaId && a.linkId === b.linkId
      && a.in === b.in && a.out === b.out && a.speed === b.speed && a.transition === b.transition
      && a.enhance?.on === b.enhance?.on);
  }))) return next;
  const files = new Map(next.media.filter(m => m.origin === 'detach').map(m => [m.id, m]));
  if (!next.audioClips.some(c => c.linkId && files.has(c.mediaId))) return next;
  const edges = p => {
    const rows = videoLayout(projectTransitionHandles(p).videoClips);
    return new Map(rows.filter(row => row.clip.linkId).map(row => [row.clip.linkId, {
      fadeIn: row.trans, fadeOut: rows[row.index + 1]?.trans || 0,
      head: row.clip.renderHandles?.before || 0, tail: row.clip.renderHandles?.after || 0,
    }]));
  };
  const old = edges(prev), current = edges(next);
  const flat = { fadeIn: 0, fadeOut: 0, head: 0, tail: 0 };
  const prior = new Set(prev.audioClips.filter(c => c.linkId).map(c => c.linkId));
  let changed = false, blocked = false;
  const audioClips = next.audioClips.map(c => {
    const file = files.get(c.mediaId);
    if (!file || !prior.has(c.linkId) || c.linkOff) return c;
    const was = old.get(c.linkId) || flat, now = current.get(c.linkId) || flat;
    const enter = was.fadeIn !== now.fadeIn || was.head !== now.head;
    const leave = was.fadeOut !== now.fadeOut || was.tail !== now.tail;
    if (!enter && !leave) return c;
    if (isLayerLocked(next, 'audio', layerOf(c))) { blocked = true; return c; }
    changed = true;
    const sound = { ...c }, speed = c.speed || 1, saved = c.detachedAudioHandles;
    const h = { in: c.in, out: c.out,
      fileStart: saved && Math.abs(c.in - saved.in) < 1e-8 ? saved.fileStart || 0 : c.in,
      fileEnd: saved && Math.abs(c.out - saved.out) < 1e-8 ? saved.fileEnd : c.out };
    if (enter) {
      sound.transitionFadeIn = now.fadeIn;
      sound.transitionFadeInOffset = now.head;
      h.in = c.in;
      h.fileStart = Math.max(0, c.in - now.head * speed);
    }
    if (leave) {
      sound.transitionFadeOut = now.fadeOut;
      sound.transitionFadeOutOffset = now.tail;
      h.out = c.out;
      h.fileEnd = Math.max(c.out, Math.min(file.duration ?? c.out, c.out + now.tail * speed));
    }
    if (h.fileStart < h.in || h.fileEnd > h.out) sound.detachedAudioHandles = h;
    else delete sound.detachedAudioHandles;
    if (c.handleTiming) {
      sound.handleTiming = { ...c.handleTiming };
      if (enter) delete sound.handleTiming.transitionFadeIn;
      if (leave) delete sound.handleTiming.transitionFadeOut;
    }
    return sound;
  });
  if (blocked) return prev;
  return changed ? { ...next, audioClips } : next;
}

function syncLinked(prev, next, preservedLinks, preserveTrimTiming) {
  const before = linkPairs(prev);
  const after = linkPairs(next);
  if (!before.size && !after.size) return next;
  const prevStart = picStarts(prev), nextStart = picStarts(next);
  let out = next;
  const put = (track, id, patch) => { out = mapClip(out, track, id, (c) => ({ ...c, ...patch })); };
  for (const [linkId, pair] of after) {
    // Complete host-planned pairs already preserve their source windows and
    // offsets. Re-deriving them here can introduce floating-point source drift.
    if (preservedLinks?.has(linkId)) continue;
    const was = before.get(linkId);
    if (!pair.pic || !pair.aud) {
      // A member was deleted: the survivor becomes a normal, independent clip — but only
      // when the pair was complete before (a pair being built by Detach must survive its
      // own intermediate steps).
      if (was && was.pic && was.aud) {
        const s = pair.pic || pair.aud;
        // Unlinking writes the surviving clip too. Do not silently change a
        // locked partner when a clip or an entire layer disappears.
        if (clipLocked(next, s.track, s.clip)) return prev;
        put(s.track, s.clip.id, { linkId: undefined, linkOff: undefined, linkInOff: undefined });
      }
      continue;
    }
    if (!was || !was.pic || !was.aud) continue; // a pair created by this action: already consistent
    const v = pair.pic.clip;
    const au = pair.aud.clip;
    const pv = was.pic.clip;
    const pa = was.aud.clip;
    const num = (c, f) => (f === 'speed' ? c.speed || 1 : c[f] || 0);
    const vChanged = ['in', 'out', 'speed'].some((f) => num(v, f) !== num(pv, f))
      || Math.abs(prevStart(was.pic.track, pv) - nextStart(pair.pic.track, v)) > 1e-9;
    const aChanged = ['in', 'out', 'speed', 'start'].some((f) => num(au, f) !== num(pa, f));
    if (vChanged) {
      const want = {
        start: atOrigin(nextStart(pair.pic.track, v) + (au.linkOff || 0)),
        in: atOrigin(v.in + (au.linkInOff || 0)),
        out: v.out + (au.linkInOff || 0),
        speed: v.speed || 1,
      };
      const patch = {};
      for (const f of ['start', 'in', 'out', 'speed']) if (num(au, f) !== want[f]) patch[f] = want[f];
      if (Object.keys(patch).length && !isLayerLocked(next, 'audio', layerOf(au))) {
        if (preserveTrimTiming) Object.assign(patch, trimmedTiming(au, want));
        put('audio', au.id, patch);
      }
    } else if (aChanged) {
      const patch = {};
      const wantIn = atOrigin(au.in - (au.linkInOff || 0));
      const wantOut = au.out - (au.linkInOff || 0);
      if ((v.in || 0) !== wantIn) patch.in = wantIn;
      if ((v.out || 0) !== wantOut) patch.out = wantOut;
      if ((v.speed || 1) !== (au.speed || 1)) patch.speed = au.speed || 1;
      // The main track's start is positional, so a start change can only flow picture-wards
      // for overlay partners; for video partners it is the picture that leads.
      if (pair.pic.track === 'overlay') {
        const wantStart = atOrigin(au.start - (au.linkOff || 0));
        if ((v.start || 0) !== wantStart) patch.start = wantStart;
      }
      if (Object.keys(patch).length && !clipLocked(next, pair.pic.track, v)) {
        if (preserveTrimTiming) Object.assign(patch, trimmedTiming(v, { in: wantIn, out: wantOut }));
        put(pair.pic.track, v.id, patch);
      }
    }
  }
  return syncDetachedTransitions(prev, out);
}

// Layer state across undo / redo: toggles are not undoable, so the CURRENT states are
// carried over the restored project — but when the undone action was a layer permutation
// (reorder / duplicate / delete layer), the states must follow their LAYERS, not stick to
// the indices. The permutation is read off the clips themselves (each clip id's layer in
// the current project vs in the restored one); when it is consistent for a track, the
// carried keys of that track are remapped through it. (A state entry dropped by deleting
// its layer is not resurrected — toggles made after the snapshot always win.)
function followLayerState(cur, restored) {
  let out = { ...cur.layerState };
  for (const track of Object.keys(LAYERED)) {
    // Structural layer reducers replace this lane's names map even when empty.
    // Moving individual clips leaves track identity and its toggles unchanged.
    if(cur.layerNames?.[track]===restored.layerNames?.[track])continue;
    const key = LAYERED[track];
    const curById = new Map((cur[key] || []).map((c) => [c.id, layerOf(c)]));
    const map = new Map(); // current layer -> restored layer
    let consistent = true;
    for (const c of restored[key] || []) {
      const lc = curById.get(c.id);
      if (lc === undefined) continue;
      const lr = layerOf(c);
      if (map.has(lc) && map.get(lc) !== lr) { consistent = false; break; }
      map.set(lc, lr);
    }
    if (!consistent || !map.size) continue;
    const prefix = `${track}:`;
    const next = {};
    for (const [k, v] of Object.entries(out)) {
      if (!k.startsWith(prefix)) { next[k] = v; continue; }
      const l = Number(k.slice(prefix.length));
      next[layerKey(track, map.has(l) ? map.get(l) : l)] = v;
    }
    out = next;
  }
  // An appended layer disappears on Undo. Its later toggles cannot survive as
  // invisible locks on a future layer with the same numeric position.
  for(const key of Object.keys(out)){const [track,raw]=key.split(':');if(LAYERED[track]&&Number(raw)>=layerCount(restored,track))delete out[key];}
  // Translation creates a hidden layer as part of its document edit. Its initial
  // state follows the layer's existence, without changing toggles on old layers.
  for(const clip of cur.textClips||[])if((clip.source==='plugin-translation'||clip.source==='extension'&&clip.captionTrackCreated===true)&&layerOf(clip)>=layerCount(restored,'text'))delete out[layerKey('text',layerOf(clip))];
  for(const clip of restored.textClips||[])if((clip.source==='plugin-translation'||clip.source==='extension'&&clip.captionTrackCreated===true)&&layerOf(clip)>=layerCount(cur,'text')){
    const key=layerKey('text',layerOf(clip));if(restored.layerState?.[key])out[key]=restored.layerState[key];
  }
  return out;
}

const withLiveToggles = (cur, restored) => ({ ...restored, layerState: followLayerState(cur, restored),
  ...(cur.followMain !== restored.followMain ? { followMain: cur.followMain } : {}) });

// History wrapper. Actions with `transient: true` (e.g. live drag updates) don't push undo steps;
// a 'commit' action records the state captured at drag start.
// Background thumbnails/waveforms arrive by file path; patch them into every history state so
// undo/redo never brings back a media item without its visuals.
function patchVisuals(p, a, mediaCache) {
  const target = a.graphicTarget;
  if (target && (p.id !== target.projectId || p.width !== target.width || p.height !== target.height || p.fps !== target.fps)) return p;
  const matches = m => m.path === a.path && (!target || m.id === target.id && m.graphic === target.recipe);
  let media = mediaCache.get(p.media);
  if (!media) {
    media = p.media.some(matches)
      ? p.media.map(m => matches(m) ? { ...m, ...a.patch, ...(target ? { name: m.name } : {}) } : m) : p.media;
    mediaCache.set(p.media, media);
  }
  return media === p.media ? p : { ...p, media };
}

function finishAgentEdit(state, interruption) {
  const { agentEdit, ...rest } = state;
  if (!agentEdit) return state;
  const cause = interruption ? { agentInterruption: { token: agentEdit.token, action: interruption.type, ...(interruption.track ? { track: interruption.track } : {}), fields: Object.keys(interruption.patch || {}) } } : {};
  if (!agentEdit.steps.length) return { ...rest, ...cause, future: agentEdit.future };
  // A press held across the commit restarts its gesture here: the edit is one Undo step of its own.
  return { ...rest, ...cause, past: [...state.past, agentEdit.base].slice(-100), future: [], ...(state.gestureStart ? { gestureStart: state.present } : {}) };
}

const preparedActions = new WeakMap();
// A preflight result can be consumed only with its exact project and action.
// The private token survives the owner's agentToken wrapper; JSON/tool inputs
// cannot forge it. A concurrent edit/lock change falls back to normal guards.
export function prepareProjectAction(project, action) {
  const next = historyReducer({ past: [], present: project, future: [] }, action, true).present;
  const token = {};
  preparedActions.set(token, { base: project, next, action });
  return { project: next, action: { ...action, preparedAction: token } };
}

// CraftAI can save a message in the same React render as its edit. This is
// the only allowed difference. Retain that message and all cut lineage.
function sameDocument(a, b) {
  return a === b || !!a && !!b && [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .every(key => key === 'craftAI' || a[key] === b[key]);
}
function preparedStep(base, action) {
  const step = action.preparedAction && preparedActions.get(action.preparedAction);
  if (!step || !Object.keys(step.action).every(key => step.action[key] === action[key])
    || !Object.keys(action).every(key => key === 'preparedAction' || key === 'agentToken' || Object.hasOwn(step.action, key))) return null;
  if (step.base === base) return step;
  if (!action.agentToken || !sameDocument(step.base, base)) return null;
  const next = step.next === step.base ? base : { ...step.next, craftAI: base.craftAI };
  const origins = cutOrigins(step.next);
  if (origins) cutPieceOrigins.set(next, origins);
  return { ...step, base, next };
}

// Consume a chain of real, preflighted steps. Replaying them as a reducer
// batch would lose intermediate ripple/link/coverage rules and mint new IDs.
// Only a private token for this exact base can install the resulting snapshot.
export function planTimelineEdits(base) {
  let project = base;
  return {
    get project() { return project; },
    apply(action) {
      const step = preparedStep(project, action);
      if (!step || action.agentToken || action.type === 'applyTimelineEdits') throw Error('Invalid or stale timeline step.');
      project = step.next;
    },
    finish() {
      const action = { type: 'applyTimelineEdits' }, preparedAction = {};
      preparedActions.set(preparedAction, { base, next: project, action });
      return { ...action, preparedAction };
    },
  };
}

// An import can cross several lanes. Simulate each placement with all normal
// lock, ripple, coverage and linking rules, then commit the exact result once.
const mediaImportPlans = new WeakMap();
export function planMediaImport(base) {
  let project = base;
  const actions = [];
  return {
    get project() { return project; },
    apply(action) {
      if (!['addMedia', 'addToTimeline', 'addOverlayClip', 'update'].includes(action.type)) throw Error('Invalid media import action.');
      if (actionLocked(project, action)) throw Error('The requested edit is blocked by a locked layer. Unlock it first.');
      const before = project;
      // Placed whole and then cut to its range: what follows Main moves twice and ends where it belongs.
      project = prepareProjectAction(project, { ...action, coverExport: true, followMain: 'shift' }).project;
      if (before === project && action.type !== 'update') throw Error('Could not import this selection onto the requested layers.');
      actions.push(action);
    },
    finish() {
      const plan = {};
      mediaImportPlans.set(plan, { base, project });
      return { type: 'applyMediaImport', plan, actions };
    },
  };
}

// Only trusted host planning can mint these tokens; plugin-authored actions cannot.
const pluginEditPlans=new WeakMap(),pluginClipArrays=new WeakMap(),pluginUndoPlans=new WeakMap();
export function prepareExtensionUndo(history,verify,source){const token={};pluginUndoPlans.set(token,{history,verify,source});return {type:'pluginHistoryUndo',token};}
export const pluginEditsApplied=(history,action)=>!!action?.token&&!!history?.pluginEditReceipts?.includes(action.token);
// Only the renderer's validated extension planner receives this function. Public
// extension requests contain operations, never reducer actions or plan tokens.
export function prepareExtensionCommit(history,next,verify,agentToken,source){
 const token={};pluginEditPlans.set(token,{base:history.present,next,history,actions:[],verify,source});
 return {type:'pluginClipEdits',base:history.present,token,...(agentToken?{agentToken}:{})};
}
// Range edits preserve the timeline clock. They never call the UI's magnet/gap
// normalizer or linked-edit helpers. All new IDs are host-owned and private.
function planPluginMainRange(main,id,op,allocateId){
 const before=videoLayout(main),hit=before.find(l=>l.clip.id===id);
 if(!hit||hit.clip.gap)throw Error('Invalid main edit target.');
 const {clip,index,start,end}=hit,length=end-start,speed=clip.speed||1,next=main[index+1];
 const from=op.type==='split'?0:op.start_sec-start,to=op.type==='split'?length:op.end_sec-start;
 const epsilon=1e-8;
 if(op.type==='trim-main'&&(from<-epsilon||to>length+epsilon||to-from<MIN_CLIP-1e-9))throw Error('Main trim must crop the current clip range without extension.');
 if(op.type==='trim-main'&&Math.abs(from)<epsilon&&Math.abs(to-length)<epsilon)return main;
 const cut=op.at_sec-start;
 if(op.type==='split'&&(cut<MIN_CLIP-1e-9||length-cut<MIN_CLIP-1e-9))throw Error('Both split halves must retain at least 0.1 seconds.');
 const hasTransition=c=>!!c?.transition&&c.transition.type!=='none';
 if(op.transitions==='reject'&&(hasTransition(clip)||hasTransition(next)))throw Error('Main edit touches an incoming or outgoing transition. Choose preserve-overlap explicitly.');
 const incoming=hit.trans,outgoing=transitionDur(main,index+1);
 const head=Math.max(0,from),tail=Math.max(0,length-to);
 const keptIn=op.type==='split'?incoming:Math.max(0,incoming-head),keptOut=op.type==='split'?outgoing:Math.max(0,outgoing-tail);
 const leftLength=op.type==='split'?cut:to-from,rightLength=op.type==='split'?length-cut:to-from;
 if(keptIn>leftLength+epsilon||keptOut>rightLength+epsilon)throw Error('Main edit would cut inside a retained transition overlap.');
 let sourceIndex=index,successorIndex;const list=[...main],expected=new Map();
 if(op.type==='split'){
  const sourceCut=clip.in+cut*speed,rightId=allocateId();
  const left={...clip,out:sourceCut,anim:sliceAnim(clip.anim,0,cut,length),...sliceFades(clip,0,cut,length)};
  const right={...clip,id:rightId,in:sourceCut,transition:null,anim:sliceAnim(clip.anim,cut,length,length),...sliceFades(clip,cut,length,length),...sliceEffectTiming(clip,cut)};
  list.splice(index,1,left,right);successorIndex=index+2;
  expected.set(id,{start,end:op.at_sec});expected.set(rightId,{start:op.at_sec,end});
 }else{
  const patch={in:clip.in+head*speed,out:clip.in+Math.min(length,to)*speed,...sliceFades(clip,head,Math.min(length,to),length),...sliceEffectTiming(clip,head)};
  if(clip.anim)patch.anim=sliceAnim(clip.anim,head,length-tail,length);
  const replacement=[],headGap=Math.max(0,head-incoming),tailGap=Math.max(0,tail-outgoing);
  if(headGap>epsilon){replacement.push(newGap(allocateId(),headGap));sourceIndex++;}
  replacement.push({...clip,...patch});
  if(tailGap>epsilon)replacement.push(newGap(allocateId(),tailGap));
  list.splice(index,1,...replacement);successorIndex=index+replacement.length;
  expected.set(id,{start:start+head,end:end-tail});
 }
 const retain=(at,oldOverlap,wanted,clearDormant=false)=>{
  const c=list[at];if(!hasTransition(c))return;
  if(wanted<=epsilon){if(oldOverlap>epsilon||clearDormant)list[at]={...c,transition:null};return;}
  if(Math.abs(transitionDur(list,at)-wanted)>epsilon)list[at]={...c,transition:{...c.transition,timelineOverlap:wanted,...(wanted<oldOverlap-epsilon?{duration:wanted}:{})}};
 };
 retain(sourceIndex,incoming,keptIn,op.type==='trim-main'&&index===0&&sourceIndex!==0);
 if(next)retain(successorIndex,outgoing,keptOut);
 const after=videoLayout(list),byId=new Map(after.map(l=>[l.clip.id,l]));
 for(const l of before){const wanted=expected.get(l.clip.id)||l,actual=byId.get(l.clip.id);if(!actual||Math.abs(actual.start-wanted.start)>epsilon||Math.abs(actual.end-wanted.end)>epsilon)throw Error('Main edit would retime another clip.');}
 for(const [key,wanted] of expected){const actual=byId.get(key);if(!actual||Math.abs(actual.start-wanted.start)>epsilon||Math.abs(actual.end-wanted.end)>epsilon)throw Error('Main edit timing could not be preserved.');}
 return list;
}
function planPluginMainReorder(main,id,anchor,transitions){
 const prior=new Map(main.map((c,i)=>[c.id,i?main[i-1].id:null])),next=[...main],index=next.findIndex(c=>c.id===id);
 if(index<0||id===anchor||next[index].gap)throw Error('Invalid main reorder target.');
 const [clip]=next.splice(index,1),at=anchor===null?next.length:next.findIndex(c=>c.id===anchor);
 if(at<0)throw Error('Invalid main reorder anchor.');
 next.splice(at,0,clip);
 const result=next.map((c,i)=>{
  if(prior.get(c.id)===(i?next[i-1].id:null)||!c.transition||c.transition.type==='none')return c;
  if(transitions==='reject')throw Error('Reorder changes an incoming transition. Choose clear-boundaries explicitly.');
  return {...c,transition:null};
 });
 return result.every((c,i)=>c===main[i])?main:result;
}
function pluginArraysLocked(project,token){
 const plan=pluginClipArrays.get(token);if(!plan)return true;
 for(const [track,key] of Object.entries(TRACKS))if(Object.hasOwn(plan.arrays,key)){
  if(project[key]!==plan.base[key])return true;
  const old=new Map(project[key].map(c=>[c.id,c])),next=new Map(plan.arrays[key].map(c=>[c.id,c]));
  for(const c of [...project[key],...plan.arrays[key]])if(old.get(c.id)!==next.get(c.id)&&clipLocked(project,track,c))return true;
 }
 return false;
}
function pluginLinkedPair(project,linkId,aligned=true){
 const members=[];for(const track of [...Object.keys(TRACKS),'sticker'])for(const clip of project[`${track}Clips`]||[])if(clip.linkId===linkId)members.push({track,clip});
 const picture=members.find(m=>['video','overlay'].includes(m.track)),sound=members.find(m=>m.track==='audio');
 if(typeof linkId!=='string'||!linkId||members.length!==2||!picture||!sound||members.some(m=>m.clip.gap))throw Error('Linked edits need exactly one picture and one audio partner.');
 for(const m of members){const c=m.clip,sp=c.speed||1;if(!Number.isFinite(c.in)||!Number.isFinite(c.out)||c.in<0||c.out<=c.in||!Number.isFinite(sp)||sp<=0||clipLocked(project,m.track,c))throw Error('Linked partner is invalid or locked.');const media=project.media.find(v=>v.id===c.mediaId);if(media?.type!=='image'&&Number.isFinite(media?.duration)&&c.out>media.duration+1e-8)throw Error('Linked partner exceeds source bounds.');}
 const v=picture.clip,a=sound.clip,sp=v.speed||1;
 picture.start=picture.track==='video'?videoLayout(project.videoClips).find(l=>l.clip.id===v.id)?.start:v.start;
 picture.end=picture.start+(v.out-v.in)/sp;sound.start=a.start;sound.end=a.start+(a.out-a.in)/(a.speed||1);
 if(!Number.isFinite(picture.start)||picture.start<0||!Number.isFinite(sound.start)||sound.start<0||Math.abs((picture.end-picture.start)-(sound.end-sound.start))>1e-8||Math.abs(sp-(a.speed||1))>1e-8||!Number.isFinite(a.linkOff??0)||Math.abs(sound.start-picture.start-(a.linkOff||0))>1e-8||aligned&&Math.abs(a.linkOff||0)>1e-8||!Number.isFinite(a.linkInOff??0)||Math.abs(a.in-v.in-(a.linkInOff||0))>1e-8)throw Error('Linked partners must have aligned ranges, equal speed and consistent source offsets.');
 return {picture,sound};
}
// Move only into empty main-track time. Other pictures, transitions and the
// timeline clock remain fixed; the vacated picture becomes an explicit gap.
function planPluginLinkedMove(main,id,start,allocateId){
 const before=videoLayout(main),source=before.find(l=>l.clip.id===id),epsilon=1e-8;
 if(!source||source.clip.gap)throw Error('Invalid linked main target.');
 if(Math.abs(source.start-start)<epsilon)return main;
 const hasTransition=c=>!!c?.transition&&c.transition.type!=='none';
 if(hasTransition(source.clip)||hasTransition(main[source.index+1]))throw Error('Linked movement touches a transition.');
 const length=source.end-source.start,end=start+length;
 const vacated=main.map(c=>c.id===id?newGap(allocateId(),length):c),layout=videoLayout(vacated);
 const first=layout.findIndex(l=>l.clip.gap&&l.start<=start+epsilon&&l.end>start+epsilon);
 if(first<0)throw Error('Main linked movement needs an explicit empty gap.');
 let last=first;while(layout[last].end<end-epsilon&&layout[last+1]?.clip.gap)last++;
 if(layout[last].end<end-epsilon||hasTransition(vacated[last+1]))throw Error('Main linked movement would overwrite a clip or transition.');
 const head=start-layout[first].start,tail=layout[last].end-end,replacement=[];
 if(head>epsilon)replacement.push(newGap(allocateId(),head));
 replacement.push(source.clip);
 if(tail>epsilon)replacement.push(newGap(allocateId(),tail));
 const next=[...vacated];next.splice(first,last-first+1,...replacement);
 const after=new Map(videoLayout(next).map(l=>[l.clip.id,l]));
 for(const l of before.filter(l=>!l.clip.gap)){const actual=after.get(l.clip.id),wanted=l.clip.id===id?start:l.start;if(!actual||Math.abs(actual.start-wanted)>epsilon||Math.abs(actual.end-wanted-(l.end-l.start))>epsilon)throw Error('Linked movement would retime another picture.');}
 if(Math.abs(videoLayout(next).at(-1).end-before.at(-1).end)>epsilon)throw Error('Linked movement would change the main clock.');
 return next;
}
function planPluginFreeRange(clip,start,end,op,newId){
 const length=end-start,speed=clip.speed||1,split=op.type==='split',from=split?0:op.start_sec-start,to=split?length:op.end_sec-start;
 if(!split&&(from<-1e-8||to>length+1e-8||to-from<MIN_CLIP-1e-9))throw Error('Linked trim must crop both current ranges without extension.');
 const cut=op.at_sec-start;if(split&&(cut<MIN_CLIP-1e-9||length-cut<MIN_CLIP-1e-9))throw Error('Both linked split halves must retain at least 0.1 seconds.');
 if(split)return [{...clip,out:clip.in+cut*speed,anim:sliceAnim(clip.anim,0,cut,length),...sliceFades(clip,0,cut,length)}, {...clip,id:newId,start:op.at_sec,in:clip.in+cut*speed,anim:sliceAnim(clip.anim,cut,length,length),...sliceFades(clip,cut,length,length),...sliceEffectTiming(clip,cut)}];
 const head=Math.max(0,from),tail=Math.max(0,length-to),patch={start:start+head,in:clip.in+head*speed,out:clip.in+Math.min(length,to)*speed,...sliceFades(clip,head,Math.min(length,to),length),...sliceEffectTiming(clip,head)};
 if(clip.anim)patch.anim=sliceAnim(clip.anim,head,length-tail,length);
 return [{...clip,...patch}];
}
function preparePluginClipPlan(project,expected,clipsChanged,preservedLinks,tracksChanged=0,verify){
 if(clipsChanged>64)throw Error('A clip transaction may affect at most 64 clips.');
 if(!clipsChanged&&!tracksChanged)return {action:null,clipsChanged:0};
 const arrays=Object.fromEntries(Object.values(TRACKS).filter(key=>expected[key]!==project[key]).map(key=>[key,expected[key]])),arrayToken={};
 if(expected.layers!==project.layers)arrays.layers=expected.layers;
 pluginClipArrays.set(arrayToken,{base:project,arrays,preservedLinks});
 const actions=[{type:'preparedPluginClips',token:arrayToken}],prepared=prepareProjectAction(project,{type:'batch',actions});
 if(JSON.stringify(prepared.project)!==JSON.stringify(expected))throw Error('Clip edit would cause an unsupported collateral change.');
 const token={};pluginEditPlans.set(token,{base:project,next:prepared.project,actions,verify});
 return {action:{type:'pluginClipEdits',base:project,token},clipsChanged,...(tracksChanged?{tracksChanged}:{})};
}
function pluginPropertyTargets(project,context,bindings){
 const epsilon=1e-8,layout=videoLayout(project.videoClips),main=new Map(layout.map(l=>[l.clip.id,l])),publicClips=new Map(context.timeline.clips.map(c=>[c.id,c]));
 const lookup=handle=>{
  const binding=bindings.get(handle),pub=publicClips.get(handle),clip=binding&&project[TRACKS[binding.track]]?.find(c=>c.id===binding.id);
  if(!binding||!pub||!clip||project[TRACKS[binding.track]].filter(c=>c.id===binding.id).length!==1||clip.gap||pub.gap||pub.trackId!==`${binding.track}:${clipLayer(binding.track,clip)}`||!!pub.link!==!!clip.linkId||clip.linkId&&(binding.linkId!==clip.linkId||binding.linkGroup!==pub.link.groupId))throw Error('Property target context changed.');
  const l=binding.track==='video'?main.get(clip.id):null,at=l?.start??clip.start,length=binding.track==='video'?clipLen(clip):freeLen(binding.track,clip);
  if(!Number.isFinite(at)||!Number.isFinite(length)||length<=0||Math.abs(pub.start_sec-at)>epsilon||Math.abs(pub.end_sec-at-length)>epsilon||clipLocked(project,binding.track,clip))throw Error('Property target timing changed or its track is locked.');
  if(l&&(!pub.main||context.timeline.main_total!==layout.length||pub.main.index!==l.index||pub.main.transition!==(!!clip.transition&&clip.transition.type!=='none')||Math.abs(pub.main.overlap_sec-l.trans)>epsilon))throw Error('Property main target metadata changed.');
  if(['video','overlay','audio'].includes(binding.track)){
   const m=project.media.find(m=>m.id===clip.mediaId),speed=clip.speed??1;
   if(!m||!Number.isFinite(clip.in)||!Number.isFinite(clip.out)||clip.in<0||clip.out<=clip.in||!Number.isFinite(speed)||speed<=0||m.type!=='image'&&(!Number.isFinite(m.duration)||clip.out>m.duration+epsilon)||binding.track==='audio'&&m.type!=='audio'&&m.hasAudio!==true||['video','overlay'].includes(binding.track)&&!['video','image'].includes(m.type))throw Error('Property target has an invalid media resource or source window.');
  }
  return {...binding,clip,length};
 };
 return {lookup,layout};
}
function preparePluginProperties(project,context,bindings,operations){
 const {lookup}=pluginPropertyTargets(project,context,bindings),epsilon=1e-8,originals=new Map(),updates=new Map(),preservedLinks=new Set();
 const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b),key=t=>JSON.stringify([t.track,t.id]);
 for(const op of operations){
  const target=lookup(op.clipId),id=key(target);originals.set(id,target);
  if(target.clip.linkId){
   const partner=lookup(op.partnerClipId),pair=pluginLinkedPair(project,target.clip.linkId,false);
   if(partner.clip.linkId!==target.clip.linkId||![pair.picture,pair.sound].every(m=>[target,partner].some(t=>t.track===m.track&&t.id===m.clip.id)))throw Error('Property edits need the exact whole private pair.');
  }else if(op.partnerClipId!==null)throw Error('Unexpected property partner.');
  const clip=updates.get(id)||target.clip;let next=clip;const patch={};
  const assign=(field,value,effective=clip[field])=>{if(!equal(value,effective))patch[field]=value;};
  const rejectKeys=fields=>{if(fields.some(k=>clip.keyframes?.[k]?.length))throw Error('A static property edit cannot override existing keyframes.');};
  if(op.type==='set-text'){
   if(op.text!==clip.text){if(clip.words?.length&&op.measuredWords==='reject')throw Error('Changing measured caption text requires explicit invalidation.');Object.assign(patch,{text:op.text,...(clip.words?.length?{words:undefined,word_timing:'estimated'}:{})});}
  }else if(op.type==='set-text-style'){
   const style=resolveStyle(clip);
   for(const [field,value] of Object.entries(op.style)){
    if(['stroke','shadow','bg'].includes(field)){const merged={...style[field],...value};assign(field,merged,style[field]);}
    else assign(field,value,style[field]);
   }
   rejectKeys(Object.keys(patch));
  }else if(op.type==='set-transform'){
   const current={scale:1,scaleX:1,scaleY:1,uniform:true,x:0,y:0,rot:0,...clip.transform},changed=Object.keys(op.transform).filter(k=>!equal(current[k],op.transform[k]));
   if(changed.length){rejectKeys(changed);patch.transform={...clip.transform,...op.transform};}
  }else if(op.type==='set-opacity'){
   assign('opacity',op.opacity,clip.opacity??1);if(Object.hasOwn(patch,'opacity'))rejectKeys(['opacity']);
  }else{
   const media=project.media.find(m=>m.id===clip.mediaId);
   if(media?.type!=='audio'&&media?.hasAudio!==true)throw Error('Audio properties need an actual sound-capable media resource.');
   for(const [field,value] of Object.entries(op.audio)){
    if(field==='volume')assign('volume',value,clip.volume??1);
    else if(field==='muted')assign('muted',value,clip.muted??false);
    else{
     const name=field==='fadeIn_sec'?'fadeIn':'fadeOut';
     if(value>target.length+epsilon)throw Error('Audio fade exceeds the clip duration.');
     assign(name,value,clip[name]??0);if(!equal(clip[name+'Offset']??0,0))patch[name+'Offset']=0;
    }
   }
  }
  if(Object.keys(patch).length)next={...clip,...patch};updates.set(id,next);
 }
 const expected={...project},changed=new Set();let clipsChanged=0;
 for(const [id,clip] of updates){const target=originals.get(id);if(equal(clip,target.clip))continue;changed.add(clip.id);clipsChanged++;const list=TRACKS[target.track];expected[list]=expected[list].map(c=>c.id===target.id?clip:c);}
 for(const track of [...Object.keys(TRACKS),'sticker'])for(const clip of project[`${track}Clips`]||[]){
  if(clip.pin?.to&&(changed.has(clip.id)||pinTargets(clip.pin).some(id => changed.has(id))))throw Error('Property edit affects a motion-pin dependency.');
  if(clip.linkId)preservedLinks.add(clip.linkId);
 }
 return preparePluginClipPlan(project,expected,clipsChanged,preservedLinks);
}
function preparePluginAutomation(project,context,bindings,operations){
 const {lookup,layout}=pluginPropertyTargets(project,context,bindings),effectRevision=pluginEffectsRevision(),epsilon=1e-8,equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);let expected={...project};
 const current=t=>expected[TRACKS[t.track]].find(c=>c.id===t.id),put=(t,c)=>{if(!equal(current(t),c))expected[TRACKS[t.track]]=expected[TRACKS[t.track]].map(v=>v.id===t.id?c:v);};
 const hasSound=c=>{const m=project.media.find(m=>m.id===c.mediaId);return m?.type==='audio'||m?.hasAudio===true;};
 const effectRef=(fx,instance,params,enable=true)=>{
  if(!isPluginEffect(fx)){
   if(!EFFECTS.some(e=>e.id===fx)&&!(fx.startsWith('filter:')&&(FILTERS.some(f=>f.id===fx.slice(7))||/^filter:lut:[\w .-]{1,120}$/.test(fx))))throw Error('Unknown built-in effect resource.');
   if(Object.keys(params).length)throw Error('Built-in effect resources support strength, not arbitrary numeric parameters.');return undefined;
  }
  if(!enable&&!Object.keys(params).length)return instance;
  const def=pluginEffectDefinition(fx);
  if(!def||!instance||['pluginId','contributionId','version','digest'].some(k=>instance[k]!==def[k]))throw Error('Effect resource needs its exact available package version.');
  const values=effectParameters(def,{...instance.params,...params});
  return {...instance,params:values,...(instance.disabled?{disabled:false}:{})};
 };
 const effects=c=>{const list=c.effects||[];if(!Array.isArray(list)||list.length>32||new Set(list).size!==list.length||list.some(v=>typeof v!=='string'))throw Error('Effect slots are invalid or ambiguous.');return list;};
 const remove=(c,index)=>{const list=effects(c),fx=list[index];if(!fx)throw Error('Effect slot is unavailable.');const patch={effects:list.filter((_,i)=>i!==index)};for(const k of ['pluginEffects','fxStrength','fxRegions'])if(c[k]&&Object.hasOwn(c[k],fx)){const map={...c[k]};delete map[fx];patch[k]=map;}return {...c,...patch};};
 for(const op of operations){
  const target=lookup(op.clipId);let clip=current(target),pair;
  if(clip.linkId){
   const partner=lookup(op.partnerClipId);pair=pluginLinkedPair(expected,clip.linkId,false);
   if(![pair.picture,pair.sound].every(m=>[target,partner].some(t=>t.track===m.track&&t.id===m.clip.id)))throw Error('Automation needs the exact whole private pair.');
  }else if(op.partnerClipId!==null)throw Error('Unexpected automation partner.');
  if(op.type==='set-speed'){
   const members=pair?[pair.picture,pair.sound]:[{track:target.track,clip}],length=pair?pair.picture.end-pair.picture.start:target.length;
   if(members.every(m=>(m.clip.speed??1)===op.speed))continue;
   const patches=members.map(m=>{
    const c=m.clip,media=project.media.find(v=>v.id===c.mediaId),out=c.in+length*op.speed;
    if(!media||!['video','audio'].includes(media.type)||media.graphic||c.enhance?.on||!Number.isFinite(media.duration)||out>media.duration+epsilon||out<=c.in)throw Error('Speed change exceeds media bounds or requires an unsupported processed/graphic source.');
    return [{track:m.track,id:c.id},{...c,speed:op.speed,out}];
   });
   for(const [t,c] of patches)put(t,c);
  }else if(op.type==='set-keyframes'){
   if(op.property==='volume'&&!hasSound(clip))throw Error('Volume automation needs an actual sound-capable resource.');
   if(op.points.some(p=>p.source_sec<clip.in-epsilon||p.source_sec>clip.out+epsilon))throw Error('Curve points must stay inside the current source window.');
   const old=op.property==='volume'?clip.volumeKeys:clip.keyframes?.[op.property];
   const points=op.points.map(p=>({t:p.source_sec,v:p.value,...(op.property!=='volume'&&p.easing!=='linear'?{e:p.easing}:{})}));
   const canonical=list=>(list||[]).map(p=>({t:p.t,v:p.v,e:op.property==='volume'?'linear':p.e??'linear'}));
   if(equal(canonical(old),canonical(points)))continue;
   if(op.property==='volume')put(target,{...clip,volumeKeys:points.length?points:undefined});
   else{const keys={...clip.keyframes};if(points.length)keys[op.property]=points;else delete keys[op.property];put(target,{...clip,keyframes:Object.keys(keys).length?keys:undefined});}
  }else if(op.type==='attach-effect'){
   const resource=lookup(op.sourceClipId),source=current(resource),list=effects(clip);
   if(resource.track!=='effect'||source.linkId||typeof source.fx!=='string'||list.length>=32||op.beforeIndex>list.length||list.includes(source.fx))throw Error('Effect attachment needs a distinct returned resource and an available explicit slot.');
   if(source.fx.startsWith('filter:'))throw Error('A filter look applies as an Effects-track layer and cannot be attached to one clip.');
   const ref=effectRef(source.fx,source.pluginEffect,op.params),next=[...list];next.splice(op.beforeIndex,0,source.fx);
   const c={...clip,effects:next,fxStrength:{...clip.fxStrength,[source.fx]:op.strength}};
   if(ref)c.pluginEffects={...clip.pluginEffects,[source.fx]:ref};put(target,c);
  }else if(op.type==='remove-effect')put(target,remove(clip,op.effectIndex));
  else if(op.type==='move-effect'){
   const list=effects(clip);if(!list[op.effectIndex]||op.beforeIndex>=list.length)throw Error('Effect reorder needs valid current slots.');
   if(op.effectIndex===op.beforeIndex)continue;const next=[...list],[fx]=next.splice(op.effectIndex,1);next.splice(op.beforeIndex,0,fx);put(target,{...clip,effects:next});
  }else{
   if(target.track==='effect'){
    if(typeof clip.fx!=='string')throw Error('Missing effect resource.');
    const ref=effectRef(clip.fx,clip.pluginEffect,op.params,op.enabled),patch={};
    if((clip.disabled??false)!==!op.enabled)patch.disabled=!op.enabled;
    if((clip.strength??1)!==op.strength)patch.strength=op.strength;
    if(ref&&!equal(ref,clip.pluginEffect))patch.pluginEffect=ref;if(Object.keys(patch).length)put(target,{...clip,...patch});
   }else{
    const list=effects(clip),fx=list[op.effectIndex];if(!fx)throw Error('Effect slot is unavailable.');
    const ref=effectRef(fx,clip.pluginEffects?.[fx],op.params,op.enabled),strength=op.enabled?op.strength:0,patch={};
    if((clip.fxStrength?.[fx]??1)!==strength)patch.fxStrength={...clip.fxStrength,[fx]:strength};
    if(ref&&!equal(ref,clip.pluginEffects?.[fx]))patch.pluginEffects={...clip.pluginEffects,[fx]:ref};
    if(Object.keys(patch).length)put(target,{...clip,...patch});
   }
  }
 }
 const after=new Map(videoLayout(expected.videoClips).map(l=>[l.clip.id,l]));
 for(const l of layout){const n=after.get(l.clip.id);if(!n||Math.abs(n.start-l.start)>epsilon||Math.abs(n.end-l.end)>epsilon||Math.abs(n.trans-l.trans)>epsilon)throw Error('Source automation would change the main clock or transition overlap.');}
 const changed=new Set(),preservedLinks=new Set();let clipsChanged=0;
 for(const [track,list] of Object.entries(TRACKS))for(const c of expected[list]){
  const old=project[list].find(v=>v.id===c.id);if(equal(old,c))continue;
  if(clipLocked(project,track,old))throw Error('Source automation touches a locked clip.');
  if(['video','overlay','audio'].includes(track)){
   const media=project.media.find(m=>m.id===c.mediaId),length=clipLen(c),oldLength=clipLen(old);
   if(!Number.isFinite(length)||Math.abs(length-oldLength)>epsilon||media?.type!=='image'&&c.out>media.duration+epsilon)throw Error('Source automation changes duration or exceeds media.');
  }
  changed.add(c.id);clipsChanged++;
 }
 for(const track of [...Object.keys(TRACKS),'sticker'])for(const c of project[`${track}Clips`]||[]){
  if(c.pin?.to&&(changed.has(c.id)||pinTargets(c.pin).some(id => changed.has(id))))throw Error('Source automation affects a motion-pin dependency.');if(c.linkId)preservedLinks.add(c.linkId);
 }
 for(const id of preservedLinks)if(Object.values(TRACKS).some(list=>expected[list].some(c=>c.linkId===id&&changed.has(c.id))))pluginLinkedPair(expected,id,false);
 return preparePluginClipPlan(project,expected,clipsChanged,preservedLinks,0,operations.some(o=>o.type.includes('effect'))?()=>pluginEffectsRevision()===effectRevision:undefined);
}
function preparePluginLifecycle(project,context,bindings,operations,allocateId){
 const epsilon=1e-8,mainBefore=videoLayout(project.videoClips),mainById=new Map(mainBefore.map(l=>[l.clip.id,l])),pub=new Map(context.timeline.clips.map(c=>[c.id,c]));
 let expected={...project},tracksChanged=0;const changedIds=new Set(),preservedLinks=new Set();
 const lookup=handle=>{
  const b=bindings.get(handle),c=pub.get(handle),original=b&&project[TRACKS[b.track]]?.find(v=>v.id===b.id);
  if(!b||!c||!original||original.gap||c.gap||c.trackId!==`${b.track}:${clipLayer(b.track,original)}`||!!c.link!==!!original.linkId||original.linkId&&(b.linkId!==original.linkId||b.linkGroup!==c.link.groupId))throw Error('Lifecycle private target context changed.');
  const layout=b.track==='video'?mainById.get(b.id):null,start=layout?.start??original.start,length=b.track==='video'?clipLen(original):freeLen(b.track,original);
  if(!Number.isFinite(start)||Math.abs(c.start_sec-start)>epsilon||Math.abs(c.end_sec-start-length)>epsilon||b.track==='video'&&(!c.main||c.main.index!==layout.index||context.timeline.main_total!==mainBefore.length||c.main.transition!==(!!original.transition&&original.transition.type!=='none')||Math.abs(c.main.overlap_sec-layout.trans)>epsilon))throw Error('Lifecycle target timing changed.');
  const clip=expected[TRACKS[b.track]].find(v=>v.id===b.id);if(!clip||clip.gap||clipLocked(expected,b.track,clip))throw Error('Lifecycle source was removed or locked.');
  return {...b,clip};
 };
 const destination=(id,lane)=>{
  const match=/^(video|overlay|audio|text|effect):(0|[1-9][0-9]{0,2})$/.exec(id||'');
  if(!match||match[1]!==lane)throw Error('Lifecycle destination lane changed.');
  const layer=Number(match[2]),count=LAYERED[lane]?layerCount(expected,lane):1;
  if(layer>=count||layer>=128||isLayerLocked(expected,lane,layer)||!context.timeline.tracks.some(t=>t.id===id)&&!(LAYERED[lane]&&layer>=layerCount(project,lane)))throw Error('Name a returned or explicitly created unlocked destination track.');
  return layer;
 };
 const source=(track,c)=>{
  const len=track==='video'?clipLen(c):freeLen(track,c);if(!Number.isFinite(len)||len<MIN_CLIP-1e-9)throw Error('Lifecycle source must retain at least 0.1 seconds.');
  if(['video','overlay','audio'].includes(track)){
   const media=expected.media.find(m=>m.id===c.mediaId),speed=c.speed??1;
   if(!media||!Number.isFinite(c.in)||!Number.isFinite(c.out)||c.in<0||c.out<=c.in||!Number.isFinite(speed)||speed<=0||track==='audio'&&media.type!=='audio'&&media.hasAudio!==true||['video','overlay'].includes(track)&&!['video','image'].includes(media.type)||media.type!=='image'&&(!Number.isFinite(media.duration)||c.out>media.duration+epsilon))throw Error('Lifecycle resource or source window is invalid.');
  }
  return len;
 };
 const transition=c=>!!c?.transition&&c.transition.type!=='none';
 const erase=(track,c)=>{
  if(track==='video'){
   const layout=videoLayout(expected.videoClips),hit=layout.find(l=>l.clip.id===c.id);
   if(!hit||transition(c)||transition(expected.videoClips[hit.index+1]))throw Error('Lifecycle deletion touches a transition boundary.');
   expected.videoClips=expected.videoClips.map(v=>v.id===c.id?newGap(allocateId(),hit.end-hit.start):v);
  }else expected[TRACKS[track]]=expected[TRACKS[track]].filter(v=>v.id!==c.id);
 };
 const insert=(track,clip,start,layer)=>{
  const len=track==='video'?clipLen(clip):freeLen(track,clip),end=start+len;
  if(!Number.isFinite(start)||start<0||end>projectDuration(project)+epsilon||len<MIN_CLIP-1e-9)throw Error('Lifecycle clip must stay inside the captured project.');
  if(track!=='video'){expected[TRACKS[track]]=[...expected[TRACKS[track]],{...clip,start,...(LAYERED[track]?{layer}:{})}];return;}
  const layout=videoLayout(expected.videoClips),first=layout.findIndex(l=>l.clip.gap&&l.start<=start+epsilon&&l.end>start+epsilon);let last=first;
  if(first<0)throw Error('Main creation or placement needs explicit empty gap time.');
  while(layout[last].end<end-epsilon&&layout[last+1]?.clip.gap)last++;
  if(layout[last].end<end-epsilon||layout.slice(first,last+1).some(l=>transition(l.clip))||transition(expected.videoClips[last+1]))throw Error('Main placement would overwrite a clip or transition boundary.');
  const head=start-layout[first].start,tail=layout[last].end-end;
  if(head>epsilon&&head<MIN_CLIP-1e-9||tail>epsilon&&tail<MIN_CLIP-1e-9)throw Error('Main placement cannot retain a gap piece shorter than 0.1 seconds.');
  const {start:unused,layer:oldLayer,...picture}=clip,replacement=[...(head>epsilon?[newGap(allocateId(),head)]:[]),picture,...(tail>epsilon?[newGap(allocateId(),tail)]:[])];
  expected.videoClips=[...expected.videoClips.slice(0,first),...replacement,...expected.videoClips.slice(last+1)];
 };
 const pairOf=op=>{
  const a=lookup(op.clipId),b=lookup(op.partnerClipId);if(!a.clip.linkId||a.clip.linkId!==b.clip.linkId)throw Error('Lifecycle pair membership changed.');
  const pair=pluginLinkedPair(expected,a.clip.linkId,false);
  if(![pair.picture,pair.sound].every(m=>[a,b].some(t=>t.track===m.track&&t.id===m.clip.id)))throw Error('Lifecycle needs the whole private pair.');
  for(const m of [pair.picture,pair.sound])source(m.track,m.clip);return pair;
 };
 for(const op of operations){
  if(op.type==='create-track'){
   const [lane,raw]=op.trackId.split(':'),layer=Number(raw),count=layerCount(expected,lane);
   if(!LAYERED[lane]||layer!==count||count>=128||tracksChanged>=8||Object.keys(TRACKS).reduce((sum,t)=>sum+(LAYERED[t]?layerCount(expected,t):1),0)>=128||Object.values(layerStateOf(expected,lane,layer)).some(Boolean))throw Error('Append at most eight explicit default layers within the track limit.');
   expected.layers={...expected.layers,[lane]:count+1};tracksChanged++;continue;
  }
  if(op.type==='create-text'){
   const layer=destination(op.trackId,'text');insert('text',{id:allocateId(),text:op.text,duration:op.duration_sec,y:.5},op.start_sec,layer);continue;
  }
  if(op.type==='create-media'||op.type==='create-effect'){
   const t=lookup(op.sourceClipId),lane=op.trackId.split(':')[0],layer=destination(op.trackId,lane);source(t.track,t.clip);
   if(op.type==='create-effect'){
    if(t.track!=='effect'||!t.clip.fx)throw Error('Missing effect resource.');
    insert('effect',{id:allocateId(),fx:t.clip.fx,duration:op.duration_sec,...(t.clip.pluginEffect?{pluginEffect:t.clip.pluginEffect}:{})},op.start_sec,layer);
   }else{
    const len=freeLen(t.track,t.clip),speed=t.clip.speed||1;
    if(op.offset_sec+op.duration_sec>len+epsilon)throw Error('New media must remain inside the returned source window.');
    const media=project.media.find(m=>m.id===t.clip.mediaId),id=allocateId(),inside=t.clip.in+op.offset_sec*speed,out=inside+op.duration_sec*speed;
    const clip=lane==='audio'?{id,mediaId:media.id,in:inside,out,speed,volume:1,fadeIn:0,fadeOut:0}:{...newVideoClip(id,media),in:inside,out,speed,...(lane==='overlay'?{transform:{scale:media.graphic?1:.5,x:0,y:0}}:{})};
    if(lane==='video'&&media.graphic)throw Error('Motion graphics belong on overlay tracks.');insert(lane,clip,op.start_sec,layer);
   }continue;
  }
  if(op.type.endsWith('-linked')){
   const pair=pairOf(op),picture=pair.picture,sound=pair.sound;
   if(op.type==='delete-linked'){erase(picture.track,picture.clip);erase('audio',sound.clip);continue;}
   const pl=destination(op.pictureTrackId,picture.track),al=destination(op.audioTrackId,'audio');
   if(op.type==='place-linked'&&Math.abs(op.start_sec-picture.start)<epsilon&&pl===clipLayer(picture.track,picture.clip)&&al===clipLayer('audio',sound.clip))continue;
   if(picture.clip.pin?.to||sound.clip.pin?.to||transition(picture.clip))throw Error('Lifecycle cannot copy or place pinned clips or transition records.');
   const linkId=op.type==='duplicate-linked'?allocateId():picture.clip.linkId;
   const pic={...picture.clip,...(op.type==='duplicate-linked'?{id:allocateId()}:{}),linkId},audio={...sound.clip,...(op.type==='duplicate-linked'?{id:allocateId()}:{}),linkId};
   if(op.type==='place-linked'){erase(picture.track,picture.clip);erase('audio',sound.clip);}
   insert(picture.track,pic,op.start_sec,pl);insert('audio',audio,op.start_sec+(sound.clip.linkOff||0),al);preservedLinks.add(linkId);continue;
  }
  const t=lookup(op.clipId);if(t.clip.linkId)throw Error('Lifecycle needs an explicit pair operation.');source(t.track,t.clip);
  if(op.type==='delete-clip'){erase(t.track,t.clip);continue;}
  const layer=destination(op.trackId,t.track),start=t.track==='video'?videoLayout(expected.videoClips).find(l=>l.clip.id===t.id).start:t.clip.start;
  if(op.type==='place-clip'&&Math.abs(start-op.start_sec)<epsilon&&layer===clipLayer(t.track,t.clip))continue;
  if(t.clip.pin?.to||transition(t.clip))throw Error('Lifecycle cannot copy or place pinned clips or transition records.');
  const clip={...t.clip,...(op.type==='duplicate-clip'?{id:allocateId()}:{})};
  if(op.type==='place-clip')erase(t.track,t.clip);insert(t.track,clip,op.start_sec,layer);
 }
 const afterMain=new Map(videoLayout(expected.videoClips).map(l=>[l.clip.id,l]));
 // Main lifecycle preserves every surviving original picture and the main clock.
 for(const l of mainBefore.filter(l=>!l.clip.gap))if(afterMain.has(l.clip.id)){
  const n=afterMain.get(l.clip.id),placed=operations.some(o=>o.type.startsWith('place-')&&[o.clipId,o.partnerClipId].some(h=>bindings.get(h)?.id===l.clip.id));
  if(!placed&&(Math.abs(n.start-l.start)>epsilon||Math.abs(n.end-l.end)>epsilon))throw Error('Lifecycle retimes an unnamed main picture.');
 }
 if(Math.abs((videoLayout(expected.videoClips).at(-1)?.end||0)-(mainBefore.at(-1)?.end||0))>epsilon)throw Error('Lifecycle changes the main clock.');
 let clipsChanged=0;
 for(const [track,list] of Object.entries(TRACKS)){
  if(LAYERED[track])expected[list]=expected[list].map((c,i)=>[c,i]).sort((a,b)=>clipLayer(track,a[0])-clipLayer(track,b[0])||a[1]-b[1]).map(([c])=>c);
  const old=new Map(project[list].map(c=>[c.id,c])),next=new Map(expected[list].map(c=>[c.id,c]));
  if(old.size!==project[list].length||next.size!==expected[list].length)throw Error('Ambiguous lifecycle clip IDs.');
  for(const id of new Set([...old.keys(),...next.keys()])){
   const a=old.get(id),b=next.get(id),before=track==='video'?mainById.get(id):null,after=track==='video'?afterMain.get(id):null;
   if(a&&b&&JSON.stringify(a)===JSON.stringify(b)&&(!before||Math.abs(before.start-after.start)<epsilon&&Math.abs(before.end-after.end)<epsilon))continue;
   if(a&&clipLocked(project,track,a)||b&&clipLocked(expected,track,b))throw Error('Lifecycle touches a locked clip.');changedIds.add(id);clipsChanged++;
  }
  if(expected[list].length===project[list].length&&expected[list].every((c,i)=>c===project[list][i]))expected[list]=project[list];
 }
 if(clipsChanged+tracksChanged>64)throw Error('Lifecycle may affect at most 64 clip and track records.');
 for(const lane of [...Object.keys(TRACKS),'sticker'])for(const c of project[`${lane}Clips`]||[]){
  if(c.pin?.to&&(changedIds.has(c.id)||pinTargets(c.pin).some(id => changedIds.has(id))))throw Error('Lifecycle affects a motion-pin dependency.');
  if(c.linkId)preservedLinks.add(c.linkId);
 }
 for(const track of EDITABLE_LANES)for(const clip of expected[TRACKS[track]])if(changedIds.has(clip.id)){
  const len=source(track,clip),end=clip.start+len;if(!Number.isFinite(clip.start)||clip.start<0||end>projectDuration(project)+epsilon)throw Error('Lifecycle range exceeds the project.');
  // Effects stack: the Effects track has no one-clip-at-a-time rule in the editor either.
  if(track!=='effect')for(const other of expected[TRACKS[track]])if(other.id!==clip.id&&clipLayer(track,other)===clipLayer(track,clip)&&other.start<end-1e-6&&clip.start<other.start+freeLen(track,other)-1e-6)throw Error('Lifecycle placement overlaps another clip.');
 }
 for(const id of preservedLinks){const members=Object.keys(TRACKS).flatMap(t=>expected[TRACKS[t]].filter(c=>c.linkId===id));if(members.some(c=>changedIds.has(c.id)))pluginLinkedPair(expected,id,false);}
 return preparePluginClipPlan(project,expected,clipsChanged,preservedLinks,tracksChanged);
}
function preparePluginRipple(project,context,bindings,op,allocateId){
 const epsilon=1e-8,layout=videoLayout(project.videoClips),mainById=new Map(layout.map(l=>[l.clip.id,l])),mainEnd=layout.at(-1)?.end||0;
 if(!layout.length||mainById.size!==layout.length||context.timeline.main_total!==layout.length||op.end_sec>mainEnd+epsilon||isLayerLocked(project,'video',0))throw Error('Ripple needs a valid unlocked main clock and an interval inside it.');
 const start=op.start_sec,end=Math.min(op.end_sec,mainEnd),delta=end-start,mapped=t=>t-Math.max(0,Math.min(t,end)-start),publicClips=new Map(context.timeline.clips.map(c=>[c.id,c]));
 const lookup=handle=>{
  const binding=bindings.get(handle),pub=publicClips.get(handle),clip=binding&&project[TRACKS[binding.track]]?.find(c=>c.id===binding.id);
  if(!binding||!pub||!clip||!!pub.link!==!!clip.linkId||clip.linkId&&(binding.linkId!==clip.linkId||binding.linkGroup!==pub.link.groupId))throw Error('Ripple private target context changed.');
  const at=binding.track==='video'?mainById.get(clip.id)?.start:clip.start,to=at+(binding.track==='video'?clipLen(clip):freeLen(binding.track,clip));
  if(pub.trackId!==`${binding.track}:${clipLayer(binding.track,clip)}`||Math.abs(pub.start_sec-at)>epsilon||Math.abs(pub.end_sec-to)>epsilon)throw Error('Ripple target timing changed.');
  if(binding.track==='video'){const l=mainById.get(clip.id);if(!pub.main||pub.main.index!==l.index||pub.main.transition!==(!!clip.transition&&clip.transition.type!=='none')||Math.abs(pub.main.overlap_sec-l.trans)>epsilon)throw Error('Ripple main target metadata changed.');}
  if(clipLocked(project,binding.track,clip))throw Error('A ripple target is locked.');
  return {...binding,clip};
 };
 const key=(track,id)=>JSON.stringify([track,id]),selected=new Set(),pairs=new Map(),pairedAudio=new Map();
 for(const handle of op.clipIds){const t=lookup(handle);if(!EDITABLE_LANES.includes(t.track)||t.clip.linkId||t.clip.gap)throw Error('Ripple free targets must be unlinked free-track clips.');selected.add(key(t.track,t.id));}
 for(const spec of op.linkedPairs){
  const a=lookup(spec.clipId),b=lookup(spec.partnerClipId);
  if(!a.clip.linkId||a.clip.linkId!==b.clip.linkId)throw Error('Ripple pair membership changed.');
  const pair=pluginLinkedPair(project,a.clip.linkId,false);
  if(![pair.picture,pair.sound].every(m=>[a,b].some(t=>t.track===m.track&&t.id===m.clip.id))||pairs.has(key(pair.picture.track,pair.picture.clip.id)))throw Error('Invalid or repeated private ripple pair.');
  pairs.set(key(pair.picture.track,pair.picture.clip.id),pair);pairedAudio.set(pair.sound.clip.id,pair);selected.add(key(pair.picture.track,pair.picture.clip.id));
 }
 const records=new Map(),lists={},preservedLinks=new Set();
 const sourceValid=(track,c)=>{
  const length=track==='video'||track==='overlay'||track==='audio'?clipLen(c):freeLen(track,c);
  if(!Number.isFinite(length)||length<=0||!Number.isFinite(c.speed||1)||(c.speed||1)<=0)throw Error('Ripple source timing is invalid.');
  if(['video','overlay','audio'].includes(track)){
   if(!Number.isFinite(c.in)||!Number.isFinite(c.out)||c.in<0||c.out<=c.in)throw Error('Ripple source window is invalid.');
   const media=project.media.find(m=>m.id===c.mediaId);if(!c.gap&&media?.type!=='image'&&Number.isFinite(media?.duration)&&c.out>media.duration+epsilon)throw Error('Ripple source exceeds media bounds.');
  }
 };
 const slice=(track,clip,at,to,enabled)=>{
  if(!Number.isFinite(at)||!Number.isFinite(to)||at<0||to<=at)throw Error('Ripple clip timing is invalid.');
  let spans=[[at,to]];
  if(enabled&&start<to-epsilon&&end>at+epsilon)spans=[...(start>at+epsilon?[[at,Math.min(start,to)]]:[]),...(end<to-epsilon?[[Math.max(end,at),to]]:[])];
  const wordGroups=partitionWords(clip.words,spans,at);
  const parts=spans.map(([from,until],index)=>{
   const target=enabled?mapped(from):from,whole=Math.abs(from-at)<epsilon&&Math.abs(until-to)<epsilon,changed=!whole||Math.abs(target-at)>epsilon;
   if(!changed)return {clip,start:at,end:to,from,to:until,original:clip};
   sourceValid(track,clip);
   if(clipLocked(project,track,clip))throw Error('Ripple touches a locked clip.');
   if(!whole&&until-from<MIN_CLIP-1e-9)throw Error('Ripple must retain at least 0.1 seconds in every sliced piece.');
   let next=clip;
   if(!whole){
    if(['video','overlay','audio'].includes(track))next=planPluginFreeRange(clip,at,to,{type:'trim',start_sec:from,end_sec:until},null)[0];
    else{
     const patch=track==='text'?{...cropWordTiming(clip,from-at,until-at,wordGroups?.[index]),...sliceTitleMotion(clip,from-at,until-at)}:{};
     if(clip.caption&&clip.words?.length&&patch.words?.length===0)throw Error('Ripple would retain a caption piece with no measured words.');
     next={...clip,duration:until-from,...patch,...sliceEffectTiming(clip,from-at)};
     if(clip.anim)next.anim=sliceAnim(clip.anim,from-at,until-at,to-at);
    }
   }
   if(track==='video'){
    if(!whole&&Object.hasOwn(next,'start')){const {start:unused,...rest}=next;next=Object.hasOwn(clip,'start')?{...rest,start:clip.start}:rest;}
    if(index)next={...next,id:allocateId(),transition:null};
   }else next={...next,start:target,...(index?{id:allocateId()}: {})};
   return {clip:next,start:target,end:enabled?mapped(until):until,from,to:until,original:clip};
  });
  if(!parts.length){sourceValid(track,clip);if(clipLocked(project,track,clip))throw Error('Ripple would remove a locked clip.');}
  records.set(key(track,clip.id),parts);return parts;
 };
 lists.video=layout.flatMap(l=>slice('video',l.clip,l.start,l.end,true));
 for(const l of layout)if(l.clip.linkId){const parts=records.get(key('video',l.clip.id));if((parts.length!==1||parts[0].clip!==l.clip||Math.abs(parts[0].start-l.start)>epsilon||Math.abs(parts[0].end-l.end)>epsilon)&&!pairs.has(key('video',l.clip.id)))throw Error('Name every affected linked main pair for ripple removal.');}
 for(const track of EDITABLE_LANES)lists[track]=project[TRACKS[track]].flatMap(c=>track==='audio'&&pairedAudio.has(c.id)?[]:slice(track,c,c.start,c.start+freeLen(track,c),selected.has(key(track,c.id))));
 for(const pair of pairs.values()){
  const pic=pair.picture,audio=pair.sound.clip,pieces=records.get(key(pic.track,pic.clip.id)),sounds=[];
  pieces.forEach((piece,index)=>{
   if(piece.clip===pic.clip&&Math.abs(piece.start-pic.start)<epsilon){sounds.push({clip:audio,start:audio.start,end:pair.sound.end,from:pic.start,to:pic.end,original:audio});return;}
   const linkId=index?allocateId():pic.clip.linkId;
   if(index)piece.clip={...piece.clip,linkId};
   const whole=Math.abs(piece.from-pic.start)<epsilon&&Math.abs(piece.to-pic.end)<epsilon;
   const sound=whole?{...audio}:planPluginFreeRange(audio,pic.start,pic.end,{type:'trim',start_sec:piece.from,end_sec:piece.to},null)[0];
   sound.start=piece.start+(audio.linkOff||0);if(index)sound.id=allocateId();sound.linkId=linkId;
   sounds.push({clip:sound,start:sound.start,end:sound.start+clipLen(sound),from:piece.from,to:piece.to,original:audio});preservedLinks.add(linkId);
  });
  records.set(key('audio',audio.id),sounds);
 }
 lists.audio=project.audioClips.flatMap(c=>records.get(key('audio',c.id)));
 // Existing transition boundaries must survive without implicit activation,
 // clearing or overlap clamping. Only new internal slice joins have no transition.
 for(const l of layout)if(l.clip.transition&&l.clip.transition.type!=='none'){
  const parts=records.get(key('video',l.clip.id)),head=parts[0],index=lists.video.indexOf(head),previous=lists.video[index-1],oldPrevious=layout[l.index-1];
  if(!head||Math.abs(head.from-l.start)>epsilon||l.index===0&&index!==0||l.index>0&&(!previous||previous.original!==oldPrevious.clip||Math.abs(previous.to-oldPrevious.end)>epsilon))throw Error('Ripple affects an existing transition boundary.');
 }
 const expected={...project};
 for(const [track,list] of Object.entries(lists)){const next=list.map(item=>item.clip),old=project[TRACKS[track]];expected[TRACKS[track]]=next.length===old.length&&next.every((c,i)=>c===old[i])?old:next;}
 const afterMain=videoLayout(expected.videoClips),afterById=new Map(afterMain.map(l=>[l.clip.id,l]));
 for(const item of lists.video){const actual=afterById.get(item.clip.id);if(!actual||Math.abs(actual.start-item.start)>epsilon||Math.abs(actual.end-item.end)>epsilon)throw Error('Ripple would alter retained transition overlap or main timing.');}
 const affected=new Set();let clipsChanged=0;
 for(const [track,listName] of Object.entries(TRACKS)){
  const old=new Map(project[listName].map(c=>[c.id,c])),next=new Map(expected[listName].map(c=>[c.id,c]));
  if(old.size!==project[listName].length||next.size!==expected[listName].length)throw Error('Ripple clip IDs are ambiguous.');
  for(const id of new Set([...old.keys(),...next.keys()])){
   const a=old.get(id),b=next.get(id),before=track==='video'?mainById.get(id):null,after=track==='video'?afterById.get(id):null;
   if(a&&b&&JSON.stringify(a)===JSON.stringify(b)&&(!before||before.index===after.index&&Math.abs(before.start-after.start)<epsilon&&Math.abs(before.end-after.end)<epsilon))continue;
   if(a&&clipLocked(project,track,a)||b&&clipLocked(expected,track,b))throw Error('Ripple changes a locked clip.');
   affected.add(id);clipsChanged++;
  }
 }
 if(clipsChanged>64)throw Error('A clip transaction may affect at most 64 clips.');
 for(const track of [...Object.keys(TRACKS),'sticker'])for(const clip of project[`${track}Clips`]||[]){
  if(clip.pin?.to&&(affected.has(clip.id)||pinTargets(clip.pin).some(id => affected.has(id))))throw Error('Ripple affects a motion-pin dependency.');
  // Untouched groups must not acquire implicit source-window repairs either.
  if(clip.linkId)preservedLinks.add(clip.linkId);
 }
 for(const pair of pairs.values())for(const item of records.get(key(pair.picture.track,pair.picture.clip.id)))pluginLinkedPair(expected,item.clip.linkId,false);
 for(const track of EDITABLE_LANES)for(const clip of expected[TRACKS[track]])if(affected.has(clip.id)){
  const to=clip.start+freeLen(track,clip);sourceValid(track,clip);
  if(!Number.isFinite(clip.start)||clip.start<0||!Number.isFinite(to)||to>projectDuration(project)+epsilon)throw Error('Ripple clip range exceeds the original project.');
  for(const other of expected[TRACKS[track]])if(other.id!==clip.id&&clipLayer(track,other)===clipLayer(track,clip)&&other.start<to-1e-6&&clip.start<other.start+freeLen(track,other)-1e-6)throw Error('Ripple would overlap another clip.');
 }
 return preparePluginClipPlan(project,expected,clipsChanged,preservedLinks);
}
export function preparePluginEdits(project,context,targets,value,permissions=['clips.write']){
 const transaction=clipTransaction(value,context,projectDuration(project),permissions);
 if(!Array.isArray(targets)||targets.length!==context.timeline.clips.length)throw Error('Invalid private edit targets.');
 const bindings=new Map(targets.map(t=>[t.handle,t]));
 if(bindings.size!==targets.length)throw Error('Duplicate private edit targets.');
 const originals=new Map(),updated=new Map();
 let main=project.videoClips,overlay=project.overlayClips,audio=project.audioClips;const approvedLinked=new Map(),managedTargets=new Set(),shiftedLinks=new Set(),movedMain=new Set(),reorderedLinked=new Set(),reorderedAudio=new Set();const beforeMain=videoLayout(main),mainById=new Map(beforeMain.map(l=>[l.clip.id,l]));
 const usedIds=new Set([...(project.customClips??[]).map(c=>c.id),...(project.customTracks??[]).map(c=>c.id),...Object.values(TRACKS).flatMap(key=>(project[key]||[]).map(c=>c.id)),...(project.media||[]).map(m=>m.id),...(project.markers||[]).map(m=>m.id),...(project.stickerClips||[]).flatMap(c=>[c.id,c.linkId]),...Object.values(TRACKS).flatMap(key=>(project[key]||[]).map(c=>c.linkId))]);
 const allocateId=()=>{for(let i=0;i<32;i++){const id='plugin-'+uid();if(!usedIds.has(id)){usedIds.add(id);return id;}}throw Error('Could not allocate a unique clip ID.');};
 const mainTarget=handle=>{
  const binding=bindings.get(handle),publicClip=context.timeline.clips.find(c=>c.id===handle),layout=binding&&mainById.get(binding.id);
  if(!binding||binding.track!=='video'||!layout||!publicClip?.main||context.timeline.main_total!==project.videoClips.length||publicClip.trackId!=='video:0'||publicClip.main.index!==layout.index||publicClip.gap!==!!layout.clip.gap||Math.abs(publicClip.start_sec-layout.start)>1e-8||Math.abs(publicClip.end_sec-layout.end)>1e-8||publicClip.main.transition!==(!!layout.clip.transition&&layout.clip.transition.type!=='none')||Math.abs(publicClip.main.overlap_sec-layout.trans)>1e-8)throw Error('Main clip target context changed.');
  return binding.id;
 };
 const model=()=>({...project,videoClips:main,overlayClips:overlay,audioClips:audio});
 const approvePair=pair=>{for(const m of [pair.picture,pair.sound])approvedLinked.set(JSON.stringify([m.track,m.clip.id]),m.clip);};
 const pairTarget=handle=>{
  const binding=bindings.get(handle),publicClip=context.timeline.clips.find(c=>c.id===handle),original=binding&&project[TRACKS[binding.track]]?.find(c=>c.id===binding.id);
  if(!binding||!original||original.gap||!['video','overlay','audio'].includes(binding.track)||!publicClip||!!publicClip.link!==!!original.linkId||original.linkId&&(binding.linkGroup!==publicClip.link.groupId||binding.linkId!==original.linkId))throw Error('Private pair target context changed.');
  if(binding.track==='video')mainTarget(handle);
  else if(publicClip.trackId!==`${binding.track}:${clipLayer(binding.track,original)}`||Math.abs(original.start-publicClip.start_sec)>1e-8||Math.abs(original.start+freeLen(binding.track,original)-publicClip.end_sec)>1e-8)throw Error('Pair target timing changed.');
  if(clipLocked(project,binding.track,original))throw Error('A pair target is locked.');
  return binding;
 };
 const linkedTarget=handle=>{
  const binding=bindings.get(handle),publicClip=context.timeline.clips.find(c=>c.id===handle),original=binding&&project[TRACKS[binding.track]]?.find(c=>c.id===binding.id);
  if(!binding||!original||!publicClip?.link||binding.linkGroup!==publicClip.link.groupId||binding.linkId!==original.linkId)throw Error('Private linked target context changed.');
  if(binding.track==='video')mainTarget(handle);
  else if(publicClip.trackId!==`${binding.track}:${clipLayer(binding.track,original)}`||Math.abs(original.start-publicClip.start_sec)>1e-8||Math.abs(original.start+freeLen(binding.track,original)-publicClip.end_sec)>1e-8)throw Error('Linked target timing changed.');
  return binding;
 };
 if(AUTOMATION_OPERATIONS.includes(transaction.operations[0]?.type))return preparePluginAutomation(project,context,bindings,transaction.operations);
 if(PROPERTY_OPERATIONS.includes(transaction.operations[0]?.type))return preparePluginProperties(project,context,bindings,transaction.operations);
 if(LIFECYCLE_OPERATIONS.includes(transaction.operations[0]?.type))return preparePluginLifecycle(project,context,bindings,transaction.operations,allocateId);
 if(transaction.operations[0]?.type==='ripple-remove')return preparePluginRipple(project,context,bindings,transaction.operations[0],allocateId);
 for(const op of transaction.operations){
  if(['link','unlink','move-linked'].includes(op.type)){
   const a=pairTarget(op.clipId),b=pairTarget(op.partnerClipId),current=model();
   if(a.track===b.track||![a,b].some(t=>t.track==='audio')||![a,b].some(t=>['video','overlay'].includes(t.track)))throw Error('Choose one picture and one audio clip.');
   for(const t of [a,b])if(originals.has(JSON.stringify([t.track,t.id])))throw Error('Pair management cannot mix ordinary edits on the same members.');
   const v=[a,b].find(t=>t.track!=='audio'),s=[a,b].find(t=>t.track==='audio'),picture=current[TRACKS[v.track]].find(c=>c.id===v.id),sound=audio.find(c=>c.id===s.id);
   let pair;
   if(op.type==='link'){
    if(picture.linkId||sound.linkId)throw Error('Link targets must both be unlinked.');
    const linkId=allocateId(),start=v.track==='video'?videoLayout(main).find(l=>l.clip.id===v.id).start:picture.start;
    const p={...picture,linkId},au={...sound,linkId,linkOff:sound.start-start,linkInOff:sound.in-picture.in};
    const candidate={...current,[TRACKS[v.track]]:current[TRACKS[v.track]].map(c=>c.id===v.id?p:c),audioClips:audio.map(c=>c.id===s.id?au:c)};
    pair=pluginLinkedPair(candidate,linkId,false);
    if(v.track==='video')main=candidate.videoClips;else overlay=candidate.overlayClips;audio=candidate.audioClips;
   }else{
    if(!picture.linkId||picture.linkId!==sound.linkId)throw Error('Targets must identify one existing complete pair.');
    pair=pluginLinkedPair(current,picture.linkId,false);
    if(pair.picture.clip.id!==v.id||pair.sound.clip.id!==s.id)throw Error('Linked partner membership changed.');
    if(op.type==='unlink'){
     const clear=c=>{const {linkId,linkOff,linkInOff,...rest}=c;return rest;};
     if(v.track==='video')main=main.map(c=>c.id===v.id?clear(c):c);else overlay=overlay.map(c=>c.id===v.id?clear(c):c);
     audio=audio.map(c=>c.id===s.id?clear(c):c);
    }else{
     const delta=op.start_sec-pair.picture.start;
     if(Math.abs(delta)<1e-8)continue;
     if(v.track==='video'){main=planPluginLinkedMove(main,v.id,op.start_sec,allocateId);movedMain.add(v.id);}
     else overlay=overlay.map(c=>c.id===v.id?{...c,start:op.start_sec}:c);
     audio=audio.map(c=>c.id===s.id?{...c,start:op.start_sec+(c.linkOff||0)}:c);
     pair=pluginLinkedPair(model(),picture.linkId,false);
    }
   }
   for(const t of [a,b]){managedTargets.add(t.id);approvedLinked.delete(JSON.stringify([t.track,t.id]));}
   if(op.type!=='unlink'){approvePair(pair);shiftedLinks.add(pair.picture.clip.linkId);}
   continue;
  }
  if(['split-linked','trim-linked'].includes(op.type)){
   const a=linkedTarget(op.clipId),b=linkedTarget(op.partnerClipId);
   if(a.linkId!==b.linkId)throw Error('Linked targets belong to different groups.');
   const originalPair=pluginLinkedPair(project,a.linkId,false),pair=pluginLinkedPair(model(),a.linkId,false);
   if(![pair.picture,pair.sound].every(m=>[a,b].some(t=>t.track===m.track&&t.id===m.clip.id))||originalPair.picture.track!==pair.picture.track)throw Error('Linked partner membership changed.');
   const split=op.type==='split-linked',range={...op,type:split?'split':'trim-main'},pic=pair.picture,sound=pair.sound;
   if(!split&&Math.abs(op.start_sec-pic.start)<1e-8&&Math.abs(op.end_sec-pic.end)<1e-8)continue;
   let picPieces;
   if(pic.track==='video'){
    const previous=new Set(main.map(c=>c.id));main=planPluginMainRange(main,pic.clip.id,range,allocateId);
    picPieces=split?[main.find(c=>c.id===pic.clip.id),main.find(c=>!previous.has(c.id))]:[main.find(c=>c.id===pic.clip.id)];
   }else{
    picPieces=planPluginFreeRange(pic.clip,pic.start,pic.end,{...range,type:split?'split':'trim'},split?allocateId():null);
    overlay=overlay.flatMap(c=>c.id===pic.clip.id?picPieces:[c]);
   }
   const sourceOffset=sound.clip.linkInOff||0,timelineOffset=sound.clip.linkOff||0,pictureStarts=pic.track==='video'?new Map(videoLayout(main).map(l=>[l.clip.id,l.start])):null;
   // Public times always refer to the picture, even for audio-initiated calls.
   // Slice both sources on that relative clock, then place sound at its offset.
   // Adding/subtracting the offset first would introduce avoidable source drift.
   // Keep aligned pairs' existing exact source arithmetic. Shifted pairs retain
   // their independently sliced audio source windows in the private plan.
   const audioPieces=planPluginFreeRange(sound.clip,pic.start,pic.end,{...range,type:split?'split':'trim'},split?allocateId():null).map((c,i)=>({...c,start:(pictureStarts?pictureStarts.get(picPieces[i].id):picPieces[i].start)+timelineOffset,...(timelineOffset===0?{in:picPieces[i].in+sourceOffset,out:picPieces[i].out+sourceOffset}:{}),speed:picPieces[i].speed||1}));
   if(split){const linkId=allocateId();picPieces[1]={...picPieces[1],linkId};audioPieces[1]={...audioPieces[1],linkId,linkOff:timelineOffset,linkInOff:sourceOffset};
    if(pic.track==='video')main=main.map(c=>c.id===picPieces[1].id?picPieces[1]:c);else overlay=overlay.map(c=>c.id===picPieces[1].id?picPieces[1]:c);
   }
   audio=audio.flatMap(c=>c.id===sound.clip.id?audioPieces:[c]);
   approvePair(pluginLinkedPair(model(),a.linkId,false));shiftedLinks.add(a.linkId);
   if(split){approvePair(pluginLinkedPair(model(),picPieces[1].linkId,false));shiftedLinks.add(picPieces[1].linkId);}
   continue;
  }

  if(['split','trim-main','reorder','reorder-linked'].includes(op.type)){
   if(mainById.size!==project.videoClips.length||beforeMain.some(l=>!Number.isFinite(l.start)||!Number.isFinite(l.end)||l.start<0||l.end<=l.start||!Number.isFinite(l.clip.in)||!Number.isFinite(l.clip.out)||l.clip.in<0||l.clip.out<=l.clip.in||!Number.isFinite(l.clip.speed||1)||(l.clip.speed||1)<=0)||isLayerLocked(project,'video',0))throw Error('Main sequence is invalid or locked.');
  }
  if(['split','trim-main'].includes(op.type)){
   main=planPluginMainRange(main,mainTarget(op.clipId),op,allocateId);continue;
  }
  if(op.type==='reorder-linked'){
   const declared=new Map();
   for(const spec of [{clipId:op.clipId,partnerClipId:op.partnerClipId},...op.companions]){
    const a=linkedTarget(spec.clipId),b=linkedTarget(spec.partnerClipId);
    if(a.linkId!==b.linkId)throw Error('Linked reorder targets belong to different groups.');
    const pair=pluginLinkedPair(model(),a.linkId,false);
    if(pair.picture.track!=='video'||![a,b].some(t=>t.track==='video'&&t.id===pair.picture.clip.id)||![a,b].some(t=>t.track==='audio'&&t.id===pair.sound.clip.id))throw Error('Linked reorder needs a complete main-picture/audio pair.');
    if([a,b].some(t=>originals.has(JSON.stringify([t.track,t.id]))))throw Error('Linked reorder cannot mix ordinary edits on the same partners.');
    declared.set(pair.picture.clip.id,pair);
   }
   const source=bindings.get(op.clipId).track==='video'?bindings.get(op.clipId):bindings.get(op.partnerClipId),anchor=op.beforeClipId===null?null:mainTarget(op.beforeClipId);
   const previous=videoLayout(main),next=planPluginMainReorder(main,source.id,anchor,op.transitions),layout=new Map(videoLayout(next).map(l=>[l.clip.id,l])),affected=[];
   // This per-operation check prevents an earlier explicit edit from granting
   // blanket permission to retime linked neighbours in later operations.
   for(const old of previous)if(old.clip.linkId){
    const now=layout.get(old.clip.id);
    if(old.index===now.index&&old.clip===now.clip&&Math.abs(old.start-now.start)<=1e-8&&Math.abs(old.end-now.end)<=1e-8)continue;
    const pair=declared.get(old.clip.id);if(!pair)throw Error('Name every affected linked main pair as an explicit companion.');
    affected.push(pair);
   }
   main=next;
   for(const pair of affected){
    const id=pair.sound.clip.id,start=layout.get(pair.picture.clip.id).start+(pair.sound.clip.linkOff||0);
    audio=audio.map(c=>c.id===id&&Math.abs(c.start-start)>1e-8?{...c,start}:c);
    const current=pluginLinkedPair(model(),pair.picture.clip.linkId,false);approvePair(current);
    shiftedLinks.add(current.picture.clip.linkId);reorderedLinked.add(current.picture.clip.id);reorderedAudio.add(id);
    managedTargets.add(current.picture.clip.id);managedTargets.add(id);
   }
   continue;
  }
  if(op.type==='reorder'){
   const id=mainTarget(op.clipId),anchor=op.beforeClipId===null?null:mainTarget(op.beforeClipId);
   if(main.find(c=>c.id===id)?.linkId)throw Error('Reordering linked clips needs reorder-linked.');
   const previous=videoLayout(main),next=planPluginMainReorder(main,id,anchor,op.transitions),layout=new Map(videoLayout(next).map(l=>[l.clip.id,l]));
   for(const old of previous)if(old.clip.linkId&&reorderedLinked.has(old.clip.id)){const now=layout.get(old.clip.id);if(old.index!==now.index||old.clip!==now.clip||Math.abs(old.start-now.start)>1e-8||Math.abs(old.end-now.end)>1e-8)throw Error('Reordering linked neighbours needs reorder-linked.');}
   main=next;
   continue;
  }
  const binding=bindings.get(op.clipId),publicClip=context.timeline.clips.find(c=>c.id===op.clipId);
  if(!binding||!publicClip||!EDITABLE_LANES.includes(binding.track))throw Error('Unknown clip edit target.');
  const key=TRACKS[binding.track],original=project[key]?.find(c=>c.id===binding.id);
  if(!original||original.gap||original.linkId||managedTargets.has(original.id)||clipLocked(project,binding.track,original))throw Error('Clip is unavailable, linked or locked.');
  if(publicClip.trackId!==`${binding.track}:${clipLayer(binding.track,original)}`||Math.abs(original.start-publicClip.start_sec)>1e-8||Math.abs(original.start+freeLen(binding.track,original)-publicClip.end_sec)>1e-8)throw Error('Clip target context changed.');
  const privateKey=JSON.stringify([binding.track,binding.id]);
  if(!originals.has(privateKey))originals.set(privateKey,{binding,original});
  const current=updated.get(privateKey)||original,oldStart=current.start,oldEnd=oldStart+freeLen(binding.track,current);
  let patch={start:op.start_sec};
  if(op.type==='trim'){
   const from=op.start_sec-oldStart,to=op.end_sec-oldStart;
   if(['overlay','audio'].includes(binding.track)){
    const speed=current.speed||1;if(!Number.isFinite(speed)||speed<=0)throw Error('Invalid clip speed.');
    // A start within the validator's tolerance of the clip start must not push the source in-point
    // a hair below zero (frame-snapped times rarely equal the stored float exactly).
    patch={...patch,in:Math.max(0,current.in+from*speed),out:current.in+to*speed,...sliceFades(current,from,to,oldEnd-oldStart),...sliceEffectTiming(current,from)};
    if(current.in+from*speed<-1e-8)patch.in=current.in+from*speed;
    const media=project.media.find(m=>m.id===current.mediaId);
    if(!Number.isFinite(patch.in)||!Number.isFinite(patch.out)||patch.in<0||(media?.type!=='image'&&Number.isFinite(media?.duration)&&patch.out>media.duration+1e-8))throw Error('Trim exceeds source bounds.');
   }else patch={...patch,duration:op.end_sec-op.start_sec,...(binding.track==='text'?{...cropWordTiming(current,from,to),...sliceTitleMotion(current,from,to)}:sliceEffectTiming(current,from))};
   if(binding.track==='text'&&current.caption&&current.words?.length&&patch.words?.length===0)throw Error('Trim would remove every measured caption word.');
   if(current.anim)patch.anim=sliceAnim(current.anim,from,to,oldEnd-oldStart);
  }
  updated.set(privateKey,{...current,...patch});
 }
 // Restore unchanged managed main records so link/unlink round trips are no-ops.
 if(managedTargets.size){main=main.map(c=>{const original=mainById.get(c.id)?.clip;if(!managedTargets.has(c.id)||!original||JSON.stringify(c)!==JSON.stringify(original))return c;if(approvedLinked.has(JSON.stringify(['video',c.id])))approvedLinked.set(JSON.stringify(['video',c.id]),original);return original;});if(main.length===project.videoClips.length&&main.every((c,i)=>c===project.videoClips[i]))main=project.videoClips;}
 for(const [key,clip] of updated){const {binding}=originals.get(key);if(binding.track==='overlay')overlay=overlay.map(c=>c.id===binding.id?clip:c);if(binding.track==='audio')audio=audio.map(c=>c.id===binding.id?clip:c);}
 const expected={...project,videoClips:main,overlayClips:overlay,audioClips:audio};
 for(const [key,clip] of updated){const {binding}=originals.get(key);if(!['overlay','audio'].includes(binding.track))expected[TRACKS[binding.track]]=expected[TRACKS[binding.track]].map(c=>c.id===binding.id?clip:c);}
 const freeChanges=[];
 for(const track of EDITABLE_LANES){const key=TRACKS[track],before=new Map(project[key].map(c=>[c.id,c]));for(const clip of expected[key])if(JSON.stringify(clip)!==JSON.stringify(before.get(clip.id))){if(clipLocked(project,track,clip))throw Error('Edited track is locked.');if(clip.linkId&&approvedLinked.get(JSON.stringify([track,clip.id]))!==clip)throw Error('Linked free clip was changed without an explicit pair operation.');freeChanges.push({track,clip});}}
 const reordered=main.length!==project.videoClips.length||main.some((c,i)=>c!==project.videoClips[i]);
 const affectedMain=new Set();
 if(reordered){
  // Inserting a split half or gap does not itself edit every later clip. Compare
  // relative order of original records separately from their absolute indices.
  const survivors=new Set(main.map(c=>c.id)),oldRanks=new Map(beforeMain.filter(l=>survivors.has(l.clip.id)).map((l,i)=>[l.clip.id,i]));
  const originalRanks=new Map(main.filter(c=>mainById.has(c.id)).map((c,i)=>[c.id,i]));
  for(const l of beforeMain)if(!survivors.has(l.clip.id))affectedMain.add(l.clip.id);
  for(const l of videoLayout(main)){
   const old=mainById.get(l.clip.id);
   if(!Number.isFinite(l.start)||!Number.isFinite(l.end)||l.start<0||l.end<=l.start||l.end>1e9)throw Error('Invalid edited main timing.');
   // Moving through empty time can pass another picture without editing it.
   // Its relative rank changes, but its exact record and absolute range do not.
   if(movedMain.size&&old&&old.clip===l.clip&&Math.abs(old.start-l.start)<=1e-8&&Math.abs(old.end-l.end)<=1e-8)continue;
   if(!old||oldRanks.get(l.clip.id)!==originalRanks.get(l.clip.id)||old.clip!==l.clip||Math.abs(old.start-l.start)>1e-8||Math.abs(old.end-l.end)>1e-8){
    if(l.clip.linkId&&old&&oldRanks.get(l.clip.id)!==originalRanks.get(l.clip.id)&&!movedMain.has(l.clip.id)&&!reorderedLinked.has(l.clip.id))throw Error('Reordering linked clips needs a separate explicit contract.');
    if(l.clip.linkId&&approvedLinked.get(JSON.stringify(['video',l.clip.id]))!==l.clip)throw Error('Main edit would retime or change an unapproved linked main clip.');
    affectedMain.add(l.clip.id);
   }
  }
  for(const lane of ['video','overlay','audio','text','effect'])for(const clip of project[TRACKS[lane]]||[])if(clip.pin?.to&&(pinTargets(clip.pin).some(id => affectedMain.has(id))||lane==='video'&&affectedMain.has(clip.id)))throw Error('Main edit would affect a motion-pin dependency.');
 }
 const dependencyIds=new Set([...affectedMain,...managedTargets,...freeChanges.filter(({clip})=>clip.linkId).map(({clip})=>clip.id)]);
 for(const track of Object.keys(TRACKS))for(const c of project[TRACKS[track]])if(c.pin?.to&&(pinTargets(c.pin).some(id => dependencyIds.has(id))||dependencyIds.has(c.id)))throw Error('Linked edit would affect a motion-pin dependency.');
 for(const c of approvedLinked.values())pluginLinkedPair(expected,c.linkId,!shiftedLinks.has(c.linkId));
 const clipsChanged=freeChanges.length+affectedMain.size;
 if(clipsChanged>64)throw Error('A clip transaction may affect at most 64 clips.');
 if(!clipsChanged)return {action:null,clipsChanged:0};
 for(const {track,clip} of freeChanges){
  const end=clip.start+freeLen(track,clip);
  const limit=track==='audio'&&reorderedAudio.has(clip.id)?Math.max(projectDuration(project),videoLayout(main).at(-1)?.end||0):projectDuration(project);
  if(!Number.isFinite(end)||clip.start<0||end>limit+1e-8)throw Error('Clip range exceeds the project.');
  if(['audio','overlay'].includes(track)){const media=project.media.find(m=>m.id===clip.mediaId);if(!Number.isFinite(clip.in)||!Number.isFinite(clip.out)||clip.in<0||clip.out<=clip.in||(media?.type!=='image'&&Number.isFinite(media?.duration)&&clip.out>media.duration+1e-8))throw Error('Clip edit exceeds source bounds.');}
  if(track!=='effect')for(const other of expected[TRACKS[track]])if(other.id!==clip.id&&clipLayer(track,other)===clipLayer(track,clip)&&other.start<end-1e-6&&clip.start<other.start+freeLen(track,other)-1e-6)throw Error('Clip edit would overlap another clip.');
 }
 return preparePluginClipPlan(project,expected,clipsChanged,shiftedLinks);
}

const historyOrigins=new WeakMap(),initialHistoryOrigin=Object.freeze({sequence:0,cacheSequence:0,source:{kind:'system'},reason:'open'});
export const historyOrigin=state=>historyOrigins.get(state)||initialHistoryOrigin;
export function historyReducer(state,a,preview=false){
 const previous=historyOrigin(state),plan=a.type==='pluginClipEdits'?pluginEditPlans.get(a.token):a.type==='pluginHistoryUndo'?pluginUndoPlans.get(a.token):null,next=reduceHistoryAction(state,a,preview);
 if(next!==state){
  const before=state.present,after=next.present,keys=new Set([...Object.keys(before||{}),...Object.keys(after||{})]),changed=[...keys].some(key=>key!=='craftAI'&&before?.[key]!==after?.[key]);
  if(!changed)historyOrigins.set(next,previous);
  else if(['mediaVisuals','projectVisuals'].includes(a.type))historyOrigins.set(next,{...previous,cacheSequence:previous.cacheSequence+1});
  else{
   const owner=state.agentEdit&&(a.agentToken||(['undoAgentEdit','abortAgentEdit'].includes(a.type)&&a.token))===state.agentEdit.token?state.agentEdit.source:null;
   const source=plan?.source||owner||(a.agentToken||a.type.startsWith('agent')?{kind:'agent'}:a.type.startsWith('plugin')?{kind:'extension'}:a.type==='load'?{kind:'system'}:{kind:'user'});
   historyOrigins.set(next,{sequence:previous.sequence+1,cacheSequence:previous.cacheSequence,source,reason:a.type==='pluginHistoryUndo'?'undo':['undo','redo'].includes(a.type)?a.type:a.type==='load'?'open':'edit'});
  }
 }
 return next;
}
function reduceHistoryAction(state, a, preview = false) {
  if(a.type==='pluginHistoryUndo'){
    const plan=pluginUndoPlans.get(a.token);if(!plan||plan.history!==state||state.agentEdit||state.gestureStart||!state.past.length||pluginEditsApplied(state,a)||!plan.verify())return state;
    const next=reduceHistoryAction(state,{type:'undo'},preview);return preview?next:{...next,pluginEditReceipts:[...(state.pluginEditReceipts||[]),a.token].slice(-256)};
  }
  let editToken;
  if(a.type==='pluginClipEdits'){
    const plan=pluginEditPlans.get(a.token);
    const sameBase=state.present===a.base||a.agentToken&&sameDocument(state.present,a.base);
    if(!plan||plan.history&&plan.history!==state||pluginEditsApplied(state,a)||plan.base!==a.base||!sameBase||state.gestureStart||(a.agentToken?state.agentEdit?.token!==a.agentToken:state.agentEdit)||plan.verify&&!plan.verify())return state;
    editToken=a.token;
    const next=state.present===plan.base?plan.next:{...plan.next,craftAI:state.present.craftAI};
    const preparedAction={},action={type:'batch',actions:plan.actions};
    preparedActions.set(preparedAction,{base:state.present,next,action});
    a={...action,preparedAction,...(a.agentToken?{agentToken:a.agentToken}:{}),...(a.coverExport?{coverExport:true}:{})};
  }
  let next = reduceHistory(state, a,!!editToken);
  const receipts=a.type==='load'?[]:state.pluginEditReceipts||[];
  if(!preview&&editToken&&next.present!==state.present)next={...next,pluginEditReceipts:[...receipts,editToken].slice(-256)};
  else if(next!==state&&receipts.length)next={...next,pluginEditReceipts:receipts};
  // Undo/gesture branches intentionally rebuild history objects. Retain the
  // interruption diagnosis until a new request or project explicitly clears it.
  if (state.agentInterruption && !next.agentInterruption && !['load', 'beginAgentEdit'].includes(a.type)) next = { ...next, agentInterruption: state.agentInterruption };
  markProjectSnapshot(next.present);
  return next;
}

function reduceHistory(state, a, extensionEdit = false) {
  const next = reduceHistoryStep(state, a, extensionEdit);
  // An edit of a group nested in a held drag is applied to the drag's start too, so the drag's next
  // update (computed from that start) keeps it instead of reverting it.
  if (!state.gestureNest || !next.gestureNest || next.present === state.present || next.gestureStart !== state.gestureStart) return next;
  return { ...next, gestureStart: reduceHistoryStep({ past: [], present: state.gestureStart, future: [] }, a, extensionEdit).present };
}
function reduceHistoryStep(state, a,extensionEdit=false) {
  if (a.type === 'beginAgentEdit') {
    if (typeof a.token !== 'string' || !a.token || state.agentEdit || state.gestureStart) return state;
    // An extension running the editor tools (context.editor.tools.run) opens the edit for itself:
    // its steps are attributed to it, so it can recognise its own edits in project events.
    const source = a.source?.kind === 'extension' && typeof a.source.extensionId === 'string' && a.source.extensionId ? { kind: 'extension', extensionId: a.source.extensionId } : null;
    return { ...state, agentInterruption: undefined, agentEdit: { token: a.token, base: state.present, steps: [], future: state.future, ...(a.atomic ? { atomic: true } : {}), ...(source ? { source } : {}) } };
  }
  if (a.type === 'endAgentEdit') return state.agentEdit?.token === a.token ? finishAgentEdit(state) : state;
  if (a.type === 'abortAgentEdit') {
    const { agentEdit, ...rest } = state;
    if (agentEdit?.token !== a.token || !agentEdit.atomic) return state;
    // A gesture opened during the transaction may still point to its tentative edits.
    return { ...rest, present: agentEdit.base, future: agentEdit.future,
      ...(state.gestureStart ? { gestureStart: agentEdit.base } : {}),
      ...(state.gestureNest ? { gestureNestBase: agentEdit.base } : {}) };
  }
  // An agent tool call starts: note how many steps the request has, so its undo can revert the whole
  // call (a call may dispatch several steps), not just its last step.
  if (a.type === 'markAgentCall') {
    const edit = state.agentEdit;
    if (!edit || edit.token !== a.token) return state;
    const n = edit.steps.length, calls = (edit.calls || []).filter(c => c < n);
    return { ...state, agentEdit: { ...edit, calls: [...calls, n] } };
  }
  if (a.type === 'undoAgentEdit') {
    const edit = state.agentEdit;
    if (!edit || edit.token !== a.token || !edit.steps.length) return state;
    // call: back to where the last call that changed something began; else one step.
    const start = a.call ? (edit.calls || []).filter(c => c < edit.steps.length).at(-1) ?? 0 : edit.steps.length - 1;
    const restored = edit.steps[start], steps = edit.steps.slice(0, start);
    return { ...state, present: withLiveToggles(state.present, restored),
      future: steps.length ? [] : edit.future, agentEdit: { ...edit, steps, calls: (edit.calls || []).filter(c => c < start) } };
  }
  if (a.type === 'craftChat') {
    if (a.projectId !== state.present.id) return state;
    // Chat is saved with the project but never creates timeline Undo steps.
    // Carry it across every snapshot, including an in-progress drag gesture.
    const patch = (p) => p && ({ ...p, craftAI: a.chat });
    return { ...state, present: patch(state.present), past: state.past.map(patch),
      future: state.future.map(patch), gestureStart: patch(state.gestureStart),
      ...(state.agentEdit ? { agentEdit: { ...state.agentEdit, base: patch(state.agentEdit.base), steps: state.agentEdit.steps.map(patch), future: state.agentEdit.future.map(patch) } } : {}) };
  }
  // Typing a project name is not an Undo step, so no later Undo may bring the old name back either.
  if (a.type === 'setProject' && a.transient && !a.agentToken && typeof a.patch?.name === 'string'
    && a.patch.name !== state.present.name && Object.keys(a.patch).length === 1) {
    const rename = (p) => p && { ...p, name: a.patch.name };
    return { ...state, present: rename(state.present), past: state.past.map(rename),
      future: state.future.map(rename), ...(state.gestureStart ? { gestureStart: rename(state.gestureStart) } : {}),
      ...(state.agentEdit ? { agentEdit: { ...state.agentEdit, base: rename(state.agentEdit.base), steps: state.agentEdit.steps.map(rename), future: state.agentEdit.future.map(rename) } } : {}) };
  }
  if (['setEditorialPlan', 'resolveEditorialPlan', 'selectChapterRoughCut'].includes(a.type)) {
    const p = state.present;
    if (a.projectId !== p.id || a.expected !== p.editorialPlan) return state;
    let value;
    if (a.type !== 'setEditorialPlan') {
      // Plan approval changes saved metadata only. A pending external timeline
      // validation can stay open while the user approves or dismisses the brief.
      if (state.gestureStart || a.agentToken || a.type === 'selectChapterRoughCut' && state.agentEdit) return state;
      try {
        value = a.type === 'selectChapterRoughCut' ? selectChapterRoughCut(p, a) : resolveEditorialPlan(p, a.planId, a.approve);
      } catch { return state; }
    } else {
      if (a.agentToken ? state.agentEdit?.token !== a.agentToken : state.agentEdit) return state;
      if (a.timeline !== editorialTimelineSignature(p)) return state;
      value = a.value;
    }
    const editorialPlan = normalizeEditorialPlan(value);
    // Editorial decisions survive timeline Undo. The restored content is
    // compared with each checkpoint when the plan is next read.
    const patch = snapshot => snapshot && ({ ...snapshot, editorialPlan });
    return { ...state, present: patch(p), past: state.past.map(patch), future: state.future.map(patch),
      gestureStart: patch(state.gestureStart), gestureNestBase: patch(state.gestureNestBase),
      ...(state.agentEdit ? { agentEdit: { ...state.agentEdit, base: patch(state.agentEdit.base),
        steps: state.agentEdit.steps.map(patch), future: state.agentEdit.future.map(patch) } } : {}) };
  }
  if (a.type === 'projectVisuals') {
    // Rendered cover files are derived presentation data, like mediaVisuals.
    // They must neither revoke an editor transaction nor enter timeline Undo.
    if (a.projectId !== state.present.id || !a.patch || Object.keys(a.patch).some(key => !['posterImage', 'posterImageAt'].includes(key))
      || a.patch.posterImage !== undefined && a.patch.posterImage !== null && typeof a.patch.posterImage !== 'string'
      || a.patch.posterImageAt !== undefined && (!Number.isFinite(a.patch.posterImageAt) || a.patch.posterImageAt < 0)) return state;
    const patch = p => p && ({ ...p, ...a.patch });
    return { ...state, present: patch(state.present), past: state.past.map(patch), future: state.future.map(patch), gestureStart: patch(state.gestureStart),
      ...(state.agentEdit ? { agentEdit: { ...state.agentEdit, base: patch(state.agentEdit.base), steps: state.agentEdit.steps.map(patch), future: state.agentEdit.future.map(patch) } } : {}) };
  }
  // File/slot callers validate synchronously to show an error before dispatch.
  // Keep direct load callers (templates, recovery and the test harness) safe too.
  if (a.type === 'load') {
    try { validateProject(a.project); } catch { return state; }
  }
  if (a.type === 'mediaVisuals') {
    // Most Undo snapshots share the same media array. Patch each distinct array
    // once instead of cloning the full library for every history checkpoint.
    const mediaCache = new Map(), patch = p => patchVisuals(p, a, mediaCache);
    return {
      ...state,
      past: state.past.map(patch),
      present: patch(state.present),
      future: state.future.map(patch),
      gestureStart: state.gestureStart && patch(state.gestureStart),
      ...(state.agentEdit ? { agentEdit: { ...state.agentEdit, base: patch(state.agentEdit.base),
        steps: state.agentEdit.steps.map(patch), future: state.agentEdit.future.map(patch) } } : {}),
    };
  }
  if(a.type==='customTrackState'){
    if(a.base!==state.present||!Array.isArray(a.operations)||a.operations.some(op=>op.type!=='update-track'||!op.patch||Object.keys(op.patch).some(key=>!['hidden','locked','muted','solo'].includes(key))))return state;
    try {
      const present=customTimelineEdit(state.present,a.operations);
      if(present===state.present)return state;
      const updates=new Map();
      for(const {id,patch} of a.operations)updates.set(id,{...updates.get(id),...patch});
      const trackTypes=new Map(present.customTracks.map(track=>[track.id,track.typeId]));
      // Native controls stay outside history. Carry just their changes into
      // snapshots so explicit SDK track updates can still be undone.
      const carry=project=>{
        if(!project?.customTracks?.some(track=>updates.has(track.id)&&track.typeId===trackTypes.get(track.id)))return project;
        return {...project,customTracks:project.customTracks.map(track=>updates.has(track.id)&&track.typeId===trackTypes.get(track.id)?{...track,...updates.get(track.id)}:track)};
      };
      const edit=state.agentEdit;
      return {...state,present,past:state.past.map(carry),future:state.future.map(carry),gestureStart:carry(state.gestureStart),
        ...(edit?{agentEdit:{...edit,base:carry(edit.base),steps:edit.steps.map(carry),future:edit.future.map(carry)}}:{})};
    } catch {return state;}
  }
  // Like the layer toggles, this switch is not a document edit: no Undo step, and undo / redo keep it.
  // It speaks for every layer, so the choices made layer by layer end with it.
  if (a.type === 'setFollowMain') {
    const layerState = Object.fromEntries(Object.entries(state.present.layerState || {}).flatMap(([key, value]) => {
      const { ripple, ...rest } = value;
      return Object.values(rest).some(Boolean) ? [[key, rest]] : [];
    }));
    return { ...state, present: { ...state.present, followMain: !!a.on, layerState } };
  }
  if (a.type === 'setLayerState') {
    // Lock / hide / mute / solo toggles are view-and-guard state, NOT document edits: they
    // never push an undo step, and undo / redo never change them (they are carried over
    // the restored project below, like mediaVisuals patches the visuals).
    const key = layerKey(a.track, a.layer);
    const cur = { ...layerStateOf(state.present, a.track, a.layer), ...a.patch };
    const layerState = { ...(state.present.layerState || {}) };
    if (!cur.locked && !cur.hidden && !cur.muted && !cur.solo && (cur.ripple === undefined || !!cur.ripple === !!state.present.followMain)) delete layerState[key];
    else layerState[key] = cur;
    if (JSON.stringify(layerState) === JSON.stringify(state.present.layerState || {})) return state;
    if (a.agentToken && state.agentEdit?.token !== a.agentToken) return state;
    const present = { ...state.present, layerState };
    const edit = state.agentEdit;
    if (!edit?.atomic) return { ...state, present };
    if (a.agentToken !== edit.token) return { ...finishAgentEdit(state, a), present };
    return { ...state, present };
  }
  // Only the owner may add to an open agent transaction. A manual document edit
  // first commits the agent checkpoint, then revokes its token. Later in-flight
  // agent results cannot overwrite that manual edit or absorb it into Undo.
  if (a.agentToken && state.agentEdit?.token !== a.agentToken) return state;
  // Explicit history/navigation intent revokes ownership immediately. Other
  // actions must first pass locks/validation and actually change the document.
  // A late blur, ignored callback or rejected edit is not a new edit, and neither
  // is pressing on a clip: the timeline begins a gesture on every press before
  // it knows whether this is a drag or a selection. A gesture interrupts the
  // request at its first real change (below), never by starting.
  // A held gesture (a drag) keeps sending updates computed from its start: an Undo / Redo now
  // would be re-applied by the next update and end the gesture early. They wait for the release.
  if (state.gestureStart && ['undo', 'redo'].includes(a.type)) return state;
  if (state.agentEdit && !a.agentToken && ['undo', 'redo', 'load'].includes(a.type)) return historyReducer(finishAgentEdit(state, a), a);
  if (a.type === 'undo') {
    if (!state.past.length) return state;
    const restored = state.past[state.past.length - 1];
    return { past: state.past.slice(0, -1), present: withLiveToggles(state.present, restored), future: [state.present, ...state.future] };
  }
  if (a.type === 'redo') {
    if (!state.future.length) return state;
    const restored = state.future[0];
    return { past: [...state.past, state.present], present: withLiveToggles(state.present, restored), future: state.future.slice(1) };
  }
  // Folds every undo step created since `from` (a past.length noted earlier) into one, so a whole AI request
  // can be undone with a single Undo.
  if (a.type === 'collapseHistory') {
    if (state.past.length <= a.from) return state;
    return { ...state, past: state.past.slice(0, a.from + 1) };
  }
  // A group (group: true — a clip job's result, a shortcut's several edits) that lands while a drag
  // holds the gesture nests inside it: the drag's start is kept, the group's edits are applied to that
  // start as well (reduceHistory), and the group becomes its own Undo step when it ends.
  if (a.type === 'beginGesture') {
    if (a.group && state.gestureStart) return { ...state, gestureNest: (state.gestureNest || 0) + 1, ...(state.gestureNest ? {} : { gestureNestBase: state.gestureStart }) };
    const { gestureNest, gestureNestBase, ...rest } = state;
    return { ...rest, gestureStart: state.present };
  }
  if (a.type === 'endGesture' && a.group && state.gestureNest) {
    const { gestureNestBase: before, ...rest } = state;
    if (state.gestureNest > 1) return { ...rest, gestureNestBase: before, gestureNest: state.gestureNest - 1 };
    delete rest.gestureNest;
    if (state.agentEdit || before === state.gestureStart) return rest;
    return { ...rest, past: [...state.past, before].slice(-100), future: [] };
  }
  if (a.type === 'endGesture') {
    const { gestureNest, gestureNestBase, ...rest } = state, start = state.gestureStart;
    // Still owned by the request: the gesture changed nothing itself (its first change would have
    // ended the request), so any difference is the agent's and belongs to the agent's Undo step.
    if (state.agentEdit) return { ...rest, gestureStart: null };
    if (!start || start === state.present) return { ...rest, gestureStart: null };
    return { past: [...state.past, start].slice(-100), present: resizeAutomaticCoverage(start, state.present), future: [], gestureStart: null };
  }
  // Locked layers refuse edits before anything is computed (undo / redo returned above,
  // so history navigation is never blocked by a lock).
  if (actionLocked(state.present, a)) return state;
  const prepared = preparedStep(state.present, a);
  const reuse = prepared && !state.gestureStart;
  if (a.type === 'applyTimelineEdits' && !reuse) return state;
  const editBase = a.type === 'trimClip' && state.gestureStart ? state.gestureStart : state.present;
  let reduced = reuse ? prepared.next : a.type === 'trimClip' ? trimClip(editBase, a) : reduceProject(state.present, a);
  const ripple = !reuse && !extensionEdit && ripplesMain(a, editBase) ? rippleWithMain(editBase, reduced, a) : null;
  if (ripple) reduced = ripple.project;
  const cutPieces = cutOrigins(reduced);
  if ((!reuse || extensionEdit) && a.coverExport && reduced !== state.present) {
    // This tail is coverage for free-track content, not a user-authored gap.
    // Recompute it after intermediate insert/trim actions so importing a whole
    // song and then choosing a short range cannot leave an unwanted long tail.
    const tail = trailingCoverage(reduced);
    const covered = tail !== null;
    const base = covered ? { ...reduced, videoClips: reduced.videoClips.slice(0, -1) } : reduced;
    const naturalEnd = exportDuration(base);
    // Coverage is for content the action added, or content that played inside the old export and
    // moved: a ripple that carries music or a title which already ran past the end must not grow
    // a black tail to reach it (that content was never part of the export).
    const oldEnd = exportDuration(state.present), origins = cutPieces;
    let required = naturalEnd;
    for (const track of FREE_TRACKS) {
      const key = TRACKS[track];
      const oldById = new Map((state.present[key] || []).map(c => [c.id, c]));
      for (const clip of reduced[key] || []) {
        const piece = !oldById.has(clip.id) && oldById.has(origins?.get(clip.id)); // cut from an existing clip
        const old = oldById.get(piece ? origins.get(clip.id) : clip.id);
        const end = clip.start + freeLen(track, clip);
        const oldClipEnd = old ? old.start + freeLen(track, old) : 0;
        if (!old || ((covered || piece || Math.abs(end - oldClipEnd) > 1e-7) && oldClipEnd <= oldEnd + 1e-7)) required = Math.max(required, end);
      }
    }
    if (covered || required > naturalEnd + 1e-7) {
      // Custom tracks can outlast Main. Append from Main's actual end, not
      // from the end of a custom layer that is composited over it.
      const endOfMain = videoLayout(base.videoClips).at(-1)?.end ?? 0;
      const length = required > naturalEnd + 1e-7 ? required - endOfMain : 0;
      // A wording or styling change needs no write to a locked Main track.
      if (!covered || Math.abs(clipLen(tail) - length) > 1e-7) {
        if (isLayerLocked(state.present, 'video', 0)) return state;
        const gap = length ? { ...newGap(tail?.id ?? `${a.clipId || a.id || uid()}~tail`, length), agentCoverage: true } : null;
        reduced = gap ? { ...base, videoClips: [...base.videoClips, gap] } : base;
      }
    }
  }
  if (reduced === state.present) return state;
  // A trim drag recomputes every move from the gesture's start, so its linked partner is
  // synced against that same start: diffed against the previous move, the side the user
  // drags looked unchanged and the pair flipped back.
  const linkBase = editBase;
  let next = reduced;
  if (!reuse) {
    // Only an exact private prepared batch can preserve already validated
    // complete pairs. JSON actions and unrelated reducer paths cannot opt in.
    const clipPlan=a.type==='batch'&&a.actions.length===1&&a.actions[0].type==='preparedPluginClips'?pluginClipArrays.get(a.actions[0].token):null;
    const placedPlan=clipPlan?.base===state.present?placeLayers(reduced,state.present):null;
    const preserved=placedPlan&&Object.entries(clipPlan.arrays).every(([key,value])=>placedPlan[key]===value)?clipPlan.preservedLinks:null;
    // Loads carry their own pairs. Check ripple collisions at the partners'
    // final positions, before automatic layer placement can hide a collision.
    const isTrim = a.type === 'trimClip' || (a.type === 'update' && a.trimWindow);
    const synced = a.type === 'load' ? reduced : syncLinked(linkBase, reduced, preserved, isTrim);
    if (ripple?.moved.some(({ track, clip }) => clip.start < -1e-6 ||
      !a.followMain && !followsByDefault(editBase, a) && LAYERED[track] && !layerFree(synced, track, layerOf(clip), clip.start, freeLen(track, clip), clip.id))) return state;
    next = placeLayers(synced, a.type === 'load' ? undefined : state.present);
    if (!a.coverExport && !state.gestureStart && a.type !== 'load') next = resizeAutomaticCoverage(state.present, next);
  }
  if (next !== state.present && placementBlocked(state.present, next, a)) return state;
  if (!reuse && next !== state.present) {
    // Older projects can contain drift. Loading or unrelated edits must not
    // freeze them; reject only a newly introduced or worsened mismatch.
    if (a.type !== 'load') {
      const prior = linkPairs(linkBase);
      const presentStart = picStarts(linkBase), nextStart = picStarts(next);
      const drift = (startOf, pair) => {
        if (!pair?.pic || !pair?.aud) return [0, 0, 0, 0];
        const pic = pair.pic.clip, aud = pair.aud.clip;
        return [aud.start - startOf(pair.pic.track, pic) - (aud.linkOff || 0), aud.in - pic.in - (aud.linkInOff || 0),
          aud.out - pic.out - (aud.linkInOff || 0), (aud.speed || 1) - (pic.speed || 1)].map(Math.abs);
      };
      for (const [id, pair] of linkPairs(next)) {
        const was = drift(presentStart, prior.get(id));
        if (drift(nextStart, pair).some((value, i) => value > 1e-6 && value > was[i] + 1e-6)) return state;
      }
      if (outOfBounds(state.present, next)) return state;
    }
  }
  if (next === state.present) return state;
  // Cut pieces keep their lineage through later edits (until a load), for coverage and validation.
  const lineage = cutPieces || (a.type !== 'load' && cutOrigins(state.present));
  if (lineage) cutPieceOrigins.set(next, lineage);
  if (a.type === 'load') return { past: [], present: next, future: [] };
  if (state.agentEdit && !a.agentToken) state = finishAgentEdit(state, a);
  // An agent step while the user holds a gesture moves the gesture's base along, so a manual trim
  // or drag that follows starts from the agent's latest result instead of reverting it.
  if (state.agentEdit && a.agentToken === state.agentEdit.token) return { ...state, present: next, future: [],
    ...(state.gestureStart ? { gestureStart: next } : {}),
    agentEdit: { ...state.agentEdit, steps: [...state.agentEdit.steps, state.present] } };
  if (a.transient || state.gestureStart) return { ...state, present: next };
  return { ...(state.agentInterruption ? { agentInterruption: state.agentInterruption } : {}), past: [...state.past, state.present].slice(-100), present: next, future: [] };
}

// Playback quality: which copy of a video the player plays. 'full' is the original chain; the other
// levels play a scaled copy whose longest side is capped (electron/media/quality.cjs has the same math for
// the generator; the test suite asserts the two agree). The export always reads m.path.
export const PLAYBACK_QUALITIES = ['full', 'high', 'medium', 'low'];
export const QUALITY_MAX_SIDE = { high: 1280, medium: 960, low: 640 };
export const QUALITY_LABELS = { full: 'Full', high: 'High', medium: 'Medium', low: 'Low' };

let playbackQuality = 'full';
export const setPlaybackQuality = (q) => { playbackQuality = PLAYBACK_QUALITIES.includes(q) ? q : 'full'; };
export const getPlaybackQuality = () => playbackQuality;
export const proxyPrefOn = () => playbackQuality !== 'full';

const evenPx = (n) => Math.max(2, Math.round(n / 2) * 2);
// The pixel size a level's copy of a video gets, or null when no copy is needed (see quality.cjs).
export function qualityTargetSize(width, height, quality) {
  const max = QUALITY_MAX_SIDE[quality];
  if (!max || !width || !height) return null;
  const long = Math.max(width, height);
  if (long <= max) return null;
  const s = max / long;
  return { width: evenPx(width * s), height: evenPx(height * s) };
}

// What state a media item's copy for `quality` is in:
// 'na' (level Full, not a video, or the source already fits the level), 'ready' (the level's own
// copy exists), 'fallback' (no copy yet: a smaller copy or the original plays meanwhile), 'failed'
// (generation failed; not retried until the file is imported again).
export function levelCopyState(m, quality) {
  if (!m || m.type !== 'video') return 'na';
  if (quality === 'full') return !m.proxy && (m.proxyRequired || supportsFullSeekProxy(m))
    ? m.proxyFailed ? 'failed' : 'fallback' : 'na';
  const p = m.proxies && typeof m.proxies === 'object' ? m.proxies[quality] : undefined;
  if (typeof p === 'string') return 'ready';
  if (p === false) return 'failed';
  if (m.width && m.height && !qualityTargetSize(m.width, m.height, quality)) return 'na';
  return 'fallback';
}

// The file the player plays for `m` at an explicit quality level. Fallback order below Full: the
// level's own copy, then the closest smaller existing copy (a lower level's copy, or the legacy
// light copy — about medium-sized), then the preview proxy / the original.
export function previewPathFor(m, quality) {
  if (!m) return m;
  if (quality === 'full' || m.type !== 'video') return fullPreviewPath(m);
  if (m.width && m.height && !qualityTargetSize(m.width, m.height, quality)) return m.proxy || m.path;
  const p = m.proxies && typeof m.proxies === 'object' ? m.proxies : {};
  if (typeof p[quality] === 'string') return p[quality];
  const smaller = quality === 'high' ? [p.medium, m.lightProxy, p.low] : quality === 'medium' ? [m.lightProxy, p.low] : [m.lightProxy];
  for (const c of smaller) if (typeof c === 'string' && c) return c;
  return m.proxy || m.path;
}
export const previewPath = (m, quality = playbackQuality) => previewPathFor(m, quality);

// Player view zoom (session-only view state; never saved to the project, never touches export).
// `z` is relative to the Fit size, (x, y) the pan in screen px, `fit` marks the Fit menu choice.
export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 4;
export const FIT_VIEW = Object.freeze({ z: 1, x: 0, y: 0, fit: true });
export const clampZoom = (z) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
export function clampPan(view, stageW, stageH) {
  const mx = Math.max(0, ((view.z - 1) * (stageW || 0)) / 2) + 60;
  const my = Math.max(0, ((view.z - 1) * (stageH || 0)) / 2) + 60;
  return { ...view, x: Math.min(mx, Math.max(-mx, view.x)), y: Math.min(my, Math.max(-my, view.y)) };
}
export function applyZoomChoice(view, choice, stageW, stageH) {
  if (choice === 'fit') return { ...FIT_VIEW };
  const z = clampZoom(choice / 100);
  if (z <= 1) return { z, x: 0, y: 0, fit: false };
  return clampPan({ z, x: view.x || 0, y: view.y || 0, fit: false }, stageW, stageH);
}
export function zoomByFactor(view, factor, stageW, stageH) {
  const z = clampZoom(view.z * factor);
  if (z <= 1) return { ...FIT_VIEW };
  return clampPan({ z, x: view.x || 0, y: view.y || 0, fit: false }, stageW, stageH);
}
// The CSS transform for the stage element: identity (undefined) at Fit, else centre-anchored
// pan + scale. Percentages in the zoom menu are z x 100 relative to the Fit size.
export function zoomTransform(view) {
  if (!view || (view.fit && view.z === 1 && !view.x && !view.y)) return undefined;
  return `translate(${Math.round(view.x || 0)}px, ${Math.round(view.y || 0)}px) scale(${view.z})`;
}

// The platform the paths come from: the renderer's (the preload exposes it), else the process's own
// (plain Node: tests and tools).
const hostPlatform = () => (typeof window !== 'undefined' && window.api?.platform) || (typeof process !== 'undefined' && process.platform) || '';
// A file:// URL for a local path. Only on Windows is a backslash a separator: on macOS and Linux it is
// an ordinary file-name character, encoded with the rest of the name.
export function toFileUrl(p, platform = hostPlatform()) {
  const parts = (platform === 'win32' ? p.replace(/\\/g, '/') : p).split('/');
  return 'file:///' + parts.map((s, i) => (i === 0 && /^[a-zA-Z]:$/.test(s) ? s : encodeURIComponent(s))).join('/');
}

export function formatTime(t) {
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  const f = Math.floor((t % 1) * 100);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(f).padStart(2, '0')}`;
}

// Reusable clip settings. Voice enhancement contains audio rendered from the source clip.
export const ATTRIBUTE_KEYS = ['filter', 'filterIntensity', 'adjust', 'grade', 'effects', 'pluginEffects', 'transform', 'opacity', 'blend', 'chroma', 'mask', 'crop', 'customMask', 'speed', 'volume'];
export function pickAttributes(c) {
  return Object.fromEntries(ATTRIBUTE_KEYS.filter((k) => c[k] !== undefined).map((k) => [k, c[k]]));
}

// Effects as timeline objects for the Effects lane: free effects (their own id, movable and trimmable) and
// effects applied to clips (key "<track>|<clipId>|<effectId>", spanning and following the clip).
export function effectObjects(p) {
  const out = (p.effectClips || []).map((e) => ({ key: e.id, free: true, fx: e.fx, start: e.start, duration: e.duration, clip: e }));
  for (const l of videoLayout(p.videoClips)) {
    if (l.clip.gap) continue;
    for (const fx of l.clip.effects || []) out.push({ key: `video|${l.clip.id}|${fx}`, track: 'video', clipId: l.clip.id, fx, start: l.start, duration: l.end - l.start });
  }
  for (const c of p.overlayClips || []) {
    for (const fx of c.effects || []) out.push({ key: `overlay|${c.id}|${fx}`, track: 'overlay', clipId: c.id, fx, start: c.start, duration: freeLen('overlay', c) });
  }
  return out;
}
export const parseEffectKey = (key) => {
  const [track, clipId, fx] = String(key).split('|');
  return { track, clipId, fx };
};
