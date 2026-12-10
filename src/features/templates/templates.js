// Template helpers: the replaceable clips ("slots") of a project and how a new video or photo fills one.
import { clipLocked, clipLen, projectDuration, retimeSourceData, videoLayout } from "../../state/store.js";

import { graphicPhotoInputs, graphicRecipe, photoInputKey, updateGraphicPhotos } from '../../../shared/graphicPhotoInputs.mjs';
import { renderGraphicMedia } from '../graphics/graphicMedia.js';
import { cropForAspect, keptAspect } from '../preview/cropMath.js';
import { cropOf, hasCustomMask } from '../preview/visual.js';
import { t } from '../../i18n/index.js';

export const isSlot = (c) => !!c?.slot && !c.gap;

// Replaceable clips in timeline order: [{ track, clip, start, duration }].
export function slotList(p) {
  const main = videoLayout(p.videoClips).filter((l) => isSlot(l.clip)).map((l) => ({ track: 'video', clip: l.clip, start: l.start, duration: clipLen(l.clip) }));
  const over = (p.overlayClips || []).filter(isSlot).map((c) => ({ track: 'overlay', clip: c, start: c.start, duration: clipLen(c) }));
  return [...main, ...over].sort((a, b) => a.start - b.start);
}

// Patch that puts media m into slot clip c without changing its length (so the edit keeps its rhythm):
// a longer video is cut, a shorter one is slowed down to fill the slot, a photo is shown for the slot's length.
// The slot's keyframes (and other source-time data) move to the new source time, so its animation keeps
// its beat; a link to audio detached from the placeholder is dropped (that sound stays, as its own clip).
export function fillSlot(c, m) {
  const len = clipLen(c);
  const unlink = c.linkId ? { linkId: undefined, linkOff: undefined, linkInOff: undefined } : {};
  // Rendered sound and processing history belong to the old source file.
  const sourceFields = {};
  for (const key of ['enhance', 'reversed', 'stabilize', 'handleTiming']) {
    if (c[key] !== undefined) sourceFields[key] = undefined;
  }
  const done = (patch) => ({ ...patch, ...retimeSourceData(c, patch.in, patch.speed ?? (c.speed || 1)), ...sourceFields, ...unlink, filled: true });
  if (m.type === 'image') return done({ mediaId: m.id, in: 0, out: len, speed: 1 });
  const speed = c.speed || 1;
  const need = len * speed;
  if (!(Number.isFinite(m.duration) && m.duration > 0)) throw Error(t('templates.video_duration_required'));
  if (m.duration >= need) return done({ mediaId: m.id, in: 0, out: need });
  return done({ mediaId: m.id, in: 0, out: m.duration, speed: m.duration / len });
}

// What the template package records about the project.
export function templateMeta(p) {
  return { ratio: p.ratio, width: p.width, height: p.height, duration: Math.round(projectDuration(p) * 100) / 100, slots: slotList(p).length };
}

// A saved field points to a clip instance, even when several clips share its source.
export function templateCandidates(project) {
  const media = new Map(project.media.map(item => [item.id, item]));
  const pictures = [
    ...videoLayout(project.videoClips).map(({ clip, start }) => ({ clip, start, track: 'video' })),
    ...(project.overlayClips || []).map(clip => ({ clip, start: clip.start, track: 'overlay' })),
  ];
  return [
    ...pictures.flatMap(entry => {
      const source = media.get(entry.clip.mediaId);
      const graphic = graphicRecipe(source);
      if (!graphic || entry.clip.gap || entry.clip.graphicDraft) return [];
      return graphicPhotoInputs(graphic).map(photo => ({
        ...entry, ...photo, kind: 'graphic-image', duration: clipLen(entry.clip), name: photo.label,
      }));
    }),
    ...pictures.filter(({ clip }) => {
      const source = media.get(clip.mediaId);
      return !clip.gap && source?.type === 'image' && source.width > 0 && source.height > 0 && !graphicRecipe(source) &&
        !clip.linkId && !clip.track && !clip.pin && !clip.reversed && !hasCustomMask(clip);
    }).map(entry => {
      const source = media.get(entry.clip.mediaId);
      // Earlier generated backgrounds were identified by their media name.
      const background = source.sceneBackground || /^Background #[0-9a-f]{6}(?:-#[0-9a-f]{6})?\.png$/i.test(source.name);
      return { ...entry, kind: 'image', duration: clipLen(entry.clip), name: source.name, background, flattened: source.origin === 'freeze' };
    }),
    ...(project.textClips || []).filter(clip => !clip.caption && !clip.words?.length && Number.isFinite(clip.start) && clip.duration > 0)
      .map(clip => ({ clip, start: clip.start, track: 'text', kind: 'text', duration: clip.duration, name: clip.text })),
  ].sort((a, b) => a.start - b.start);
}

