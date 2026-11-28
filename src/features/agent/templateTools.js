import { photoInputKey } from '../../../shared/graphicPhotoInputs.mjs';
import { prepareTemplateFieldEdit, templateFields } from '../templates/templates.js';
import { projectRevision } from './context.js';

const S = { type: 'STRING' };
const listTemplates = {
  name: 'list_project_templates',
  description: 'List saved project templates by title, with IDs for create_project_from_template.',
  parameters: { type: 'OBJECT', properties: { query: S } },
};
const createFromTemplate = {
  name: 'create_project_from_template',
  description: 'Save the current project, then open an independent project from a saved template. Use before editing in this request. Discover its replaceable fields with list_template_fields.',
  parameters: { type: 'OBJECT', properties: { template_id: S, name: S }, required: ['template_id'] },
};
export const TEMPLATE_PROJECT_DECLARATIONS = [listTemplates, createFromTemplate];
export const TEMPLATE_DECLARATIONS = [
  ...TEMPLATE_PROJECT_DECLARATIONS,
  {
    name: 'list_template_fields',
    description: 'List declared replacement fields in the open template project. Returns stable field IDs, labels, times, current contents, and availability.',
    parameters: { type: 'OBJECT', properties: {
      offset: { type: 'INTEGER', minimum: 0 }, limit: { type: 'INTEGER', minimum: 1, maximum: 100 },
    } },
  },
  {
    name: 'fill_template_fields',
    description: 'Replace up to 50 declared fields as one edit while keeping timeline timing, motion and styling. Use field_id from list_template_fields and give text for text fields or an imported image media_id for photo fields, including photos inside graphics.',
    parameters: { type: 'OBJECT', properties: {
      fields: { type: 'ARRAY', minItems: 1, maxItems: 50, items: {
        type: 'OBJECT', properties: { field_id: S, text: S, media_id: S }, required: ['field_id'],
      } },
    }, required: ['fields'] },
  },
];

export async function listSavedTemplates(api, { query = '' } = {}) {
  const templates = await api.listProjectTemplates();
  const needle = query.trim().toLowerCase();
  return { templates: templates.filter(item => item.title.toLowerCase().includes(needle)) };
}

export function createTemplateTools({ project, dispatch, after, api, requestId, createProject }) {
  return {
    list_project_templates: args => listSavedTemplates(api, args),
    create_project_from_template: args => createProject?.(args) || { error: 'Template project creation is unavailable.' },
    list_template_fields({ offset = 0, limit = 100 }) {
      const p = project();
      if (p.template?.version !== 1) return { template: null, total: 0, fields: [] };
      const fields = templateFields(p);
      return { template: p.template.title, total: fields.length, offset, fields: fields.slice(offset, offset + limit).map(slot => {
        const { clip, kind } = slot;
        const entry = { field_id: slot.fieldId, label: slot.label, kind, clip_id: slot.clipId, track: slot.track };
        if (!clip) return { ...entry, unavailable: true };
        const value = kind === 'text' ? { text: clip.text || '' }
          : { media_id: (kind === 'graphic-image' ? slot.inputId : clip.mediaId) || null };
        return { ...entry, ...value, start_sec: slot.start, duration_sec: slot.duration, locked: slot.locked,
          filled: kind === 'graphic-image' ? !!clip.filledGraphicPhotos?.[photoInputKey(slot.inputPath)] : !!clip.filled };
      }) };
    },
    async fill_template_fields({ fields }) {
      const p = project();
      if (p.template?.version !== 1) return { error: 'The open project has no declared template fields.' };
      const slots = new Map(templateFields(p).map(slot => [slot.fieldId, slot]));
      const library = new Map(p.media.map(item => [item.id, item]));
      const seen = new Set();
      const edits = fields.map(({ field_id, media_id, text }) => {
        const slot = slots.get(field_id);
        if (!slot?.clip || slot.locked) throw Error(`Template field is unavailable or locked: ${slot?.label || field_id}.`);
        if (seen.has(field_id)) throw Error(`Template field appears more than once: ${slot.label}.`);
        seen.add(field_id);
        if (slot.kind === 'text' ? typeof text !== 'string' || media_id !== undefined : !media_id || text !== undefined) {
          throw Error(`Provide only ${slot.kind === 'text' ? 'text' : 'an image media_id'} for "${slot.label}".`);
        }
        return { slot, text, photo: library.get(media_id) };
      });
      const action = await prepareTemplateFieldEdit(api, p, edits, { agent: { requestId, revision: projectRevision(p) } });
      dispatch(action, { coverExport: false });
      return after({ filled: [...seen] });
    },
  };
}
