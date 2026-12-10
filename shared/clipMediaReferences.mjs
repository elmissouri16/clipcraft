import { graphicImageRefs } from './graphicImageRefs.mjs';
import { graphicRecipe, graphicPhotoInputs, updateGraphicPhotos } from './graphicPhotoInputs.mjs';
import { SCENE3D_MODE, sceneModelIds } from './scene3d.mjs';

// Carry editable sources along with rendered playback. Dependencies come first so a pasted recipe
// can use the destination ids already chosen for its pictures and models.
export function clipMediaSourceMap(project, clips) {
  const library = new Map(project.media.map(item => [item.id, item]));
  const seen = new Set(), sources = new Map();
  function visitGraphic(recipe) {
    if (!recipe) return;
    if (recipe.renderer === SCENE3D_MODE) {
      for (const id of sceneModelIds(recipe.inputs?.scene)) visit(id);
    } else {
      for (const image of graphicImageRefs(project, recipe.inputs)) visit(image.id);
      // Inputs can inherit a library picture from a declared schema default.
      for (const photo of graphicPhotoInputs(recipe)) if (library.has(photo.inputId)) visit(photo.inputId);
    }
  }
  function visit(id) {
    if (id == null || seen.has(id)) return;
    seen.add(id);
    const item = library.get(id);
    if (item?.path) visitGraphic(graphicRecipe(item));
    sources.set(id, item);
  }
  for (const clip of clips) {
    if (clip.gap) continue;
    visit(clip.mediaId);
    visit(clip.reversed?.mediaId);
    visit(clip.stabilize?.mediaId);
    if (clip.graphicDraft) visitGraphic({ ...graphicRecipe(library.get(clip.mediaId)), ...clip.graphicDraft });
  }
  return sources;
}

export function clipMediaReferences(project, clips) {
  const media = [], missing = [];
  for (const [id, item] of clipMediaSourceMap(project, clips)) {
    if (item?.path) media.push(item);
    else missing.push(item?.name || id);
  }
  return { media, missing };
}

// Remap only recipe inputs. A title, object name or literal component code can equal a library id.
export function remapGraphicInputs(recipe, changed) {
  const inputs = recipe?.inputs;
  if (!recipe || !changed.size) return inputs;
  if (recipe.renderer === SCENE3D_MODE) {
    const scene = inputs?.scene;
    if (!sceneModelIds(scene).some(id => changed.has(id))) return inputs;
    return { ...inputs, scene: { ...scene, objects: scene.objects.map(obj => obj?.shape === 'model' && changed.has(obj.model_id)
      ? { ...obj, model_id: changed.get(obj.model_id).id } : obj) } };
  }
  const photos = graphicPhotoInputs(recipe).filter(photo => changed.get(photo.inputId)?.type === 'image');
  const result = photos.length ? updateGraphicPhotos(recipe, photos.map(photo => ({ ...photo, inputId: changed.get(photo.inputId).id }))) : { ...inputs };
  // Code-defined components may use light-weight inputs without declaring an inspector schema.
  function remap(value) {
    if (typeof value === 'string') return changed.get(value)?.type === 'image' ? changed.get(value).id : value;
    if (Array.isArray(value)) return value.map(remap);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, remap(child)]));
    return value;
  }
  for (const [key, value] of Object.entries(inputs || {})) if (!Object.hasOwn(recipe.schema || {}, key)) result[key] = remap(value);
  return inputs || photos.length ? result : inputs;
}

export function remapGraphicMedia(media, changed) {
  const recipe = graphicRecipe(media);
  const inputs = remapGraphicInputs(recipe, changed);
  if (inputs === recipe?.inputs) return media;
  const graphic = { ...recipe, inputs };
  return media.graphic ? { ...media, graphic } : { ...media, frozenGraphic: { ...media.frozenGraphic, graphic } };
}

// Visit only fields that ClipCraft interprets as local assets. Recipes, text, and plugin data can
// contain arbitrary strings and must survive a path rewrite verbatim.
export function visitProjectAssets(project, visit) {
  const field = (object, key, label) => {
    if (typeof object?.[key] === 'string' && object[key]) visit(object, key, label);
  };
  field(project, 'posterImage', 'Project cover');
  for (const item of project.media || []) {
    field(item, 'path', item?.name);
    if (item?.graphic) {
      field(item, 'proxy', item.name);
      for (const level of Object.keys(item.proxies || {})) field(item.proxies, level, item.name);
    }
  }
  for (const key of ['videoClips', 'overlayClips', 'audioClips']) {
    for (const clip of Array.isArray(project[key]) ? project[key] : []) {
      field(clip?.enhance, 'path', 'Enhanced audio');
      field(clip?.reversed?.original?.enhance, 'path', 'Enhanced audio');
      field(clip?.grade?.lut?.ref, 'path', clip?.grade?.lut?.name || 'Color LUT');
    }
  }
}

// The folder's video and its editable document must read the same copies even
// when another application replaces or disconnects the originals during encoding.
export function bundleRenderProject(project, paths) {
  const files = new Map(paths);
  const copy = structuredClone(project);
  visitProjectAssets(copy, (owner, key) => {
    const captured = files.get(owner[key]);
    if (captured) owner[key] = captured;
  });
  return copy;
}
