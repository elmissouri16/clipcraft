import PreviewRenderErrors from './PreviewRenderErrors.jsx';
import { actionFor, shortcutHint, withShortcut } from '../../../app/keymap.js';
import { audioGain, mainAudioWeight } from '../../audio/fades.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createTimeIndex } from '../../timeline/timeIndex.js';
import { FIT_VIEW, QUALITY_LABELS, QUALITY_MAX_SIDE, applyZoomChoice, clipLen, formatTime, freeLen, getPlaybackQuality, levelCopyState, previewPath, toFileUrl, videoLayout, zoomByFactor, zoomTransform } from "../../../state/store.js";
import { hasMotion } from "../../timeline/anim.js";
import { fitFactors, mediaToStage, stageToMedia, stateAtPinned } from "../../timeline/track.js";
import { aspectRatioOf, dragCrop, moveCrop } from '../cropMath.js';
import { pictureGeometry, stageToSource } from '../pictureGeometry.js';
import { Check, ChevronLeft, ChevronRight, ChevronUp, Gauge, LoaderCircle, Maximize, Minimize, PanelRightClose, PanelRightOpen, Pause, Pen, Play, SkipBack, SkipForward, ZoomIn } from 'lucide-react';
import { clipCss } from "../../effects/effects.js";
import { drawTextLayer } from "../../text/render.js";
import { createTextFrameState } from '../../text/frameState.js';
import { applyElementVolume, holdAudioGraph, retireElement, wireElement } from "../../audio/audioTap.js";
import { fontsReady, onFontsChanged } from "../../text/fonts.js";
import { isInternal, readPayload } from "../../timeline/dnd.js";
import { applyChromaKey, blendOf, chromaOf, chromaParams, cropOf, customMaskCanvas, decoStyle, hasCrop, hasCustomMask, layerStyle, transformOf } from '../visual.js';
import TransformBox from './TransformBox.jsx';
import PlaybackMediaPool from './PlaybackMediaPool.jsx';
import MediaPeek from './MediaPeek.jsx';
import FrameAnnotation from './FrameAnnotation.jsx';
import PreviewVolume from "../../audio/components/PreviewVolume.jsx";
import { fxTransition } from "../../effects/catalog.js";
import { easeValue } from "../../effects/easing.js";
import { fxGL } from "../../effects/gl.js";
import { onLutLoaded } from '../../effects/lut.js';
import { subscribePluginEffects } from '../../plugins/effectRegistry.js';
import { createDrawMemo } from '../drawMemo.js';
import { classicViaShader, drawOverlayPasses, pixelPasses, overlayRanges } from "../../effects/apply.js";
import { anchorCorrection, interpolateTime } from '../playbackClock.js';
import { gifSourceTime, isTimelineAnimatedImage, releaseGif, syncGif } from '../gifFrame.js';
import { drawTransitionFrame } from '../transitionFrame.js';
import { t } from '../../../i18n/index.js';
import { catalogName } from '../../../i18n/catalog.js';

// Overlay effects (snow, sparkles, fire...) of every clip on screen at time t, drawn in project pixels.
// The export draws the same function into its text layer frames (src/features/export/exportText.js).
export function drawFxOverlays(ctx, project, t, W, H) {
  drawOverlayPasses(ctx, project, t, W, H);
}

// ---- Effect region outline: the selected effect's region as a draggable dashed box ----
// Resolves the selected effect instance (Effects-track clip, or an effect attached to a clip)
// to its region + the store write for it; null when the selection has no region to show.
export function regionTarget(project, selection) {
  if (selection?.track !== 'effect' || !selection.id) return null;
  if (!selection.id.includes('|')) {
    const c = (project.effectClips || []).find((x) => x.id === selection.id);
    return c?.region ? { region: c.region, write: (dispatch, region) => dispatch({ type: 'update', track: 'effect', id: c.id, patch: { region } }) } : null;
  }
  const [track, clipId, fx] = selection.id.split('|');
  const clip = (track === 'overlay' ? project.overlayClips || [] : project.videoClips || []).find((c) => c.id === clipId);
  const region = clip?.fxRegions?.[fx];
  return region ? { region, write: (dispatch, r) => dispatch({ type: 'update', track, id: clipId, patch: { fxRegions: { ...(clip.fxRegions || {}), [fx]: r } } }) } : null;
}

