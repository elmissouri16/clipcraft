// Motion graphics for CraftAI: the agent writes a graphic component (any chart, button, callout,
// lower third, diagram…) and add_graphic renders it in the locked-down sandbox
// (electron/graphics/) into a transparent video placed as an overlay clip. The overlay keeps the
// graphic's code and inputs, so edit_graphic can change data or design and render again; placement,
// keyframes, fades and pinning work as on any overlay. The render returns sample frames, so the
// agent sees what it drew. Plan: docs/design/motion-graphics.md.
import { clipLocked, uid, videoLayout } from '../../state/store.js';
import { projectRevision } from './context.js';
import { graphicsGuide, GRAPHICS_TOPICS } from './graphicsGuide.js';
import { bundledGraphicFamilies } from '../graphics/graphicFonts.js';
import { libraryPictures } from '../graphics/graphicImages.js';
import { renderGraphicMedia, swapGraphicActions } from '../graphics/graphicMedia.js';
import { graphicSourceDuration } from '../graphics/graphicEdits.js';
import { SCENE3D_MODE, effectiveScene3d, graphicModelRefs, normalizeScene3d, patchScene3d } from '../../../shared/scene3d.mjs';

const S = { type: 'STRING' }, N = { type: 'NUMBER' };
const ROLE = { ...S, enum: ['title', 'decorative', 'auto'] };
const FONTS = { type: 'ARRAY', items: S, description: 'Bundled font families the graphic uses, e.g. ["Montserrat 800", "Inter"] (weight optional)' };
const SCENE = { type: 'OBJECT', additionalProperties: true, description: 'See the get_3d_graphic guide.' };
const PATCH = { type: 'OBJECT', additionalProperties: true, description: 'Patch scene fields and objects by ID. Arrays replace.' };
export const GRAPHICS_DECLARATIONS = [
  { name: 'graphics_guide', description: `How to write motion graphics (custom charts, buttons, callouts, lower thirds, diagrams, anything drawable): component format, toolkit, design rules, reference examples. Read toolkit first. topic: ${GRAPHICS_TOPICS.join(', ')}.`,
    parameters: { type: 'OBJECT', properties: { topic: S }, required: ['topic'] } },
  { name: 'add_graphic', description: 'Render a motion graphic you wrote (JavaScript component returning SVG per frame; read graphics_guide toolkit and inputs first) and place it as a transparent overlay over the whole frame. Declare useful editable settings, including nested fields/items with clear labels and templates for data lists. An image field holds a library media id, including inside a list. Render every exposed setting and support the declared list bounds. Returns declarations and sample frames: check them and fix the code if anything is off. Errors name the component line.',
    parameters: { type: 'OBJECT', properties: { code: S, inputs: { type: 'OBJECT', description: 'Values for the component inputs (data, text, colours, library picture media ids)' }, fonts: FONTS,
      start_sec: N, duration_sec: N, name: S, graphic_role: { ...ROLE, description: 'Use title for a readable editorial title, decorative for a logo or accent, or auto to infer from the graphic.' } }, required: ['code', 'duration_sec'] } },
  { name: 'edit_graphic', description: 'Change a graphic added with add_graphic and render it again in place: new inputs (merged unless replace_inputs), new code, fonts or duration. The clip keeps its position, keyframes and effects.',
    parameters: { type: 'OBJECT', properties: { clip_id: S, inputs: { type: 'OBJECT' }, replace_inputs: { type: 'BOOLEAN' }, code: S, fonts: FONTS,
      duration_sec: { ...N, description: 'Full animation duration in source seconds. Supplying it keeps the current in-point and moves the out-point to the new end. Omit it to keep both trims.' },
      graphic_role: ROLE }, required: ['clip_id'] } },
  { name: 'get_3d_graphic', description: 'Read a scene by clip ID, inspect a GLB by model ID, or read the 3D authoring guide and available GLBs.',
    parameters: { type: 'OBJECT', properties: { clip_id: S, model_id: S } } },
  { name: 'search_3d_assets', description: 'Find downloadable models. Discover installed providers with list_options media_sources.',
    parameters: { type: 'OBJECT', properties: { query: { ...S, minLength: 1, maxLength: 100 }, provider: S }, required: ['query'] } },
  { name: 'import_3d_asset', description: 'Import an asset_id from search_3d_assets. Returns the verified model_id and animations.',
    parameters: { type: 'OBJECT', properties: { asset_id: S }, required: ['asset_id'] } },
  { name: 'preview_3d_graphic', description: 'Review a tentative 3D graphic in the actual timeline composition before rendering it. Give a scene or an existing clip_id. Reuse draft_id with a small patch to repair only the failed framing or motion. Check the contact sheet and then commit its draft_id.',
    parameters: { type: 'OBJECT', properties: { clip_id: S, draft_id: S, scene: SCENE, patch: PATCH, start_sec: N,
      duration_sec: N, sample_times_sec: { type: 'ARRAY', minItems: 1, maxItems: 4, items: N, description: '3D source seconds for the opening, key action and ending.' },
      subject_ids: { type: 'ARRAY', maxItems: 8, items: S } } } },
  { name: 'add_3d_graphic', description: 'Commit a reviewed 3D draft as an editable timeline overlay. Prefer draft_id from preview_3d_graphic. Standalone calls can supply scene and duration_sec.',
    parameters: { type: 'OBJECT', properties: { draft_id: S, scene: SCENE, duration_sec: N, start_sec: N, name: S } } },
  { name: 'edit_3d_graphic', description: 'Commit a reviewed draft to the original 3D clip and keep its placement and track. Prefer draft_id from preview_3d_graphic. Standalone calls can supply scene or patch.',
    parameters: { type: 'OBJECT', properties: { clip_id: S, draft_id: S, scene: SCENE, patch: PATCH, duration_sec: N }, required: ['clip_id'] } },
];

