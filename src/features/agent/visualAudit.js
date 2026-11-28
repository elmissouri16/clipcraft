import { clipLen, renderable, toFileUrl, videoLayout } from '../../state/store.js';
import { pictureGeometry, sourceToStage } from '../preview/pictureGeometry.js';
import { createTextFrameState } from '../text/frameState.js';
import { hasMotion } from '../timeline/anim.js';
import { pinOffsetAt, stateAtPinned, trackAt } from '../timeline/track.js';

const MAX_FINDINGS = 24;
const MAX_STILL_INPUTS = 32;
const MAX_ACTIVE_ELEMENTS = 16;
const GRAPHIC_BYTES_PER_CLIP = 12 * 1024 * 1024;
const GRAPHIC_BYTES_PER_REVIEW = 48 * 1024 * 1024;
const EPS = 1e-7;
const firstFrame = (time, fps) => Math.ceil(time * fps - EPS);
const activeIn = (row, start, end) => row.start < end && row.end > start;
const round = n => Math.round(n * 1000) / 1000;

function ranges() {
  const findings = [], last = new Map();
  let truncated = false;
  return {
    add(key, start, end, fields, weight = 0) {
      const prior = last.get(key);
      if (prior && Math.abs(prior.end_sec - start) < EPS) {
        prior.end_sec = end;
        if (weight > prior.weight) Object.assign(prior, fields, { at_sec: start, weight });
      } else if (findings.length < MAX_FINDINGS) {
        const next = { ...fields, start_sec: start, end_sec: end, at_sec: start, weight };
        last.set(key, next);
        findings.push(next);
      } else truncated = true;
    },
    result() {
      return { candidates: findings.sort((a, b) => a.start_sec - b.start_sec).map(({ weight, ...item }) => item), truncated };
    },
  };
}

function pictureRows(p) {
  return [
    ...videoLayout(p.videoClips).map(row => ({ ...row, track: 'video', z: -1 })),
    ...p.overlayClips.map((clip, z) => ({ clip, track: 'overlay', z, start: clip.start, end: clip.start + clipLen(clip) })),
  ];
}

function outside(x, low, high) {
  return x < low - EPS || x > high + EPS;
}

function framingIssue(point, box, geometry) {
  const { l, t, kw, kh } = geometry.crop;
  const outsidePicture = (x, y) => {
    if (outside(x, l, l + kw) || outside(y, t, t + kh)) return true;
    const stage = sourceToStage(geometry, x, y);
    return outside(stage.x, 0, 1) || outside(stage.y, 0, 1);
  };
  if (outsidePicture(point.x, point.y)) return 'subject_center_outside';
  for (const dx of [-box.w / 2, box.w / 2]) {
    for (const dy of [-box.h / 2, box.h / 2]) {
      if (outsidePicture(point.x + dx, point.y + dy)) return 'subject_patch_clipped';
    }
  }
  return null;
}

function subjectRows(rows, media) {
  return rows.flatMap(row => {
    const item = media.get(row.clip.mediaId);
    if (row.clip.gap || item?.type !== 'video' || item.graphic) return [];
    const { points, box } = row.clip.track || {};
    const tracked = !!(item.width && item.height && points?.length && [box?.w, box?.h].every(n => Number.isFinite(n) && n > 0));
    return [{ ...row, item, tracked }];
  });
}

function subjectAt(p, row, time, fps) {
  const { clip, item } = row, { points, box } = clip.track;
  const local = time - row.start;
  const { transform, opacity } = stateAtPinned(p, row, local, clipLen(clip));
  if (opacity < .2) return null;
  const sourceTime = (clip.in || 0) + local * (clip.speed || 1);
  const point = trackAt(clip.track, sourceTime, { confidence: true });
  // One tracker tick near a trim can legitimately reuse the last point.
  const tolerance = 1 / (clip.track.fps || fps) + EPS;
  const weak = !Number.isFinite(point.c) || point.c < .35 ||
    outside(sourceTime, points[0].t - tolerance, points.at(-1).t + tolerance);
  const bound = clip.track.subject;
  const center = bound ? { x: point.x + bound.dx, y: point.y + bound.dy } : point;
  return weak ? { weak } : { point: center, box: bound || box, geometry: pictureGeometry(p, item, clip, transform) };
}

