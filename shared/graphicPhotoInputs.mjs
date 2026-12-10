// Resolve only image inputs declared by a graphic, including fields in nested lists.
export function graphicPhotoInputs(graphic) {
  const photos = [];
  const walk = (spec, value, path, group, depth) => {
    if (!spec || depth > 24 || photos.length >= 128) return;
    const key = path.at(-1);
    if (['__proto__', 'prototype', 'constructor'].includes(key)) return;
    if (spec.type === 'image') {
      photos.push({ inputPath: path, label: [group, spec.label || key].filter(Boolean).join(' · '), inputId: typeof value === 'string' ? value : '' });
    } else if (Array.isArray(value) && spec.items) {
      for (let i = 0; i < value.length && i < 128; i++) {
        const label = spec.itemLabel && value[i]?.[spec.itemLabel];
        walk(spec.items, value[i], [...path, i], typeof label === 'string' && label ? label : `${spec.label || key} ${i + 1}`, depth + 1);
      }
    } else if (value && typeof value === 'object' && spec.fields) {
      for (const [field, child] of Object.entries(spec.fields)) {
        walk(child, Object.hasOwn(value, field) ? value[field] : child?.default, [...path, field], group, depth + 1);
      }
    }
  };
  for (const [key, spec] of Object.entries(graphic.schema || {})) {
    if (spec && typeof spec === 'object') walk(spec, graphic.inputs?.[key] ?? spec.default, [key], '', 0);
  }
  return photos;
}

export const photoInputKey = path => JSON.stringify(path || []);
export const graphicRecipe = (media) => media?.graphic || media?.frozenGraphic?.graphic;

export function updateGraphicPhotos(graphic, edits) {
  const candidates = new Set(graphicPhotoInputs(graphic).map(photo => photoInputKey(photo.inputPath)));
  const inputs = structuredClone(graphic.inputs || {});
  for (const { inputPath, inputId } of edits) {
    if (!candidates.has(photoInputKey(inputPath))) throw Error('The graphic image input changed.');
    let group = inputs, fields = graphic.schema;
    let spec;
    for (const key of inputPath.slice(0, -1)) {
      spec = fields ? fields[key] : spec.items;
      if (group[key] == null) group[key] = structuredClone(spec.default);
      group = group[key];
      fields = spec.fields;
    }
    group[inputPath.at(-1)] = inputId;
  }
  return inputs;
}

export function frozenGraphicRecipe(media, at) {
  return media.graphic ? { graphic: media.graphic, at, duration: media.duration, width: media.width, height: media.height, fps: media.fps } : undefined;
}