export function templateFields(project) {
  if (project.template?.version !== 1) return slotList(project);
  if (!Array.isArray(project.template.fields)) return [];
  const candidates = templateCandidates(project);
  return project.template.fields.filter(field => field && typeof field.label === 'string' && typeof field.clipId === 'string' &&
    (['image', 'graphic-image'].includes(field.kind) && ['video', 'overlay'].includes(field.track) || field.kind === 'text' && field.track === 'text')).map(field => {
    const matches = candidates.filter(entry => entry.clip.id === field.clipId && entry.kind === field.kind &&
      photoInputKey(entry.inputPath) === photoInputKey(field.inputPath));
    const entry = matches.find(entry => entry.track === field.track) || (matches.length === 1 ? matches[0] : null);
    const fieldId = JSON.stringify([field.track, field.clipId, field.kind, field.inputPath || []]);
    return entry ? { ...field, ...entry, label: field.label, fieldId, locked: clipLocked(project, entry.track, entry.clip) } : { ...field, fieldId, unavailable: true };
  });
}

// Render the original component with only its image inputs changed. A captured
// frame stays a still, so timeline transforms, keyframes and source ranges
// remain exactly as authored.
export async function renderTemplateGraphic(api, project, asset, edits, requestId, agent = null) {
  const frozen = asset.frozenGraphic;
  const graphic = graphicRecipe(asset);
  const inputs = updateGraphicPhotos(graphic, edits);
  const dimensions = frozen || asset;
  const library = { ...project, width: dimensions.width, height: dimensions.height, fps: dimensions.fps,
    media: project.media.filter(item => !item.missing) };
  const rendered = await renderGraphicMedia({
    api, project: library, renderer: graphic.renderer, code: graphic.code, inputs, fonts: graphic.fonts || [],
    duration_sec: dimensions.duration, name: asset.name, requestId, agent,
    ...(frozen ? { stillAt: frozen.at ?? 0 } : {}),
  });
  if (rendered.error) throw Error(rendered.error);
  if (!frozen) return rendered.media;
  return {
    ...asset, path: rendered.media.path, id: rendered.media.id,
    imageThumb: undefined,
    frozenGraphic: { ...frozen, graphic: { ...graphic, ...rendered.media.graphic } },
  };
}

export function withTemplateGraphicSources(project, sources) {
  return { ...project, media: project.media.map(item => sources?.[item.id] ? { ...item, frozenGraphic: sources[item.id] } : item) };
}

export function replaceTemplatePhoto(clip, previous, photo) {
  // Both sources are stills. Keep the exact authored source range and speed so
  // transitions retain their handles and keyframes stay on the original clock.
  const patch = { mediaId: photo.id, filled: true };
  if (Math.abs((previous.width / previous.height) / (photo.width / photo.height) - 1) < 1e-6) return patch;
  const ratio = keptAspect(cropOf(clip), previous.width, previous.height);
  const crop = cropForAspect({}, photo.width, photo.height, ratio);
  const actual = keptAspect(crop, photo.width, photo.height);
  // The editor's crop model keeps at least 10% of either dimension.
  if (!actual || Math.abs(actual / ratio - 1) > 1e-4) return null;
  return { ...patch, crop, cropAspect: 'free' };
}

// Prepare the entire replacement before dispatching. Fields in one graphic share a
// single render, and a failed render leaves every clip in the batch untouched.
export async function prepareTemplateFieldEdit(api, project, edits, { additions = [], requestId, agent } = {}) {
  const media = [...additions], actions = [], graphics = new Map();
  const update = (slot, patch) => ({ type: 'update', track: slot.track, id: slot.clip.id, patch });
  for (const { slot, photo, text } of edits) {
    if (!slot.clip || slot.locked || clipLocked(project, slot.track, slot.clip)) throw Error(t('templates.fields_changed'));
    if (slot.kind === 'text') {
      actions.push(update(slot, { text, filled: true }));
      continue;
    }
    if (!photo || photo.type !== 'image' || photo.missing || !(photo.width > 0 && photo.height > 0)) {
      throw Error(t('templates.photo_required'));
    }
    const previous = project.media.find(item => item.id === slot.clip.mediaId);
    if (slot.kind === 'image') {
      const patch = replaceTemplatePhoto(slot.clip, previous, photo);
      if (!patch) throw Error(t('templates.photo_aspect_error'));
      actions.push(update(slot, patch));
      continue;
    }
    if (!graphics.has(slot.clip)) graphics.set(slot.clip, { slot, previous, replacements: [] });
    graphics.get(slot.clip).replacements.push({ inputPath: slot.inputPath, inputId: photo.id });
  }
  for (const { slot, previous, replacements } of graphics.values()) {
    const rendered = await renderTemplateGraphic(api, { ...project, media: [...project.media, ...additions] }, previous, replacements, requestId, agent);
    media.push(rendered);
    const filledGraphicPhotos = { ...slot.clip.filledGraphicPhotos };
    for (const { inputPath } of replacements) filledGraphicPhotos[photoInputKey(inputPath)] = true;
    actions.push(update(slot, { mediaId: rendered.id, filledGraphicPhotos }));
  }
  if (media.length) actions.unshift({ type: 'addMedia', items: media });
  return actions.length === 1 ? actions[0] : { type: 'batch', actions };
}