function reviewSubjectFraming(p, subjects, rows, start, end) {
  const findings = ranges(), fps = p.fps || 30;
  let measured = 0, uncertain = 0;
  const tracked = [], unmeasured = [];
  for (const row of subjects) {
    const { clip } = row;
    if (!row.tracked) {
      unmeasured.push(row);
      continue;
    }
    tracked.push(clip.id);
    const stop = Math.min(end, row.end);
    for (let frame = firstFrame(Math.max(start, row.start), fps); frame < firstFrame(stop, fps); frame++) {
      const time = frame / fps, subject = subjectAt(p, row, time, fps);
      if (!subject) continue;
      let code;
      if (subject.weak) {
        uncertain++;
        code = 'subject_tracking_uncertain';
      } else {
        measured++;
        code = framingIssue(subject.point, subject.box, subject.geometry);
      }
      if (code) findings.add(`${clip.id}:${code}`, time, Math.min(stop, (frame + 1) / fps), { clip_id: clip.id, code });
    }
  }
  const overlays = rows.filter(row => row.track === 'overlay');
  const text = p.textClips.map(clip => ({ start: clip.start, end: clip.start + clip.duration }));
  const tracking = unmeasured.map(row => {
    const from = Math.max(start, row.start), to = Math.min(end, row.end);
    const spans = [...text, ...overlays.filter(overlay => overlay.z > row.z)]
      .map(layer => [Math.max(from, layer.start), Math.min(to, layer.end)])
      .filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
    let covered = 0, latest = from;
    for (const [a, b] of spans) {
      covered += Math.max(0, b - Math.max(a, latest));
      latest = Math.max(latest, b);
    }
    return { clip_id: row.clip.id, raw_start_sec: row.start, start_sec: from, end_sec: to, shared_seconds: round(covered) };
  }).sort((a, b) => b.shared_seconds - a.shared_seconds || (b.end_sec - b.start_sec) - (a.end_sec - a.start_sec)).slice(0, 6);
  return {
    measured_clip_frames: measured, uncertain_clip_frames: uncertain, tracked_clips: tracked.length,
    unmeasured_clips: unmeasured.length, unmeasured_clip_ids: unmeasured.slice(0, MAX_STILL_INPUTS).map(row => row.clip.id),
    tracking_candidates: tracking,
    ...findings.result(),
    note: 'Framing measures saved subject bounds or the tracking patch if bounds were not supplied. For important untracked shots, inspect the raw start and pass subject_bounds to track_subject, then review again.',
  };
}

function canvasContext(w, h) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return canvas.getContext('2d', { willReadFrequently: true });
}

async function loadTransparentStill(path) {
  try {
    const image = new Image();
    image.src = toFileUrl(path);
    await image.decode();
    const ctx = canvasContext(48, 48);
    ctx.drawImage(image, 0, 0, 48, 48);
    const pixels = ctx.getImageData(0, 0, 48, 48).data;
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i] >= 96) continue;
      const scale = Math.min(1, 768 / Math.max(image.naturalWidth, image.naturalHeight));
      const reduced = canvasContext(Math.max(1, Math.round(image.naturalWidth * scale)), Math.max(1, Math.round(image.naturalHeight * scale)));
      reduced.drawImage(image, 0, 0, reduced.canvas.width, reduced.canvas.height);
      return reduced.canvas;
    }
  } catch { /* unavailable or unreadable still */ }
  return null;
}

function alphaMask(ctx, w, h) {
  const pixels = ctx.getImageData(0, 0, w, h).data;
  const mask = new Uint8Array(w * h);
  let minX = w, minY = h, maxX = 0, maxY = 0, count = 0;
  for (let i = 0; i < mask.length; i++) {
    if (pixels[i * 4 + 3] < 128) continue;
    mask[i] = 1;
    count++;
    const x = i % w, y = Math.floor(i / w);
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x + 1);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y + 1);
  }
  return { mask, minX, minY, maxX, maxY, count };
}

