// Local media and project files. Filesystem work stays in the main process.
import { clipLen, exportDuration, planMediaImport, uid, videoLayout } from '../../state/store.js';
import { AUDIO_ROLE_PARAM } from './audioRoles.js';
const S = { type: 'STRING' }, N = { type: 'NUMBER' }, I = { type: 'INTEGER' }, B = { type: 'BOOLEAN' };
const FILE_ARGS = { paths: { type: 'ARRAY', items: S }, recursive: B, offset: I, limit: I, pick: { ...S, enum: ['files', 'folder'] } };
export const SAVE_PROJECT_DECLARATION = {
  name: 'save_project',
  description: 'Save the open editable project to its file. Give an absolute .clipcraft.json path in an existing folder to save and bind the open project to a new file. An existing file can only be updated if it is the current project file.',
  parameters: { type: 'OBJECT', properties: { path: S } },
};
export const FILE_DECLARATIONS = [
  SAVE_PROJECT_DECLARATION,
  { name: 'list_local_media', description: 'List supported local media, including GLB models, by path. Folders use natural filename order, recursive optional. Paginated, limit 1–64. With no paths, let the user choose files or a folder (pick). Reports skipped/unreadable/truncated results.',
    parameters: { type: 'OBJECT', properties: FILE_ARGS } },
  { name: 'import_media', description: 'Import local files or folders by their known paths. Same paging as list_local_media. Use as library (default) for GLBs. Returns a model_id and animation names for 3D scenes. Main, overlay and audio placement preserve file order. Optional start_sec/main_index or audio_role. With no paths, open a file/folder chooser.',
    parameters: { type: 'OBJECT', properties: { ...FILE_ARGS, as: { ...S, enum: ['library', 'main', 'overlay', 'audio'] }, start_sec: N, main_index: I, audio_role: AUDIO_ROLE_PARAM } } },
];
export function createFileTools(env) {
  const { api, project, after, dispatch, placement } = env;
  const job = async (action, args) => {
    if (!api.agentFileJob) throw Error('Restart ClipCraft to load local file tools.');
    const result = await api.agentFileJob({ ...args, action, requestId: env.requestId });
    if (result?.error) throw Error(result.error);
    if (result?.canceled) throw Error('The user canceled file selection. Do not reopen it unless requested.');
    return result;
  };
  return {
    async save_project({ path }) {
      if (!env.saveProject) return { error: 'Project saving is unavailable in this editor session.' };
      const before = env.revision(project());
      const result = await env.saveProject(path);
      const revision = env.revision(project());
      return { ...result, revision, ...(revision !== before ? { changed: true } : {}) };
    },
    async list_local_media(args) {
      const result = await job('list', args);
      return { ...result, revision: env.revision(project()) };
    },
    async import_media(args) {
      const as = args.as || 'library';
      if (!['library', 'main', 'overlay', 'audio'].includes(as)) throw Error('as must be library, main, overlay or audio.');
      if (args.start_sec !== undefined && (!Number.isFinite(args.start_sec) || args.start_sec < 0)) throw Error('start_sec must be nonnegative.');
      if (args.main_index !== undefined && (!Number.isInteger(args.main_index) || args.main_index < 0)) throw Error('main_index must be nonnegative.');
      const { audio_role, ...fileArgs } = args;
      if (audio_role !== undefined && (as !== 'audio' || !AUDIO_ROLE_PARAM.enum.includes(audio_role))) throw Error('Use audio_role narration, music or other with as audio.');
      const result = await job('import', fileArgs), imported = [];
      if (!result.items?.length) throw Error(result.failures?.[0]?.error || 'No supported, readable media was found in that page.');
      if (as !== 'library' && result.items.some(item => item.type === 'model')) throw Error('Import GLB models with as library, then use their model_id in a 3D scene.');
      if (as === 'audio' && result.items.some(item => item.type !== 'audio')) throw Error('For as audio, choose audio files. Import video into the library and use extract_audio for its soundtrack.');
      const plan = planMediaImport(project());
      const byPath = new Map(plan.project.media.map(m => [m.path, m]));
      const additions = [];
      for (const item of result.items) {
        let media = byPath.get(item.path);
        if (!media) {
          media = { ...item, id: uid() };
          byPath.set(item.path, media);
          additions.push(media);
        }
        imported.push(media);
      }
      if (additions.length) plan.apply({ type: 'addMedia', items: additions });
      const clips = [];
      let start = args.start_sec ?? 0, index = args.main_index;
      for (const media of imported) if (as !== 'library') {
        const step = placement(media, { as, start_sec: start, main_index: index, audio_role }, plan.project);
        if (step.error) throw Error(step.error);
        for (const action of step.actions) plan.apply(action);
        const clip = plan.project[step.track + 'Clips'].find(c => c.id === step.clipId);
        const placed = step.result(clip);
        if (placed.error) throw Error(placed.error);
        clips.push(placed);
        if (placed.track === 'video') {
          if (index !== undefined) index++;
          start = videoLayout(plan.project.videoClips).find(row => row.clip.id === placed.clip_id).end;
        } else start += clipLen(clip);
      }
      if (additions.length || clips.length) dispatch(plan.finish(), { coverExport: false });
      const output = await after({ media: imported.map(m => ({ media_id: m.id, name: m.name, type: m.type,
        ...(m.type === 'model' ? { model_id: m.id, animations: m.animations ?? [] } : { duration_sec: m.duration, width: m.width, height: m.height }) })),
        clips, failures: result.failures || [], warnings: result.warnings || [], total: result.total,
        next_offset: result.next_offset, truncated: result.truncated, export_duration_sec: exportDuration(plan.project) });
      if (result.failures?.length || result.warnings?.length) output.error = 'Some requested files could not be read. Imported items are listed; inspect failures/warnings before retrying or reporting completion.';
      return output;
    },
  };
}