const clamp01 = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function RegionOverlay({ region, write, dispatch }) {
  const ref = useRef(null);
  const startDrag = (mode) => (e) => {
    e.stopPropagation();
    e.preventDefault();
    const box = ref.current?.parentElement?.getBoundingClientRect();
    if (!box) return;
    const o = { ...region };
    const x0 = e.clientX;
    const y0 = e.clientY;
    dispatch({ type: 'beginGesture' });
    const move = (ev) => {
      const dx = (ev.clientX - x0) / box.width;
      const dy = (ev.clientY - y0) / box.height;
      if (mode === 'move') write(dispatch, { ...o, x: clamp01(o.x + dx, 0, 1 - o.w), y: clamp01(o.y + dy, 0, 1 - o.h) });
      else write(dispatch, { ...o, w: clamp01(o.w + dx, 0.05, 1 - o.x), h: clamp01(o.h + dy, 0.05, 1 - o.y) });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      dispatch({ type: 'endGesture' });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    <div ref={ref} className={`fx-region ${region.shape === 'ellipse' ? 'ellipse' : ''}`} role="presentation"
      style={{ left: `${region.x * 100}%`, top: `${region.y * 100}%`, width: `${region.w * 100}%`, height: `${region.h * 100}%` }}
      onPointerDown={startDrag('move')}>
      <div className="fx-region-handle" onPointerDown={startDrag('size')} />
    </div>
  );
}

const drawn = createDrawMemo();
const maskCv = typeof document !== 'undefined' ? document.createElement('canvas') : null;
const croppedPhotos = new WeakMap();
const staticPhoto = (media) => !media.customInput && (/\.(?:jpe?g|bmp)$/i.test(media.path)
  || (media.vcodec === 'png' && media.container !== 'apng' && /\.png$/i.test(media.path)));

function drawKeyed(cv, src, w, h, chroma, passes = [], opts = {}) {
  if (!w || !h) return;
  const crop = opts.crop || null;
  const custom = opts.custom || null;
  const cpu = chroma.on || !!custom;
  // CPU work (chroma key, custom mask) runs at 640 px; otherwise the frame is processed at the playback
  // quality's resolution — a scaled proxy needs no more, Full/High keep the 1280 px ceiling.
  const cap = cpu ? 640 : Math.min(1280, QUALITY_MAX_SIDE[getPlaybackQuality()] || 1280);
  const sw = crop ? w * (1 - crop.l - crop.r) : w;
  const sh = crop ? h * (1 - crop.t - crop.b) : h;
  // The canvas has the SURVIVING REGION's aspect (not the source's): the layer element's
  // object-fit: contain then fits the region into the frame at a uniform scale — the
  // picture is never stretched over the uncropped fit box (the export fits it the same
  // way, electron/export/layers.cjs).
  const k = Math.min(1, cap / sw);
  const cw = Math.max(2, Math.round(sw * k));
  const ch = Math.max(2, Math.round(sh * k));
  if (cv.width !== cw || cv.height !== ch) {
    croppedPhotos.delete(cv);
    cv.width = cw;
    cv.height = ch;
  }
  const ctx = cv.getContext('2d');
  if (cv.dataset.renderError) cv.dataset.renderError='';
  try {
    // Crop-only photos can be sampled directly at preview size. The shader upload
    // would transfer every source pixel on each playback frame or scrub update.
    if (opts.staticPhoto && crop && !cpu && !passes.length) {
      const key = `${src.currentSrc}|${w}|${h}|${crop.l}|${crop.t}|${sw}|${sh}`;
      if (croppedPhotos.get(cv) === key) return;
      croppedPhotos.delete(cv);
      drawn.forget(cv);
      ctx.clearRect(0, 0, cw, ch);
      ctx.drawImage(src, crop.l * w, crop.t * h, sw, sh, 0, 0, cw, ch);
      croppedPhotos.set(cv, key);
      return;
    }
    croppedPhotos.delete(cv);
    const color = parseInt(chroma.color.slice(1), 16), params = chromaParams(chroma);
    // The display refreshes more often than the source has frames: the same frame with the same
    // look is already on the canvas. Paused, every draw is asked for, so it always runs.
    const inputs = drawn.inputs(src, [w, h, cw, ch, chroma.on, chroma.color, params.similarity, params.blend, params.spill,
      crop?.l, crop?.t, crop?.r, crop?.b, custom], passes);
    if (opts.playing && drawn.same(cv, inputs)) return;
    drawn.forget(cv); // until this draw succeeds
    const key = cpu || crop ? { key: { on: chroma.on, color: [(color >> 16)&255, (color >> 8)&255, color&255],
      params: [params.similarity, params.blend, params.spill], custom,
      crop: crop ? [crop.l, crop.t, 1-crop.l-crop.r, 1-crop.t-crop.b] : [0,0,1,1] } } : null;
    // Match export: shade the source before crop/keying. Sampling a cropped
    // source first changes region coordinates, spatial effects and key colors.
    const beforeCrop = key && passes.length;
    const rw = beforeCrop ? Math.max(2, Math.round(w * Math.min(1, cap / w))) : cw;
    const rh = beforeCrop ? Math.max(2, Math.round(h * Math.min(1, cap / w))) : ch;
    const out = fxGL().effects(src, rw, rh, key ? [...passes, key] : passes);
    ctx.clearRect(0, 0, cw, ch);ctx.drawImage(out, 0, 0, cw, ch);
    drawn.keep(cv, inputs);
    return;
  } catch(error) { if(passes.length)cv.dataset.renderError='Could not render an effect: '+error.message; /* Keep normal preview fallback. */ }
  // The sub-rectangle of a source-geometry painted mask that survives the crop,
  // in that companion's own pixels.
  const subRect = (ew, eh) => (crop
    ? [crop.l * ew, crop.t * eh, (1 - crop.l - crop.r) * ew, (1 - crop.t - crop.b) * eh]
    : [0, 0, ew, eh]);
  try {
    ctx.drawImage(src, ...(crop ? [crop.l * w, crop.t * h, sw, sh] : [0, 0, w, h]), 0, 0, cw, ch);
    if (cpu) {
      const frame = ctx.getImageData(0, 0, cw, ch);
      if (chroma.on) applyChromaKey(frame.data, chroma);
      const d = frame.data;
      const multiplyAlpha = (companion, ew, eh) => {
        if (maskCv.width !== cw || maskCv.height !== ch) {
          maskCv.width = cw;
          maskCv.height = ch;
        }
        const mctx = maskCv.getContext('2d', { willReadFrequently: true });
        mctx.drawImage(companion, ...subRect(ew, eh), 0, 0, cw, ch);
        const a = mctx.getImageData(0, 0, cw, ch).data;
        for (let i = 3; i < d.length; i += 4) d[i] = (d[i] * a[i - 3]) / 255;
      };
      if (custom) multiplyAlpha(custom, custom.width, custom.height);
      ctx.putImageData(frame, 0, 0);
    }
    if (passes.length) {
      const out = fxGL().effects(cpu || crop ? cv : src, cw, ch, passes);
      ctx.clearRect(0, 0, cw, ch);
      ctx.drawImage(out, 0, 0);
    }
  } catch {
    // The frame is not decoded yet; the seeked / load handlers draw again.
  }
}

// Playback uses the wall clock as master; media elements are kept in sync with it.
// The main track uses two "slots" (clip index % 2) so that during a transition the outgoing
// and incoming clips are both on screen, mirroring FFmpeg's xfade at export.
const DRIFT = 0.25;
const PREVIEW_SPEEDS = [1, 1.25, 1.5, 2];

// Seamless source swaps (playback-quality copies landing, quality level switched): when the
// element's file changes, the element reloads and would restart at frame 0 — the playhead
// jumping back is the visible glitch. Instead the swap is armed: every sync while the new file
// loads records where playback should be, and the moment its metadata lands the element is
// placed on that exact position (and resumed, if playing) before any frame of it is shown.
const swapWants = new WeakMap(); // el -> { time, playing } wanted once the new source can seek
function armSwap(el) {
  const onMeta = () => {
    delete el.dataset.swap;
    const w = swapWants.get(el);
    if (!w) return;
    try { el.currentTime = Math.max(0, w.time); } catch { /* not seekable yet; the drift check below lands it */ }
    if (w.playing) el.play().catch(() => {});
  };
  el.addEventListener('loadedmetadata', onMeta, { once: true });
}

const graphicSources = new WeakMap();
function syncMedia(el, url, localTime, playing, volume, rate = 1, graphic) {
  if(window.frameInspection?.onFrame)el.dataset.frameExpectedTime=String(Math.max(0,localTime));
  if (el.dataset.src !== url || graphic && graphic !== graphicSources.get(el)) {
    graphicSources.set(el, graphic);
    el.dataset.src = url;
    el.dataset.swap = '1';
    swapWants.set(el, { time: localTime, playing });
    el.src = url;
    armSwap(el);
  } else if (el.dataset.swap) {
    swapWants.set(el, { time: localTime, playing }); // keep the landing spot current while it loads
  }
  applyElementVolume(el, volume);
  // A media element refuses (throws on) a rate outside 1/16..16x; a project saved with a slower
  // clip plays at the floor instead of blanking the editor.
  const playRate = Number.isFinite(rate) ? Math.min(16, Math.max(0.0625, rate)) : 1;
  // A source load resets the element to its default playback rate.
  if (el.defaultPlaybackRate !== playRate) el.defaultPlaybackRate = playRate;
  if (el.playbackRate !== playRate) el.playbackRate = playRate;
  if (el.readyState >= 1 && Math.abs(el.currentTime - localTime) > (playing ? DRIFT * playRate : 0.01)) el.currentTime = localTime;
  if (playing && el.paused && !el.dataset.swap) el.play().catch(() => {});
  if (!playing && !el.paused) el.pause();
}

// The Voice Enhancer's cached file for a clip, when on and rendered for the clip's current
// range (a re-trim makes it stale and inert, exactly as in the export — electron/media/ffmpeg.cjs
// enhancePathOf). The file covers [clip.in, clip.out], so its timeline starts at 0.
const enhPath = (c) => {
  const e = c.enhance;
  if (!e || !e.on || !e.path) return null;
  if (Math.abs((e.from ?? -1) - (c.in || 0)) > 0.02 || Math.abs((e.to ?? -1) - (c.out ?? -1)) > 0.02) return null;
  return e.path;
};

function transitionStyles(type, p) {
  const s = { in: {}, out: {}, flash: null };
  switch (type) {
    case 'fade':
    case 'dissolve': s.in.opacity = p; break;
    case 'fadeblack':
    case 'fadewhite':
      s.in.opacity = p < 0.5 ? 0 : 1;
      s.flash = { color: type === 'fadeblack' ? '#000' : '#fff', opacity: p < 0.5 ? 2 * p : 2 * (1 - p) };
      break;
    case 'wipeleft': s.in.clipPath = `inset(0 0 0 ${(1 - p) * 100}%)`; break;
    case 'wiperight': s.in.clipPath = `inset(0 ${(1 - p) * 100}% 0 0)`; break;
    case 'slideleft': s.in.transform = `translateX(${(1 - p) * 100}%)`; s.out.transform = `translateX(${-p * 100}%)`; break;
    case 'slideright': s.in.transform = `translateX(${-(1 - p) * 100}%)`; s.out.transform = `translateX(${p * 100}%)`; break;
    case 'circleopen': s.in.clipPath = `circle(${p * 75}% at 50% 50%)`; break;
    default: s.in.opacity = p;
  }
  return s;
}

export default function Preview({
  project, editProject, selection, onSelect, dispatch, time, seekVer, playing, duration, onTime, onEnd, onTogglePlay, onSeek, onDropItem,
  peek, onClosePeek, onAddPeek, quality = 'full', onQualityChange, clockRef, mediaUrl = toFileUrl,
  trackPick, onTrackPoint,
  cropEdit, onCropDraft, textOverflow,
  colorPick, onColorPicked,
  propertiesCollapsed = false, onToggleProperties,
  frameAnnotation, onStartAnnotation, onCloseAnnotation, onCaptureAnnotation, onAttachAnnotation,
}) {
  const [dropOver, setDropOver] = useState(false);
  const [previewSpeed, setPreviewSpeed] = useState(1);
  const slots = [useRef(null), useRef(null)];
  const pictures = [useRef(null), useRef(null)];
  const vids = [useRef(null), useRef(null)];
  const decos = [useRef(null), useRef(null)]; // mask outline / glow above each clip
  const imgs = [useRef(null), useRef(null)];
  const gifs = [useRef(null), useRef(null)];
  useEffect(() => {
    const canvases = gifs.map(ref => ref.current);
    return () => canvases.forEach(releaseGif);
  }, []);
  const layers = [useRef(null), useRef(null)];
  const keyed = [useRef(null), useRef(null)];
  const lastApply = useRef({ t: 0, playing: false });
  const timeLabel = useRef(null);
  const leadRef = useRef(null); // the main-track video element the playback clock anchors to
  const trCanvas = useRef(null);
  const trBufs = useRef({ a: null, b: null });
  const flashRef = useRef(null);
  const audioEls = useRef({});
  const enhEls = useRef({}); // clip id -> hidden <audio> playing an enhanced picture clip's sound
  const overlayEls = useRef({}); // clip id -> { slot, layer, v, img, cv }
  const previouslyActive = useRef({ overlays: [], audio: [], enhanced: new Set() });
  const stageRef = useRef(null);
  const [scale, setScale] = useState(1);
  // Full screen player (button or F, Esc to leave): only the video and the transport bar.
  const playerRef = useRef(null);
  const [full, setFull] = useState(false);
  // Level meter tap (item 11): route every sounding element through the shared audio graph,
  // once per element. Runs each commit; the graph guards repeats. Matte/keying videos are muted
  // by design and are not part of the mix, so they are skipped.
  useEffect(() => {
    const main = [vids[0].current, vids[1].current];
    main.forEach(wireElement);
    return () => main.forEach(retireElement);
  }, []);
  useEffect(() => { if (playing) return holdAudioGraph(); }, [playing]);
  useEffect(() => {
    const on = () => setFull(document.fullscreenElement === playerRef.current);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  const toggleFull = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else playerRef.current?.requestFullscreen().catch(() => {});
  };
  // Transport menus (playback quality, zoom): at most one open; closes on outside click / Escape.
  const [menu, setMenu] = useState(null); // 'quality' | 'zoom' | null
  useEffect(() => {
    if (!menu) return;
    const down = (e) => { if (!e.target.closest('.transport-menu-wrap')) setMenu(null); };
    const key = (e) => { if (e.key === 'Escape') setMenu(null); };
    document.addEventListener('mousedown', down);
    window.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); window.removeEventListener('keydown', key); };
  }, [menu]);
  // Player view zoom: session-only view state (never saved, never touches clips or export).
  const wrapRef = useRef(null);
  const [view, setView] = useState(FIT_VIEW);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (e) => {
      e.preventDefault();
      if (playerRef.current?.classList.contains('annotating')) return;
      const factor = Math.exp(-e.deltaY * 0.0016);
      setView((v) => zoomByFactor(v, factor, stageRef.current?.clientWidth, stageRef.current?.clientHeight));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);
  // Dragging empty stage area pans a zoomed view. Drags starting on the transform layer or any
  // control keep their own behaviour (the transform layer handles clip dragging itself).
  const onStageMouseDown = (e) => {
    // Crop mode owns the stage (CROP-3 addendum, 2026-11-01): while it is open, no
    // view pan — a drag there must only ever move the crop frame, never the picture.
    if (e.button !== 0 || view.fit || cropEdit || frameAnnotation || e.target.closest('.tbox-layer, button, input, select, textarea, a')) return;
    const sx = e.clientX;
    const sy = e.clientY;
    const v0 = view;
    const move = (ev) => setView((v) => {
      const w = stageRef.current?.clientWidth;
      const h = stageRef.current?.clientHeight;
      const mx = Math.max(0, ((v.z - 1) * (w || 0)) / 2) + 60;
      const my = Math.max(0, ((v.z - 1) * (h || 0)) / 2) + 60;
      return { ...v, x: Math.min(mx, Math.max(-mx, v0.x + ev.clientX - sx)), y: Math.min(my, Math.max(-my, v0.y + ev.clientY - sy)) };
    });
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const stageDims = () => [stageRef.current?.clientWidth, stageRef.current?.clientHeight];
  // True while some video in the project still waits for its copy at the current quality level.
  const preparing = project.media.some((m) => levelCopyState(m, quality) === 'fallback');
  useEffect(() => {
    const onKey = (e) => {
      if (e.defaultPrevented || actionFor(e) !== 'fullscreen' || playerRef.current?.classList.contains('annotating') ||
        document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) || e.target.isContentEditable) return;
      e.preventDefault();
      toggleFull();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const mediaById = useMemo(() => Object.fromEntries(project.media.map((m) => [m.id, m])), [project.media]);
  const layout = useMemo(() => videoLayout(project.videoClips), [project.videoClips]);
  const mainIndex = useMemo(() => createTimeIndex(layout, l => l.start, l => l.end), [layout]);
  const overlayIndex = useMemo(() => createTimeIndex(project.overlayClips || [], c => c.start, c => c.start + freeLen('overlay', c)), [project.overlayClips]);
  const audioIndex = useMemo(() => createTimeIndex(project.audioClips, c => c.start, c => c.start + freeLen('audio', c)), [project.audioClips]);

  const apply = (t, isPlaying) => {
    lastApply.current = { t, playing: isPlaying };
    leadRef.current = null;
    const enhSounding = new Set(); // enhanced picture clips heard at t; the rest get paused below
    // A transition from or into a gap (a deleted, deactivated or hidden clip) runs against the
    // background, as the export's xfade with the gap's background frames does: the gap takes a
    // slot of its own, filled with the background colour, for the transition's length.
    const here = mainIndex.at(t), crossing = here.length === 2 && here[1].trans > 0;
    const active = here.filter(l => mediaById[l.clip.mediaId] || (crossing && l.clip.gap));
    const incoming = active.length === 2 ? active[1] : null;
    const fxTr = incoming && incoming.trans > 0 ? fxTransition(incoming.clip.transition.type,incoming.clip.transition) : null;
    const tr = incoming && incoming.trans > 0 && !fxTr ? transitionStyles(incoming.clip.transition.type, (t - incoming.start) / incoming.trans) : null;

    [0, 1].forEach((k) => {
      const slot = slots[k].current;
      const v = vids[k].current;
      const img = imgs[k].current;
      const gif = gifs[k].current;
      const item = active.find((l) => l.index % 2 === k);
      slot.style.opacity = '1';
      slot.style.transform = '';
      slot.style.clipPath = 'none';
      const layer = layers[k].current;
      const cv = keyed[k].current;
      if (!item) {
        releaseGif(gif);
        slot.style.visibility = 'hidden';
        if (!v.paused) v.pause();
        return;
      }
      const c = item.clip;
      const m = mediaById[c.mediaId];
      const animated = isTimelineAnimatedImage(m);
      gif.style.display = animated ? 'block' : 'none';
      if (!animated) releaseGif(gif);
      slot.dataset.previewClip = c.id;
      const fx = c.effects || [];
      slot.style.visibility = 'visible';
      slot.style.zIndex = item === incoming ? 2 : 1;
      layer.style.display = c.gap ? 'none' : '';
      if (decos[k].current) decos[k].current.style.display = c.gap ? 'none' : '';
      if (c.gap) {
        if (!v.paused) v.pause();
        if (tr) Object.assign(slot.style, item === incoming ? tr.in : tr.out);
        return;
      }
      pictures[k].current.style.filter = clipCss(c);
      pictures[k].current.style.mixBlendMode = blendOf(c).css;
      const motionNow = (hasMotion(c) || c.pin) ? stateAtPinned(project, { track: 'video', clip: c }, t - item.start, clipLen(c)) : undefined;
      Object.assign(layer.style, layerStyle(c, project.width, project.height, motionNow));
      if (decos[k].current) Object.assign(decos[k].current.style, decoStyle(c, project.width, project.height, motionNow));
      const chroma = chromaOf(c);
      slot.classList.toggle('vignette', fx.includes('vignette') && !classicViaShader(c, 'vignette'));
      const flip = `scale(${fx.includes('mirror') && !classicViaShader(c, 'mirror') ? -1 : 1}, ${fx.includes('flipv') && !classicViaShader(c, 'flipv') ? -1 : 1})`;
      if (tr) Object.assign(slot.style, item === incoming ? tr.in : tr.out);
      if (m.type === 'image') {
        v.style.display = 'none';
        if (!v.paused) v.pause();
        img.style.display = animated ? 'none' : 'block';
        const url = mediaUrl(m.path);
        if (animated) {
          gif.style.transform = flip;
          syncGif(gif, url, gifSourceTime(c, item.start, t, project.fps), redraw);
        } else {
          img.style.transform = flip;
          if (img.dataset.src !== url) { img.dataset.src = url; img.src = url; }
        }
      } else {
        img.style.display = 'none';
        v.style.display = 'block';
        v.style.transform = flip;
        const speed = c.speed || 1;
        const rate = speed * previewSpeed;
        // Voice Enhancer: the video element goes silent and a hidden audio element plays the
        // enhanced file (which starts at the clip's in-point, so its time is the local time).
        const ep = enhPath(c);
        const localTime = t - item.start;
        const weight = mainAudioWeight(here, item, t);
        const gain = c.muted ? 0 : audioGain(c, localTime, item.end - item.start) * weight;
        syncMedia(v, mediaUrl(previewPath(m)), c.in + localTime * speed, isPlaying, ep ? 0 : gain, rate, m.graphic);
        if (ep && enhEls.current[c.id]) {
          enhSounding.add(c.id);
          syncMedia(enhEls.current[c.id], mediaUrl(ep), localTime * speed, isPlaying, gain, rate);
        }
        // The playback clock anchors to the lead (non-incoming) clip's element.
        if (item !== incoming || !leadRef.current) leadRef.current = { el: v, item, clip: c, rate };
      }
      // Chroma key: the media element stays (it plays the sound and decodes), the keyed canvas is what shows.
      const src = animated ? gif : m.type === 'image' ? img : v;
      const pfx = pixelPasses(project, c, item.start, t - item.start);
      // While this clip is being visually cropped, the player shows its FULL source so the
      // crop frame can be dragged over the whole picture; the crop applies again on Done.
      const crop = cropEdit && c.id === cropEdit.id ? null : (hasCrop(c) ? cropOf(c) : null);
      const custom = hasCustomMask(c) ? customMaskCanvas(c, m.width || project.width, m.height || project.height) : null;
      const processed = chroma.on || pfx.length > 0 || !!crop || !!custom;
      cv.style.display = processed ? 'block' : 'none';
      src.style.visibility = processed ? 'hidden' : ''; // '' inherits: 'visible' would show through a hidden slot
      if (processed) {
        cv.style.transform = flip;
        if (animated) { if (gif.dataset.frameReady === 'true') drawKeyed(cv, gif, gif.width, gif.height, chroma, pfx, { crop, custom, playing: isPlaying }); }
        else if (m.type === 'image') { if (img.complete) drawKeyed(cv, img, m.customInput?m.width:img.naturalWidth, m.customInput?m.height:img.naturalHeight, chroma, pfx, { crop, custom, playing: isPlaying, staticPhoto: staticPhoto(m) }); }
        else if (v.readyState >= 2) drawKeyed(cv, v, v.videoWidth, v.videoHeight, chroma, pfx, { crop, custom, playing: isPlaying });
      }
    });

    // Animated transitions: both clips are drawn into small frames and mixed by the same expression the export uses.
    const tc = trCanvas.current;
    if(!fxTr&&tc.dataset.renderError)tc.dataset.renderError='';
    if (fxTr) {
      const outgoing = active[0];
      const pw = Math.min(960, project.width);
      const ph = Math.max(2, Math.round((pw * project.height) / project.width));
      if (tc.width !== pw || tc.height !== ph) { tc.width = pw; tc.height = ph; }
      const frameOf = (item, key) => {
        const k = item.index % 2;
        const m = mediaById[item.clip.mediaId];
        let off = trBufs.current[key];
        if (!off || off.width !== pw || off.height !== ph) { off = document.createElement('canvas'); off.width = pw; off.height = ph; trBufs.current[key] = off; }
        if (item.clip.gap) {
          const g = off.getContext('2d');
          g.fillStyle = project.background || '#000000'; g.fillRect(0, 0, pw, ph);
          off.dataset.renderError = '';
          return off;
        }
        const kc = keyed[k].current;
        const srcEl = kc.style.display === 'block' ? kc : isTimelineAnimatedImage(m) ? gifs[k].current : m.type === 'image' ? imgs[k].current : vids[k].current;
        const motion = (hasMotion(item.clip) || item.clip.pin) ? stateAtPinned(project, {track:'video',clip:item.clip},t-item.start,clipLen(item.clip)) : undefined;
        off.dataset.renderError='';
        try { drawTransitionFrame(off,srcEl,item.clip,project,motion,redraw); } catch(error) { off.dataset.renderError='Could not render a transition: '+error.message; }
        return off;
      };
      const a = frameOf(outgoing, 'a');
      const b = frameOf(incoming, 'b');
      tc.dataset.renderError=a.dataset.renderError||b.dataset.renderError||'';
      const p = easeValue(incoming.clip.transition?.ease, (t - incoming.start) / incoming.trans);
      let out = null;
      try { out = fxGL().transition(a, b, pw, ph, p, fxTr.expr); } catch(error) { tc.dataset.renderError='Could not render a transition: '+error.message; }
      if (out) {
        tc.getContext('2d').drawImage(out, 0, 0);
        tc.style.display = 'block';
        slots.forEach((s) => { s.current.style.opacity = '0'; });
      } else {
        // No WebGL 2, or the expression did not compile: the plain cross-fade of the non-shader path.
        tc.style.display = 'none';
        slots[incoming.index % 2].current.style.opacity = String(Math.min(1, Math.max(0, p)));
      }
    } else if (tc) {
      tc.style.display = 'none';
    }
    const fl = flashRef.current;
    fl.style.opacity = tr && tr.flash ? tr.flash.opacity : 0;
    if (tr && tr.flash) fl.style.background = tr.flash.color;

    // Overlay clips (picture in picture): same layer model as the main track, drawn above it.
    const activeOverlays = overlayIndex.at(t);
    const activeOverlayIds = new Set(activeOverlays.map(c => c.id));
    const overlayUpdates = new Map([...previouslyActive.current.overlays, ...activeOverlays].map(c => [c.id, c]));
    previouslyActive.current.overlays = activeOverlays;
    overlayUpdates.forEach((c) => {
      const el = overlayEls.current[c.id];
      const m = mediaById[c.mediaId];
      if (!el || !el.slot || !m) return;
      const lt = t - c.start;
      const on = activeOverlayIds.has(c.id);
      el.slot.style.visibility = on ? 'visible' : 'hidden';
      if (!on) {
        releaseGif(el.gif);
        if (el.v && !el.v.paused) el.v.pause();
        return;
      }
      const fx = c.effects || [];
      el.slot.style.filter = clipCss(c);
      el.slot.style.mixBlendMode = blendOf(c).css;
      const motionNow = (hasMotion(c) || c.pin) ? stateAtPinned(project, { track: 'overlay', clip: c }, lt, clipLen(c)) : undefined;
      Object.assign(el.layer.style, layerStyle(c, project.width, project.height, motionNow));
      if (el.deco) Object.assign(el.deco.style, decoStyle(c, project.width, project.height, motionNow));
      el.slot.classList.toggle('vignette', fx.includes('vignette') && !classicViaShader(c, 'vignette'));
      const flip = `scale(${fx.includes('mirror') && !classicViaShader(c, 'mirror') ? -1 : 1}, ${fx.includes('flipv') && !classicViaShader(c, 'flipv') ? -1 : 1})`;
      const chroma = chromaOf(c);
      const live = !!(c.graphicDraft && el.live?.dataset.ready);
      const animated = !live && isTimelineAnimatedImage(m);
      el.gif.style.display = animated ? 'block' : 'none';
      if (!animated) releaseGif(el.gif);
      const src = live ? el.live : animated ? el.gif : m.type === 'image' ? el.img : el.v;
      el.v.style.display = m.type === 'video' && !live ? 'block' : 'none';
      el.img.style.display = m.type === 'image' && !live && !animated ? 'block' : 'none';
      if (el.live) el.live.style.display = live ? 'block' : 'none';
      src.style.transform = flip;
      if (live) { if (!el.v.paused) el.v.pause(); }
      else if (animated) syncGif(el.gif, mediaUrl(m.path), gifSourceTime(c, c.start, t, project.fps), redraw);
      else if (m.type === 'image') {
        const url = mediaUrl(m.path);
        if (el.img.dataset.src !== url) { el.img.dataset.src = url; el.img.src = url; }
      } else {
        const speed = c.speed || 1;
        const rate = speed * previewSpeed;
        const ep = enhPath(c);
        syncMedia(el.v, mediaUrl(previewPath(m)), c.in + lt * speed, isPlaying, ep || c.muted ? 0 : audioGain(c, lt, clipLen(c)), rate, m.graphic);
        if (ep && enhEls.current[c.id]) {
          enhSounding.add(c.id);
          syncMedia(enhEls.current[c.id], mediaUrl(ep), lt * speed, isPlaying, c.muted ? 0 : audioGain(c, lt, clipLen(c)), rate);
        }
      }
      const pfx = pixelPasses(project, c, c.start, lt);
      const crop = cropEdit && c.id === cropEdit.id ? null : (hasCrop(c) ? cropOf(c) : null);
      const custom = hasCustomMask(c) ? customMaskCanvas(c, m.width || project.width, m.height || project.height) : null;
      const processed = chroma.on || pfx.length > 0 || !!crop || !!custom;
      el.cv.style.display = processed ? 'block' : 'none';
      src.style.visibility = processed ? 'hidden' : ''; // '' inherits: 'visible' would show through a hidden slot
      if (processed) {
        el.cv.style.transform = flip;
        if (animated) { if (src.dataset.frameReady === 'true') drawKeyed(el.cv, src, src.width, src.height, chroma, pfx, { crop, custom, playing: isPlaying }); }
        else if (live || m.type === 'image') { if (src.complete) drawKeyed(el.cv, src, m.customInput?m.width:src.naturalWidth, m.customInput?m.height:src.naturalHeight, chroma, pfx, { crop, custom, playing: isPlaying, staticPhoto: !live && staticPhoto(m) }); }
        else if (el.v.readyState >= 2) drawKeyed(el.cv, el.v, el.v.videoWidth, el.v.videoHeight, chroma, pfx, { crop, custom, playing: isPlaying });
      }
    });

    const activeAudio = audioIndex.at(t);
    const activeAudioIds = new Set(activeAudio.map(c => c.id));
    const audioUpdates = new Map([...previouslyActive.current.audio, ...activeAudio].map(c => [c.id, c]));
    previouslyActive.current.audio = activeAudio;
    audioUpdates.forEach((c) => {
      const el = audioEls.current[c.id];
      const m = mediaById[c.mediaId];
      if (!el || !m) return;
      const len = freeLen('audio', c);
      const lt = t - c.start;
      if (activeAudioIds.has(c.id)) {
        const g = c.muted ? 0 : audioGain(c, lt, len);
        const ep = enhPath(c);
        const speed = c.speed || 1;
        syncMedia(el, mediaUrl(ep || m.path), (ep ? 0 : c.in) + lt * speed, isPlaying, g, speed * previewSpeed);
      } else if (!el.paused) el.pause();
    });

    // Enhanced picture clips that are not on screen at t fall silent.
    for (const id of previouslyActive.current.enhanced) {
      const el = enhEls.current[id];
      if (el && !enhSounding.has(id) && !el.paused) el.pause();
    }
    previouslyActive.current.enhanced = enhSounding;
    if (timeLabel.current) {
      const label = formatTime(t);
      if (timeLabel.current.textContent !== label) timeLabel.current.textContent = label;
    }
    drawText(t);
  };

  // Paused: when a seek or an image load finishes, draw again (keyed canvases need the decoded frame).
  const redraw = () => {
    if (!lastApply.current.playing) apply(lastApply.current.t, false);
  };

  // LUT files and plugin definitions load after the project that uses them: draw again when they arrive.
  const [looks, setLooks] = useState(0);
  useEffect(() => {
    const changed = () => setLooks(n => n + 1);
    const offLuts = onLutLoaded(changed), offPlugins = subscribePluginEffects(changed);
    return () => { offLuts(); offPlugins(); };
  }, []);

  // Paused: show the frame at `time`. The list names everything apply() reads, so App renders that
  // change none of it (panels, chat, saves) do not redraw the picture.
  useEffect(() => {
    if (!playing) {
      const at = clockRef?.current.playing ? clockRef.current.time : time;
      apply(at, false);
      if (clockRef) clockRef.current = { ...clockRef.current, time: at, stamp: performance.now(), playing: false, rate: 1 };
      if (at !== time) onTime(at);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, time, seekVer, project, mediaUrl, quality, previewSpeed, cropEdit, looks, window.devicePixelRatio]);

  // Read live edits without canceling the next playback frame. Chat persistence
  // also replaces the project object, often several times between two frames.
  const playbackFrame = useRef(null);
  playbackFrame.current = { apply, duration, onTime, onEnd, rate: previewSpeed };

  // Playing: a media-anchored clock. The position interpolates from the last anchor at
  // display rate; whenever the lead video element disagrees by more than 50 ms the anchor
  // is corrected — snapped forward if the media is ahead, HELD (never rewound) if the
  // media stalled, so a decode hiccup pauses the playhead instead of the old behaviour
  // (wall clock runs on, then a jump-cut seek when the drift threshold trips). The clock
  // is also published to clockRef every frame: the timeline's playhead reads it directly
  // from the DOM side, so it glides even when React renders drop frames.
  useEffect(() => {
    if (!playing) return;
    // Position the decoders at the requested frame before consulting the media clock.
    playbackFrame.current.apply(time, false);
    const master = { time, stamp: performance.now(), rate: playbackFrame.current.rate };
    const controlVersion = clockRef?.current.controlVersion;
    let raf;
    const tick = () => {
      // A seek/load can update the shared clock before React commits its effect
      // cleanup. The previous playback loop must never overwrite that command.
      if (clockRef && clockRef.current.controlVersion !== controlVersion) return;
      const frame = playbackFrame.current;
      const stamp = performance.now();
      let t = interpolateTime(master.time, master.stamp, stamp, master.rate);
      const lead = leadRef.current;
      // A decoder running at a clamped rate can't be the reference for timeline time.
      if (lead?.el && lead.el.playbackRate === lead.rate && lead.el.readyState >= 2 && !lead.el.seeking && !lead.el.dataset.swap && !lead.el.paused && t >= lead.item.start && t < lead.item.end) {
        const mt = lead.item.start + (lead.el.currentTime - lead.clip.in) / (lead.clip.speed || 1);
        const fix = Number.isFinite(mt) ? anchorCorrection(mt, t) : null;
        if (fix) { master.time = fix.time; master.stamp = stamp; t = fix.time; }
      }
      if (master.rate !== frame.rate) {
        // Finish the elapsed interval at the old rate, then change slope at t.
        master.time = t;
        master.stamp = stamp;
        master.rate = frame.rate;
      }
      if (t >= frame.duration) {
        frame.onTime(frame.duration);
        frame.onEnd();
        frame.apply(frame.duration, false);
        if (clockRef) clockRef.current = { ...clockRef.current, time: frame.duration, stamp: performance.now(), playing: false, rate: 1 };
        return;
      }
      frame.apply(t, true);
      if (clockRef) clockRef.current = { ...clockRef.current, time: t, stamp, playing: true, rate: master.rate };
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // Only playback controls re-anchor the clock; edits are read on the next frame.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, seekVer]);

  // Scale overlays from project pixels (e.g. 1280x720) to the on-screen stage.
  useEffect(() => {
    const ro = new ResizeObserver(() => {
      if (stageRef.current) setScale(stageRef.current.clientWidth / project.width);
    });
    ro.observe(stageRef.current);
    return () => ro.disconnect();
  }, [project.width]);

  // Text layer: drawn with the same canvas renderer the export uses.
  const textCanvas = useRef(null);
  const [fontTick, setFontTick] = useState(0);
  const [missingFonts, setMissingFonts] = useState([]);
  const textState = useRef(null);
  const fontKey = useMemo(() => JSON.stringify(project.textClips.map(({font,text,bold,italic,uppercase}) => ({font,text,bold,italic,uppercase}))), [project.textClips]);
  useEffect(() => {
    let live = true;
    const prepare = () => fontsReady(project.textClips).then(missing => {
      if (live) { setMissingFonts(missing);setFontTick(n => n + 1); }
    });
    prepare();
    const off = onFontsChanged(prepare);
    return () => { live = false;off(); };
  }, [fontKey]);
  const drawText = t => {
    const cv = textCanvas.current;
    const stage = stageRef.current;
    if (!cv || !stage) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(stage.clientWidth * dpr);
    const h = Math.round(stage.clientHeight * dpr);
    const previous = textState.current;
    // Rebuilt only when what it reads changes (the text clips and the overlay ranges from the picture
    // tracks), not on every new project identity: a chat edit or a video drag leaves it alone.
    const inputs = [project.textClips, project.videoClips, project.overlayClips, project.effectClips, project.fps];
    if (!previous || previous.inputs.some((v, i) => v !== inputs[i])) textState.current = { inputs, at: createTextFrameState(project, overlayRanges(project)) };
    const cached = textState.current, state = cached.at(t), key = `${w}:${h}:${fontTick}:${state.key}`;
    if (cached.key === key) return;
    cached.key = key;
    if (cv.width !== w || cv.height !== h) {
      cv.width = w;
      cv.height = h;
    }
    const ctx = cv.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.setTransform(w / project.width, 0, 0, h / project.height, 0, 0);
    drawFxOverlays(ctx, project, t, project.width, project.height);
    drawTextLayer(ctx, { ...project, textClips: state.clips }, t, project.width, project.height);
  };
  useEffect(() => { drawText(clockRef?.current.time ?? time); }, [time, project, scale, fontTick]);

  return (
    <section ref={playerRef} className={`player ${dropOver ? 'drop-target' : ''} ${full ? 'is-full' : ''} ${peek && !frameAnnotation ? 'peeking' : ''} ${frameAnnotation ? 'annotating' : ''}`} aria-label={t('preview.player')}
      onDragOver={(e) => { if (!isInternal(e)) return; e.preventDefault(); e.stopPropagation(); if (!frameAnnotation) setDropOver(true); }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDropOver(false); }}
      onDrop={(e) => { if (!isInternal(e)) return; e.preventDefault(); e.stopPropagation(); setDropOver(false); if (!frameAnnotation) onDropItem(readPayload(e)); }}>
      <div className="panel-head">
        <span className="panel-title">{t('preview.player')}</span>
        {peek && !frameAnnotation ? <span className="pill peek-pill" title={peek.name}>{peek.assetPath ? t('preview.asset') : t('app.media')} · {peek.name}</span>
          : <span className="pill">{project.ratio} · {project.width}×{project.height} · {project.fps} fps</span>}
        {onToggleProperties && <button type="button" className="icon-btn sm properties-toggle"
          aria-label={propertiesCollapsed ? t('preview.show_properties_panel') : t('inspector.hide_properties_panel')}
          title={propertiesCollapsed ? t('preview.show_properties_panel') : t('inspector.hide_properties_panel')}
          aria-controls="inspector-panel" aria-expanded={!propertiesCollapsed} onClick={onToggleProperties}>
          {propertiesCollapsed ? <PanelRightOpen size={16} aria-hidden="true" /> : <PanelRightClose size={16} aria-hidden="true" />}
        </button>}
      </div>
      {peek && !frameAnnotation && <MediaPeek m={peek} fps={project.fps} onClose={onClosePeek} onAdd={onAddPeek} />}
      <PreviewRenderErrors root={playerRef} issues={project.customRenderIssues}/>
      <div className={`stage-wrap ${view.z > 1 ? 'zoomed' : ''}`} ref={wrapRef} onMouseDown={onStageMouseDown}>
        <div className="stage" ref={stageRef} style={{
          aspectRatio: `${project.width} / ${project.height}`, background: project.background,
          width: `min(100cqw, calc(100cqh * ${project.width / project.height}))`,
          transform: zoomTransform(view),
        }}>
          {[0, 1].map((k) => (
            <div key={k} className="slot" ref={slots[k]} style={{ background: project.background }}>
              {/* Transitions blend complete frames, including exposed canvas around a fitted or masked shot. */}
              <div className="main-picture" ref={pictures[k]}>
                <div className="layer" ref={layers[k]}>
                  <video ref={vids[k]} preload="auto" playsInline onSeeked={redraw} onLoadedData={redraw} />
                  <img ref={imgs[k]} alt="" onLoad={redraw} />
                  <canvas ref={gifs[k]} className="gif-frame" width={1} height={1} />
                  <canvas ref={keyed[k]} className="keyed" />
                </div>
                <div className="layer deco" ref={decos[k]} />
              </div>
            </div>
          ))}
          <canvas className="fx-transition" ref={trCanvas} />
          <div className="flash" ref={flashRef} />
          <PlaybackMediaPool project={project} mediaById={mediaById} layout={layout} overlayIndex={overlayIndex} audioIndex={audioIndex}
            time={time} playing={playing} clockRef={clockRef} overlayEls={overlayEls} audioEls={audioEls} enhEls={enhEls} enhancedPath={enhPath} redraw={redraw} />
          <canvas ref={textCanvas} className="text-layer" />
          {textOverflow && !playing && <div className="template-overflow" role="status">{t('templates.text_overflow')}</div>}
          {!cropEdit && !colorPick && !frameAnnotation && (
            <TransformBox project={editProject || project} time={time} clockRef={clockRef} playing={playing} selection={selection} onSelect={onSelect} dispatch={dispatch}
              sw={project.width * scale} sh={project.height * scale} />
          )}
          {!cropEdit && !colorPick && !frameAnnotation && (() => {
            const target = regionTarget(project, selection);
            return target ? <RegionOverlay region={target.region} write={target.write} dispatch={dispatch} /> : null;
          })()}
          {cropEdit && (() => {
            const srcClip = [...project.videoClips, ...(project.overlayClips || [])].find((c) => c.id === cropEdit.id);
            const srcMedia = srcClip && project.media.find((m) => m.id === srcClip.mediaId);
            if (!srcClip || !srcMedia) return null;
            return <CropEditOverlay project={project} clip={srcClip} media={srcMedia} value={cropEdit.draftCrop} aspectId={cropEdit.draftAspect} onDraft={onCropDraft} time={time} />;
          })()}
          {colorPick && (
            <div className="color-pick" role="button" aria-label={t('preview.click_the_color_to_key_out')}
              onClick={async (e) => {
                const srcClip = [...project.videoClips, ...(project.overlayClips || [])].find((c) => c.id === colorPick.id);
                const srcMedia = srcClip && project.media.find((m) => m.id === srcClip.mediaId);
                if (!srcClip || !srcMedia) { onColorPicked(null); return; }
                const track = (project.overlayClips || []).some((c) => c.id === srcClip.id) ? 'overlay' : 'video';
                const r = e.currentTarget.getBoundingClientRect();
                const res = await pickColorAt({
                  project, clip: srcClip, media: srcMedia, track, time, overlayEls, mediaUrl,
                  sx: (e.clientX - r.left) / r.width, sy: (e.clientY - r.top) / r.height,
                });
                if (res === 'miss') return; // clicked outside the picture: stay in the mode
                onColorPicked(res); // hex, or null when sampling failed (exits without changes)
              }} />
          )}
          {trackPick && (() => {
            const srcClip = [...project.videoClips, ...(project.overlayClips || [])].find((c) => c.id === trackPick.id);
            const srcMedia = srcClip && project.media.find((m) => m.id === srcClip.mediaId);
            const at = trackPick.point && srcMedia ? mediaToStage(project, srcMedia, trackPick.point) : null;
            const fit = srcMedia ? fitFactors(project, srcMedia) : { fx: 1, fy: 1 };
            const bw = trackPick.box ? trackPick.box.w * fit.fx * 100 : 9;
            const bh = trackPick.box ? trackPick.box.h * fit.fy * 100 : 9;
            return (
              <div className="track-pick" role="button" aria-label={t('preview.click_the_object_to_track')}
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  const sx = (e.clientX - r.left) / r.width;
                  const sy = (e.clientY - r.top) / r.height;
                  if (srcMedia) onTrackPoint(stageToMedia(project, srcMedia, sx, sy));
                }}>
                {at && (
                  <>
                    <span className="track-box" style={{
                      left: `${at.x * 100 - bw / 2}%`, top: `${at.y * 100 - bh / 2}%`,
                      width: `${bw}%`, height: `${bh}%`,
                    }} />
                    <span className="track-dot" style={{ left: `${at.x * 100}%`, top: `${at.y * 100}%` }} />
                  </>
                )}
                <span className="track-pick-hint">{trackPick.point ? t('preview.click_again_to_move_the_point') : t('preview.click_the_object_you_want_to_follow')}</span>
              </div>
            );
          })()}
          {!project.videoClips.length && (
            <div className="stage-empty">
              <img src="./logo.svg" alt="" draggable={false} />
              <span>{t('preview.drop_a_video_or_photo_here_or_on_the_timel')}</span>
            </div>
          )}
        </div>
      </div>
      {missingFonts.length > 0 && <p className="preview-font-warning" role="status">{t('fonts.preview_missing', { names: missingFonts.join(', ') })}</p>}
      <div className="transport">
        <span className="tc"><b ref={timeLabel}>{formatTime(time)}</b><span> / {formatTime(duration)}</span></span>
        <div className="transport-btns">
          <button className="icon-btn" aria-label={t('preview.go_to_start_home')} title={t('preview.go_to_start_home')} onClick={() => onSeek(0)}><SkipBack size={16} /></button>
          <button className="icon-btn" aria-label={t('preview.previous_frame')} title={t('preview.previous_frame')} onClick={() => onSeek((clockRef?.current.time ?? time) - 1 / project.fps)}><ChevronLeft size={18} /></button>
          <button className="play-btn" onClick={onTogglePlay} aria-label={withShortcut(playing ? t('message-queue.pause') : t('preview.play'), 'togglePlay')} title={shortcutHint('togglePlay') || undefined}>
            {playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
          </button>
          <button className="icon-btn" aria-label={t('preview.next_frame')} title={t('preview.next_frame')} onClick={() => onSeek((clockRef?.current.time ?? time) + 1 / project.fps)}><ChevronRight size={18} /></button>
          <button className="icon-btn" aria-label={t('preview.go_to_end')} title={t('preview.go_to_end')} onClick={() => onSeek(duration)}><SkipForward size={16} /></button>
        </div>
        <span className="tc-spacer">
          {onStartAnnotation && <button type="button" className="icon-btn" disabled={!duration || !!cropEdit || !!colorPick || !!trackPick}
            aria-label={t('annotation.start')} title={t('annotation.start')} onClick={event => { setMenu(null); onStartAnnotation(event); }}>
            <Pen size={16} />
          </button>}
          <PreviewVolume onOpen={() => setMenu(null)} />
          <span className="preview-speed">
            <select className={`proxy-btn${previewSpeed !== 1 ? ' on' : ''}`} value={previewSpeed}
              aria-label={t('preview.playback_speed')} title={t('preview.playback_speed')}
              onFocus={() => setMenu(null)} onChange={event => setPreviewSpeed(Number(event.target.value))}>
              {PREVIEW_SPEEDS.map(rate => <option key={rate} value={rate}>{rate}×</option>)}
            </select>
            <ChevronUp size={11} aria-hidden="true" />
          </span>
          {onQualityChange && (
            <span className="transport-menu-wrap quality-menu-wrap">
              <button className={`proxy-btn quality-btn ${quality !== 'full' ? 'on' : ''}`} onClick={() => setMenu(menu === 'quality' ? null : 'quality')}
                aria-haspopup="menu" aria-expanded={menu === 'quality'}
                title={t('preview.playback_quality_lower_levels_play_a_scale')}>
                <Gauge size={12} /> {catalogName('quality', { id: quality, name: QUALITY_LABELS[quality] })} <ChevronUp size={11} />
              </button>
              {menu === 'quality' && (
                <div className="transport-menu" role="menu" aria-label={t('settings.playback_quality')}>
                  {[
                    ['full', t('preview.full_quality'), t('preview.original_video_resolution')],
                    ['high', t('preview.high_quality'), t('preview.smooth_playback_no_export_impact')],
                    ['medium', t('preview.medium_quality'), t('preview.smoother_playback_no_export_impact')],
                    ['low', t('preview.low_quality'), t('preview.smoothest_playback_no_export_impact')],
                  ].map(([id, name, desc]) => (
                    <button key={id} className={`transport-menu-item ${quality === id ? 'active' : ''}`} role="menuitemradio" aria-checked={quality === id} title={desc}
                      onClick={() => { setMenu(null); onQualityChange(id); }}>
                      <span className="tm-check">{quality === id ? <Check size={14} /> : null}</span>
                      <span className="tm-text"><b>{name}</b><small>{desc}</small></span>
                      {preparing && quality === id && (
                        <span className="tm-busy" role="status" title={t('preview.building_this_levels_copies_in_the_backgro')}>
                          <LoaderCircle size={12} />
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </span>
          )}
          <span className="transport-menu-wrap">
            <button className={`proxy-btn zoom-btn ${view.fit ? '' : 'on'}`} onClick={() => setMenu(menu === 'zoom' ? null : 'zoom')}
              aria-haspopup="menu" aria-expanded={menu === 'zoom'}
              title={t('preview.zoom_the_preview_view_only_clips_and_expor')}>
              <ZoomIn size={12} /> {view.fit ? t('clip.fit') : `${Math.round(view.z * 100)}%`} <ChevronUp size={11} />
            </button>
            {menu === 'zoom' && (
              <div className="transport-menu zoom-menu" role="menu" aria-label={t('preview.preview_zoom')}>
                {[
                  ['fit', t('clip.fit')],
                  [50, '50%'],
                  [100, '100%'],
                  [150, '150%'],
                  [200, '200%'],
                ].map(([choice, label]) => {
                  const active = choice === 'fit' ? view.fit : !view.fit && Math.round(view.z * 100) === choice;
                  return (
                    <button key={label} className={`transport-menu-item ${active ? 'active' : ''}`} role="menuitemradio" aria-checked={active}
                      onClick={() => { setMenu(null); setView((v) => applyZoomChoice(v, choice, ...stageDims())); }}>
                      <span className="tm-check">{active ? <Check size={14} /> : null}</span>
                      <span className="tm-text"><b>{label}</b></span>
                    </button>
                  );
                })}
              </div>
            )}
          </span>
          <button className="icon-btn" onClick={toggleFull} aria-label={full ? t('preview.exit_full_screen_esc') : t('preview.full_screen_f')} title={full ? t('preview.exit_full_screen_esc') : t('preview.full_screen_f')}>
            {full ? <Minimize size={16} /> : <Maximize size={16} />}
          </button>
        </span>
      </div>
      {frameAnnotation && <FrameAnnotation time={frameAnnotation.time} stage={stageRef.current} width={project.width} height={project.height}
        onClose={onCloseAnnotation} onCapture={onCaptureAnnotation} onAttach={onAttachAnnotation} />}
    </section>
  );
}

// ---- Visual crop mode overlay (CROP-2, geometry rebuilt in CROP-3) ----------------------
// The clip renders UNCROPPED while this is up (the redraw paths above skip its crop), so
// the frame below sits over the whole source picture: the violet frame bounds what stays,
// everything outside it is dimmed, and a rule-of-thirds grid plus centre alignment guides
// inside help the composition. The overlay copies the layer's own transform, and inside it
// the FITTED picture box (the contain-fit rectangle every layer element uses).
//
// CROP-3: the edit is BUFFERED — `value` is App's draft crop and drags only call
// `onDraft`; the store (and with it autosave and the export) sees nothing until App
// commits the draft as one undo step on Done, and Cancel simply throws the draft away.
// Pointer mapping goes through src/features/preview/pictureGeometry.js: the pointer is read in STAGE
// fractions (the overlay root fills the stage) and un-rotated / un-scaled / un-flipped
// into source fractions — the previous version read fractions off the source element's
// axis-aligned bounding rect, which is only correct at 0°/180° rotation, so any rotated
// clip's frame drifted away from the pointer. The transform used is the one the renderer
// is showing at the current time (animated/pinned state included), with App's draft
// rotation already folded into the project this overlay receives. Dragging inside the
// kept region moves the whole frame (centre move).
const CROP_HANDLES = ['tl', 't', 'tr', 'r', 'br', 'b', 'bl', 'l'];
const CROP_CURSORS = { tl: 'nwse-resize', br: 'nwse-resize', tr: 'nesw-resize', bl: 'nesw-resize', t: 'ns-resize', b: 'ns-resize', l: 'ew-resize', r: 'ew-resize' };

function CropEditOverlay({ project, clip, media, value, aspectId, onDraft, time = 0 }) {
  const rootRef = useRef(null);
  const [stage, setStage] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return undefined;
    const measure = () => { const r = el.getBoundingClientRect(); setStage({ w: r.width, h: r.height }); };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const crop = value || cropOf(clip);
  // The transform the renderer is using for this clip right now (its animated/pinned
  // state when it has one) — the geometry must describe the picture on screen, not the
  // clip's base values, or the frame and the drag mapping diverge for moving clips.
  const len = clipLen(clip);
  let startTl = clip.start || 0;
  {
    const item = videoLayout(project.videoClips).find((l) => l.clip.id === clip.id);
    if (item) startTl = item.start;
  }
  const lt = Math.min(len, Math.max(0, time - startTl));
  const tNow = (hasMotion(clip) || clip.pin)
    ? stateAtPinned(project, { track: (project.overlayClips || []).some((c) => c.id === clip.id) ? 'overlay' : 'video', clip }, lt, len).transform
    : transformOf(clip);
  // The clip renders UNCROPPED in this mode, so the geometry must describe the full
  // source's fitted box — pass a crop-less view of the clip (pictureGeometry is otherwise
  // crop-aware: it boxes the surviving region the renderer would show).
  const geom = pictureGeometry(project, media, { ...clip, crop: undefined }, tNow);
  const aspect = aspectRatioOf(aspectId, media.width, media.height);
  const midX = (crop.l + 1 - crop.r) / 2;
  const midY = (crop.t + 1 - crop.b) / 2;
  // A handle centred exactly on the picture's right/bottom edge lands on the stage's clip
  // boundary and stops receiving the pointer (found in QA: those handles were dead at a
  // zero crop). Keep every handle's centre a few px inside the picture; the drag math uses
  // the pointer's absolute position, so the grip point and the crop edge stay consistent.
  // The picture's on-screen size comes from the shared geometry (unrotated box size times
  // the stage size), not from the rotated element's bounding rect.
  const picW = geom.w * (stage.w || 0);
  const picH = geom.h * (stage.h || 0);
  const insetX = picW ? Math.min(0.08, 9 / picW) : 0.02;
  const insetY = picH ? Math.min(0.08, 9 / picH) : 0.02;
  const gx = (v) => Math.min(1 - insetX, Math.max(insetX, v));
  const gy = (v) => Math.min(1 - insetY, Math.max(insetY, v));
  const pos = {
    tl: [gx(crop.l), gy(crop.t)], t: [gx(midX), gy(crop.t)], tr: [gx(1 - crop.r), gy(crop.t)], r: [gx(1 - crop.r), gy(midY)],
    br: [gx(1 - crop.r), gy(1 - crop.b)], b: [gx(midX), gy(1 - crop.b)], bl: [gx(crop.l), gy(1 - crop.b)], l: [gx(crop.l), gy(midY)],
  };
  const toSource = (ev) => {
    const el = rootRef.current;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    return stageToSource(geom, (ev.clientX - r.left) / r.width, (ev.clientY - r.top) / r.height);
  };
  const startDrag = (e, handle) => {
    e.preventDefault();
    e.stopPropagation();
    const start = { ...crop };
    const startPt = toSource(e);
    let last = start;
    const move = (ev) => {
      const pt = toSource(ev);
      if (!pt) return;
      const next = handle === 'move'
        ? (startPt ? moveCrop(start, pt.x - startPt.x, pt.y - startPt.y) : last)
        : dragCrop(start, handle, pt, aspect, media.width, media.height);
      if (JSON.stringify(next) === JSON.stringify(last)) return;
      last = next;
      onDraft(next);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    <div className="crop-edit" aria-label={t('preview.crop_frame')} ref={rootRef}>
      <div className="crop-edit-xform" style={{ transform: layerStyle(clip, project.width, project.height, (hasMotion(clip) || clip.pin) ? { transform: tNow, opacity: 1 } : undefined).transform }}>
        <div className="crop-edit-src"
          style={{ left: `${((1 - geom.fx) / 2) * 100}%`, top: `${((1 - geom.fy) / 2) * 100}%`, width: `${geom.fx * 100}%`, height: `${geom.fy * 100}%`, transform: `scale(${geom.flipX ? -1 : 1}, ${geom.flipY ? -1 : 1})` }}>
          <div className="crop-dim" style={{ left: 0, right: 0, top: 0, height: `${crop.t * 100}%` }} />
          <div className="crop-dim" style={{ left: 0, right: 0, bottom: 0, height: `${crop.b * 100}%` }} />
          <div className="crop-dim" style={{ left: 0, width: `${crop.l * 100}%`, top: `${crop.t * 100}%`, height: `${(1 - crop.t - crop.b) * 100}%` }} />
          <div className="crop-dim" style={{ right: 0, width: `${crop.r * 100}%`, top: `${crop.t * 100}%`, height: `${(1 - crop.t - crop.b) * 100}%` }} />
          <div className="crop-keep"
            style={{ left: `${crop.l * 100}%`, top: `${crop.t * 100}%`, width: `${(1 - crop.l - crop.r) * 100}%`, height: `${(1 - crop.t - crop.b) * 100}%`, pointerEvents: 'auto', cursor: 'move' }}
            onPointerDown={(e) => startDrag(e, 'move')}>
            <i className="crop-grid-v" style={{ left: '33.333%' }} />
            <i className="crop-grid-v" style={{ left: '66.666%' }} />
            <i className="crop-grid-h" style={{ top: '33.333%' }} />
            <i className="crop-grid-h" style={{ top: '66.666%' }} />
            <i className="crop-grid-v crop-center" style={{ left: '50%' }} />
            <i className="crop-grid-h crop-center" style={{ top: '50%' }} />
          </div>
          {CROP_HANDLES.map((h) => (
            <span key={h} className="crop-handle" role="slider" aria-label={t('preview.crop_edge', { edge: h })} title={t('preview.drag_to_crop')}
              style={{ left: `${pos[h][0] * 100}%`, top: `${pos[h][1] * 100}%`, cursor: CROP_CURSORS[h] }}
              onPointerDown={(e) => startDrag(e, h)} />
          ))}
        </div>
      </div>
    </div>
  );
}

// ---- Chroma color pick (K6) ------------------------------------------------------------
// Maps a stage click into the clip's SOURCE frame and reads that pixel's color. The
// geometry mirrors TransformBox.geo: the displayed picture is the contain-fitted box,
// centred at (0.5 + t.x, 0.5 + t.y), sized by the fit fractions and the transform scale,
// rotated by t.rot — so the click is un-rotated around the box centre, turned into a
// box fraction, un-flipped (the mirror/flipv effects flip the element inside the layer),
// then mapped through the crop (the kept region fills the fitted box) into source
// fractions. Sampling prefers the clip's own media element (its current frame is exactly
// what the user sees); if that readback is unavailable it falls back to the media:frame
// IPC grab of the same source instant. Returns a hex string, 'miss' when the click
// landed outside the picture, or null when sampling failed.
function sampleDrawable(drawable, w, h, fx, fy) {
  try {
    if (!w || !h) return null;
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    if (!cx) return null;
    cx.drawImage(drawable, 0, 0, w, h);
    const d = cx.getImageData(Math.min(w - 1, Math.max(0, Math.floor(fx * w))), Math.min(h - 1, Math.max(0, Math.floor(fy * h))), 1, 1).data;
    return '#' + [d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

async function pickColorAt({ project, clip, media, track, time, sx, sy, overlayEls, mediaUrl }) {
  const len = clipLen(clip);
  let start = clip.start || 0;
  if (track === 'video') {
    const item = videoLayout(project.videoClips).find((l) => l.clip.id === clip.id);
    if (item) start = item.start;
  }
  const lt = Math.min(len, Math.max(0, time - start));
  const t = (hasMotion(clip) || clip.pin)
    ? stateAtPinned(project, { track, clip }, lt, len).transform
    : transformOf(clip);
  // The mapping is the shared displayed-picture geometry (src/features/preview/pictureGeometry.js) — the
  // same one the crop overlay and the transform box consume.
  const geom = pictureGeometry(project, media, clip, t);
  if (!geom.w || !geom.h) return null;
  const pt = stageToSource(geom, sx, sy);
  const bx = pt.x;
  const by = pt.y;
  if (bx < 0 || bx > 1 || by < 0 || by > 1) return 'miss';
  const crop = cropOf(clip);
  const srcX = crop.l + bx * (1 - crop.l - crop.r);
  const srcY = crop.t + by * (1 - crop.t - crop.b);
  // Route 1: the clip's own element, showing this exact frame.
  let el = null;
  if (track === 'overlay' && overlayEls && overlayEls.current) {
    const o = overlayEls.current[clip.id];
    if (o) el = isTimelineAnimatedImage(media) ? o.gif : media.type === 'image' ? o.img : o.v;
  }
  if (!el) {
    const url = mediaUrl(media.type === 'video' ? previewPath(media) : media.path);
    el = [...document.querySelectorAll('.stage video, .stage img, .stage .gif-frame')].find(n => n.closest('.slot')?.dataset.previewClip === clip.id && n.dataset.src === url) || null;
  }
  if (el) {
    const ready = isTimelineAnimatedImage(media) ? el.dataset.frameReady === 'true' : media.type === 'image' ? (el.complete && !!el.naturalWidth) : el.readyState >= 2;
    if (ready) {
      const hex = sampleDrawable(el, el.naturalWidth || el.videoWidth || el.width, el.naturalHeight || el.videoHeight || el.height, srcX, srcY);
      if (hex) return hex;
    }
  }
  // Route 2: a full-res frame grab of the same source instant via IPC.
  try {
    let at = media.type === 'video' ? (clip.in || 0) + lt * (clip.speed || 1) : 0;
    if (isTimelineAnimatedImage(media)) {
      at = gifSourceTime(clip, start, time, project.fps);
      if (media.animationDuration > 0) at %= media.animationDuration;
    }
    const res = await window.api.frameGrab(media.path, at, media.videoStream);
    if (res && res.ok) {
      const img = new Image();
      await new Promise((done, fail) => { img.onload = done; img.onerror = fail; img.src = toFileUrl(res.path); });
      return sampleDrawable(img, img.naturalWidth, img.naturalHeight, srcX, srcY);
    }
  } catch { /* fall through */ }
  return null;
}
