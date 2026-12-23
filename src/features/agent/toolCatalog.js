// Each group is loaded only when requested; every existing editing tool remains
// available. Core tools cover discovery, project reads and basic settings.
export const TOOL_GROUPS = {
  plugins: ['run_plugin_command'],
  templates: ['list_project_templates', 'create_project_from_template', 'list_template_fields', 'fill_template_fields'],
  discovery: ['get_video_analysis', 'index_video', 'read_video_transcript', 'find_video_moments', 'review_video_moment', 'propose_video_clips', 'add_video_clip'],
  reference: ['analyze_reference'],
  graphics: ['graphics_guide', 'add_graphic', 'edit_graphic', 'get_3d_graphic', 'search_3d_assets', 'import_3d_asset', 'preview_3d_graphic', 'add_3d_graphic', 'edit_3d_graphic'],
  editorial: ['edit_guide', 'log_footage', 'remove_fillers', 'remove_retakes', 'propose_edit_plan', 'critique_edit'],
  planning: ['get_edit_plan', 'approve_edit_plan', 'update_chapter_checkpoint', 'review_chapter_join'],
  rough_cuts: ['propose_chapter_rough_cuts', 'record_rough_cut_payoff', 'choose_chapter_rough_cut', 'apply_chapter_rough_cut', 'preview_beat_revision', 'apply_beat_revision'],
  sequence: ['edit_timeline'],
  timeline: ['remove_silences', 'cut_range', 'keep_ranges', 'delete_clip', 'split_at', 'set_speed', 'move_clip', 'trim_clip', 'clip_tools'],
  layers: ['layer_tools'],
  files: ['list_local_media', 'import_media', 'save_project'],
  captions: ['edit_caption_words', 'caption_tools', 'export_subtitles'],
  text: ['transcribe', 'add_captions', 'add_text', 'edit_text'],
  audio: ['get_beats', 'set_volume', 'set_audio_role', 'set_audio_effects', 'set_volume_envelope', 'duck_audio', 'search_sounds', 'add_sound', 'list_voices', 'add_voiceover', 'add_narration'],
  visual: ['set_filter', 'set_effects', 'add_transition', 'add_effect', 'set_color', 'set_compositing'],
  motion: ['zoom', 'set_transform', 'add_keyframes', 'move_along_path', 'set_animation', 'motion_guide', 'track_subject', 'pin_to_subject'],
  media: ['add_media', 'generate_image', 'inspect_frames', 'search_stock', 'add_stock', 'add_scene'],
  scenes: ['analyze_scenes', 'get_storyboard', 'annotate_scene', 'find_footage_actions', 'find_highlights'],
  export: ['export_video', 'export_project_folder', 'review_section', 'record_narration_review'],
};
export const CORE_TOOLS = ['list_plugin_commands', 'get_project', 'inspect_timeline', 'list_options', 'set_project', 'set_aspect_ratio', 'undo'];
const S = { type: 'STRING' };
export const CONTEXT_TOOLS = [
  { name: 'load_tools', description: 'Load needed groups. sequence previews or applies related edits together; timeline cuts/trims/moves/splits; editorial writes briefs; planning manages chapters; rough_cuts compares and applies cuts; scenes searches footage; discovery indexes long sources; media inspects and adds assets; reference measures edits; external exposes MCP.',
    parameters: { type: 'OBJECT', properties: { groups: { type: 'ARRAY', items: { ...S, enum: [...Object.keys(TOOL_GROUPS), 'external'] } } }, required: ['groups'] } },
  { name: 'recall_context', description: 'Read archived output by context_ref or turn:N. offset/max_chars page JSON; query locates text. Reuse evidence instead of rerunning tools. Re-search expired stock ids.',
    parameters: { type: 'OBJECT', properties: { ref: S, offset: { type: 'INTEGER' }, max_chars: { type: 'INTEGER' }, query: S }, required: ['ref'] } },
];

export function createToolCatalog(declarations, external = []) {
  const active = new Set(CORE_TOOLS);
  const groups = new Set();
  const available = new Set([...declarations, ...external].map(t => t.name));
  return {
    // During preflight, include only groups requested by earlier calls in this
    // same response. Do not change the live catalogue until the batch is valid.
    tools(requested = []) {
      const extra = new Set(requested.flatMap(name => TOOL_GROUPS[name] || []));
      return [...declarations.filter(t => active.has(t.name) || extra.has(t.name)), ...CONTEXT_TOOLS,
        ...(groups.has('external') || requested.includes('external') ? external : [])];
    },
    groupFor(name) {
      if (!available.has(name)) return;
      if (external.some(t => t.name === name)) return 'external';
      return Object.keys(TOOL_GROUPS).find(group => TOOL_GROUPS[group].includes(name));
    },
    load(names) {
      if (!Array.isArray(names) || !names.length || names.some((name) => name !== 'external' && !Object.hasOwn(TOOL_GROUPS, name))) {
        return { error: `groups must contain: ${[...Object.keys(TOOL_GROUPS), 'external'].join(', ')}.` };
      }
      for (const name of names) { groups.add(name); for (const tool of TOOL_GROUPS[name] || []) active.add(tool); }
      return { ok: true, loaded: names, tools: [...new Set(names.flatMap((name) => name === 'external' ? external.map((t) => t.name) : TOOL_GROUPS[name]))].filter(name => available.has(name)) };
    },
  };
}
