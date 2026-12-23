// The preview's shared audio graph, created for the timeline level meter (item 11).
//
// The preview player sounds through plain media elements (main slots, overlay videos, audio
// clips), each with its own volume/mute — there was no single node to meter. This module adds
// ONE AudioContext with a unity master gain: every sounding element is routed through it once
// (createMediaElementSource, guarded — an element can only ever be sourced once), and a stereo
// analyser tap hangs off the master. Playback behaviour is unchanged: an element's own
// volume/mute/speed shape the signal its source node emits. A separate monitor gain
// controls listening volume AFTER the meter tap, without changing the project's mix.
//
// The tap meters the summed project mix, post per-clip gain and muting. Turning down
// monitoring leaves these levels visible. Neither node touches export audio.
//
// One staging correction lives here: clip volume runs 0..2 in the project, but a media
// element's own volume clamps at 1 — so a clip set louder than unity used to sound (and
// meter) at unity in the preview while the export applied the full gain (the meter hid up
// to +6 dB of export level). Each wired element therefore gets a gain node between its
// source and the master, and applyElementVolume() splits the requested gain across the
// element (<= 1) and the node (the > 1 part), so preview and meter carry the true staging.
import { preferenceStorage } from '../../state/preferences.js';

let graph = null;
const wired = new WeakSet();
const gains = new WeakMap();
// An element can be sourced only once in its life: its source node is kept for a re-wire after unwireElement.
const sources = new WeakMap();
const listeners = new Set();
export const DEFAULT_PREVIEW_VOLUME = 0.5;
let previewAudio;
export function getPreviewAudio() {
  if (previewAudio) return previewAudio;
  previewAudio = { volume: DEFAULT_PREVIEW_VOLUME, muted: false };
  try {
    const saved = JSON.parse(preferenceStorage.getItem('clipcraft.previewAudio') || 'null');
    if (typeof saved?.volume === 'number' && Number.isFinite(saved.volume)) previewAudio.volume = Math.max(0, Math.min(1, saved.volume));
    if (typeof saved?.muted === 'boolean') previewAudio.muted = saved.muted;
  } catch { /* Use the default listening level when storage is unavailable. */ }
  return previewAudio;
}
const monitorLevel = () => {
  const { volume, muted } = getPreviewAudio();
  return muted ? 0 : volume;
};
export const subscribePreviewAudio = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };
// Library auditions play outside the timeline mix and follow its listening controls.
export function followPreviewAudio(element) {
  const sync = () => { const { volume, muted } = getPreviewAudio(); element.volume = volume; element.muted = muted; };
  sync();
  return subscribePreviewAudio(sync);
}
export function resetNewProjectPreviewVolume() {
  const { volume, muted } = getPreviewAudio();
  setPreviewAudio({ volume: DEFAULT_PREVIEW_VOLUME, muted: muted || volume === 0 });
}
export function setPreviewAudio(patch) {
  const current = getPreviewAudio();
  const volume = typeof patch.volume === 'number' && Number.isFinite(patch.volume)
    ? Math.max(0, Math.min(1, patch.volume)) : current.volume;
  const muted = typeof patch.muted === 'boolean' ? patch.muted : current.muted;
  if (volume === current.volume && muted === current.muted) return;
  previewAudio = { volume, muted };
  if (graph) graph.monitor.gain.value = monitorLevel();
  try { preferenceStorage.setItem('clipcraft.previewAudio', JSON.stringify(previewAudio)); } catch { /* In-memory preference still works. */ }
  for (const listener of listeners) listener();
}