function overlap(a, b, width) {
  if (!a.count || !b.count) return 0;
  const endX = Math.min(a.maxX, b.maxX), endY = Math.min(a.maxY, b.maxY);
  let common = 0;
  for (let y = Math.max(a.minY, b.minY); y < endY; y++) {
    for (let x = Math.max(a.minX, b.minX); x < endX; x++) common += a.mask[y * width + x] & b.mask[y * width + x];
  }
  return common < 3 ? 0 : common / Math.min(a.count, b.count);
}

function coveredSubject(subject, pixels, width, height) {
  const { point, box, geometry } = subject;
  const { l, t, kw, kh } = geometry.crop;
  let visible = 0, covered = 0;
  for (let y = 0; y < 11; y++) for (let x = 0; x < 11; x++) {
    const sx = point.x + box.w * ((x + .5) / 11 - .5), sy = point.y + box.h * ((y + .5) / 11 - .5);
    if (outside(sx, l, l + kw) || outside(sy, t, t + kh)) continue;
    const stage = sourceToStage(geometry, sx, sy);
    const px = Math.floor(stage.x * width), py = Math.floor(stage.y * height);
    if (px < 0 || px >= width || py < 0 || py >= height) continue;
    visible++;
    if (pixels.mask[py * width + px]) covered++;
  }
  return visible >= 12 ? covered / visible : 0;
}

function drawStill(ctx, p, row, time) {
  const { clip, item, image } = row;
  const { transform, opacity } = stateAtPinned(p, row, time - row.start, clipLen(clip));
  const { crop, cx, cy, w, h, rot, flipX, flipY } = pictureGeometry(p, item, clip, transform);
  const W = p.width, H = p.height;
  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.translate(cx * W, cy * H);
  ctx.rotate(rot * Math.PI / 180);
  ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1);
  ctx.drawImage(image, crop.l * image.width, crop.t * image.height,
    crop.kw * image.width, crop.kh * image.height, -w * W / 2, -h * H / 2, w * W, h * H);
  ctx.restore();
}

function graphicFrame(row, sourceTime) {
  const { alpha, surface } = row;
  const frame = Math.floor(sourceTime * alpha.fps + EPS) - alpha.first_frame;
  if (frame < 0 || frame >= alpha.count) return false;
  if (row.imageFrame === frame) return true;
  const length = alpha.width * alpha.height, offset = frame * length;
  for (let i = 0; i < length; i++) row.imageData.data[i * 4 + 3] = alpha.pixels[offset + i];
  surface.putImageData(row.imageData, 0, 0);
  row.imageFrame = frame;
  return true;
}

const supportedOverlay = c => !c.chroma?.on && !c.customMask && (!c.mask?.type || c.mask.type === 'none')
  && !c.effects?.some(fx => fx !== 'mirror' && fx !== 'flipv') && (!c.blend || c.blend === 'normal');