const r3 = (n) => Math.round(n * 1000) / 1000;
// What the render measured, as advice the agent acts on: text too small for a phone, the picture
// standing still for long, a graphic far longer than most land.
export function designWarnings({ stats = {}, width, fps, duration_sec }) {
  const warnings = [], minText = Math.round(width * 0.03);
  if (stats.min_font_px && stats.min_font_px < minText) warnings.push(`Text as small as ${r3(stats.min_font_px)} px is hard to read on a phone; use at least ${minText} px (labels about ${Math.round(width * 0.04)} px).`);
  const still = (stats.longest_still_frames || 0) / fps;
  if (still > 2.5) warnings.push(`The picture stands still for ${r3(still)} s (from ${r3((stats.longest_still_from || 0) / fps)} s): keep something moving (highlight, slow push, next item) or shorten the graphic.`);
  if (duration_sec > 15) warnings.push(`${r3(duration_sec)} s is long for one graphic; most land in 4–12 s. Show fewer items or split it.`);
  return warnings;
}

export function createGraphicsTools({ project, dispatch, after, api, requestId, isCanceled, settle, found, keep }) {
  const drafts = new Map();
  // Render through the agent job (sample frames for the model); returns { media, result } or { error }.
  const render = async (args) => {
    const { draftKey, sampleWindow, ...recipe } = args;
    const out = await renderGraphicMedia({ api, project: project(), ...recipe, agent: { requestId, revision: projectRevision(project()), draftKey, sampleWindow } });
    return isCanceled?.() && !out.error ? { error: 'Graphic render stopped.', canceled: true } : out;
  };
  // Sample frames as one contact sheet for the model.
  const evidence = async (result, revision = projectRevision(project())) => {
    const frames = result.frames || [];
    if (frames.length < 2 || !api.agentFrameSheet) return { frames };
    const sheet = await api.agentFrameSheet({ frame_ids: frames.map((f) => f.id), revision });
    return sheet && !sheet.error ? { frames, sheet_id: sheet.id } : { frames, sheet_error: sheet?.error || 'No contact sheet.' };
  };
  const design = (result) => { const w = designWarnings(result); return w.length ? { design_warnings: w } : {}; };
  const report = async (out, extra) => after({ ...extra, media_id: out.media.id, duration_sec_graphic: r3(out.result.duration_sec), cached: out.result.cached,
    render_ms: out.result.stats?.total_ms, editable_inputs: out.result.schema || {}, ...design(out.result),
    ...(await evidence(out.result)),
    note: 'The attached frames show the graphic over grey (grey = transparent). Check sizes, overlaps, cut-off text and timing; fix design_warnings and anything else off with edit_graphic. Position/scale/fade it like any overlay.' });
  const placed = (p, id) => {
    const overlay = p.overlayClips?.find(c => c.id === id);
    const clip = overlay || p.videoClips.find(c => c.id === id);
    return { track: overlay ? 'overlay' : 'video', clip, media: p.media.find(m => m.id === clip?.mediaId) };
  };
  const render3d = (scene, args) => render({ renderer: SCENE3D_MODE, inputs: { scene }, ...args });
  const report3d = async (out, clip, start = clip.start ?? 0) => after({ clip_id: clip.id, media_id: out.media.id, start_sec: start,
    duration_sec_graphic: r3(out.result.duration_sec), cached: out.result.cached, render_ms: out.result.stats?.total_ms, ...(await evidence(out.result)),
    note: out.result.frames?.length ? 'Review the rendered frames. The Graphic inspector edits this 3D scene.' : 'The reviewed scene is on the timeline.' });

  const resolved = (p, args, committing = false) => {
    const revision = projectRevision(p);
    const draft = args.draft_id ? drafts.get(args.draft_id) : null;
    if (args.draft_id && (!draft || draft.revision !== revision)) throw Error('The 3D draft expired or the project changed. Preview the scene again.');
    const id = args.clip_id ?? draft?.clip_id;
    if (draft && id !== draft.clip_id) throw Error('A 3D draft belongs to its original timeline clip.');
    const { clip, track, media } = id ? placed(p, id) : {};
    if (id && media?.graphic?.renderer !== SCENE3D_MODE) throw Error('Choose a 3D graphic clip.');
    const base = args.scene ?? draft?.scene ?? effectiveScene3d(media, clip);
    if (!base) throw Error('Supply a scene for a new 3D graphic.');
    const scene = args.patch ? patchScene3d(base, args.patch) : normalizeScene3d(base);
    const duration = args.duration_sec ?? draft?.duration_sec ?? clip?.graphicDraft?.duration_sec ?? media?.duration;
    const start = clip ? (track === 'overlay' ? clip.start : videoLayout(p.videoClips).find(row => row.clip.id === clip.id)?.start ?? 0)
      : args.start_sec ?? draft?.start_sec ?? 0;
    if (!Number.isFinite(duration) || duration < .2 || duration > 60) throw Error('Choose a 3D scene duration from 0.2 to 60 seconds.');
    if (!Number.isFinite(start) || start < 0) throw Error('Start 3D graphics at or after zero.');
    if (committing && draft && (args.scene !== undefined || args.patch !== undefined || args.duration_sec !== undefined || args.start_sec !== undefined)) {
      throw Error('Commit the reviewed draft as-is, or preview the changes first.');
    }
    return { scene, clip, track, media, revision, clip_id: id, duration_sec: duration, start_sec: start, draftKey: draft?.draftKey,
      resize: args.duration_sec !== undefined || draft?.resize === true };
  };

  return {
    async search_3d_assets({ query, provider }) {
      const result = await api.mediaSearch({ requestId, kind: 'model', q: query.trim(), provider, licenses: 'cc0', page: 1 });
      if (result.error) return { error: result.error };
      const assets = (result.results ?? []).slice(0, 10).map(item => ({
        asset_id: keep('m', item), title: item.title, provider: item.sourceName, creator: item.creator,
        license: item.licenseName || item.license, source: item.landing, thumbnail_url: item.thumb,
        animations: item.animations ?? null,
      }));
      return { assets, total: result.total };
    },
    async import_3d_asset({ asset_id }) {
      const item = found.get(asset_id);
      if (item?.kind !== 'model') return { error: 'Choose an asset_id from search_3d_assets.' };
      const revision = projectRevision(project());
      const result = await api.mediaSourceAdd(item, { requestId });
      if (result.error) return { error: result.error };
      if (result.type !== 'model' || !result.path) return { error: 'The provider did not return a verified GLB.' };
      if (isCanceled?.() || revision !== projectRevision(project())) return { error: 'The import was canceled or the project changed. Search and retry if needed.' };
      const existing = project().media.find(media => media.type === 'model' && media.path === result.path && !media.missing);
      const model = existing ?? { ...result, id: uid() };
      if (!existing) {
        dispatch({ type: 'addMedia', items: [model] });
        await settle?.();
        if (!project().media.some(media => media.id === model.id)) return { error: 'Could not add the verified model to the project.' };
      }
      return after({ model_id: model.id, name: model.name, animations: model.animations, credit: model.credit, reused: !!existing });
    },
    async get_3d_graphic({ clip_id, model_id } = {}) {
      const p = project();
      if (model_id) {
        const item = p.media.find(item => item.id === model_id && item.type === 'model' && !item.missing);
        if (!item) return { error: 'Choose an available GLB model ID.' };
        const info = item.animations ? item : await api.inspectGraphicModel?.({ path: item.path });
        return info?.error ? info : { ok: true, model_id, name: item.name, animations: info?.animations ?? [], ...(item.credit ? { credit: item.credit } : {}) };
      }
      if (clip_id) {
        const { clip, media } = placed(p, clip_id);
        if (media?.graphic?.renderer !== SCENE3D_MODE) return { error: 'Choose a 3D graphic clip.' };
        return { ok: true, clip_id, scene: effectiveScene3d(media, clip), duration_sec: clip.graphicDraft?.duration_sec ?? media.duration };
      }
      return { ok: true, models: p.media.filter(m => m.type === 'model' && !m.missing).map(m => ({ model_id: m.id, name: m.name })),
        guide: 'Scene version 1. Metres, Y up, degrees, seconds. Shapes: box, sphere, cylinder, car, model. Objects have id, position, rotation, full size, color, roughness, metalness, visible. GLB uses model_id and optional animation {clip: name/index/null, start, end, speed, loop}. Read get_3d_graphic with model_id for clip choices. Physics: body fixed/dynamic, bounce, friction, mass, velocity. Car faces +Z, has vehicle {frontGrip,rearGrip}, and held controls [{at,throttle,steer,brake,handbrake}]. Non-physics objects accept position/rotation keyframes. Camera uses position, target, fov, orbit, follow (object ID, offsets from its starting position), and keyframes [{at,position,target,fov,ease}]. Light uses position, color, intensity, ambient, environment (none/studio/outdoor), shadows. Use background null for alpha. Preview over the edit before committing.',
        example: { version: 1, camera: { position: [4, 3, 7], target: [0, 1.4, 0], orbit: 15 },
          objects: [{ id: 'floor', shape: 'box', body: 'fixed', size: [12, .2, 12], position: [0, -.1, 0], visible: false },
            { id: 'ball', shape: 'sphere', body: 'dynamic', size: [1, 1, 1], position: [0, 3, 0], bounce: .76, color: '#3973ed' }] } };
    },
    async preview_3d_graphic(args = {}) {
      try {
        const p = project(), spec = resolved(p, args);
        if (!api.agentPreview3dGraphic) return { error: 'Update ClipCraft to review 3D drafts.' };
        const result = await api.agentPreview3dGraphic({
          project: { ...p, craftAI: undefined }, requestId, revision: spec.revision,
          inputs: { scene: spec.scene }, model_refs: graphicModelRefs(p, spec.scene),
          clip_id: spec.clip_id, start_sec: spec.start_sec, duration_sec: spec.duration_sec, resize: spec.resize,
          sample_times_sec: args.sample_times_sec, subject_ids: args.subject_ids,
        });
        if (!result?.ok) return result || { error: 'The 3D draft did not render.' };
        if (isCanceled?.() || projectRevision(project()) !== spec.revision) return { error: 'The preview was canceled or the project changed.' };
        const visuals = await evidence(result, spec.revision);
        const draft_id = uid();
        const { clip, track, media, ...draft } = spec;
        drafts.set(draft_id, { ...draft, draftKey: result.draft_key });
        if (drafts.size > 6) drafts.delete(drafts.keys().next().value);
        return { ok: true, draft_id, clip_id: spec.clip_id, framing_warnings: result.framing_warnings, ...visuals,
          note: 'This shows the draft over the current edit. Check subject scale, framing, occlusion and the action at the requested times. Patch a failed draft, or commit this draft_id.' };
      } catch (error) { return { error: error.message }; }
    },
    async add_3d_graphic(args = {}) {
      let spec;
      try { spec = resolved(project(), args, true); } catch (error) { return { error: error.message }; }
      if (spec.clip_id !== undefined) return { error: 'Use edit_3d_graphic to commit a draft for an existing clip.' };
      const { scene, duration_sec, start_sec, revision, draftKey } = spec;
      const out = await render3d(scene, { duration_sec, name: args.name || '3D Scene', start_sec, draftKey });
      if (out.error) return out;
      if (projectRevision(project()) !== revision) return { error: 'The project changed during 3D rendering. Preview and retry.' };
      const id = uid();
      dispatch({ type: 'batch', actions: [{ type: 'addMedia', items: [out.media] },
        { type: 'addOverlayClip', mediaId: out.media.id, clipId: id, at: start_sec, graphicRole: 'decorative' },
        { type: 'extendVideoTo', end: start_sec + out.media.duration, gapId: uid() }] });
      await settle?.();
      const clip = project().overlayClips.find(c => c.id === id);
      return clip ? report3d(out, clip) : { error: 'Could not add the 3D graphic. Check the overlay layer.' };
    },
    async edit_3d_graphic(args = {}) {
      const p = project();
      let spec;
      try { spec = resolved(p, args, true); } catch (error) { return { error: error.message }; }
      const { scene, clip, track, media, clip_id, start_sec, duration_sec, revision, resize, draftKey } = spec;
      if (media?.graphic?.renderer !== SCENE3D_MODE) return { error: 'Choose a 3D graphic clip.' };
      if (clipLocked(p, track, clip)) return { error: 'Unlock the graphic’s layer before editing it.' };
      const out = await render3d(scene, { duration_sec, start_sec, name: media.name, draftKey });
      if (out.error) return out;
      if (clip.in >= out.media.duration) return { error: 'The requested duration ends before the current trim point.' };
      const current = placed(project(), clip_id);
      if (current.clip !== clip || projectRevision(project()) !== revision) return { error: 'The project changed during 3D rendering. Read the clip and retry.' };
      const end = resize ? out.media.duration : Math.min(out.media.duration, clip.out);
      dispatch(swapGraphicActions(project(), track, clip, out.media, end));
      await settle?.();
      const updated = placed(project(), clip_id);
      return updated.clip?.mediaId === out.media.id ? report3d(out, updated.clip, start_sec) : { error: 'Could not update the 3D graphic.' };
    },
    async graphics_guide({ topic } = {}) {
      const guide = graphicsGuide(topic), fonts = bundledGraphicFamilies(), pictures = libraryPictures(project());
      return topic === 'toolkit' ? { ...guide, ...(fonts.length ? { fonts_available: fonts } : {}), ...(pictures.length ? { pictures_available: pictures.map((p) => ({ media_id: p.id, name: p.name })) } : {}) } : guide;
    },

    async add_graphic({ code, inputs, fonts, start_sec = 0, duration_sec, name, graphic_role } = {}) {
      if (graphic_role !== undefined && !ROLE.enum.includes(graphic_role)) return { error: 'graphic_role must be title, decorative or auto.' };
      const start = Math.max(0, Number(start_sec) || 0);
      const out = await render({ code, inputs: inputs ?? {}, fonts: fonts ?? [], duration_sec, start_sec: start, name: name || 'Graphic' });
      if (out.error) return out;
      // One step: the graphic in the library, over the whole frame at start, the main track covering it.
      const clipId = uid();
      dispatch({ type: 'batch', actions: [{ type: 'addMedia', items: [out.media] },
        { type: 'addOverlayClip', mediaId: out.media.id, clipId, at: start, graphicRole: graphic_role === 'auto' ? undefined : graphic_role },
        { type: 'extendVideoTo', end: start + out.result.duration_sec, gapId: uid() }] });
      await settle?.();
      if (!(project().overlayClips || []).some((c) => c.id === clipId)) return { error: 'Could not put the graphic on the timeline (is the overlay layer locked?).' };
      return report(out, { clip_id: clipId, start_sec: start, graphic_role });
    },

    async edit_graphic({ clip_id, inputs, replace_inputs = false, code, fonts, duration_sec, graphic_role } = {}) {
      if (graphic_role !== undefined && !ROLE.enum.includes(graphic_role)) return { error: 'graphic_role must be title, decorative or auto.' };
      const p = project(), { track, clip, media: old } = placed(p, clip_id);
      if (!clip || !old?.graphic) return { error: `Clip "${clip_id}" is not a graphic added with add_graphic. Call get_project to see the real ids.` };
      if (old.graphic.renderer === SCENE3D_MODE) return { error: 'Use edit_3d_graphic for this 3D scene.' };
      if (clipLocked(p, track, clip)) return { error: 'Unlock the graphic’s layer before editing it.' };
      const roleEdit = { type: 'update', track, id: clip.id, patch: { graphicRole: graphic_role === 'auto' ? undefined : graphic_role } };
      if (graphic_role !== undefined && [inputs, code, fonts, duration_sec].every(value => value === undefined) && !replace_inputs) {
        dispatch(roleEdit);
        return after({ clip_id, graphic_role });
      }
      const g = { ...old.graphic, inputs: clip.graphicDraft?.inputs || old.graphic.inputs };
      const duration = duration_sec ?? Math.max(.2, graphicSourceDuration(clip, old), clip.out);
      if (duration <= (clip.in || 0)) return { error: 'The requested duration ends before the current trim point.' };
      const revision = projectRevision(p);
      const start = track === 'overlay' ? clip.start || 0 : videoLayout(p.videoClips).find(row => row.clip.id === clip.id).start;
      const out = await render({ code: code ?? g.code, inputs: replace_inputs ? inputs || {} : { ...g.inputs, ...(inputs || {}) }, fonts: fonts ?? g.fonts,
        duration_sec: duration, start_sec: start, name: old.name,
        sampleWindow: { from: clip.in || 0, to: duration_sec === undefined ? clip.out : duration, speed: clip.speed || 1 } });
      if (out.error) return out;
      const current = project();
      if (projectRevision(current) !== revision) return { error: 'The project changed during graphic rendering. Read the clip and retry.' };
      const end = duration_sec === undefined ? clip.out : out.media.duration;
      if (end <= (clip.in || 0)) return { error: 'The requested duration ends before the current trim point.' };
      const update = swapGraphicActions(current, track, placed(current, clip_id).clip, out.media, end);
      if (graphic_role !== undefined) update.actions.push(roleEdit);
      dispatch(update);
      await settle?.();
      if (placed(project(), clip_id).clip?.mediaId !== out.media.id) return { error: 'Could not update the graphic. Check whether its layer is locked.' };
      return report(out, { clip_id: clip.id, start_sec: start, graphic_role: graphic_role ?? clip.graphicRole });
    },
  };
}