export function ensureAudioGraph() {
  if (graph) return graph;
  try {
    const ctx = new AudioContext();
    const master = ctx.createGain();
    master.gain.value = 1;
    const monitor = ctx.createGain();
    monitor.gain.value = monitorLevel();
    master.connect(monitor);
    monitor.connect(ctx.destination);
    const splitter = ctx.createChannelSplitter(2);
    const left = ctx.createAnalyser();
    const right = ctx.createAnalyser();
    left.fftSize = 2048;
    right.fftSize = 2048;
    // A splitter treats channels discretely. Downmix surround dialogue and effects
    // to stereo before measuring, while the monitor keeps its speaker layout.
    const stereoMeter = ctx.createGain();
    stereoMeter.channelCount = 2;
    stereoMeter.channelCountMode = 'explicit';
    master.connect(stereoMeter);
    stereoMeter.connect(splitter);
    splitter.connect(left, 0);
    splitter.connect(right, 1);
    graph = { ctx, master, monitor, left, right };
    restAudioGraph();
  } catch {
    graph = null; // no WebAudio (or a second context refused) — the meter rests at floor
  }
  return graph;
}

// Route one media element through the master. Safe to call repeatedly and on any element:
// already-wired elements are skipped, and an element that refuses (already sourced elsewhere)
// is left on its native output rather than breaking playback.
export function wireElement(el) {
  if (!el || wired.has(el)) return;
  const g = ensureAudioGraph();
  if (!g) return;
  try {
    const src = sources.get(el) || g.ctx.createMediaElementSource(el);
    sources.set(el, src);
    const gain = g.ctx.createGain();
    gain.gain.value = 1;
    src.connect(gain);
    gain.connect(g.master);
    gains.set(el, gain);
    wired.add(el);
  } catch { /* leave the element native */ }
}

// Takes an element out of the graph. A connected source keeps its element (and its decoder) alive and
// processing for the whole session, so every element the preview retires is unwired.
export function unwireElement(el) {
  if (!el || !wired.has(el)) return;
  try { sources.get(el)?.disconnect(); } catch { /* already disconnected */ }
  try { gains.get(el)?.disconnect(); } catch { /* already disconnected */ }
  gains.delete(el);
  wired.delete(el);
}

// A media element leaving the preview for good: stop it, release its file and decoder, and unwire it.
export function retireElement(el) {
  if (!el) return;
  try { el.pause?.(); if (el.hasAttribute?.('src')) { el.removeAttribute('src'); el.load?.(); } } catch { /* already released */ }
  unwireElement(el);
}

// Apply a clip's effective gain (0..2, fades and muting already folded in by the player) to
// one element. Wired elements: the element's own volume takes the <= 1 part (it shapes the
// source node's signal) and the gain node takes any part above unity, so the product the
// analysers see is the requested gain at every setting. The monitor gain then sets
// listening volume. Unwired elements apply monitoring directly with native clamping.
export function applyElementVolume(el, volume) {
  if (!el) return;
  const g = Math.max(0, volume || 0);
  const node = gains.get(el);
  el.volume = Math.min(1, g * (node ? 1 : monitorLevel()));
  if (node) node.gain.value = g > 1 ? g : 1;
}

// A running context mixes silence and keeps the audio device open for as long as the editor is
// open, so it only runs while a player holds it. The hold spans the whole playback, gaps between
// clips included: waking the device at a clip boundary would delay that clip. The rest is delayed
// until the meter has fallen to its floor. A suspended graph does not pull its media elements, so
// playback waits for the resume instead of losing its first moment.
const REST_DELAY_MS = 1500;
let holds = 0, restTimer = null;
function restAudioGraph() {
  clearTimeout(restTimer);
  restTimer = holds || !graph ? null : setTimeout(() => { graph.resting = true; graph.ctx.suspend?.().catch(() => {}); }, REST_DELAY_MS);
}
// Keeps the graph running until the returned release is called.
export function holdAudioGraph() {
  const g = ensureAudioGraph();
  holds++;
  clearTimeout(restTimer);
  // The state still reads "running" while a suspend is on its way, so the request is remembered too.
  if (g && (g.resting || g.ctx.state === 'suspended')) g.ctx.resume().catch(() => {});
  if (g) g.resting = false;
  let held = true;
  return () => { if (!held) return; held = false; holds--; restAudioGraph(); };
}

// The stereo analysers on the master, or null before the graph exists. The meter reads peaks
// from these; buffers are the caller's (preallocated) — this never allocates per frame.
export function meterAnalysers() {
  return graph ? { left: graph.left, right: graph.right } : null;
}