async function reviewLayout(p, rows, subjects, media, start, end, current, loadGraphic) {
  // The browser font and Canvas renderer are loaded only in the real app.
  if (typeof document === 'undefined') return { available: false, note: 'Layout measurement requires the editor canvas.' };
  const { drawTextClip } = await import('../text/render.js');
  const { fontsReady } = await import('../text/fonts.js');
  const text = p.textClips.map(clip => ({ clip, track: 'text', start: clip.start, end: clip.start + clip.duration }))
    .filter(row => activeIn(row, start, end));
  const graphics = rows.filter(row => row.track === 'overlay');
  const stills = graphics.flatMap(row => {
    const item = media.get(row.clip.mediaId), c = row.clip;
    return item?.type === 'image' && item.path && item.width && item.height && !item.graphic && supportedOverlay(c)
      ? [{ ...row, item }] : [];
  });
  const imagePaths = [...new Set(stills.map(row => row.item.path))].slice(0, MAX_STILL_INPUTS);
  const images = new Map();
  for (const path of imagePaths) {
    images.set(path, await loadTransparentStill(path));
    current();
  }
  await fontsReady(text.map(row => row.clip));
  current();
  const motion = [], unavailableMotion = [], tracked = subjects.filter(row => row.tracked);
  let pixelBudget = GRAPHIC_BYTES_PER_REVIEW;
  for (const row of graphics) {
    const item = media.get(row.clip.mediaId);
    if (!item?.graphic) continue;
    if (!loadGraphic || !supportedOverlay(row.clip) || pixelBudget <= 0) {
      unavailableMotion.push(row.clip.id);
      continue;
    }
    const source = time => (row.clip.in || 0) + (time - row.start) * (row.clip.speed || 1);
    let alpha;
    try {
      alpha = await loadGraphic({ media_id: item.id, start_sec: Math.max(0, source(Math.max(start, row.start))),
        end_sec: Math.min(row.clip.out, source(Math.min(end, row.end))), max_bytes: Math.min(pixelBudget, GRAPHIC_BYTES_PER_CLIP) });
    } catch { /* Leave the candidate unmeasured if its export input is unavailable. */ }
    current();
    if (!alpha?.ok || !(alpha.pixels instanceof Uint8Array) || alpha.pixels.length !== alpha.width * alpha.height * alpha.count) {
      unavailableMotion.push(row.clip.id);
      continue;
    }
    pixelBudget -= alpha.pixels.length;
    const surface = canvasContext(alpha.width, alpha.height);
    motion.push({ ...row, item, alpha, source, surface, image: surface.canvas, imageData: surface.createImageData(alpha.width, alpha.height) });
  }
  const measuredStills = stills.flatMap(row => images.get(row.item.path) ? [{ ...row, image: images.get(row.item.path) }] : []);
  const elements = [
    ...text.map(row => ({ ...row, state: createTextFrameState({ textClips: [row.clip], fps: p.fps }) })),
    ...measuredStills, ...motion,
  ];
  const fps = p.fps || 30, findings = ranges();
  let checked = 0, crowded = 0, subjectFrames = 0;
  const scale = Math.min(1, 480 / Math.max(p.width, p.height));
  const w = Math.max(1, Math.round(p.width * scale)), h = Math.max(1, Math.round(p.height * scale));
  const ctx = canvasContext(w, h);
  let previouslyActive = [];
  for (let frame = firstFrame(start, fps); frame < firstFrame(end, fps); frame++) {
    if (frame % 12 === 0) {
      await new Promise(resolve => setTimeout(resolve, 0));
      current();
    }
    const time = frame / fps, active = elements.filter(row => row.start <= time && row.end > time);
    for (const row of previouslyActive) {
      if (active.includes(row)) continue;
      row.mask = undefined;
      row.lastKey = undefined;
    }
    previouslyActive = active;
    const visibleSubjects = tracked.filter(row => row.start <= time && row.end > time);
    if (!active.length || active.length < 2 && !visibleSubjects.length) continue;
    if (active.length > MAX_ACTIVE_ELEMENTS) { crowded++; continue; }
    checked++;
    for (const row of active) {
      const key = row.state ? row.state(time).key : hasMotion(row.clip) || row.clip.pin ? time :
        row.alpha ? Math.floor(row.source(time) * row.alpha.fps + EPS) : 'still';
      if (row.lastKey === key) continue;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.scale(w / p.width, h / p.height);
      if (row.track === 'text') drawTextClip(ctx, row.clip, time - row.start, p.width, p.height,
        row.clip.pin ? pinOffsetAt(p, row, time) : null, p.fps);
      else if (!row.alpha || graphicFrame(row, row.source(time))) drawStill(ctx, p, row, time);
      row.mask = alphaMask(ctx, w, h);
      row.lastKey = key;
    }
    for (let i = 0; i < active.length; i++) {
      const a = active[i];
      for (let j = i + 1; j < active.length; j++) {
        const b = active[j];
        // A full-frame opaque graphic can intentionally provide the new background.
        if (a.mask.count > w * h * .96 || b.mask.count > w * h * .96) continue;
        const fraction = overlap(a.mask, b.mask, w);
        if (fraction < .02) continue;
        const clips = [a, b].map(({ clip, track }) => ({ clip_id: clip.id, track }));
        findings.add(`${a.clip.id}:${b.clip.id}`, time, Math.min(end, (frame + 1) / fps),
          { code: 'layout_overlap', clips, overlap_fraction: round(fraction) }, fraction);
      }
    }
    for (const row of visibleSubjects) {
      const subject = subjectAt(p, row, time, fps);
      if (!subject || subject.weak) continue;
      const foreground = active.filter(layer => layer.mask.count > 0 && layer.mask.count <= w * h * .96 && (layer.track === 'text' || layer.z > row.z));
      if (!foreground.length) continue;
      subjectFrames++;
      for (const layer of foreground) {
        const fraction = coveredSubject(subject, layer.mask, w, h);
        if (fraction < .15) continue;
        findings.add(`subject:${row.clip.id}:${layer.clip.id}`, time, Math.min(end, (frame + 1) / fps),
          { code: 'subject_covered_by_overlay', subject_clip_id: row.clip.id, clips: [
            { clip_id: row.clip.id, track: row.track }, { clip_id: layer.clip.id, track: layer.track },
          ], covered_fraction: round(fraction) }, fraction);
      }
    }
  }
  return {
    available: true, checked_frames: checked, skipped_crowded_frames: crowded, text_clips: text.length,
    transparent_still_overlays: measuredStills.length, motion_graphic_overlays: motion.length,
    subject_overlap_frames: subjectFrames, unmeasured_overlay_clips: graphics.length - measuredStills.length - motion.length,
    unmeasured_motion_graphic_clip_ids: unavailableMotion.slice(0, MAX_STILL_INPUTS),
    ...findings.result(),
    note: 'Overlap uses drawn text, transparent stills and alpha decoded from motion graphic export inputs. Subject coverage measures visible, confidently tracked patches. Review intentional stacking in the preview. Elements flattened together in one graphic, full-frame backgrounds, and unsupported overlay effects are outside this measurement.',
  };
}

