// Only deterministic document operations can run in a sequence. No I/O, undo,
// extension execution, permission changes or nested sequences on the draft.
import { planTimelineEdits } from '../../state/store.js';
import { validateToolArguments } from '../../../shared/toolArguments.mjs';
import { projectRevision } from './context.js';
import { timelineChanges } from './timelineInspection.js';
import { clipRows } from './toolTargets.js';

const MAX_STEPS = 16;
export const SEQUENCE_TOOLS = [
  'add_media', 'add_text', 'edit_text', 'add_effect', 'split_at', 'trim_clip', 'move_clip', 'delete_clip',
  'cut_range', 'keep_ranges', 'set_speed', 'set_volume', 'set_volume_envelope', 'set_transform',
  'set_filter', 'set_effects', 'set_color', 'set_compositing', 'add_transition', 'set_animation', 'add_keyframes',
];

// Give providers a typed argument object, including providers that cannot
// express discriminated unions. Each step is checked against its own schema.
export function timelineEditDeclaration(declarations) {
  const properties = {};
  for (const name of SEQUENCE_TOOLS) {
    const tool = declarations.find(t => t.name === name);
    for (const [key, field] of Object.entries(tool.parameters.properties)) {
      if (key === 'retry_of' || key === 'expected_revision') continue;
      // Shared names like y and duration_sec have different units or defaults.
      if (!properties[key]) properties[key] = field;
      else if (properties[key].description !== field.description) {
        const { description, ...shape } = properties[key];
        properties[key] = shape;
      }
    }
  }
  return {
    name: 'edit_timeline',
    description: 'Preview (dry_run true) or atomically apply related edits at expected_revision. Steps use each tool’s normal args and the timeline after prior steps. clip_id "$1" targets the clip added by step 1 or its right split piece ("$1.left" for left). A failed step writes nothing. Only applied IDs persist.',
    parameters: { type: 'OBJECT', properties: {
      expected_revision: { type: 'STRING' }, dry_run: { type: 'BOOLEAN' },
      steps: { type: 'ARRAY', minItems: 1, maxItems: MAX_STEPS, items: { type: 'OBJECT',
        properties: { tool: { type: 'STRING', enum: SEQUENCE_TOOLS }, args: { type: 'OBJECT', properties } },
        required: ['tool', 'args'] } },
    }, required: ['expected_revision', 'steps'] },
  };
}

export function unknownArgument(args, schema, path = 'arguments') {
  if (!schema || !args || typeof args !== 'object') return;
  if (Array.isArray(args)) {
    for (let i = 0; i < args.length; i++) {
      const error = unknownArgument(args[i], schema.items, path + '[' + i + ']');
      if (error) return error;
    }
    return;
  }
  if (!schema?.properties) return;
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(schema.properties, key)) return path + '.' + key + ' is not supported. Use ' + Object.keys(schema.properties).join(', ') + '.';
    const error = unknownArgument(value, schema.properties[key], path + '.' + key);
    if (error) return error;
  }
}

// Draft IDs are random. Show step references instead so a model cannot
// accidentally reuse a simulated ID as the target of a real edit.
function previewChanges(base, draft, refs) {
  const changes = timelineChanges(base, draft);
  const names = new Map([...refs].map(([name, id]) => [id, name]));
  for (const change of changes.clips) {
    if (change.kind === 'created') change.clip_id = names.get(change.clip_id) || null;
    if (change.after?.link_id && change.after.link_id !== change.before?.link_id) delete change.after.link_id;
  }
  return changes;
}

export async function runTimelineEdits({ base, args, declarations, createRunner, checkActive, commit }) {
  const revision = projectRevision(base), dry = args.dry_run === true;
  const fail = (error, i) => ({ error, changed: false, revision, dry_run: dry, ...(i !== undefined ? { failed_step: i + 1, failed_tool: args.steps[i]?.tool } : {}) });
  if (args.expected_revision !== revision) return fail('The timeline revision changed. Refresh the affected clips and times before retrying.');
  if (!Array.isArray(args.steps) || !args.steps.length || args.steps.length > MAX_STEPS) return fail('Supply 1–' + MAX_STEPS + ' steps.');
  const plan = planTimelineEdits(base);
  const runner = createRunner({ getProject: () => plan.project, dispatch: plan.apply, settle: async () => {}, simulating: true });
  const refs = new Map(), results = [];
  for (const [i, step] of args.steps.entries()) {
    checkActive();
    if (!SEQUENCE_TOOLS.includes(step?.tool)) return fail('Use only supported timeline operations.', i);
    if (Object.keys(step).some(key => !['tool', 'args'].includes(key))) return fail('Each step takes only tool and args.', i);
    const schema = declarations.find(t => t.name === step.tool).parameters;
    const invalid = validateToolArguments(step.args, schema) || unknownArgument(step.args, schema);
    if (invalid) return fail(invalid, i);
    const input = { ...step.args };
    if ('expected_revision' in input || 'retry_of' in input) return fail('Put expected_revision and retry_of on the whole sequence.', i);
    if (input.clip_id?.startsWith('$')) {
      if (!refs.has(input.clip_id)) return fail('Unknown clip reference ' + input.clip_id + '. Use a prior add or split step.', i);
      input.clip_id = refs.get(input.clip_id);
    }
    const result = await runner.run(step.tool, input);
    if (result.error) return fail(result.error, i);
    const ref = '$' + (i + 1);
    const id = step.tool === 'split_at' ? result.right_clip_id : ['add_media', 'add_text', 'add_effect'].includes(step.tool) ? result.clip_id : null;
    if (id) refs.set(ref, id);
    if (result.left_clip_id) refs.set(ref + '.left', result.left_clip_id);
    results.push({ step: i + 1, tool: step.tool, changed: result.changed,
      ...(id ? { ref, ...(!dry ? { clip_id: id } : {}) } : {}),
      ...(result.left_clip_id && !dry ? { left_clip_id: result.left_clip_id, right_clip_id: result.right_clip_id } : {}),
      ...(result.sound_clip_id && !dry ? { sound_clip_id: result.sound_clip_id } : {}),
      ...(result.time_map ? { time_map: result.time_map } : {}),
      ...(result.note ? { note: result.note } : {}) });
  }
  checkActive();
  const changed = revision !== projectRevision(plan.project);
  // A later trim, deletion or ripple can discard an earlier result. Keep
  // its local step reference but never offer that ID for a follow-up edit.
  const finalIds = new Set(clipRows(plan.project, true).map(row => row.id));
  for (const result of results) {
    if (result.ref && !finalIds.has(refs.get(result.ref))) result.removed_by_later_step = true;
    for (const field of ['clip_id', 'left_clip_id', 'right_clip_id', 'sound_clip_id']) {
      if (result[field] && !finalIds.has(result[field])) delete result[field];
    }
  }
  if (dry) return { ok: true, dry_run: true, status: 'preview', changed: false, would_change: changed,
    revision, steps: results, preview: previewChanges(base, plan.project, refs) };
  if (changed) commit(plan.finish(), plan.project);
  return { dry_run: false, steps: results };
}
