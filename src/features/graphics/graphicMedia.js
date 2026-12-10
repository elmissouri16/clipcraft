// Motion graphics as project media, shared by CraftAI's graphics tools, the inspector's Graphic tab
// and the automatic re-render. A graphic is transparent video (electron/graphics/) that keeps the
// code, inputs, fonts and input schema it was drawn from (pictures only by library media id), so it can be drawn again with new data,
// a new length or a new canvas size. Swapping in a new render is one batch action: one Undo step.
import { uid } from '../../state/store.js';
import { bundledGraphicFamilies, resolveGraphicFonts } from './graphicFonts.js';
import { graphicImageRefs } from './graphicImages.js';
import { SCENE3D_MODE, graphicModelRefs, normalizeScene3d } from '../../../shared/scene3d.mjs';

export const isGraphicMedia = (m) => !!m?.graphic;

export function activeGraphicMedia(project, previewId) {
  const ids = new Set([previewId]);
  for (const clips of [project.videoClips, project.overlayClips, project.audioClips, project.customClips]) {
    for (const clip of clips || []) ids.add(clip.mediaId);
  }
  return project.media.filter(m => ids.has(m.id) && isGraphicMedia(m));
}

export async function graphicsToRestore(api, project, items) {
  if (!items.length || !api?.graphicsMissing) return [];
  const missing = new Set(await api.graphicsMissing(items.map(m => ({ id: m.id, path: m.path, preview: m.proxy, portable: project.portableMedia === true }))));
  return items.filter(m => missing.has(m.id) || m.missing || graphicOutdated(m, project));
}

export async function restoreGraphicMedia(api, project, item, requestId, signal) {
  const cancel = () => api.cancelGraphicRender?.(requestId).catch(() => {});
  signal?.throwIfAborted();
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const { renderer, code, inputs, fonts } = item.graphic;
    const out = await renderGraphicMedia({ api, project, renderer, code, inputs, fonts, duration_sec: item.duration, name: item.name, requestId, signal });
    signal?.throwIfAborted();
    if (out.error) throw Error(`${item.name}: ${out.error}`);
    return { ...out.media, id: item.id, missing: false, optimizing: false };
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}

export function restoredGraphicAction(project, item, media) {
  const { id: projectId, width, height, fps } = project;
  return { type: 'mediaVisuals', path: item.path, patch: media,
    graphicTarget: { projectId, width, height, fps, id: item.id, recipe: item.graphic } };
}

// The media item for a render result.
export function graphicMediaItem(result, { id = uid(), name = 'Graphic', renderer, code, inputs = {}, fonts = [] }) {
  return { ...result.media, id, type: 'video', name: String(name).slice(0, 120), path: result.file, duration: result.duration_sec, fps: result.fps,
    width: result.width, height: result.height, hasAudio: false,
    // The transparent VP9 copy at every playback quality: generated H.264 copies would lose the alpha.
    proxy: result.preview, proxies: { high: result.preview, medium: result.preview, low: result.preview },
    graphic: { ...(renderer === SCENE3D_MODE ? { renderer } : { code, fonts }), inputs, key: result.key, ...(result.schema ? { schema: result.schema } : {}) } };
}

// Render a graphic at the project's size and frame rate. agent: { requestId, revision } renders
// through the agent job (sample frames registered for the model); otherwise the editor's render.
// Resolves { media, result } or { error }.
// requestId (editor renders): renders with the same id replace each other ('editor', 'auto-<media>').
export async function renderGraphicMedia({ api, project, renderer, code, inputs = {}, fonts = [], duration_sec, start_sec = 0, name, agent = null, requestId = 'editor', signal, stillAt }) {
  const still = stillAt !== undefined;
  const render = still ? api?.renderGraphicStill : agent ? api?.agentRenderGraphic : api?.renderGraphic;
  if (!render) return { error: 'Motion graphics require an updated ClipCraft.' };
  const three = renderer === SCENE3D_MODE;
  if (!three && (typeof code !== 'string' || !code.trim())) return { error: 'code must be the graphic component (see graphics_guide toolkit).' };
  if (!(Number.isFinite(duration_sec) && duration_sec >= 0.2 && duration_sec <= 60)) return { error: 'duration_sec must be from 0.2 to 60.' };
  if (inputs === null || typeof inputs !== 'object' || Array.isArray(inputs)) return { error: 'inputs must be an object.' };
  let model_refs;
  if (three) {
    try {
      inputs = { scene: normalizeScene3d(inputs.scene) };
      model_refs = graphicModelRefs(project, inputs.scene);
    } catch (error) { return { error: error.message }; }
  }
  const resolved = three ? { fonts: [], missing: [] } : await resolveGraphicFonts(fonts);
  // A family that is not bundled would fall back to the SVG default (a serif): refuse it up front.
  if (resolved.missing.length) {
    const available = bundledGraphicFamilies();
    return { error: `Fonts not bundled: ${resolved.missing.join(', ')}. Use bundled families${available.length ? `: ${available.join(', ')}` : ' (list_options fonts)'}.` };
  }
  // Library pictures the inputs name travel as references; the main process prepares them once.
  const req = { ...(three ? { renderer, model_refs } : { code, fonts: resolved.fonts, images: graphicImageRefs(project, inputs) }),
    inputs, width: project.width, height: project.height, fps: project.fps || 30, duration_sec, start_sec };
  signal?.throwIfAborted();
  const result = await render({ ...req, requestId: agent?.requestId ?? requestId,
    ...(agent ? { revision: agent.revision, ...(agent.sampleWindow && { sample_window: agent.sampleWindow }),
      ...(agent.draftKey ? { draft_key: agent.draftKey, samples: false } : {}) } : {}),
    ...(still ? { at: stillAt, agent: !!agent } : {}) });
  if (result?.canceled) return { error: 'Graphic render stopped.', canceled: true };
  if (!result?.ok) return { error: result?.error || 'The graphic did not render.' };
  if (still) return { media: { id: uid(), path: result.file, graphic: { ...(three ? { renderer } : { code, fonts }), inputs, key: result.key } }, result };
  return { media: graphicMediaItem(result, { name, renderer, code, inputs, fonts }), result };
}

// The clip shows the new render; the old render leaves the library when no other clip uses it; an
// empty or shorter main track is padded to cover it. As one batch: one Undo step.
export function swapGraphicActions(project, track, clip, media, out = media.duration) {
  const from = clip.in || 0;
  const actions = [{ type: 'addMedia', items: [media] }, { type: 'update', track, id: clip.id, patch: { mediaId: media.id, in: from, out, graphicDraft: undefined } }];
  const others = [project.videoClips, project.overlayClips, project.audioClips, project.customClips].some(
    list => list?.some(c => c !== clip && c.mediaId === clip.mediaId));
  if (!others && clip.mediaId !== media.id) actions.push({ type: 'removeMedia', id: clip.mediaId });
  if (track === 'overlay') actions.push({ type: 'extendVideoTo', end: clip.start + (out - from) / (clip.speed || 1), gapId: uid() });
  return { type: 'batch', actions };
}

// A graphic needs drawing again when the canvas size or frame rate changed since it was rendered.
export const graphicOutdated = (m, project) => isGraphicMedia(m) && (m.width !== project.width || m.height !== project.height || Math.abs((m.fps || 0) - (project.fps || 30)) > 1e-6);