function reviewSourceResolution(p, subjects, start, end) {
  const candidates = [];
  let measured = 0;
  for (const row of subjects) {
    if (row.track !== 'video' || !(row.item.width > 0 && row.item.height > 0) || row.clip.videoOverride) continue;
    const from = Math.max(start, row.start), to = Math.min(end, row.end);
    const length = clipLen(row.clip);
    let worst;
    for (const fraction of [.12, .5, .88]) {
      const time = from + (to - from) * fraction;
      const { transform, opacity } = stateAtPinned(p, row, time - row.start, length);
      if (opacity < .2) continue;
      const { crop, w, h } = pictureGeometry(p, row.item, row.clip, transform);
      const sourceWidth = row.item.width * crop.kw, sourceHeight = row.item.height * crop.kh;
      const upscale = Math.max(p.width * w / sourceWidth, p.height * h / sourceHeight);
      if (upscale > (worst?.upscale ?? 0)) worst = {
        clip_id: row.clip.id, at_sec: round(time), upscale: round(upscale),
        cropped_width: Math.round(sourceWidth), cropped_height: Math.round(sourceHeight),
      };
    }
    if (!worst) continue;
    measured++;
    if (worst.upscale >= 2.5) candidates.push({ code: 'source_upscale', ...worst });
  }
  return { measured_clips: measured, candidates: candidates.sort((a, b) => b.upscale - a.upscale).slice(0, MAX_FINDINGS),
    truncated: candidates.length > MAX_FINDINGS,
    note: 'Geometric enlargement at the project canvas size. Existing baked crops or softness cannot be inferred from file dimensions. Inspect source and rendered picture.' };
}

export async function reviewVisualAudit(project, start, end, current, loadGraphic) {
  const p = renderable(project), media = new Map(p.media.map(item => [item.id, item]));
  const rows = pictureRows(p).filter(row => activeIn(row, start, end));
  const subjects = subjectRows(rows, media);
  const subject_framing = reviewSubjectFraming(p, subjects, rows, start, end);
  let visual_layout;
  try { visual_layout = await reviewLayout(p, rows, subjects, media, start, end, current, loadGraphic); }
  catch {
    current();
    visual_layout = { available: false, note: 'The editor could not measure this layout. Inspect the rendered images.' };
  }
  return { subject_framing, visual_layout, source_resolution: reviewSourceResolution(p, subjects, start, end) };
}
