// CraftAI tools: what the AI model can ask the editor to do.
// Every editing tool goes through the same reducer actions as the buttons, so Undo, the timeline and the
// export all behave exactly as for a manual edit. Tools return small JSON results (or { error }) so the
// model can read them and correct itself.

import { textMatcher } from '../../../shared/searchText.mjs';
import { clipLen, projectDuration, videoLayout, uid, isLayerLocked, renderable, exportDuration, actionLocked, cutRanges, retimeVideoClip, retimeTransition, prepareProjectAction, planMediaImport, findLinkPartner, trimTimingPatch, validEditLength } from "../../state/store.js";
import { FILTERS, allEffects, allTransitions, RATIOS, DEFAULT_ADJUST, sizeFor } from "../effects/effects.js";
import { ANIM_IN, ANIM_LOOP, ANIM_OUT, BUBBLES, HIGHLIGHTS, TEXT_EFFECTS, TEXT_TEMPLATES } from '../text/catalog.js';
import { ANIMATIONS, KEY_EASINGS, KEY_PROPS, baseAt, hasKeys } from "../timeline/anim.js";
import { motionQuality } from '../timeline/motionQuality.js';
import { stateAtPinned } from '../timeline/track.js';
import { BLEND_MODES, cropOf, frameCrop, framingPatch, transformOf, opacityOf } from "../preview/visual.js";
import { MOTION_GUIDE, MOTION_TOPICS } from './motionGuide.js';
import { defaultSpeech, engineVoices, extensionEnginesOf, resolveSpeechEngine, engineProblem, usableEngines, voiceEngineName } from '../audio/voiceDefault.js';
import { SEQUENCE_TOOLS, runTimelineEdits, timelineEditDeclaration, unknownArgument } from './timelineEdits.js';
import { validateToolCall } from '../../../shared/toolArguments.mjs';
import { framesAtCuts, inspectTimeline, round6, timelineChanges } from './timelineInspection.js';
import { contentRevision, projectRevision, audioRevision } from './context.js';
import { followedContent } from './followMain.js';
import { prepareCaptionSegments } from "../text/subtitles.js";
import { newValidationIssues, validateAgentProject, verifyActionResults } from './validation.js';
import { projectScenes, filterScenes, findObservedActions, storyboardSamples } from './sceneMap.js';
import { captionPlayback } from '../text/timing.js';
import { EDITING_DECLARATIONS, createEditingTools } from './editingTools.js';
import { FILE_DECLARATIONS, createFileTools } from './fileTools.js';
import { CAPTION_DECLARATIONS, createCaptionTools } from './captionTools.js';
import { AUDIO_DECLARATIONS, createAudioTools } from './audioTools.js';
import { AUDIO_ROLE_PARAM, audioRole } from './audioRoles.js';
import { TRACKING_DECLARATIONS, createTrackingTools } from './trackingTools.js';
import { REVIEW_DECLARATIONS, createReviewTools } from './reviewTools.js';
import { EDITORIAL_DECLARATIONS, createEditorialTools } from './editorialTools.js';
import { REFERENCE_DECLARATIONS, createReferenceTools } from './referenceTools.js';
import { PATH_DECLARATIONS, createPathTools } from './pathTools.js';
import { GRAPHICS_DECLARATIONS, createGraphicsTools } from './graphicsTools.js';
import { DISCOVERY_DECLARATIONS, DISCOVERY_READS, createDiscoveryTools } from './discoveryTools.js';
import { PLUGIN_DECLARATIONS, createPluginTools } from './pluginTools.js';
import { TEMPLATE_DECLARATIONS, createTemplateTools } from './templateTools.js';
import { editorialTimelineSignature, normalizeEditorialPlan } from '../../../shared/editorialPlan.mjs';
import { ROUGH_CUT_ACTIONS, ROUGH_CUT_DECLARATION, createRoughCutTools } from './roughCutTools.js';

const r2 = (n) => Math.round(n * 100) / 100;
const HEX = /^#[0-9a-f]{6}$/i;
const ids = (list) => list.map((x) => x.id).join(', ');
// An option id from a list, accepting the spellings agents use for the same thing: any case, spaces,
// - or _ between words, and the in/out suffix one vocabulary has and the other lacks (title fade vs
// clip fade_in, zoomIn vs zoom_in, "Montserrat" vs montserrat). Exact ids always win.
const squash = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
export function matchName(value, list) {
  if (list.some((x) => x.id === value)) return value;
  const n = squash(value);
  if (!n) return null;
  for (const candidate of [n, `${n}in`, n.replace(/(in|out)$/, '')]) {
    const hit = list.find((x) => squash(x.id) === candidate);
    if (hit) return hit.id;
  }
  return null;
}
const CAPTION_STYLES = TEXT_TEMPLATES.filter((t) => t.caption);

const S = { type: 'STRING' };
const N = { type: 'NUMBER' };
const B = { type: 'BOOLEAN' };
const SPEECH = { language: { ...S, description: 'en, ar, fr, es...; default auto' }, source: { ...S, enum: ['all', 'video', 'overlay', 'audio'], description: 'Audible mix by default. Select a track family or clip_ids to isolate speech from music.' },
  clip_ids: { type: 'ARRAY', items: S }, engine: { ...S, enum: ['local', 'cloud'] }, provider: { ...S, description: 'Cloud transcription: groq, openai, deepgram, elevenlabs' }, model: S };
const NON_MUTATING = new Set(['list_project_templates', 'list_template_fields', 'create_project_from_template', 'list_plugin_commands', ...DISCOVERY_READS, 'delegate_video_analysis', 'analyze_reference', 'graphics_guide', 'get_3d_graphic', 'search_3d_assets', 'preview_3d_graphic', 'analyze_scenes', 'get_storyboard', 'annotate_scene', 'inspect_frames', 'inspect_timeline', 'get_project', 'list_options',
  'motion_guide', 'transcribe', 'search_sounds', 'list_voices', 'search_stock', 'export_video', 'export_project_folder', 'save_project', 'review_section', 'record_narration_review', 'list_local_media', 'export_subtitles', 'load_tools', 'recall_context',
  'edit_guide', 'log_footage', 'find_highlights', 'get_edit_plan', 'propose_edit_plan', 'approve_edit_plan', 'update_chapter_checkpoint', 'propose_chapter_rough_cuts',
  'choose_chapter_rough_cut', 'record_rough_cut_payoff', 'preview_beat_revision', 'find_footage_actions', 'review_chapter_join', 'critique_edit', 'get_beats']);
// Our own audio planner's message (electron/media/ffmpeg.cjs analysisAudioPlan) when nothing is audible.
const NOTHING_AUDIBLE = /^No audible clips in the selected \w+ source\./;
const REQUIRED_PROOF = new Set([...DISCOVERY_READS, 'inspect_frames', 'get_storyboard', 'analyze_scenes', 'transcribe', 'export_video', 'export_project_folder', 'export_subtitles', 'review_section', 'review_chapter_join', 'log_footage', 'get_beats', 'preview_beat_revision']);
const PIXELS = { type: 'INTEGER', minimum: 2 };
const EXPORT_OPTIONS = { name: S, quality: S, codec: S,
  resolution: { ...N, description: 'Longest-side cap. 0 uses the project size.' },
  dimensions: { type: 'OBJECT', description: 'Exact requested output size, such as 1080 × 1920. Use in place of resolution.',
    properties: { width: PIXELS, height: PIXELS }, required: ['width', 'height'] },
  fps: N, crf: N, encoder_preset: S, audio_kbps: N };

// Look of a text (edit_text). Ids come from list_options, so the declarations stay short: every step sends them,
// and some free plans (Groq: 8K tokens a minute) count every token.
const TEXT_LOOK = {
  template_id: S, x: N, y: N, size: N, color: S, font: S, bold: B, italic: B, uppercase: B, align: S, rotation: N, opacity: N,
  stroke_width: N, stroke_color: S, background_color: S, effect: S, anim_in: S, anim_out: S, anim_loop: S, highlight: S, highlight_color: S,
  bubble: S, bubble_color: S,
};



export const TOOL_DECLARATIONS = [
  ...PLUGIN_DECLARATIONS,
  ...TEMPLATE_DECLARATIONS,
  ...DISCOVERY_DECLARATIONS,
  ...EDITING_DECLARATIONS,
  ...FILE_DECLARATIONS,
  ...CAPTION_DECLARATIONS,
  ...AUDIO_DECLARATIONS,
  ...TRACKING_DECLARATIONS,
  ...REVIEW_DECLARATIONS,
  ...EDITORIAL_DECLARATIONS,
  ROUGH_CUT_DECLARATION,
  ...ROUGH_CUT_ACTIONS,
  ...REFERENCE_DECLARATIONS,
  ...PATH_DECLARATIONS,
  ...GRAPHICS_DECLARATIONS,
  {
    name:'inspect_frames',
    description:'Inspect up to six pictures. Use cuts_sec alone for the timeline frames immediately before and at/after 1–3 edits. Otherwise use timeline times_sec for composition, source clip with clip_id and times_sec for raw frames, or source media with media_id and source_times_sec. Batch media_samples for discovery. sheet false shows individual frames.',
    parameters:{type:'OBJECT',properties:{source:S,clip_id:S,media_id:S,times_sec:{type:'ARRAY',items:N},cuts_sec:{type:'ARRAY',minItems:1,maxItems:3,items:N},source_times_sec:{type:'ARRAY',items:N},sheet:B,
      media_samples:{type:'ARRAY',minItems:1,maxItems:6,items:{type:'OBJECT',properties:{media_id:S,source_times_sec:{type:'ARRAY',minItems:1,maxItems:6,items:N}},required:['media_id','source_times_sec']}}}},
  },
  {
    name: 'analyze_scenes', description: 'Detect cached visual shot boundaries, then map source shots onto the LIVE timeline. scope timeline (default) or media library. Query searches previously observed descriptions/tags and current transcript/captions, not inferred filenames. Paginated; boundaries alone do not describe scene meaning.',
    parameters: { type: 'OBJECT', properties: { scope: S, media_ids: { type: 'ARRAY', items: S }, clip_ids: { type: 'ARRAY', items: S }, threshold: N, min_scene_sec: N, start_sec: N, end_sec: N, query: S, offset: { type: 'INTEGER' }, limit: { type: 'INTEGER' } } },
  },
  {
    name: 'get_storyboard', description: 'Inspect bounded actual scene samples. Same filters as analyze_scenes; source timeline (composition), clip (raw at timeline times), media (raw source). Long shots get interval_sec samples, paged with offset/limit (max 6). Returns frame handles attached to next vision turn. Read samples before annotating or selecting footage.',
    parameters: { type: 'OBJECT', properties: { ...{ scope: S, media_ids: { type: 'ARRAY', items: S }, clip_ids: { type: 'ARRAY', items: S }, threshold: N, min_scene_sec: N, start_sec: N, end_sec: N, query: S, offset: { type: 'INTEGER' }, limit: { type: 'INTEGER' } }, source: S, scene_ids: { type: 'ARRAY', items: S }, interval_sec: N } },
  },
  {
    name: 'find_footage_actions', description: 'Find saved footage action ranges by keywords, e.g. "strand pull". If no match, inspect source frames directly. Save notes with annotate_scene when cataloguing footage for reuse.',
    parameters: { type: 'OBJECT', properties: { query: { ...S, maxLength: 160 }, media_ids: { type: 'ARRAY', items: S }, offset: { type: 'INTEGER' },
      limit: { type: 'INTEGER' }, unobserved_offset: { type: 'INTEGER' }, threshold: N, min_scene_sec: N }, required: ['query'] },
  },
  {
    name: 'annotate_scene', description: 'Save a searchable observation of a source shot after its raw frames were presented in THIS request. Requires current analysis/shot/media IDs and frame_ids from inspect_frames or get_storyboard. Describe only observed content; sampled stills do not prove continuous action or audio. Does not change timeline or Undo.',
    parameters: { type: 'OBJECT', properties: { analysis_id: S, shot_id: S, media_id: S, description: S, tags: { type: 'ARRAY', items: S }, frame_ids: { type: 'ARRAY', items: S },
      action: { type: 'OBJECT', properties: { label: S, start_sec: N, end_sec: N, payoff_sec: N }, required: ['label', 'start_sec', 'end_sec'] } }, required: ['analysis_id', 'shot_id', 'media_id', 'description', 'frame_ids'] },
  },
  {
    name: 'inspect_timeline',
    description: 'Clips, transitions, linked IDs, captions and source times at the playhead (default), selection, ruler range, time_sec or [start_sec,end_sec). Page via next_offset.',
    parameters: { type: 'OBJECT', properties: {
      focus: { ...S, enum: ['playhead', 'selection', 'range'] }, time_sec: N, start_sec: N, end_sec: N,
      offset: { type: 'INTEGER' }, limit: { type: 'INTEGER' },
    } },
  },
  {
    name: 'get_project',
    description: 'Live IDs and times. scope: all(default)/overview/main/overlay/audio/text/captions/effects/media. Page via offset/limit (default 30, max 100). details or clip_ids gives exact fields. if_revision only for a previously read scope.',
    parameters: { type: 'OBJECT', properties: { scope: S, details: B, clip_ids: { type: 'ARRAY', items: S }, offset: { type: 'INTEGER' }, limit: { type: 'INTEGER' }, if_revision: S } },
  },
  {
    name: 'list_options',
    description: 'Ids: media_sources, text_templates, caption_styles, fonts, text_animations, text_effects, highlights, bubbles, filters, effects, transitions, clip_animations, blend_modes.',
    parameters: { type: 'OBJECT', properties: { what: S }, required: ['what'] },
  },
  {
    name: 'remove_silences',
    description: 'Cut silent stretches from the audible mix; related captions, overlays and audio ripple together. Default all includes detached/overlay audio. source selects all, video, overlay or audio; clip_ids selects speech clips to exclude music.',
    parameters: { type: 'OBJECT', properties: { min_silence_sec: { ...N, description: 'default 0.6' }, threshold_db: { ...N, description: 'default -35; -30 noisy, -45 quiet' }, keep_padding_sec: { ...N, description: 'default 0.12' }, source: SPEECH.source, clip_ids: SPEECH.clip_ids } },
  },
  {
    name: 'cut_range',
    description: 'Remove a timeline range, close the gap and ripple related tracks. Several cuts: start from the end, or use keep_ranges.',
    parameters: { type: 'OBJECT', properties: { start_sec: N, end_sec: N }, required: ['start_sec', 'end_sec'] },
  },
  {
    name: 'keep_ranges',
    description: 'Keep these valid timeline ranges in chronological order, rippling all tracks (highlights, shortening).',
    parameters: { type: 'OBJECT', properties: { ranges: { type: 'ARRAY', items: { type: 'OBJECT', properties: { start_sec: N, end_sec: N }, required: ['start_sec', 'end_sec'] } } }, required: ['ranges'] },
  },
  {
    name: 'transcribe',
    description: 'Read cached speech with exact timeline and available word timestamps. Same audible content is transcribed once and reused for captions. Query and bounds filter overlapping segments; offset/limit page all results. Word timing precision is reported, never inferred as measured.',
    parameters: { type: 'OBJECT', properties: { ...SPEECH, query: S, start_sec: N, end_sec: N, offset: { type: 'INTEGER' }, limit: { type: 'INTEGER' } } },
  },
  {
    name: 'add_captions',
    description: 'Automatic captions from the speech (replaces earlier ones). Restyle them with edit_text clip_id "captions".',
    parameters: { type: 'OBJECT', properties: { ...SPEECH, words_per_caption: { type: 'INTEGER', description: '1–20, default 6. Uses measured word boundaries when available.' }, style_id: { ...S, description: 'caption style id, default cap-classic' } } },
  },
  {
    name: 'add_text',
    description: 'Add a text (title, hook, label). Returns its clip_id; edit_text changes its look further.',
    parameters: { type: 'OBJECT', properties: { text: S, start_sec: N, duration_sec: { ...N, description: 'min 0.2, default 3' }, ...TEXT_LOOK, y: { ...N, description: '0 top, 1 bottom' } }, required: ['text'] },
  },
  {
    name: 'edit_text',
    description: 'Change one text clip. With clip_id "captions", change only appearance: omit range for all captions, or set range to style cues starting in [start_sec, end_sec) together. x/y 0–1, size in px, colors #rrggbb. background_color "none" removes the box. Other IDs from list_options.',
    parameters: { type: 'OBJECT', properties: { clip_id: S, text: S, start_sec: N, duration_sec: N,
      range: { type: 'OBJECT', properties: { start_sec: N, end_sec: N }, required: ['start_sec', 'end_sec'] },
      ...TEXT_LOOK }, required: ['clip_id'] },
  },
  {
    name: 'delete_clip',
    description: 'Delete a clip of any track.',
    parameters: { type: 'OBJECT', properties: { clip_id: S }, required: ['clip_id'] },
  },
  {
    name: 'split_at',
    description: 'Split at timeline time_sec. clip_id targets any track, required for overlapping Main clips. Linked partners split too. Returns left_clip_id and right_clip_id.',
    parameters: { type: 'OBJECT', properties: { time_sec: N, clip_id: S }, required: ['time_sec'] },
  },
  {
    name: 'set_speed',
    description: 'Speed 0.25 to 4 for main, overlay or audio clips. Main changes retime related content and ripple downstream; free-track clips keep their starts. Linked partners stay synchronized.',
    parameters: { type: 'OBJECT', properties: { clip_id: S, speed: N }, required: ['clip_id', 'speed'] },
  },
  {
    name: 'set_volume',
    description: 'Volume (0 mute, 1 normal, 2 double) and fades (0–30s). For detached sound target the audio clip.',
    parameters: { type: 'OBJECT', properties: { clip_id: S, volume: N, fade_in_sec: N, fade_out_sec: N }, required: ['clip_id'] },
  },
  {
    name: 'set_filter',
    description: 'Color filter of a main/overlay picture ("none" removes; ids: list_options filters).',
    parameters: { type: 'OBJECT', properties: { clip_id: S, filter_id: S }, required: ['clip_id', 'filter_id'] },
  },
  {
    name: 'set_effects',
    description: 'Effects of a main/overlay picture, replacing its list (ids: list_options effects; [] removes).',
    parameters: { type: 'OBJECT', properties: { clip_id: S, effect_ids: { type: 'ARRAY', items: S } }, required: ['clip_id', 'effect_ids'] },
  },
  {
    name: 'add_transition',
    description: 'Transition into a later main clip. Retime speech/cues before its new anchor, shift downstream cues together, and return the time map. Ids: list_options transitions.',
    parameters: { type: 'OBJECT', properties: { clip_id: S, type: S, duration_sec: { ...N, description: '0.2–2, default 0.5' } }, required: ['clip_id', 'type'] },
  },
  {
    name: 'set_aspect_ratio',
    description: `Project format: ${Object.keys(RATIOS).join(', ')}.`,
    parameters: { type: 'OBJECT', properties: { ratio: S }, required: ['ratio'] },
  },
  {
    name: 'zoom',
    description: 'Punch-in zoom on the main track over a time range, then back out.',
    parameters: {
      type: 'OBJECT',
      properties: { start_sec: N, end_sec: N, scale: { ...N, description: '1.05-3, default 1.3' }, style: { ...S, description: 'cut (default) or smooth' }, ramp_sec: N, focus_x: { ...N, description: '0-1, default 0.5' }, focus_y: { ...N, description: '0-1, default 0.45' } },
      required: ['start_sec', 'end_sec'],
    },
  },
  {
    name: 'set_transform',
    description: 'Transform a picture. fit fill/fit resets framing keys; fill crops to canvas, fit keeps the whole source only when requested. focus_x/y: 0–1 in source; scale 1: framed base; x/y: canvas fractions.',
    parameters: { type: 'OBJECT', properties: { clip_id: S, fit: S, focus_x: N, focus_y: N, scale: N, x: N, y: N, rotation: N, opacity: N }, required: ['clip_id'] },
  },
  {
    name: 'add_keyframes',
    description: `Keyframes of scale, x, y, rotation or opacity on a main or overlay clip (zooms, pans, fades, pops). time_sec on the timeline, inside the clip. easing (move into a key): ${KEY_EASINGS.join(', ')}. All but continuous stop (or jolt, linear) at each key; continuous flows through keys: use it after the first key for one fluid multi-point move. spring = natural arrival, back = overshoot. Returns motion: stops/jerks/reversals empty unless intended.`,
    parameters: { type: 'OBJECT', properties: { clip_id: S, property: S, easing: S, keyframes: { type: 'ARRAY', items: { type: 'OBJECT', properties: { time_sec: N, value: N, easing: S }, required: ['time_sec', 'value'] } } }, required: ['clip_id', 'property', 'keyframes'] },
  },
  {
    name: 'set_animation',
    description: 'In / Out / Combo (all along) animation of a main or overlay clip; "none" removes. Ids: list_options clip_animations.',
    parameters: { type: 'OBJECT', properties: { clip_id: S, in: S, in_duration_sec: N, out: S, out_duration_sec: N, combo: S }, required: ['clip_id'] },
  },
  {
    name: 'add_media',
    description: 'Place library media. Main appends or inserts at main_index. Overlay/audio start at timeline start_sec. Use source_in_sec with source_out_sec OR duration_sec for an excerpt. For stills set duration_sec. Pictures fill the canvas. For silent B-roll set muted. Audio accepts a video soundtrack too.',
    parameters: { type: 'OBJECT', properties: { media_id: S, media_name: S, as: { ...S, enum: ['main', 'overlay', 'audio'] }, start_sec: N, main_index: { type: 'INTEGER' },
      source_in_sec: N, source_out_sec: N, duration_sec: N, muted: B, audio_role: AUDIO_ROLE_PARAM } },
  },
  {
    name: 'generate_image',
    description: 'Codex only: generate a real scene/character with imagegen. Request independent scenes together for parallel generation. Defaults to overlay at start_sec; main uses main_index. Use existing reference_media_ids for consistent characters.',
    parameters: { type: 'OBJECT', properties: { prompt: S, reference_media_ids: { type: 'ARRAY', items: S },
      as: S, start_sec: N, duration_sec: N, main_index: N, transparent_background: B }, required: ['prompt'] },
  },
  {
    name: 'search_sounds',
    description: 'Find music/sfx/meme. Providers: list_options media_sources. Returns sound_id.',
    parameters: { type: 'OBJECT', properties: { kind: S, query: S, provider: S, licenses: S }, required: ['kind', 'query'] },
  },
  {
    name: 'add_sound',
    description: 'Add a found sound to the audio track. Music under speech: volume about 0.2 with fades.',
    parameters: { type: 'OBJECT', properties: { sound_id: S, start_sec: N, duration_sec: N, volume: N, fade_in_sec: N, fade_out_sec: N }, required: ['sound_id'] },
  },
  {
    name: 'list_voices',
    description: 'Speech engines, models and voices for add_voiceover and add_narration.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'add_voiceover',
    description: 'Generate one speech clip on the audio track. First list_voices (Gemini default voice Kore). text verbatim, max 5000 chars.',
    parameters: { type: 'OBJECT', properties: { text: S, voice_id: S, engine: { ...S, description: 'Engine ID from list_voices: gemini, elevenlabs, or an installed extension service ID' }, model: S,
      style: { ...S, description: 'Requested style only; follow list_voices.' },
      start_sec: N, speed: { ...N, description: 'Not Gemini (use style).' }, volume: N }, required: ['text'] },
  },
  {
    name: 'add_narration',
    description: 'Gemini TTS: 2–40 lines in one request, each its own clip. Use instead of several add_voiceover (rate limits).',
    parameters: { type: 'OBJECT', properties: {
      lines: { type: 'ARRAY', items: { type: 'OBJECT', properties: { text: S, start_sec: N }, required: ['text'] }, description: 'Verbatim, 5000 chars total. No start_sec: previous end + gap_sec (0.3).' },
      voice_id: S, model: S, style: S, start_sec: N, gap_sec: N, volume: N, retry_of: { type: 'ARRAY', items: S } }, required: ['lines'] },
  },
  {
    name: 'search_stock',
    description: 'Find a photo/video. Providers: list_options media_sources. Returns stock_id.',
    parameters: { type: 'OBJECT', properties: { kind: S, query: S, provider: S, licenses: S }, required: ['kind', 'query'] },
  },
  {
    name: 'add_stock',
    description: 'Add stock as overlay at start_sec for duration_sec (default) or main at main_index. New footage always fills the canvas.',
    parameters: { type: 'OBJECT', properties: { stock_id: S, as: S, start_sec: N, duration_sec: N, main_index: N }, required: ['stock_id'] },
  },
  {
    name: 'add_effect',
    description: 'Effect over everything for a time range (ids: list_options effects).',
    parameters: { type: 'OBJECT', properties: { effect_id: S, start_sec: N, duration_sec: { ...N, description: 'default 3' } }, required: ['effect_id', 'start_sec'] },
  },
  {
    name: 'move_clip',
    description: 'Main-track clip: new order to_index (0 first). Other tracks: new start_sec.',
    parameters: { type: 'OBJECT', properties: { clip_id: S, to_index: N, start_sec: N }, required: ['clip_id'] },
  },
  {
    name: 'trim_clip',
    description: 'Trim using timeline start_sec/end_sec, not source times. Main closes up after a head trim. Read changes for the resulting position.',
    parameters: { type: 'OBJECT', properties: { clip_id: S, start_sec: N, end_sec: N }, required: ['clip_id'] },
  },
  {
    name: 'clip_tools',
    description: 'action: duplicate, extract_audio, to_overlay (start_sec), to_main (main_index), mute, unmute, reverse (again restores original; source max 20s; unlink first), freeze (time_sec, duration_sec: hold existing picture interval, keep sound/timing), set_layer (layer), link (partner_clip_id), unlink. Layer moves need a free unlocked destination.',
    parameters: { type: 'OBJECT', properties: { clip_id: S, action: S, start_sec: N, main_index: N, layer: { type: 'INTEGER' }, partner_clip_id: S, time_sec: N, duration_sec: N }, required: ['clip_id', 'action'] },
  },
  {
    name: 'set_color',
    description: 'Color of a main / overlay clip, or clip_id "all". brightness -1..1 (0), contrast 0..2 (1), saturation 0..3 (1), hue -180..180, blur 0..20.',
    parameters: { type: 'OBJECT', properties: { clip_id: S, brightness: N, contrast: N, saturation: N, hue: N, blur: N }, required: ['clip_id'] },
  },
  {
    name: 'set_compositing',
    description: 'Green screen (chroma_key true / false, key_color #rrggbb default #00ff00, key_strength 0-100), blend mode (list_options blend_modes) and crop (crop_left / crop_top / crop_right / crop_bottom, percent of the source cut away per edge, 0-90) of a clip.',
    parameters: { type: 'OBJECT', properties: { clip_id: S, chroma_key: B, key_color: S, key_strength: N, blend: S, crop_left: N, crop_top: N, crop_right: N, crop_bottom: N }, required: ['clip_id'] },
  },
  {
    name: 'set_project',
    description: 'background #rrggbb, resolution 480 / 720 / 1080 / 1440 / 2160, fps 24 / 25 / 30 / 50 / 60, name.',
    parameters: { type: 'OBJECT', properties: { background: S, resolution: N, fps: N, name: S } },
  },
  {
    name: 'motion_guide',
    description: `Motion design recipes (timing, easing, layouts, sound) as tool calls. Read the topic before building it. topic: ${MOTION_TOPICS.join(', ')}.`,
    parameters: { type: 'OBJECT', properties: { topic: S }, required: ['topic'] },
  },
  {
    name: 'add_scene',
    description: 'Background without footage (intro, title card, end card): one color, or a gradient to color2 (direction horizontal / vertical / diagonal), on the main track at main_index (default the end) for duration_sec. Put texts and overlays on it.',
    parameters: { type: 'OBJECT', properties: { color: S, color2: S, direction: S, duration_sec: N, main_index: N }, required: ['color'] },
  },
  {
    name: 'undo',
    description: "Undo your own last change (never the user's earlier edits).",
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'export_video',
    description: 'Export only when requested. Return verified file metadata, local diagnostics and sampled images. Use dimensions for an exact width and height, or resolution as a longest-side cap (0/480/720/1080/1440/2160). Optional file_path (.mp4); otherwise unique Downloads filename. overwrite only if requested. quality low/medium/high/ultra, codec h264/h265, fps 0/24/25/30/50/60, crf 0–51, audio_kbps 96/128/192/256/320. Settings apply to this export only.',
    parameters: { type: 'OBJECT', properties: { file_path: S, overwrite: B, ...EXPORT_OPTIONS } },
  },
  {
    name: 'export_project_folder',
    description: 'Only when requested, export a portable folder with verified video dimensions, an editable .clipcraft.json, used media and LICENSES.txt. For a requested width and height use dimensions, as for export_video. Creates a fresh folder under Downloads or the requested parent. The live project keeps its current file and settings.',
    parameters: { type: 'OBJECT', additionalProperties: false, properties: {
      ...EXPORT_OPTIONS, format: { ...S, enum: ['mp4', 'mov', 'mkv', 'webm'] },
      destination_folder: { ...S, description: 'Existing absolute local parent folder provided by the user. Defaults to Downloads.' },
      include_timeline_tail: { ...B, description: 'Include clips that extend past the end of Main in the rendered video.' },
    } },
  },
];

TOOL_DECLARATIONS.push(timelineEditDeclaration(TOOL_DECLARATIONS));
const guardedTools = new Set(SEQUENCE_TOOLS);
for (const tool of TOOL_DECLARATIONS) {
  if (guardedTools.has(tool.name)) tool.parameters.properties.expected_revision = { ...S };
}

// A retry explicitly identifies the failed operation it replaces. This is
// orchestration metadata; individual editor functions ignore it.
for (const tool of TOOL_DECLARATIONS) tool.parameters.properties.retry_of ??= { ...S };

const dryTimelineEdit = (name, args) => name === 'edit_timeline' && args?.dry_run === true;
const mutates = (name, args) => !NON_MUTATING.has(name) && !dryTimelineEdit(name, args);
const editorDeclarations = new Map(TOOL_DECLARATIONS.map(tool => [tool.name, tool]));
export const isEditorWrite = (name, args) => editorDeclarations.has(name) && mutates(name, args);
function editorArgumentError(name, args = {}) {
  if (!args || typeof args !== 'object') return 'Tool arguments must be an object.';
  if (!guardedTools.has(name) && !['edit_timeline', 'inspect_timeline', 'inspect_frames', 'get_project'].includes(name)) return;
  if (name === 'inspect_frames') {
    const { source = 'timeline', clip_id, media_id, times_sec, source_times_sec, media_samples, cuts_sec } = args;
    if (cuts_sec !== undefined && (source !== 'timeline' || [clip_id, media_id, times_sec, source_times_sec, media_samples].some(v => v !== undefined))) {
      return 'Give cuts_sec alone for pairs of composed timeline frames.';
    }
    if (media_samples === undefined && source === 'timeline' && (clip_id !== undefined || media_id !== undefined || source_times_sec !== undefined)) {
      return 'Use source "clip" with clip_id and times_sec, or source "media" with media_id and source_times_sec. Omit IDs for composed timeline frames.';
    }
    if ((source === 'clip' && (media_id !== undefined || source_times_sec !== undefined)) ||
        (source === 'media' && (clip_id !== undefined || times_sec !== undefined))) {
      return 'Clip frames require clip_id and timeline times_sec. Library frames require media_id and source_times_sec.';
    }
  }
  if (['add_text', 'edit_text', 'add_effect'].includes(name)) {
    if (args.start_sec !== undefined && !(args.start_sec >= 0)) return 'start_sec must be nonnegative.';
    if (args.duration_sec !== undefined && !(args.duration_sec >= .2)) return 'duration_sec must be at least 0.2 seconds.';
  }
  if (name === 'add_transition' && args.type !== 'none' && args.duration_sec !== undefined && !(args.duration_sec >= .2 && args.duration_sec <= 2)) {
    return 'Transition duration_sec must be 0.2–2 seconds.';
  }
  if (name === 'set_volume' && [args.fade_in_sec, args.fade_out_sec].some(n => n !== undefined && !(n >= 0 && n <= 30))) {
    return 'Audio fade times must be 0–30 seconds.';
  }
  if (name === 'set_compositing' && args.key_strength !== undefined && !(args.key_strength >= 0 && args.key_strength <= 100)) {
    return 'key_strength must be between 0 and 100.';
  }
  if (name === 'set_animation') {
    if (!args.in && !args.out && !args.combo) return 'Specify in, out or combo. Use "none" to clear an animation.';
    if (args.combo && args.combo !== 'none' && [args.in, args.out].some(id => id && id !== 'none')) return 'Choose combo or in/out animations. A combo replaces both.';
    for (const slot of ['in', 'out']) {
      const duration = args[slot + '_duration_sec'];
      if (duration !== undefined && (!args[slot] || !(duration >= .1 && duration <= 5))) return 'Give the ' + slot + ' animation and a duration of 0.1–5 seconds.';
    }
  }
  if (name === 'get_project' && ['time_sec', 'start_sec', 'end_sec', 'focus'].some(k => Object.hasOwn(args || {}, k))) {
    return 'Use inspect_timeline for time_sec, a range or focus. Use get_project for track scopes or clip_ids.';
  }
  // Older add_media callers supplied fit. Insertion always fills the canvas.
  if (name === 'add_media' && args && Object.hasOwn(args, 'fit')) {
    const { fit, ...rest } = args;
    args = rest;
  }
  return unknownArgument(args, editorDeclarations.get(name).parameters);
}
export function validateEditorCall(call, tools) {
  return validateToolCall(call, tools) || editorArgumentError(call.name, call.args);
}

// Size, place, animations and keyframed properties of a picture clip, only when they differ from the defaults.
function motionInfo(c, media, project) {
  const t = transformOf(c);
  const out = {};
  const crop = cropOf(c);
  if (media?.width && media?.height && project?.width && project?.height) {
    const w = media.width * (1 - crop.l - crop.r), h = media.height * (1 - crop.t - crop.b);
    const k = Math.min(project.width / w, project.height / h);
    out.base_coverage_pct = [r2(100 * w * k * t.scale * (t.uniform ? 1 : t.scaleX) / project.width), r2(100 * h * k * t.scale * (t.uniform ? 1 : t.scaleY) / project.height)];
  }
  if (Object.values(crop).some(Boolean)) out.source_crop_pct = Object.fromEntries(Object.entries(crop).map(([key, value]) => [key, r2(value * 100)]));
  if (t.scale !== 1) out.scale = r2(t.scale);
  if (t.x || t.y) out.position = [r2(t.x), r2(t.y)];
  if (t.rot) out.rotation = r2(t.rot);
  if (opacityOf(c) < 1) out.opacity = r2(opacityOf(c));
  const keyed = KEY_PROPS.filter((k) => hasKeys(c, k));
  if (keyed.length) out.keyframed = keyed.map((k) => (k === 'rot' ? 'rotation' : k));
  if (c.keyframes) { out.keyframes = c.keyframes; out.keyframe_time_basis = 'source_seconds'; }
  for (const key of ['filter', 'filterIntensity', 'effects', 'adjust', 'grade', 'blend', 'chroma', 'mask', 'audioFx', 'enhance', 'track', 'pin']) if (c[key] !== undefined) out[key] = c[key];
  if (c.anim && (c.anim.in || c.anim.out || c.anim.combo)) {
    out.animation = Object.fromEntries(['in', 'out', 'combo'].filter(k => c.anim[k]).map(k => [k, c.anim[k].type]));
    out.animation_details = c.anim;
  }
  return out;
}

// Look of a text clip, only what differs from the defaults.
function textInfo(c) {
  const out = {};
  for (const k of ['template', 'font', 'size', 'color', 'x', 'y', 'rotation', 'opacity', 'effect']) if (c[k] !== undefined) out[k] = typeof c[k] === 'number' ? r2(c[k]) : c[k];
  for (const [k, name] of [['animIn', 'anim_in'], ['animOut', 'anim_out'], ['animLoop', 'anim_loop']]) if (c[k]?.id && c[k].id !== 'none') out[name] = c[k].id;
  if (c.highlight?.mode && c.highlight.mode !== 'none') out.highlight = c.highlight.mode;
  return out;
}

function captionInfo(caps) {
  if (!caps.length) return { count: 0 };
  caps = caps.slice().sort((a, b) => a.start - b.start);
  return {
    count: caps.length, start: round6(caps[0].start), end: round6(Math.max(...caps.map((c) => c.start + c.duration))),
    first_lines: caps.slice(0, 3).map((c) => ({ id: c.id, text: c.text.slice(0, 60), start: round6(c.start) })), look: textInfo(caps[0]),
  };
}

// Compact description of the project for the model.
const soundInfo = (c, m) => ({ volume: c.volume ?? 1,
  ...(m?.hasAudio || m?.type === 'audio' ? { audio_role: audioRole(c, m) } : {}),
  ...(c.volumeKeys?.length ? { volume_automation: { time_basis: 'source_seconds', points: c.volumeKeys } } : {}),
  ...(c.audioFx ? { audio_effects: c.audioFx } : {}),
  ...Object.fromEntries([['fadeIn','fade_in'],['fadeOut','fade_out'],['fadeInOffset','fade_in_offset'],['fadeOutOffset','fade_out_offset']]
    .filter(([field]) => c[field] > 0).map(([field, key]) => [key, r2(c[field])])),
});
export function summarizeProject(p) {
  const mediaById = Object.fromEntries(p.media.map((m) => [m.id, m]));
  const layout = videoLayout(p.videoClips);
  const label = (c) => (mediaById[c.mediaId] ? mediaById[c.mediaId].name : 'missing media');
  return {
    name: p.name,
    format: `${p.ratio} ${p.width}x${p.height} @ ${p.fps}fps`,
    background: p.background || '#000000',
    duration_sec: round6(exportDuration(p)),
    timeline_extent_sec: round6(projectDuration(p)),
    layer_state: p.layerState || {}, layer_names: p.layerNames || {}, layers: p.layers || {},
    markers: p.markers || [], magnet: p.magnet || {},
    main_track: layout.map((l) => (l.clip.gap
      ? { id: l.clip.id, type: 'gap', start: round6(l.start), end: round6(l.end) }
      : {
        id: l.clip.id, media_id: l.clip.mediaId, layer: 0, disabled: !!l.clip.disabled, link_id: l.clip.linkId || null, media: label(l.clip), type: mediaById[l.clip.mediaId]?.type, start: round6(l.start), end: round6(l.end),
        source_in: round6(l.clip.in), source_out: round6(l.clip.out), speed: l.clip.speed || 1, volume: l.clip.volume ?? 1,
        muted: !!l.clip.muted, filter: l.clip.filter || 'none', effects: l.clip.effects || [],
        transition_in: l.clip.transition ? l.clip.transition.type : null, transition: l.clip.transition || null,
        ...soundInfo(l.clip, mediaById[l.clip.mediaId]),
        ...motionInfo(l.clip, mediaById[l.clip.mediaId], p),
      })),
    overlay_track: (p.overlayClips || []).map((c) => ({ id: c.id, media_id: c.mediaId, layer: c.layer || 0, disabled: !!c.disabled, link_id: c.linkId || null, link_offset_sec: c.linkOff || 0, link_source_offset_sec: c.linkInOff || 0, source_in: c.in, source_out: c.out, speed: c.speed || 1, muted: !!c.muted, media: label(c), start: round6(c.start), end: round6(c.start + clipLen(c)), ...motionInfo(c, mediaById[c.mediaId], p), ...soundInfo(c, mediaById[c.mediaId]) })),
    audio_track: p.audioClips.map((c) => ({
      id: c.id, media_id: c.mediaId, layer: c.layer || 0, disabled: !!c.disabled, link_id: c.linkId || null, link_offset_sec: c.linkOff || 0, link_source_offset_sec: c.linkInOff || 0, source_in: c.in, source_out: c.out, speed: c.speed || 1, muted: !!c.muted, media: label(c), start: round6(c.start), end: round6(c.start + (c.out - c.in) / (c.speed || 1)), volume: c.volume ?? 1,
      ...soundInfo(c, mediaById[c.mediaId]),
    })),
    // Captions are many: listed by count and time span, their look once.
    text_track: p.textClips.filter((c) => !c.caption).map((c) => ({ id: c.id, layer: c.layer || 0, disabled: !!c.disabled, text: c.text, start: round6(c.start), end: round6(c.start + c.duration), ...textInfo(c) })),
    captions: captionInfo(p.textClips.filter((c) => c.caption)),
    effects_track: (p.effectClips || []).map((c) => ({ id: c.id, layer: c.layer || 0, disabled: !!c.disabled, effect: c.fx, start: round6(c.start), end: round6(c.start + c.duration) })),
    media_library: p.media.map((m) => ({ id: m.id, name: m.name, type: m.type, width: m.width, height: m.height, has_audio: !!m.hasAudio, duration_sec: round6(m.duration || 0),
      ...(m.credit ? { license: m.credit.licenseName || m.credit.license, source: m.credit.landing, ...(m.credit.license === 'by' ? { publication_credit: m.credit.line } : {}) } : {}) })),
  };
}

// Gaps between the kept ranges, within [0, total]: what keep_ranges has to remove.
export function complementRanges(keep, total) {
  const sorted = keep.map((r) => ({ start: Math.max(0, r.start), end: Math.min(total, r.end) })).filter((r) => r.end > r.start).sort((a, b) => a.start - b.start);
  const out = [];
  let at = 0;
  for (const r of sorted) {
    if (r.start > at) out.push({ start: at, end: r.start });
    at = Math.max(at, r.end);
  }
  if (at < total) out.push({ start: at, end: total });
  return out;
}

// ctx: { getProject(), dispatch(action), api, settle() }. settle() waits for the UI state to catch up after dispatches.
export function describeImageProgress({ completed = 0, total = 1, active = 0, failed = 0, inserted = 0, elapsed_sec = 0 }) {
  const elapsed = `${Math.floor(elapsed_sec / 60)}:${String(elapsed_sec % 60).padStart(2, '0')}`;
  if (total === 1) return `${completed && !failed ? 'Image ready' : 'Generating image'} · ${elapsed}`;
  return `Images: ${completed - failed}/${total} ready · ${inserted} placed · ${active} running${failed ? ` · ${failed} failed` : ''} · ${elapsed}`;
}

export function createToolRunner(ctx) {
  // Electron freezes contextBridge APIs. A separate facade can wrap their
  // functions safely and still observe APIs supplied later by test/host adapters.
  const api = new Proxy({}, { get(_target, key) {
    const value = ctx.api?.[key];
    return typeof value === 'function' ? (...args) => {
      if (ctx.isCanceled?.()) throw new Error('Editing stopped.');
      const result = value.apply(ctx.api, args);
      return result && typeof result.then === 'function' ? result.then(async output => {
        if (ctx.checkActive) await ctx.checkActive();
        if (ctx.isCanceled?.()) throw new Error('Editing stopped.');
        return output;
      }) : result;
    } : value;
  } });
  let operation = null;
  const planApprovalBlock = () => {
    const proposal = ctx.getProject().editorialPlan?.proposal;
    if (ctx.projectEditorial !== false && proposal) {
      return { error: ctx.externalEditor ? 'An edit plan is awaiting approval. Use approve_edit_plan to ask the user in this chat.'
        : 'An edit plan is awaiting approval. If the user’s latest message approves or drops it, call approve_edit_plan with that decision first. Otherwise ask them to approve or dismiss it, in the Agent panel or by replying.',
      plan_id: proposal.id, approval_tool: 'approve_edit_plan', approval_required: true, not_applicable: true };
    }
    return null;
  };
  const saveEditorialPlan = async (p, build) => {
    if (ctx.isCanceled?.() || ctx.editActive?.() === false) throw Error('Editing stopped.');
    const timeline = editorialTimelineSignature(p), value = normalizeEditorialPlan(build(timeline));
    if (JSON.stringify(value) === JSON.stringify(p.editorialPlan)) return;
    ctx.authorizeWrite?.();
    ctx.dispatch({ type: 'setEditorialPlan', projectId: p.id, expected: p.editorialPlan, timeline, value });
    await ctx.settle();
    if (JSON.stringify(ctx.getProject().editorialPlan) !== JSON.stringify(value)) throw Error('The plan or timeline changed. Read get_edit_plan and retry.');
  };
  const validate = p => {
    if (operation?.validation?.has(p)) return operation.validation.get(p);
    const result = validateAgentProject(p);
    operation?.validation?.set(p, result);
    return result;
  };
  const dispatch = (action, { coverExport = true } = {}) => {
    // followMain: captions, sound, overlays and effects stay with the pictures an edit of Main moves.
    // A batch (a frame hold, a linked move) times its own pieces.
    action = { ...action, ...(action.type === 'batch' ? {} : { followMain: true }), ...(coverExport ? { coverExport: true } : {}) };
    if (ctx.isCanceled?.()) throw new Error('Editing stopped.');
    if (ctx.editActive && !ctx.editActive()) throw new Error('The project changed outside this request. Refresh before editing again.');
    if (operation && !operation.wrote && contentRevision(ctx.getProject()) !== operation.content) throw new Error('The project changed while this operation was running. Its stale result was not applied.');
    if (actionLocked(ctx.getProject(), action)) throw new Error('The requested edit is blocked by a locked layer. Unlock it first.');
    // Simulate the same reducer before writing. Invalid mutations must never be
    // reported as applied, or leave the timeline broken until completion checks.
    const before = ctx.getProject();
    const planned = prepareProjectAction(before, action), candidate = planned.project;
    const issues = newValidationIssues(validate(before), validate(candidate), candidate);
    if (action.type === 'applyMediaImport') issues.push(...verifyActionResults(candidate, [action], before));
    if (issues.length) throw new Error(`Edit validation failed: ${issues.join(' ')}`);
    ctx.authorizeWrite?.();
    operation?.actions.push(action);
    if (operation) { operation.wrote = true; operation.followed = followedContent(before, candidate, action, operation.followed); }
    ctx.dispatch(planned.action);
    return candidate;
  };
  const addProbed = result => {
    if (ctx.isCanceled?.()) throw new Error('Editing stopped.');
    if (operation && !operation.wrote && contentRevision(ctx.getProject()) !== operation.content) throw new Error('The project changed while media was being prepared. Its stale result was not applied.');
    if (ctx.editActive && !ctx.editActive()) throw new Error('The editor request no longer owns this edit.');
    ctx.authorizeWrite?.();
    if (operation) operation.wrote = true;
    return ctx.addProbed?.(result);
  };
  const project = () => ctx.getProject();
  const after = async (extra = {}) => {
    await ctx.settle();
    return { ok: true, duration_sec: round6(exportDuration(project())), timeline_extent_sec: round6(projectDuration(project())), revision: projectRevision(project()),
      ...(operation?.followed ? { followed_main: operation.followed } : {}), ...extra };
  };
  // The audio clip that plays a picture clip's sound: its Detach-audio partner, or an extracted copy
  // (same media, its source window and timeline span overlapping the picture's). null when none.
  const soundCarrier = (f) => {
    const p = project(), c = f.clip;
    const linked = c.linkId && p.audioClips.find((x) => x.linkId === c.linkId);
    if (linked) return linked;
    const start = f.track === 'video' ? videoLayout(p.videoClips).find((l) => l.clip.id === c.id)?.start ?? 0 : c.start;
    const end = start + clipLen(c);
    return p.audioClips.find((x) => !x.linkId && x.mediaId === c.mediaId && x.in < c.out && c.in < x.out
      && x.start < end && start < x.start + (x.out - x.in) / (x.speed || 1)) || null;
  };
  const findClip = (id) => {
    const p = project();
    for (const [track, key] of [['video', 'videoClips'], ['overlay', 'overlayClips'], ['audio', 'audioClips'], ['text', 'textClips'], ['effect', 'effectClips']]) {
      const clip = (p[key] || []).find((c) => c.id === id);
      if (clip) return { track, clip };
    }
    return null;
  };
  const needVideoClip = (id) => {
    const f = findClip(id);
    if (!f) return { error: `No clip with id "${id}". Call get_project to see the real ids.` };
    if (f.track !== 'video' || f.clip.gap) return { error: `Clip "${id}" is not a main-track media clip.` };
    return f;
  };
  const num = (v, name) => (Number.isFinite(Number(v)) ? Number(v) : { error: `${name} must be a number.` });
  // A main-track or overlay picture clip, with where it starts on the timeline and how long it lasts.
  const needPicture = (id, tool) => {
    const f = findClip(id);
    if (!f) return { error: `No clip with id "${id}". Call get_project to see the real ids.` };
    if (!(f.track === 'video' || f.track === 'overlay') || f.clip.gap) {
      const what = f.clip.gap ? 'a gap' : { text: 'a title', audio: 'an audio clip', effect: 'an effect layer' }[f.track] || 'not a picture';
      const instead = f.track === 'text' ? (tool === 'set_animation' ? ' Titles animate with edit_text (anim_in, anim_out, anim_loop).' : ' Titles are placed and styled with edit_text (x, y, size, rotation, opacity).')
        : f.track === 'audio' ? ' It has no picture; set_volume and set_audio_effects change audio.' : '';
      return { error: `Clip "${id}" is ${what}, not a main-track or overlay video / photo.${instead}` };
    }
    const p = project();
    f.start = f.track === 'overlay' ? f.clip.start : videoLayout(p.videoClips).find((l) => l.clip.id === id).start;
    f.len = clipLen(f.clip);
    return f;
  };
  const PROP = { scale: 'scale', x: 'x', y: 'y', rotation: 'rot', rot: 'rot', opacity: 'opacity' };
  // How smooth a picture clip's motion is, frame by frame (src/features/timeline/motionQuality.js).
  const clipMotion = (f, clip) => {
    const p = project();
    return motionQuality((lt) => stateAtPinned(p, { clip, track: f.track }, lt, f.len), { len: f.len, fps: p.fps || 30, width: p.width || 1920, height: p.height || 1080, start: f.start, entrance: f.track === 'overlay' });
  };
  const srcTime = (clip, lt) => (clip.in || 0) + lt * (clip.speed || 1);
  // A keyframe list ({ t: source time, v }) with values set at the given local times (same times replaced).
  // pairs: [localTime, value, easing?] (easing of the move arriving at that keyframe; see EASINGS in anim.js).
  const putKeys = (list, clip, pairs) => {
    const ts = pairs.map(([lt]) => srcTime(clip, lt));
    const kept = (list || []).filter((k) => !ts.some((t) => Math.abs(k.t - t) < 1e-4));
    const key = ([lt, v, e]) => ({ t: srcTime(clip, lt), v, ...(e && e !== 'linear' ? { e } : {}) });
    return [...kept, ...pairs.map(key)].sort((a, b) => a.t - b.t);
  };

  const clamp = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);
  // Items from search_sounds / search_stock, by the short id the model sees (s1, v2, p3...). An outside
  // agent's session shares one map across its edits (externalHost.js), so its search ids stay valid.
  const found = ctx.searchResults instanceof Map ? ctx.searchResults : new Map();
  const keep = (prefix, item) => {
    const id = `${prefix}${found.size + 1}`;
    found.set(id, item);
    return id;
  };

  // Puts a media item on the timeline: audio on the audio track at start_sec; a video / photo on the main track
  // (at main_index, default the end) or as an overlay at start_sec. Visuals fill
  // the current canvas. Whole-source fit is a separate framing edit, never an
  // accidental insertion default (legacy fit arguments are intentionally ignored).
  // Returns { clip_id, track } or { error }.
  const placement = (m, { as = 'main', start_sec = 0, main_index, name, source_in, source_out, audio_role, muted, mix } = {}, canvas = project()) => {
    if (!m) return { error: 'Could not add the file to the project.' };
    if (m.type === 'model') return { error: 'Use this model’s ID in a 3D scene. Model files are library assets.' };
    const clipId = uid(), at = Math.max(0, Number(start_sec) || 0);
    const actions = [];
    const insert = { mediaId: m.id, clipId, ...(source_in !== undefined || source_out !== undefined ? { sourceIn: source_in, sourceOut: source_out } : {}) };
    let track;
    if (m.type === 'audio' || as === 'audio') {
      track = 'audio';
      actions.push({ type: 'addToTimeline', ...insert, at, audioRole: audio_role, audioOnly: m.type === 'video' });
    } else if (as === 'overlay' || m.graphic) {
      track = 'overlay';
      actions.push({ type: 'addOverlayClip', ...insert, at });
    } else {
      track = 'video';
      const n = Number(main_index);
      actions.push({ type: 'addToTimeline', ...insert, preserveCanvas: true, ...(Number.isInteger(n) && n >= 0 ? { index: n } : {}) });
    }
    if (track === 'audio' && mix) actions.push({ type: 'update', track, id: clipId, patch: mix });
    if (track !== 'audio') actions.push({ type: 'update', track, id: clipId, patch: {
      crop: frameCrop(m, canvas.width, canvas.height), transform: transformOf({}), ...(muted !== undefined ? { muted } : {}),
    } });
    return { actions, result: clip => clip ? { clip_id: clipId, track, added: name || m.name,
      ...(track === 'audio' ? { audio_role: audioRole(clip, m) } : {}) } : { error: `Could not put "${name || m.name}" on the timeline.` }, clipId, track };
  };
  const place = async (media, options) => {
    // A probe can have queued a React library update. Wait for it before
    // preflighting insertion and framing together on the same document.
    if (media && !project().media.some(m => m.id === media.id)) await ctx.settle();
    const planned = placement(media, options);
    if (planned.error) return planned;
    const plan = planMediaImport(project());
    try {
      for (const action of planned.actions) plan.apply(action);
      dispatch(plan.finish(), { coverExport: false });
    } catch (error) { return { error: error.message }; }
    await ctx.settle();
    const clip = findClip(planned.clipId)?.clip;
    const added = planned.result(clip);
    if (!clip) return added;
    const start = planned.track === 'video' ? videoLayout(project().videoClips).find(l => l.clip.id === clip.id).start : clip.start;
    return { ...added, start_sec: round6(start), end_sec: round6(start + clipLen(clip)), length_sec: round6(clipLen(clip)), layer: clip.layer || 0,
      source_in_sec: round6(clip.in), source_out_sec: round6(clip.out), muted: !!clip.muted };
  };

  // Prepare native jobs from one snapshot. Stream completed results, importing
  // only the ready prefix so scene order survives out-of-order generation.
  const mainImageEnd = () => videoLayout(project().videoClips).at(-1)?.end || 0;
  function prepareImageScene({ prompt, reference_media_ids = [], as = 'overlay', start_sec = 0, duration_sec = 5, main_index, transparent_background = false }) {
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 16000) return { error: 'Provide an image prompt of 1–16000 characters.' };
    if (!['overlay', 'main', 'library'].includes(as)) return { error: 'as must be overlay, main or library.' };
    const at = Number(start_sec), length = Number(duration_sec);
    if (!Number.isFinite(at) || at < 0 || !Number.isFinite(length) || length < 0.2 || length > 3600) return { error: 'Use a nonnegative start_sec and duration_sec between 0.2 and 3600.' };
    if (main_index !== undefined && (!Number.isInteger(Number(main_index)) || Number(main_index) < 0)) return { error: 'main_index must be a nonnegative integer.' };
    if (as === 'main' && at !== 0 && main_index === undefined) return { error: 'Use main_index for main-track insertion, or overlay for placement at an exact start_sec.' };
    if (!Array.isArray(reference_media_ids) || reference_media_ids.length > 3) return { error: 'Use at most three reference_media_ids.' };
    const p = project(), references = reference_media_ids.map(id => p.media.find(m => m.id === id && m.type === 'image'));
    if (references.some(m => !m?.path)) return { error: 'Reference IDs must name existing images in the project media library.' };
    if ((as === 'main' || (as === 'overlay' && at + length > mainImageEnd())) && isLayerLocked(p, 'video', 0)) return { error: 'Unlock the main track before adding this generated scene.' };
    return { request: { prompt: prompt.trim(), ratio: p.ratio || `${p.width}:${p.height}`, width: p.width, height: p.height,
      referencePaths: references.map(m => m.path), transparentBackground: transparent_background === true }, as, at, length, main_index };
  }
  async function insertImageScene({ as, at, length, main_index }, res) {
    if (res.error) return { error: res.error };
    if (res.canceled || ctx.isCanceled?.()) return { error: 'Image generation stopped.' };
    if (res.type !== 'image' || !res.path) return { error: 'No readable generated image was returned.' };
    const m = addProbed(res);
    if (!m) return { error: 'Could not add the generated image to the project.' };
    if (as === 'library') return after({ media_id: m.id, added: m.name });
    const added = await place(m, { as, start_sec: at, main_index, name: m.name, source_in: 0, source_out: length });
    if (added.error) return added;
    return after({ ...added, media_id: m.id, length_sec: length, width: res.width, height: res.height });
  }
  async function runImages(scenes) {
    if (!Array.isArray(scenes) || !scenes.length || scenes.length > 12) throw new Error('Use 1–12 image scenes per batch.');
    const blocked = planApprovalBlock();
    if (blocked) return scenes.map(() => ({ ...blocked }));
    ctx.markCall?.(); // where this batch's steps begin, for undo (as run() marks every other edit)
    let expectedRevision = projectRevision(project()), expectedContent = contentRevision(project()), stale = false;
    const prepared = scenes.map(args => {
      try { return prepareImageScene(args || {}); } catch (e) { return { error: e.message }; }
    });
    const jobIndices = prepared.flatMap((scene, i) => scene.error ? [] : [i]);
    const results = new Array(scenes.length), received = new Map();
    prepared.forEach((scene, i) => { if (scene.error) received.set(i, scene); });
    const batchId = uid();
    let next = 0, queue = Promise.resolve(), latest;
    const report = progress => {
      latest = progress;
      try { ctx.onImageProgress?.({ ...progress, inserted: results.filter(result => result?.changed).length }); } catch {}
    };
    const insert = async (scene, image) => {
      if (ctx.isCanceled?.()) return { error:'Image generation stopped.', changed:false };
      if (stale || contentRevision(project()) !== expectedContent || (ctx.editActive && !ctx.editActive())) {
        stale = true;
        return { error:'The project changed while images were generating. Stale scene insertions were not applied.', changed:false };
      }
      const before = project(), active = { revision: projectRevision(before), content: contentRevision(before), actions: [], wrote: false, validation: new WeakMap() };
      operation = active;
      let result;
      try { result = await insertImageScene(scene, image); await ctx.settle(); }
      catch (error) { result = { error:error.message }; }
      finally { operation = null; }
      const errors = verifyActionResults(project(), active.actions, before);
      if (errors.length && !result.error) result = { ...result, error: errors.join(' ') };
      const changed = active.wrote && projectRevision(project()) !== active.revision;
      expectedRevision = projectRevision(project()); expectedContent = contentRevision(project());
      if (ctx.editActive && !ctx.editActive()) stale = true;
      return { ...result, ok: !result.error, changed, status: result.error ? 'blocked' : changed ? 'applied' : 'unchanged', revision: expectedRevision };
    };
    const drain = async () => {
      while (received.has(next)) {
        const i = next++, image = received.get(i);
        try { results[i] = prepared[i].error ? { error:prepared[i].error } : await insert(prepared[i], image); }
        catch (error) { stale = true; results[i] = { error:error.message, changed:false }; }
        if (latest) report(latest);
      }
    };
    const receive = (index, image) => {
      if (received.has(index)) return; // Streaming events and final reply overlap.
      received.set(index, image);
      queue = queue.then(drain);
    };
    const off = jobIndices.length ? api.onAgentImageProgress?.(progress => {
      if (progress.requestId !== ctx.requestId || progress.batchId !== batchId) return;
      report(progress);
      if (Number.isInteger(progress.index) && progress.index >= 0 && progress.index < jobIndices.length && progress.result) receive(jobIndices[progress.index], progress.result);
    }) : null;
    try {
      let response;
      try { response = jobIndices.length ? await api.agentGenerateImages?.({ requestId:ctx.requestId, batchId, scenes:jobIndices.map(i => prepared[i].request) }) : { results:[] }; }
      catch (error) { response = { error:error.message }; }
      const images = response?.results;
      jobIndices.forEach((i, job) => receive(i, Array.isArray(images) && images.length === jobIndices.length ? images[job] : { error:response?.error || 'Parallel image generation requires an updated ClipCraft.' }));
      await queue;
      await drain();
      return results;
    } finally { off?.(); }
  }

  // Volume, fades and length of a new audio clip.
  // A speech provider's request limit, as a result CraftAI can act on instead of retrying blindly.
  const speechFailure = (res, model) => {
    const l = res.limit;
    if (!l) return { error: res.error };
    const next = l.kind === 'daily'
      ? `Do not call Gemini TTS with ${l.model || model || 'this model'} again in this request: it is out of requests until ${l.resets}. ${l.other_model ? `Retry the missing lines with model "${l.other_model}" (its own limit), passing retry_of. ` : ''}If that fails too, finish the rest of the edit and tell the user which lines are missing and when the limit resets. Use another available engine from list_voices only if a different voice is acceptable, and say so.`
      : 'Gemini is over its per-minute request limit even after waiting. Do other edits first, then send the remaining lines together in one add_narration call.';
    return { error: res.error, provider_limit: l, next };
  };
  const speechWaitNote = (res) => res.waited_sec ? { rate_limit_wait_sec: res.waited_sec, note_limit: `Gemini's per-minute request limit delayed this by ${res.waited_sec} s. Send further narration lines together in one add_narration call.` } : {};
  // Caption styling leaves cue content and timing intact.
  const restyleCaptions = (a) => {
    if (a.text !== undefined || a.start_sec !== undefined || a.duration_sec !== undefined) return { error: 'For "captions" only the look can change, not the words or timing.' };
    const { range } = a;
    const caps = project().textClips.filter((c) => c.caption);
    if (range !== undefined) {
      const { start_sec, end_sec } = range || {};
      if (!Number.isFinite(start_sec) || !Number.isFinite(end_sec) || start_sec < 0 || end_sec <= start_sec) {
        return { error: 'Caption range needs nonnegative start_sec and a later end_sec.' };
      }
      const selected = caps.filter(c => c.start >= start_sec && c.start < end_sec);
      if (!selected.length) return { error: 'No caption starts in this range. Check the caption times or widen the range.' };
      const updates = [];
      for (const cue of selected) {
        const look = textLook(a, cue);
        if (look.error) return look;
        updates.push({ track: 'text', id: cue.id, patch: look.patch });
      }
      dispatch({ type: 'updateMany', updates }, { coverExport: false });
      return after({ captions: selected.length, range: { start_sec, end_sec } });
    }
    if (!caps.length) return { error: 'There are no automatic captions; use add_captions first.' };
    const look = textLook(a, caps[0]);
    if (look.error) return look;
    dispatch({ type: 'styleCaptions', patch: look.patch });
    return after({ captions: caps.length });
  };

  // The text look from tool arguments as a clip patch; nested parts (outline, box, animations) are merged onto
  // `clip`. Returns { patch } or { error }.
  const textLook = (a, clip = {}) => {
    const patch = {};
    if (a.template_id !== undefined) {
      const tpl = TEXT_TEMPLATES.find((t) => t.id === a.template_id);
      if (!tpl) return { error: `Unknown template_id "${a.template_id}". Use one of: ${ids(TEXT_TEMPLATES)}.` };
      Object.assign(patch, tpl.patch, { template: tpl.id });
      if (a.clip_id === 'captions') delete patch.text;
    }
    const cur = { ...clip, ...patch };
    const bad = (msg) => ({ error: msg });
    const numIn = (k, lo, hi) => {
      if (a[k] === undefined || a[k] === null) return null;
      const n = Number(a[k]);
      return Number.isFinite(n) && n >= lo && n <= hi ? n : bad(`${k} must be between ${lo} and ${hi}.`);
    };
    for (const [k, key, lo, hi] of [['x', 'x', 0, 1], ['y', 'y', 0, 1], ['size', 'size', 8, 400], ['rotation', 'rotation', -360, 360], ['opacity', 'opacity', 0, 1]]) {
      const v = numIn(k, lo, hi);
      if (v?.error) return v;
      if (v !== null) patch[key] = v;
    }
    for (const k of ['color', 'stroke_color', 'background_color', 'highlight_color']) {
      if (a[k] !== undefined && !(k === 'background_color' && a[k] === 'none') && !HEX.test(String(a[k]))) return bad(`${k} must be #rrggbb.`);
    }
    if (a.color !== undefined) patch.color = a.color;
    if (a.font !== undefined) {
      const known = ctx.fontIds?.();
      const font = known ? matchName(a.font, known.map((id) => ({ id }))) : a.font;
      if (!font) return bad(`Unknown font "${a.font}". Some fonts: ${known.slice(0, 40).join(', ')}.`);
      patch.font = font;
    }
    for (const k of ['bold', 'italic', 'uppercase']) if (a[k] !== undefined) patch[k] = !!a[k];
    if (a.align !== undefined) {
      if (!['left', 'center', 'right'].includes(a.align)) return bad('align must be left, center or right.');
      patch.align = a.align;
    }
    if (a.stroke_width !== undefined || a.stroke_color !== undefined) {
      const w = numIn('stroke_width', 0, 40);
      if (w?.error) return w;
      patch.stroke = { ...(cur.stroke || {}), ...(w !== null ? { width: w } : {}), ...(a.stroke_color !== undefined ? { color: a.stroke_color } : {}) };
    }
    if (a.background_color !== undefined) {
      patch.bg = a.background_color === 'none' ? { ...(cur.bg || {}), on: false } : { ...(cur.bg || {}), on: true, color: a.background_color };
    }
    if (a.effect !== undefined) {
      if (!TEXT_EFFECTS.some((x) => x.id === a.effect)) return bad(`effect must be one of: ${ids(TEXT_EFFECTS)}.`);
      patch.effect = a.effect;
    }
    for (const [k, key, list, dflt] of [['anim_in', 'animIn', ANIM_IN, { dur: 0.4 }], ['anim_out', 'animOut', ANIM_OUT, { dur: 0.3 }], ['anim_loop', 'animLoop', ANIM_LOOP, { speed: 1 }]]) {
      if (a[k] === undefined) continue;
      const id = matchName(a[k], list);
      if (!id) return bad(`${k} must be one of: ${ids(list)}.`);
      patch[key] = { ...dflt, ...(cur[key] || {}), id };
    }
    if (a.bubble !== undefined) {
      if (!BUBBLES.some((x) => x.id === a.bubble)) return bad(`bubble must be one of: ${ids(BUBBLES)}.`);
      patch.bubble = a.bubble;
    }
    if (a.bubble_color !== undefined) {
      if (!HEX.test(String(a.bubble_color))) return bad('bubble_color must be #rrggbb.');
      patch.bubbleColor = a.bubble_color;
    }
    if (a.highlight !== undefined || a.highlight_color !== undefined) {
      if (a.highlight !== undefined && !HIGHLIGHTS.some((x) => x.id === a.highlight)) return bad(`highlight must be one of: ${ids(HIGHLIGHTS)}.`);
      patch.highlight = { ...(cur.highlight || {}), ...(a.highlight !== undefined ? { mode: a.highlight } : {}), ...(a.highlight_color !== undefined ? { color: a.highlight_color } : {}) };
    }
    return { patch };
  };

  const transcriptReads = new Map();
  let latestTranscript = null;
  const validateSpeechSelection = ({ source = 'all', clip_ids, engine = 'local' }) => {
    if (!['all', 'video', 'overlay', 'audio'].includes(source)) throw new Error('source must be all, video, overlay or audio.');
    if (!['local', 'cloud'].includes(engine)) throw new Error('engine must be local or cloud.');
    if (clip_ids !== undefined && (!Array.isArray(clip_ids) || !clip_ids.length || clip_ids.some(id => typeof id !== 'string' || !findClip(id)))) throw new Error('clip_ids must name existing clips.');
  };
  const speech = async ({ language = 'auto', source = 'all', clip_ids, engine = 'local', provider, model, verbatim = false } = {}) => {
    validateSpeechSelection({ source, clip_ids, engine });
    if (ctx.isCanceled?.()) return { error: 'Transcription stopped.' };
    const p = renderable(project()), selected = { source, clip_ids }, revision = audioRevision(p, selected);
    // verbatim (local engine) keeps hesitations for editorial analysis; captions use the clean transcript.
    const options = { language, source, clip_ids, engine, provider, model, maxLen: 0, requestId: ctx.requestId, ...(verbatim && engine === 'local' ? { verbatim: true } : {}) };
    const key = JSON.stringify([revision, language, engine, provider, model, !!options.verbatim]);
    const cached = transcriptReads.get(key);
    if (cached) { latestTranscript = { ...cached, source, clip_ids, audio_fingerprint: revision }; return { ...structuredClone(cached), cached: true }; }
    const method = engine === 'cloud' ? api.runCaptionsCloud : api.runCaptions;
    if (!method) return { error: 'The selected speech engine is unavailable.' };
    const res = await method(p, options);
    if (ctx.isCanceled?.() || res.canceled) return { error: 'Transcription stopped.' };
    if (!res.ok) return { error: String(res.error || 'Transcription failed.').split('\n')[0] };
    if (audioRevision(renderable(project()), selected) !== revision) return { error: 'The audible timeline changed during transcription. Retry with the current audio.' };
    const result = { ...res, audio_revision: res.audio_revision || revision };
    latestTranscript = { ...result, source, clip_ids, audio_fingerprint: revision };
    // The main service checks source-file mtimes on every invocation. Only cache
    // legacy/injected API results here; durable responses have audio_revision.
    if (!res.audio_revision) {
      if (transcriptReads.size >= 8) transcriptReads.delete(transcriptReads.keys().next().value);
      transcriptReads.set(key, structuredClone(result));
    }
    return result;
  };

  // Keep frame IDs and times while packing up to six frames per image.
  const withSheet = async result => {
    if (result?.error || !Array.isArray(result?.frames) || result.frames.length < 2) return result;
    const sheets = [], ids = [];
    for (let i = 0; i < result.frames.length; i += 6) {
      const frame_ids = result.frames.slice(i, i + 6).map(f => f.id);
      const sheet = frame_ids.length > 1 && await api.agentFrameSheet?.({ frame_ids, revision: result.revision });
      if (!sheet?.id) { ids.push(...frame_ids); continue; }
      ids.push(sheet.id);
      sheets.push({ id: sheet.id, cells: sheet.cells.map(({ cell, id, time_sec, source_time_sec }) => ({ cell, id,
        ...(Number.isFinite(time_sec) ? { time_sec } : {}), ...(Number.isFinite(source_time_sec) ? { source_time_sec } : {}) })) });
    }
    if (ids.length > 6) throw Error('The review images could not be combined. Review fewer beats at a time.');
    if (!sheets.length) return result;
    const imageNote = 'Numbered contact sheet cells correspond to the listed frame IDs. Inspect a frame on its own for fine detail.';
    return { ...result, ...(ids.length === 1 ? { sheet_id: ids[0], sheet_cells: sheets[0].cells } : { sheet_ids: ids, sheets }),
      ...(result.note ? { image_note: imageNote } : { note: imageNote }) };
  };
  const sceneData = async (a = {}) => {
    const { scope = 'timeline', media_ids, clip_ids, threshold = 10, min_scene_sec = 0.2 } = a;
    if (!['timeline', 'media'].includes(scope)) throw new Error('Scene scope must be timeline or media.');
    for (const [name, values] of Object.entries({ media_ids, clip_ids })) if (values !== undefined && (!Array.isArray(values) || !values.length || values.some(v => typeof v !== 'string'))) throw new Error(`${name} must be a nonempty list of IDs.`);
    if ((a.start_sec !== undefined && (!Number.isFinite(a.start_sec) || a.start_sec < 0)) || (a.end_sec !== undefined && (!Number.isFinite(a.end_sec) || a.end_sec <= (a.start_sec || 0)))) throw new Error('Use valid nonnegative scene timeline bounds.');
    if (!api.agentAnalyzeScenes) throw new Error('Scene analysis requires an updated ClipCraft.');
    const p = project(), revision = projectRevision(p);
    if (clip_ids?.some(id => !findClip(id))) throw new Error('A selected clip no longer exists.');
    const selected = clip_ids ? new Set(clip_ids) : null;
    const used = scope === 'media' ? p.media.filter(m => ['video', 'image'].includes(m.type)).map(m => m.id)
      : [...p.videoClips, ...(p.overlayClips || [])].filter(c => !c.gap && (!selected || selected.has(c.id))).map(c => c.mediaId);
    const sourceIds = [...new Set(media_ids || used)];
    if (!sourceIds.length) return { revision, rows: [], analyses: [] };
    const result = await api.agentAnalyzeScenes({ project: { media: p.media, videoClips: p.videoClips, overlayClips: p.overlayClips, audioClips: p.audioClips, layerState: p.layerState }, audio_selection: latestTranscript ? { source: latestTranscript.source, clip_ids: latestTranscript.clip_ids } : undefined, media_ids: sourceIds, options: { threshold, min_scene_sec }, requestId: ctx.requestId });
    if (result.error) throw new Error(result.error);
    if (ctx.isCanceled?.() || result.canceled) throw new Error('Scene analysis stopped.');
    if (projectRevision(project()) !== revision) throw new Error('The timeline changed during analysis. Cached source analysis is available; read its current mapping again.');
    let transcript = renderable(p).textClips.filter(c => c.caption).map(c => ({ start: c.start, end: c.start + c.duration, text: c.text }));
    let speechSource = 'current_captions';
    if (latestTranscript?.source_audio_key && latestTranscript.source_audio_key === result.audio_key && latestTranscript.audio_fingerprint === audioRevision(renderable(p), { source: latestTranscript.source, clip_ids: latestTranscript.clip_ids })) { transcript = latestTranscript.segments; speechSource = 'current_transcript'; }
    const rows = filterScenes(projectScenes(p, new Map(result.analyses.map(index => [index.media_id, index])), { scope, media_ids, clip_ids, transcript }), a);
    return { revision, rows, analyses: result.analyses, speechSource };
  };
  const page = (a, max = 100, fallback = 30) => {
    const offset = a.offset ?? 0, limit = a.limit ?? fallback;
    if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > max) throw new Error(`offset must be nonnegative and limit from 1 to ${max}.`);
    return { offset, limit };
  };

  const normalizedRange = (start, end, total) => {
    const a = Number(start), b = Number(end), fps = project().fps || 30;
    const tolerance = Math.max(0.005, 0.5 / fps);
    if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b <= a || b > total + tolerance || a >= total) return { error: `Use 0 <= start_sec < end_sec <= ${r2(total)}.` };
    const snap = t => Math.abs(total - t) <= tolerance ? total : Math.round(t * fps) / fps;
    const from = Math.max(0, snap(a)), to = Math.min(total, snap(b));
    if (to - from < 1 / fps - 1e-7) return { error: 'The range must contain at least one output frame.' };
    return { start: from, end: to };
  };

  const extended = createEditingTools({ project, dispatch, after, findClip, api, addProbed, settle: ctx.settle,
    requestId: ctx.requestId, setMainSpeed: args => tools.set_speed(args) });
  const fileTools = createFileTools({ project, after, api, dispatch, placement,
    requestId: ctx.requestId, revision: projectRevision, saveProject: ctx.saveProject });
  const captionTools = createCaptionTools({ project, dispatch, after, findClip, api, splitClip: extended.splitClip,
    requestId: ctx.requestId, revision: projectRevision });
  const audioTools = createAudioTools({ project, dispatch, after, findClip, api, requestId: ctx.requestId });
  const trackingTools = createTrackingTools({ project, dispatch, after, findClip, api, requestId: ctx.requestId, evidenceId: ctx.evidenceId });
  const reviewTools = createReviewTools({ project, revision: projectRevision, startExport: ctx.startExport, api, requestId: ctx.requestId,
    isCanceled: ctx.isCanceled, editActive: ctx.editActive, onProgress: ctx.onToolProgress, packFrames: withSheet, uncheckedVisualSamples: ctx.uncheckedVisualSamples });
  const editorialTools = createEditorialTools({ project, dispatch, after, api, requestId: ctx.requestId, speech, sceneData, settle: ctx.settle, isCanceled: ctx.isCanceled,
    savePlan: ctx.projectEditorial === false ? null : saveEditorialPlan, externalEditor: ctx.externalEditor, getEditorialMode: ctx.getEditorialMode,
    currentEncodedLoudness: reviewTools.currentEncodedLoudness });
  const roughCutTools = createRoughCutTools({ ctx: { ...ctx, api }, project, savePlan: saveEditorialPlan, dispatch, packFrames: withSheet });
  const pathTools = createPathTools({ project, dispatch, after, needPicture });
  const graphicsTools = createGraphicsTools({ project, dispatch, after, api, requestId: ctx.requestId, isCanceled: ctx.isCanceled, settle: ctx.settle, found, keep });
  const templateTools = createTemplateTools({ project, dispatch, after, api, requestId: ctx.requestId, createProject: ctx.createProjectFromTemplate });
  const referenceTools = createReferenceTools({ project, api, requestId: ctx.requestId, isCanceled: ctx.isCanceled });
  const discoveryTools = createDiscoveryTools({ project, api, requestId: ctx.requestId, evidenceId: ctx.evidenceId, isCanceled: ctx.isCanceled, editActive: ctx.editActive,
    onProgress: ctx.onToolProgress, place, dispatch, settle: ctx.settle, after, analysisScope: ctx.analysisScope });
  const pluginTools = createPluginTools({runExtensionCommand:(input)=>ctx.runExtensionCommand(input,{onProgress:ctx.onToolProgress,commit:(action,next,publish)=>{
    if(ctx.isCanceled?.()||ctx.editActive?.()===false||!operation)throw Error('Editing stopped.');
    const before=project();if(!operation.wrote&&projectRevision(before)!==operation.revision)throw Error('The project changed before this extension edit.');
    const issues=newValidationIssues(validate(before),validate(next),next);if(issues.length)throw Error('Edit validation failed: '+issues.join(' '));
    publish(next);operation.actions.push(action);operation.wrote=true;operation.extensionExpected=projectRevision(next);
  }}),api:ctx.api,allowPluginCommands:ctx.allowPluginCommands,getProject:project,dispatch,settle:ctx.settle,isCanceled:ctx.isCanceled,editActive:ctx.editActive,pluginCommandReady:ctx.pluginCommandReady,getPluginEditorContext:ctx.getPluginEditorContext,getPluginEditContext:ctx.getPluginEditContext,pluginEditApplied:ctx.pluginEditApplied,onProgress:ctx.onToolProgress});
  const startDelivery = async (options, bundle = false) => {
    const stopped = () => ctx.isCanceled?.() || ctx.editActive?.() === false;
    if (stopped()) return { error: 'Export stopped because this request no longer owns the edit.' };
    if (!ctx.startExport) return { error: 'Export is not available here.' };
    if (!(exportDuration(project()) > 0)) return { error: 'The timeline is empty.' };
    const revision = projectRevision(project());
    const result = await ctx.startExport({ ...options, bundle }, { requestId: ctx.requestId, revision, isCanceled: () => stopped() || projectRevision(project()) !== revision, onProgress: ctx.onToolProgress });
    if (result?.canceled) return { error: 'Export canceled.', canceled: true };
    if (!result?.ok || !result.file || !result.size || !result.metadata || (bundle && (!result.folder || !result.project_file || !result.media_folder || !result.licenses_file))) {
      return { error: result?.error || (bundle ? 'Export did not return a verified project folder.' : 'Export did not return a verified output file.') };
    }
    if (options.dimensions && (result.metadata.width !== options.dimensions.width || result.metadata.height !== options.dimensions.height)) {
      return { ...result, ok: false, error: `The file measures ${result.metadata.width} × ${result.metadata.height}. The requested size was ${options.dimensions.width} × ${options.dimensions.height}.` };
    }
    if (stopped()) {
      const { file, size, metadata, folder, project_file, media_folder, licenses_file } = result;
      return { error: bundle ? 'The folder was saved before the request stopped. The completed output was kept.' : 'The file was saved, but this request stopped before delivery. The completed output was kept.',
        completed: true, file, size, metadata, revision, ...(bundle ? { folder, project_file, media_folder, licenses_file } : {}) };
    }
    return { ...result, revision };
  };

  // Scope-specific reads can safely use if_revision only after the identical
  // page has been delivered. The unqualified call remains a revision poll.
  const projectReads = new Map();
  const tools = {
    ...templateTools,
    ...pluginTools,
    ...discoveryTools,
    ...editorialTools,
    ...roughCutTools,
    ...referenceTools,
    ...pathTools,
    ...graphicsTools,
    ...reviewTools.tools,
    ...trackingTools,
    ...audioTools,
    ...fileTools,
    ...captionTools,
    layer_tools: extended.layer_tools,
    async inspect_frames({source,clip_id,media_id,times_sec,cuts_sec,source_times_sec,media_samples,sheet=source !== 'clip'}){
      if(!api.agentInspectFrames)return {error:'Frame inspection requires an updated ClipCraft.'};
      if (media_samples !== undefined) {
        if ((source && source !== 'media') || clip_id || media_id || times_sec || source_times_sec ||
          !Array.isArray(media_samples) || !media_samples.length || media_samples.some(sample => !sample?.media_id || !Array.isArray(sample.source_times_sec) || !sample.source_times_sec.length) ||
          media_samples.reduce((total, sample) => total + sample.source_times_sec.length, 0) > 6) {
          return { error: 'Give media_samples alone with up to six source times total.' };
        }
        const revision = projectRevision(project()), frames = [];
        for (const sample of media_samples) {
          const result = await tools.inspect_frames({ ...sample, source: 'media', sheet: false });
          if (result.error) return result;
          if (result.revision !== revision || projectRevision(project()) !== revision) return { error: 'The project changed during frame inspection.' };
          frames.push(...result.frames);
        }
        const result = { frames, revision };
        return sheet ? withSheet(result) : result;
      }
      source ||= 'timeline';
      const p=project(),revision=projectRevision(p);
      const {craftAI,...snapshot}=source==='timeline'?renderable(p):p;
      if (cuts_sec !== undefined) times_sec = framesAtCuts(snapshot, cuts_sec);
      let result = await api.agentInspectFrames({project:snapshot,revision,source,clip_id,media_id,times_sec,source_times_sec,requestId:ctx.requestId});
      if (ctx.isCanceled?.() || result.canceled) return { error: 'Frame inspection stopped.' };
      if (result.error) return result;
      if (projectRevision(project()) !== revision) return { error: 'The project changed during frame inspection. Recheck the current timeline.' };
      if (cuts_sec !== undefined) {
        if (result.revision !== revision || result.frames?.length !== times_sec.length ||
          times_sec.some((time, i) => result.frames[i]?.time_sec !== time || result.frames[i]?.source !== 'timeline')) {
          return { error: 'Could not verify the two requested frames at each cut. Inspect again.' };
        }
        result = { ...result, cut_pairs: cuts_sec.map((cut_sec, i) => ({ cut_sec, before_id: result.frames[2*i].id, after_id: result.frames[2*i+1].id })) };
      }
      return sheet ? withSheet(result) : result;
    },
    async analyze_scenes(a = {}) {
      const { offset, limit } = page(a), data = await sceneData(a);
      return { revision: data.revision, scope: a.scope || 'timeline', total_scenes: data.rows.length, offset,
        next_offset: offset + limit < data.rows.length ? offset + limit : null, scenes: data.rows.slice(offset, offset + limit),
        sources: data.analyses.map(index => ({ media_id: index.media_id, analysis_id: index.analysis_id, source_fingerprint: index.fingerprint, source_shots: index.shots.length, cached: index.cached })),
        speech_source: data.speechSource, note: 'These are visual shot candidates. Inspect source/composed storyboard samples before describing content or selecting semantic highlights.' };
    },
    async get_storyboard(a = {}) {
      const { offset, limit } = page(a, 6, 6), data = await sceneData(a);
      const source = a.source || (a.scope === 'media' ? 'media' : 'timeline');
      if (a.scope === 'media' && source !== 'media') return { error: 'Library storyboards use source media.' };
      const samples = storyboardSamples(filterScenes(data.rows, a), { source, interval_sec: a.interval_sec ?? 10, start_sec: a.start_sec, end_sec: a.end_sec });
      const chosen = samples.slice(offset, offset + limit), frames = [];
      for (const sample of chosen) {
        const result = await tools.inspect_frames({ source, clip_id: sample.clip_id, media_id: sample.media_id, sheet: false,
          ...(source === 'media' ? { source_times_sec: [sample.time_sec] } : { times_sec: [sample.time_sec] }) });
        if (result.error) return result;
        const scene = data.rows.find(row => row.scene_id === sample.scene_id);
        if (result.frames.some(frame => source !== 'timeline' && frame.fingerprint !== scene.source_fingerprint)) return { error: 'Source changed since analysis. Rebuild the storyboard.' };
        frames.push(...result.frames.map(frame => ({ ...frame, scene_id: sample.scene_id, shot_id: sample.shot_id })));
      }
      if (projectRevision(project()) !== data.revision) return { error: 'The timeline changed during storyboard capture. Inspect the new mapping.' };
      const board = { revision: data.revision, frames, total_samples: samples.length, offset, next_offset: offset + limit < samples.length ? offset + limit : null,
        note: 'Actual image samples are attached to the next turn. Page remaining samples for long shots; source views omit composition edits.' };
      // A storyboard is an overview: one numbered sheet. Describing a scene from it is allowed;
      // tracking a subject still needs that frame inspected on its own.
      const sheeted = await withSheet(board);
      return sheeted.sheet_id ? { ...sheeted, note: `${sheeted.note} ${board.note}` } : board;
    },
    async annotate_scene(a) {
      if (!api.agentAnnotateScene) return { error: 'Scene observations require an updated ClipCraft.' };
      return api.agentAnnotateScene({ ...a, project: { media: project().media }, requestId: ctx.requestId, ...(ctx.evidenceId ? { evidenceId: ctx.evidenceId } : {}) });
    },
    async find_footage_actions(a) {
      if (typeof a.query !== 'string' || a.query.length > 160 || !/[\p{L}\p{N}]/u.test(a.query)) throw Error('Give one to several descriptive action keywords.');
      const { offset, limit } = page(a, 30, 12);
      const from = a.unobserved_offset ?? 0;
      if (!Number.isSafeInteger(from) || from < 0) throw Error('Use a nonnegative unobserved_offset.');
      const data = await sceneData({ scope: 'media', media_ids: a.media_ids, threshold: a.threshold, min_scene_sec: a.min_scene_sec });
      const hits = findObservedActions(data.rows, a.query), observed = data.rows.filter(row => row.actions?.length).length;
      const unobserved = data.rows.filter(row => !row.static && !row.actions?.length);
      return { hits: hits.slice(offset, offset + limit), next_offset: offset + limit < hits.length ? offset + limit : null,
        total_matches: hits.length, shots_with_actions: observed, total_shots: data.rows.length,
        unobserved: unobserved.slice(from, from + 6).map(({ media_id, shot_id, analysis_id, source_start_sec, source_end_sec }) => ({
          media_id, shot_id, analysis_id, source_start_sec, source_end_sec,
          sample_times_sec: [.15, .5, .85].map(position => source_start_sec + position * (source_end_sec - source_start_sec)),
        })), next_unobserved_offset: from + 6 < unobserved.length ? from + 6 : null,
        note: 'Only action annotations match this search. A miss leaves unobserved footage unknown. Inspect the playback or ordered source samples before using a hit.' };
    },
    async edit_timeline(args) {
      const base = project();
      const checkActive = () => {
        if (ctx.isCanceled?.() || ctx.editActive?.() === false) throw Error('Editing stopped or the project changed.');
        if (base !== project()) throw Error('The project changed while planning. Read the current timeline and retry.');
      };
      return runTimelineEdits({
        base, args, declarations: TOOL_DECLARATIONS, checkActive,
        createRunner: draft => createToolRunner({ ...draft, fontIds: ctx.fontIds, isCanceled: ctx.isCanceled }),
        commit(action, next) {
          const issues = newValidationIssues(validate(base), validate(next), next);
          if (issues.length) throw Error('Edit validation failed: ' + issues.join(' '));
          checkActive();
          ctx.authorizeWrite?.();
          operation.timelineExpected = projectRevision(next);
          operation.wrote = true;
          ctx.dispatch(action);
        },
      });
    },

    async inspect_timeline(args) {
      return inspectTimeline(project(), ctx.getEditorState?.(), args);
    },

    async get_project({ scope = 'all', details = false, clip_ids, offset = 0, limit = 30, if_revision } = {}) {
      const p = project();
      const revision = projectRevision(p);
      const readKey = JSON.stringify([scope, details, clip_ids, offset, limit]);
      const poll = scope === 'all' && !details && !clip_ids && offset === 0 && limit === 30;
      if (if_revision === revision && (poll || projectReads.get(readKey) === revision)) {
        return { revision, unchanged: true, ...(ctx.getEditorState ? { editor: ctx.getEditorState() } : {}) };
      }
      const fields = { main: 'main_track', overlay: 'overlay_track', audio: 'audio_track', text: 'text_track', effects: 'effects_track', media: 'media_library' };
      if (!['all', 'overview', 'captions', ...Object.keys(fields)].includes(scope)) return { error: `Unknown scope "${scope}".` };
      const summary = summarizeProject(p);
      const out = { revision, timeline_extent_sec: summary.timeline_extent_sec, layer_state: summary.layer_state, layer_names: summary.layer_names, layers: summary.layers, markers: summary.markers, magnet: summary.magnet, ...(ctx.getEditorState ? { editor: ctx.getEditorState() } : {}), name: summary.name, format: summary.format, background: summary.background, duration_sec: summary.duration_sec,
        counts: Object.fromEntries(Object.entries(fields).map(([name, key]) => [name, summary[key].length])), captions: summary.captions };
      const start = Math.max(0, Math.floor(Number(offset)) || 0);
      const count = Math.max(1, Math.min(100, Math.floor(Number(limit)) || 30));
      const selected = Array.isArray(clip_ids) ? new Set(clip_ids) : null;
      out.pages = {};
      for (const [name, key] of Object.entries(fields)) {
        if (scope !== 'all' && scope !== name && !selected) continue;
        const rows = selected ? summary[key].filter((row) => selected.has(row.id)) : summary[key];
        out[key] = rows.slice(start, start + count);
        out.pages[name] = { total: rows.length, offset: start, next_offset: start + count < rows.length ? start + count : null };
      }
      if (scope === 'captions' || selected) {
        const lines = p.textClips.filter((c) => c.caption && (!selected || selected.has(c.id)));
        out.caption_lines = lines.sort((a, b) => a.start - b.start).slice(start, start + count).map((c) => ({ id: c.id, text: c.text, start: round6(c.start), end: round6(c.start + c.duration), ...textInfo(c) }));
        out.pages.captions = { total: lines.length, offset: start, next_offset: start + count < lines.length ? start + count : null };
      }
      if (details || selected) {
        out.clip_details = [];
        const tracks = { main: ['video','videoClips'], overlay: ['overlay','overlayClips'], audio: ['audio','audioClips'], text: ['text','textClips'], effects: ['effect','effectClips'] };
        const safe = value => JSON.parse(JSON.stringify(value, (_key, item) => typeof item === 'string' && /^data:[^;]+;base64,/.test(item) ? '[image data omitted]' : item));
        for (const [name,[track,key]] of Object.entries(tracks)) {
          const shown = name === 'text' ? [...(out.text_track || []), ...(out.caption_lines || [])] : out[fields[name]] || [];
          const ids = new Set(shown.map(c => c.id));
          for (const clip of p[key] || []) if (ids.has(clip.id)) out.clip_details.push({ track, id: clip.id, fields: safe(clip), keyframe_time_basis: 'source_seconds' });
        }
      }
      if (selected) {
        const liveIds = new Set(['videoClips', 'overlayClips', 'textClips', 'audioClips', 'effectClips'].flatMap(key => (p[key] || []).map(c => c.id)));
        const missing = [...selected].filter(id => !liveIds.has(id));
        if (missing.length) out.missing_clip_ids = missing;
      }
      if (projectReads.size >= 64) projectReads.delete(projectReads.keys().next().value);
      projectReads.set(readKey, revision);
      return out;
    },

    async remove_silences({ min_silence_sec = 0.6, threshold_db = -35, keep_padding_sec = 0.12, source = 'all', clip_ids } = {}) {
      const p = project(), total = exportDuration(p);
      if (!total) return { error: 'The main track is empty.' };
      const minDur = Number(min_silence_sec), noiseDb = Number(threshold_db), pad = Number(keep_padding_sec);
      if (!Number.isFinite(minDur) || minDur < 0.05 || minDur > 60 || !Number.isFinite(noiseDb) || noiseDb < -100 || noiseDb > 0 || !Number.isFinite(pad) || pad < 0 || pad > 10) return { error: 'Use min_silence_sec 0.05–60, threshold_db -100–0 and keep_padding_sec 0–10.' };
      validateSpeechSelection({ source, clip_ids });
      const res = await api.agentSilences(renderable(p), { minDur, noiseDb, source, clip_ids, requestId: ctx.requestId });
      if (ctx.isCanceled?.() || res.canceled) return { error: 'Silence analysis stopped.' };
      if (!res.ok) return { error: res.error };
      const fps = p.fps || 30;
      // Only real pauses inside selected, audible clips are removable. Outside them the
      // analysis mix is silent because nothing selected plays there (other clips, a photo,
      // silent b-roll, or pieces of a clip split by earlier cuts that now have new IDs).
      const audible = Array.isArray(res.audible) ? res.audible : null;
      const within = s => !audible ? [s] : audible.map(a => ({ start: Math.max(s.start, a.start), end: Math.min(s.end, a.end) })).filter(x => x.end > x.start);
      const padded = res.silences.flatMap(s => within({ start: s.start + pad, end: s.end - pad }));
      const ranges = padded.map(s => ({ start: Math.max(0, Math.round(s.start * fps) / fps), end: Math.min(total, Math.round(s.end * fps) / fps) }))
        .filter(s => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end - s.start >= 1 / fps - 1e-7);
      const coveredSec = audible ? audible.reduce((n, a) => n + Math.max(0, Math.min(total, a.end) - Math.max(0, a.start)), 0) : total;
      const scope = audible && coveredSec < total - 0.05 ? { analyzed_sec: r2(coveredSec), note: `Only pauses inside the ${r2(coveredSec)} s where the selected audio plays were considered; the rest of the timeline was left untouched.` } : {};
      if (!ranges.length) return { ok: true, removed_count: 0, removed_sec: 0, ...scope, note: scope.note || 'No silence long enough was found.' };
      if (cutRanges(project(), ranges, { ripple: true, reportInvalidCustom: true }) === project()) return { error: 'The range edit is blocked by a locked related track, has no editable footage, or cuts inside a transition overlap (cut outside it or remove that transition first).' };
      dispatch({ type: 'cutRanges', ranges, ripple: true });
      await ctx.settle();
      return after({ removed_count: ranges.length, removed_sec: r2(total - exportDuration(project())), source, ...scope });
    },

    async cut_range({ start_sec, end_sec }) {
      const total = exportDuration(project()), range = normalizedRange(start_sec, end_sec, total);
      if (range.error) return range;
      const ranges = [range];
      if (cutRanges(project(), ranges, { ripple: true, reportInvalidCustom: true }) === project()) return { error: 'The range edit is blocked by a locked related track or cuts inside a transition overlap (cut outside it or remove that transition first).' };
      dispatch({ type: 'cutRanges', ranges, ripple: true });
      await ctx.settle();
      return after({ removed_sec: r2(total - exportDuration(project())) });
    },

    async keep_ranges({ ranges }) {
      const total = exportDuration(project());
      if (!Array.isArray(ranges) || !ranges.length) return { error: 'Give at least one valid range.' };
      const list = ranges.map(r => normalizedRange(r.start_sec, r.end_sec, total));
      const invalid = list.find(r => r.error); if (invalid) return invalid;
      const cuts = complementRanges(list, total);
      if (cuts.length) {
        if (cutRanges(project(), cuts, { ripple: true, reportInvalidCustom: true }) === project()) return { error: 'The range edit is blocked by a locked related track or cuts inside a transition overlap (cut outside it or remove that transition first).' };
        dispatch({ type: 'cutRanges', ranges: cuts, ripple: true });
      }
      return after({ kept_ranges: list.length });
    },

    async transcribe(a = {}) {
      const start = a.start_sec === undefined ? 0 : Number(a.start_sec), end = a.end_sec === undefined ? Infinity : Number(a.end_sec);
      if (!Number.isFinite(start) || start < 0 || !(end > start) || (a.end_sec !== undefined && !Number.isFinite(end))) return { error: 'Use 0 <= start_sec < end_sec.' };
      const offset = a.offset ?? 0, limit = a.limit ?? 30;
      if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) return { error: 'offset must be nonnegative and limit from 1 to 100.' };
      const res = await speech(a);
      if (res.error) return res;
      const matches = textMatcher(a.query);
      const segments = res.segments.filter(s => s.end > start && s.start < end && matches(s.text));
      const page = segments.slice(offset, offset + limit), frame = 1 / (project().fps || 30);
      const subframe = page.reduce((count, s) => count + (s.words || []).filter(word => word.end - word.start < frame - 1e-7).length, 0);
      return { audio_revision: res.audio_revision, source: a.source || 'all', cached: res.cached, total_segments: res.segments.length,
        matched_segments: segments.length, offset, next_offset: offset + limit < segments.length ? offset + limit : null,
        segments: page, word_timing: res.segments.some(s => s.words?.length) ? 'See words timing fields; estimated timings are marked.' : 'unavailable',
        ...(subframe ? { subframe_words_on_page: subframe, timing_note: 'These recognizer intervals are shorter than a video frame. Verify against the audio before changing speech timestamps.' } : {}) };
    },

    async add_captions(a = {}) {
      const { style_id = 'cap-classic', words_per_caption = 6 } = a;
      const tpl = CAPTION_STYLES.find(t => t.id === style_id);
      if (!tpl) return { error: `Unknown style_id "${style_id}". Use one of: ${ids(CAPTION_STYLES)}.` };
      if (!Number.isInteger(words_per_caption) || words_per_caption < 1 || words_per_caption > 20) return { error: 'words_per_caption must be from 1 to 20.' };
      const res = await speech(a);
      if (res.error) return res;
      const p = project();
      const segments = prepareCaptionSegments(res.segments, words_per_caption, tpl.patch, { fps: p.fps, duration: exportDuration(p) });
      const cues = segments.map(s => ({ ...s, id: uid() }));
      dispatch({ type: 'setCaptions', style: { ...tpl.patch, template: tpl.id }, segments: cues });
      await ctx.settle();
      const ids = new Set(cues.map(c => c.id));
      const saved = project().textClips.filter(c => ids.has(c.id));
      const timing = tpl.patch.highlight?.mode === 'single' ? saved.reduce((out, cue) => {
        const plan = captionPlayback(cue, p.fps);
        out.adjusted_word_changes += plan.adjusted;
        out.phrase_fallback_cues += Number(plan.grouped);
        return out;
      }, { adjusted_word_changes: 0, phrase_fallback_cues: 0 }) : undefined;
      return after({ captions: saved.length, style: tpl.id, audio_revision: res.audio_revision, cached_transcript: res.cached,
        ...(timing ? { display_timing: timing } : {}) });
    },

    async add_text(a) {
      const { text, start_sec = 0, duration_sec = 3 } = a;
      if (!String(text || '').trim()) return { error: 'text is empty.' };
      const look = textLook(a);
      if (look.error) return look;
      const clipId = uid();
      dispatch({ type: 'addText', clipId, at: Math.max(0, Number(start_sec) || 0), patch: { ...look.patch, text: String(text), duration: Math.max(0.2, Number(duration_sec) || 3) } });
      return after({ clip_id: clipId });
    },

    async delete_clip({ clip_id }) {
      const f = findClip(clip_id);
      if (!f) return { error: `No clip with id "${clip_id}". Call get_project to see the real ids.` };
      dispatch({ type: 'delete', track: f.track, id: clip_id });
      return after();
    },

    async split_at({ time_sec, clip_id }) {
      if (clip_id === undefined) {
        const hits = videoLayout(project().videoClips).filter(l => !l.clip.gap && time_sec > l.start && time_sec < l.end);
        if (!hits.length) return { error: 'No main-track clip contains this time in its interior. Inspect the timeline and choose a point inside the clip.' };
        if (hits.length > 1) return { error: 'Two Main clips overlap here. Specify clip_id or choose a time outside the transition.', clip_ids: hits.map(l => l.clip.id) };
        clip_id = hits[0].clip.id;
      }
      const split = await extended.splitClip({ clip_id, time_sec });
      return { ...split, split_clip: clip_id, left_clip_id: clip_id, right_clip_id: split.clip_ids[1] };
    },

    async set_speed({ clip_id, speed }) {
      if (['overlay', 'audio'].includes(findClip(clip_id)?.track)) return extended.freeSpeed({ clip_id, speed });
      const f = needVideoClip(clip_id);
      if (f.error) return f;
      const sp = Number(speed);
      if (!(sp >= 0.25 && sp <= 4)) return { error: 'speed must be between 0.25 and 4.' };
      const plan = retimeVideoClip(project(), clip_id, sp);
      if (plan.error) return { error: plan.error };
      if (plan.project === project()) return after({ clip_length_sec: r2(clipLen(f.clip)), note: 'The clip already has this speed.' });
      // Compared with what dispatch planned: it also keeps the ending covered, which the bare retime does not know.
      const planned = dispatch({ type: 'retimeVideo', id: clip_id, speed: sp });
      await ctx.settle();
      if (projectRevision(project()) !== projectRevision(planned)) return { error: 'The speed edit did not reach its planned timeline mapping.' };
      return after({ clip_length_sec: r2(clipLen({ ...f.clip, speed: sp })), time_map: plan.time_map });
    },

    async set_volume({ clip_id, volume, fade_in_sec, fade_out_sec }) {
      const f = findClip(clip_id);
      const media = f && project().media.find(m => m.id === f.clip.mediaId);
      if (!f || !['video', 'overlay', 'audio'].includes(f.track) || f.clip.gap || (f.track !== 'audio' && media?.type === 'image')) return { error: `Clip "${clip_id}" has no editable audio.` };
      const patch = {};
      let carrier = null;
      if (volume !== undefined) {
        const v = Number(volume);
        if (!(v >= 0 && v <= 2)) return { error: 'volume must be between 0 and 2.' };
        patch.volume = v;
        // Volume 0 mutes. A higher volume unmutes, except a picture whose sound was detached or
        // extracted to an audio clip: that clip carries the sound, unmuting would play it twice.
        carrier = v > 0 && f.clip.muted && f.track !== 'audio' ? soundCarrier(f) : null;
        if (v === 0) patch.muted = true;
        else if (f.clip.muted && !carrier) patch.muted = false;
      }
      if (fade_in_sec !== undefined || fade_out_sec !== undefined) {
        if (fade_in_sec !== undefined) patch.fadeIn = clamp(fade_in_sec, 0, 30, 0);
        if (fade_out_sec !== undefined) patch.fadeOut = clamp(fade_out_sec, 0, 30, 0);
      }
      if (!Object.keys(patch).length) return { error: 'Give volume and / or fades.' };
      dispatch({ type: 'update', track: f.track, id: clip_id, patch });
      return after(carrier ? { muted: true, sound_clip_id: carrier.id,
        note: `Clip "${clip_id}" stays muted: its sound plays from audio clip "${carrier.id}". Set that clip's volume instead.` } : {});
    },

    async set_filter({ clip_id, filter_id }) {
      const f = needPicture(clip_id);
      if (f.error) return f;
      if (!FILTERS.some((x) => x.id === filter_id)) return { error: `Unknown filter_id "${filter_id}". Use one of: ${ids(FILTERS)}.` };
      dispatch({ type: 'update', track: f.track, id: clip_id, patch: { filter: filter_id } });
      return after();
    },

    async set_effects({ clip_id, effect_ids }) {
      const f = needPicture(clip_id);
      if (f.error) return f;
      const bad = (effect_ids || []).find((e) => !allEffects().some((x) => x.id === e));
      if (bad) return { error: `Unknown effect "${bad}". Use: ${ids(allEffects())}.` };
      dispatch({ type: 'update', track: f.track, id: clip_id, patch: { effects: effect_ids || [] } });
      return after();
    },

    async add_transition({ clip_id, type, duration_sec = 0.5 }) {
      const f = needVideoClip(clip_id);
      if (f.error) return f;
      if (project().videoClips[0].id === clip_id) return { error: 'The first clip has nothing before it. Pick a later clip.' };
      if (type !== 'none' && !allTransitions().some((x) => x.id === type)) return { error: `Unknown transition "${type}". Use none or one of: ${ids(allTransitions())}.` };
      const transition = type === 'none' ? null : { type, duration: Math.min(2, Math.max(0.2, Number(duration_sec) || 0.5)) };
      const plan = retimeTransition(project(), clip_id, transition);
      if (plan.error) return { error: plan.error };
      const planned = dispatch({ type: 'retimeTransition', id: clip_id, transition });
      await ctx.settle();
      if (projectRevision(project()) !== projectRevision(planned)) return { error: 'The transition edit did not reach its planned timeline mapping.' };
      return after({ time_map: plan.time_map, note: 'Speech and free-track cues follow the mapped timeline clock; detached audio stays with its picture.' });
    },

    async set_aspect_ratio({ ratio }) {
      if (!RATIOS[ratio]) return { error: `Unknown ratio "${ratio}". Use one of: ${Object.keys(RATIOS).join(', ')}.` };
      const p = project();
      dispatch({ type: 'setProject', patch: { ratio, ratioLocked: true, ...sizeFor(ratio, p.resolution) } });
      return after({ size: `${sizeFor(ratio, p.resolution).width}x${sizeFor(ratio, p.resolution).height}` });
    },

    async zoom({ start_sec, end_sec, scale = 1.3, style = 'cut', ramp_sec = 0.4, focus_x = 0.5, focus_y = 0.45 }) {
      const a = num(start_sec, 'start_sec');
      const b = num(end_sec, 'end_sec');
      if (a.error || b.error) return a.error ? a : b;
      if (b - a < 0.1) return { error: 'The zoom range must last at least 0.1 s.' };
      const clampN = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);
      const s = clampN(scale, 1.05, 3, 1.3);
      const fx = clampN(focus_x, 0, 1, 0.5);
      const fy = clampN(focus_y, 0, 1, 0.45);
      const smooth = style === 'smooth';
      const p = project();
      const eps = 1 / (p.fps || 30);
      const hits = videoLayout(p.videoClips).filter((l) => !l.clip.gap && l.end > a + 0.05 && l.start < b - 0.05);
      if (!hits.length) return { error: `No main-track clip plays between ${a}s and ${b}s.` };
      for (const l of hits) {
        const c = l.clip;
        const len = l.end - l.start;
        const la = Math.max(0, a - l.start);
        const lb = Math.min(len, b - l.start);
        // Local times and whether the picture is zoomed there: a one-frame jump for "cut", ramps for "smooth".
        const r = Math.min(clampN(ramp_sec, 0.05, 5, 0.4), (lb - la) / 2);
        const marks = smooth
          ? [[la, false], [la + r, true, 'spring'], [lb - r, true], [lb, false, 'inout']]
          : [...(la - eps >= 0 ? [[la - eps, false]] : []), [la, true], [lb, true], ...(lb + eps <= len ? [[lb + eps, false]] : [])];
        // Zoom about the focus point, so that point stays where it is on screen.
        const values = marks.map(([lt, zoomed, e]) => {
          const v = baseAt(c, lt);
          return [lt, zoomed ? { scale: v.scale * s, x: s * v.x + (fx - 0.5) * (1 - s), y: s * v.y + (fy - 0.5) * (1 - s) } : v, e];
        });
        const keyframes = { ...(c.keyframes || {}) };
        for (const prop of ['scale', 'x', 'y']) {
          const pairs = values.map(([lt, v, e]) => [lt, v[prop], e]);
          // x / y only need keyframes when they move.
          if (prop !== 'scale' && !hasKeys(c, prop) && pairs.every(([, v]) => Math.abs(v - pairs[0][1]) < 1e-6)) continue;
          keyframes[prop] = putKeys(keyframes[prop], c, pairs);
        }
        dispatch({ type: 'update', track: 'video', id: c.id, patch: { keyframes } });
      }
      return after({ zoomed_clips: hits.map((l) => l.clip.id), scale: s, style: smooth ? 'smooth' : 'cut' });
    },

    async set_transform({ clip_id, fit, focus_x, focus_y, scale, x, y, rotation, opacity }) {
      if ([fit, focus_x, focus_y, scale, x, y, rotation, opacity].every(v => v == null)) return { error: 'Specify the framing, position, scale, rotation or opacity to change.' };
      const f = needPicture(clip_id);
      if (f.error) return f;
      const t = { ...transformOf(f.clip) };
      const keyframes = { ...(f.clip.keyframes || {}) };
      const patch = {};
      if (fit !== undefined || focus_x !== undefined || focus_y !== undefined) {
        const mode = fit ?? 'fill', fx = focus_x === undefined ? 0.5 : focus_x, fy = focus_y === undefined ? 0.5 : focus_y;
        if (!['fill', 'fit'].includes(mode)) return { error: 'fit must be fill or fit.' };
        if (![fx, fy].every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1)) return { error: 'focus_x/y must be source coordinates between 0 and 1.' };
        const m = project().media.find(media => media.id === f.clip.mediaId);
        if (!m?.width || !m?.height) return { error: 'Source dimensions are unavailable for framing.' };
        const framed = framingPatch(f.clip, m, project().width, project().height, mode, fx, fy);
        patch.crop = framed.crop;
        Object.assign(t, framed.transform);
        for (const key of ['scale', 'x', 'y', 'rot']) delete keyframes[key];
      }
      const set = (name, v, lo, hi) => {
        if (v === undefined || v === null) return null;
        const n = Number(v);
        if (!Number.isFinite(n) || n < lo || n > hi) return `${name} must be between ${lo} and ${hi}.`;
        delete keyframes[PROP[name]];
        if (name === 'opacity') patch.opacity = n;
        else t[PROP[name]] = n;
        return null;
      };
      const err = set('scale', scale, 0.05, 10) || set('x', x, -2, 2) || set('y', y, -2, 2) || set('rotation', rotation, -360, 360) || set('opacity', opacity, 0, 1);
      if (err) return { error: err };
      dispatch({ type: 'update', track: f.track, id: clip_id, patch: { ...patch, transform: t, keyframes } });
      return after();
    },

    async add_keyframes({ clip_id, property, easing, keyframes: keys }) {
      const f = needPicture(clip_id, 'add_keyframes');
      if (f.error) return f;
      const prop = PROP[property];
      if (!prop) return { error: 'property must be scale, x, y, rotation or opacity.' };
      const badEase = [easing, ...(keys || []).map((k) => k.easing)].find((e) => e !== undefined && e !== null && !KEY_EASINGS.includes(e));
      if (badEase !== undefined) return { error: `easing must be one of: ${KEY_EASINGS.join(', ')}.` };
      const pairs = (keys || []).map((k) => [Number(k.time_sec) - f.start, Number(k.value), k.easing ?? easing]).filter(([lt, v]) => Number.isFinite(lt) && Number.isFinite(v));
      if (!pairs.length) return { error: 'Give at least one keyframe with time_sec and value.' };
      const outside = pairs.find(([lt]) => lt < -0.01 || lt > f.len + 0.01);
      if (outside) {
        // Times counted from the clip's start instead of the timeline: say how to convert them.
        const fromClipStart = f.start > 0.01 && pairs.every(([lt]) => lt + f.start >= -0.01 && lt + f.start <= f.len + 0.01);
        return { error: `A keyframe at ${r2(outside[0] + f.start)}s is outside the clip (${r2(f.start)}s to ${r2(f.start + f.len)}s). time_sec is timeline time${fromClipStart ? `; these times fit if counted from the clip's start, so add ${r2(f.start)}s to each` : ''}.` };
      }
      const list = putKeys(f.clip.keyframes?.[prop], f.clip, pairs.map(([lt, v, e]) => [Math.min(f.len, Math.max(0, lt)), v, e]));
      const keyframes = { ...(f.clip.keyframes || {}), [prop]: list };
      dispatch({ type: 'update', track: f.track, id: clip_id, patch: { keyframes } });
      return after({ keyframes: list.length, motion: clipMotion(f, { ...f.clip, keyframes }) });
    },

    async set_animation({ clip_id, in: inId, in_duration_sec = 0.5, out: outId, out_duration_sec = 0.5, combo }) {
      const f = needPicture(clip_id, 'set_animation');
      if (f.error) return f;
      const anim = { ...(f.clip.anim || {}) };
      const pick = (kind, id, dur) => {
        if (id === undefined || id === null || id === '') return null;
        if (id === 'none') {
          delete anim[kind];
          return null;
        }
        const type = matchName(id, ANIMATIONS[kind]);
        if (!type) return `Unknown ${kind} animation "${id}". Use one of: ${ids(ANIMATIONS[kind])}.`;
        anim[kind] = kind === 'combo' ? { type } : { type, duration: Math.min(5, Math.max(0.1, Number(dur) || 0.5)) };
        if (kind === 'combo') {
          delete anim.in;
          delete anim.out;
        } else delete anim.combo;
        return null;
      };
      const err = pick('in', inId, in_duration_sec) || pick('out', outId, out_duration_sec) || pick('combo', combo);
      if (err) return { error: err };
      dispatch({ type: 'update', track: f.track, id: clip_id, patch: { anim } });
      return after({ animation: Object.fromEntries(Object.entries(anim).map(([k, v]) => [k, v.type])) });
    },

    async add_media({ media_id, media_name, as, start_sec, main_index, source_in_sec, source_out_sec, duration_sec, muted, audio_role, fit }) {
      const p = project();
      if (!media_id && !String(media_name || '').trim()) return { error: 'Provide media_id or an unambiguous media_name.' };
      const q = String(media_name || '').toLowerCase();
      const exact = p.media.filter(m => String(m.name || '').toLowerCase() === q);
      const matches = media_id ? p.media.filter(m => m.id === media_id) : exact.length ? exact : p.media.filter(m => textMatcher(q)(m.name));
      if (matches.length !== 1) return { error: matches.length ? `Media name is ambiguous. Use media_id: ${matches.map(m => `${m.id} (${m.name})`).join(', ')}.` : 'No matching library media. Read get_project scope media for exact IDs.' };
      const m = matches[0];
      if (m.missing) return { error: 'Relink this missing library source before placing it.' };
      as ??= m.type === 'audio' ? 'audio' : m.graphic ? 'overlay' : 'main';
      if (!['main','overlay','audio'].includes(as) || (as === 'audio' ? !(m.type === 'audio' || (m.type === 'video' && m.hasAudio)) : m.type === 'audio')) {
        return { error: 'Use main/overlay for pictures or audio for an audio file or video with sound.' };
      }
      if (m.graphic && as !== 'overlay') return { error: 'Motion graphics belong on the overlay track.' };
      if (audio_role !== undefined && (as !== 'audio' || !AUDIO_ROLE_PARAM.enum.includes(audio_role))) return { error: 'For as audio, audio_role must be narration, music or other.' };
      if (muted !== undefined && (typeof muted !== 'boolean' || as === 'audio' || m.type !== 'video')) return { error: 'Use muted only for main or overlay video.' };
      if (start_sec !== undefined && (!Number.isFinite(start_sec) || start_sec < 0 || (as === 'main' && (start_sec !== 0 || p.videoClips.length)))) return { error: 'Use nonnegative start_sec for overlay/audio only. Main uses main_index.' };
      if (main_index !== undefined && (as !== 'main' || !Number.isInteger(main_index) || main_index < 0 || main_index > p.videoClips.length)) return { error: 'Use a valid main_index from 0 to ' + p.videoClips.length + ' for Main only.' };
      if (source_out_sec !== undefined && duration_sec !== undefined) return { error: 'Choose either source_out_sec or duration_sec.' };
      if (m.type === 'image' && (source_in_sec !== undefined || source_out_sec !== undefined)) return { error: 'Still images use duration_sec only.' };
      let source_in, source_out;
      if (source_in_sec !== undefined || source_out_sec !== undefined || duration_sec !== undefined) {
        source_in = source_in_sec ?? 0;
        source_out = duration_sec !== undefined ? source_in + duration_sec : source_out_sec ?? m.duration;
        if (![source_in, source_out].every(Number.isFinite) || source_in < 0 || source_out - source_in < 1 / (p.fps || 30) - 1e-6 ||
          (m.type !== 'image' && (!Number.isFinite(m.duration) || source_out > m.duration + 1e-6))) {
          return { error: 'Use at least one project frame within the source duration (' + m.duration + 's), starting at or after 0.' };
        }
        if (m.type !== 'image') source_out = Math.min(source_out, m.duration);
      }
      const placed = await place(m, { as, start_sec, main_index, name: m.name, source_in, source_out, muted, audio_role });
      if (!placed.error && as !== 'audio' && fit !== undefined && fit !== 'fill') {
        placed.note = 'Insertion fills the canvas. To keep the whole picture, call set_transform with the new clip_id and fit "fit".';
      }
      return placed;
    },

    async search_sounds({ kind, query, provider, licenses = 'cc0' }) {
      const lib = { music: 'music', sfx: 'sfx', meme: 'trolls', memes: 'trolls', troll: 'trolls', trolls: 'trolls' }[String(kind || '').toLowerCase()];
      if (!lib) return { error: 'kind must be "music", "sfx" or "meme".' };
      const res = await api.mediaSearch({ requestId: ctx.requestId, kind: lib, provider, licenses, q: String(query || ''), category: '', page: 1 });
      if (res.error) return { error: res.error };
      const sounds = (res.results || []).slice(0, 12).map((it) => ({
        sound_id: keep('s', { item: it, role: lib === 'music' ? 'music' : 'other' }), title: it.title, duration_sec: it.duration ? r2(it.duration) : undefined, by: it.creator,
        license: it.licenseName || it.license, source: it.landing, ...(it.license === 'by' ? { needs_credit: true } : {}),
      }));
      return sounds.length ? { sounds } : { sounds, note: 'Nothing found; try other or simpler English words.' };
    },

    async add_sound({ sound_id, start_sec = 0, duration_sec, volume = 1, fade_in_sec = 0, fade_out_sec = 0 }) {
      if (start_sec < 0 || (duration_sec !== undefined && !(duration_sec > 0))) return { error: 'Use a nonnegative start_sec and a positive duration_sec.' };
      const { item, role } = found.get(sound_id) || {};
      if (!item || !String(sound_id).startsWith('s')) return { error: `Unknown sound_id "${sound_id}". Use an id from search_sounds.` };
      const res = await api.mediaSourceAdd(item, { requestId: ctx.requestId });
      if (res.error) return { error: res.error };
      const mix = { volume: clamp(volume, 0, 2, 1), fadeIn: clamp(fade_in_sec, 0, 30, 0), fadeOut: clamp(fade_out_sec, 0, 30, 0) };
      const added = await place(addProbed(res), { start_sec, name: item.title, audio_role: role, mix,
        ...(duration_sec !== undefined ? { source_in: 0, source_out: Math.min(res.duration, duration_sec) } : {}) });
      if (added.error) return added;
      return after({ ...added, ...(res.credit?.license === 'by' ? { publication_credit: res.credit.line } : {}) });
    },

    async list_voices() {
      const st = await api.ttsStatus();
      const fallback = defaultSpeech(st);
      // The user's default (Settings > Voice), or the automatic order when none is chosen or it is not set up.
      const out = { default_engine: fallback.engine === 'eleven' ? 'elevenlabs' : fallback.engine, default_voice: fallback.voice || null, default_from: fallback.from,
        ...(fallback.note ? { default_note: fallback.note } : {}),
        extensions: extensionEnginesOf(st).map((entry) => ({ engine: entry.id, name: entry.name, available: entry.available, error: entry.error,
          voices: entry.voices.map((v) => ({ voice_id: v.id, name: v.name, language: v.language, style_required: v.styleRequired, description: v.description })), supports_style: entry.supportsStyle, supports_speed: entry.supportsSpeed })),
        gemini: st.geminiKey ? { models: st.gemini?.models || [], default_voice: st.gemini?.defaultVoice || 'Kore',
          voices: (st.gemini?.voices || []).map((v) => ({ voice_id: v.id, name: v.name, delivery: v.style })),
          language: 'Detected from the spoken text. Put accent and pacing instructions in style.' }
          : 'Add a Gemini TTS key in Settings > API keys > Google Gemini (Voice generation).' };
      if (st.elevenKey) {
        const ev = await api.ttsElevenVoices({ requestId: ctx.requestId });
        out.elevenlabs = ev.error ? { error: ev.error } : (ev.voices || []).slice(0, 30).map((v) => ({ voice_id: v.id, name: v.name, ...(v.labels ? { labels: v.labels } : {}) }));
      } else out.elevenlabs = 'No ElevenLabs key saved.';
      return out;
    },

    async add_voiceover({ text, voice_id, engine, model, style, start_sec = 0, speed = 1, volume = 1 }) {
      if (!String(text || '').trim()) return { error: 'text is empty.' };
      const st = await api.ttsStatus();
      const fallback = defaultSpeech(st);
      const chosen = engine || fallback.engine;
      if (!chosen) return { error: 'No speech engine is set up. Install and enable an extension, or add a Gemini or ElevenLabs key in Settings.' };
      const normalized = resolveSpeechEngine(st, chosen);
      if (!usableEngines(st)[normalized]) return { error: engineProblem(st, normalized) };
      const voices = engineVoices(st, normalized);
      const voiceId = voice_id || (normalized === fallback.engine && fallback.voice) || (normalized === 'gemini' ? st.gemini?.defaultVoice || 'Kore' : voices[0]?.id);
      if (normalized !== 'eleven' && !voices.some((v) => v.id === voiceId)) return { error: `Voice ${voiceId} is unavailable in ${voiceEngineName(st, normalized)}. Choose a voice from list_voices.` };
      if (voices.find((v) => v.id === voiceId)?.styleRequired && !String(style || '').trim()) return { error: `${voiceId} requires style: describe the voice, then retry.` };
      if (normalized === 'eleven' && !voiceId) return { error: 'Pick an ElevenLabs voice_id from list_voices.' };
      const res = await api.ttsSpeak({ ...(ctx.requestId ? { requestId: ctx.requestId } : {}), engine: normalized, voiceId, voiceName: voiceId, text: String(text), speed: Number(speed) || 1, model, style });
      if (res.error) return speechFailure(res, model);
      const added = await place(addProbed({ ...res, origin: 'tts' }), { start_sec, name: res.name, mix: { volume: clamp(volume, 0, 2, 1) } });
      if (added.error) return added;
      return after({ ...added, ...speechWaitNote(res) });
    },

    async add_narration({ lines, voice_id, model, style, start_sec = 0, gap_sec = 0.3, volume = 1 } = {}) {
      if (!api.ttsSpeakLines) return { error: 'add_narration requires an updated ClipCraft; use add_voiceover per line.' };
      const list = (Array.isArray(lines) ? lines : []).map((l) => (typeof l === 'string' ? { text: l } : l || {}));
      if (list.length < 2) return { error: 'Give at least two lines; use add_voiceover for one.' };
      if (list.some((l) => !String(l.text || '').trim())) return { error: 'Every line needs text.' };
      const st = await api.ttsStatus();
      if (!st.geminiKey) return { error: 'add_narration uses Gemini TTS, which has no key in Settings > API keys > Google Gemini (Voice generation). Use add_voiceover per line with an available engine from list_voices.' };
      // add_narration is Gemini only: a different default chosen in Settings wins.
      const fallback = defaultSpeech(st);
      if (fallback.from === 'settings' && fallback.engine !== 'gemini') return { error: `The user's default voice (Settings > Voice) is ${voiceEngineName(st, fallback.engine)}. Speak each line with add_voiceover (it uses that default); use Gemini only if the user asks for it.` };
      const res = await api.ttsSpeakLines({ ...(ctx.requestId ? { requestId: ctx.requestId } : {}), lines: list.map((l) => String(l.text).trim()), voiceId: voice_id || (fallback.engine === 'gemini' ? fallback.voice : undefined), model, style });
      if (res.error) return speechFailure(res, model);
      const gap = clamp(gap_sec, 0, 10, 0.3), clips = [];
      let at = Math.max(0, Number(start_sec) || 0);
      for (let i = 0; i < res.items.length; i++) {
        const want = Number(list[i].start_sec);
        if (Number.isFinite(want) && want >= 0) at = want;
        const added = await place(addProbed(res.items[i]), { start_sec: at, name: res.items[i].name, mix: { volume: clamp(volume, 0, 2, 1) } });
        if (added.error) {
          // The earlier lines are on the timeline: say so, so a retry sends only the lines still missing.
          const remaining = list.slice(i).map((l, k) => ({ line: i + k + 1, text: String(l.text).trim() }));
          if (!clips.length) return { ...added, remaining_lines: remaining };
          const { ok: _ok, ...placed } = await after({ clips, requests: res.requests });
          return { ...placed, error: `${added.error} Lines 1–${i} were placed (placed_clip_ids); lines ${i + 1}–${list.length} were not. Do not repeat this call unchanged: retry only the remaining lines (add_voiceover for a single line) with retry_of.`,
            changed: true, partial: true, placed_clip_ids: clips.map((c) => c.clip_id), remaining_lines: remaining };
        }
        const len = res.items[i].duration || 0;
        clips.push({ clip_id: added.clip_id, start_sec: r2(at), length_sec: r2(len), text: String(list[i].text).slice(0, 40) });
        at += len + gap;
      }
      await ctx.settle();
      return after({ clips, requests: res.requests, ...(res.mode === 'per_line' ? { note: 'The voice ran lines together, so each line was spoken on its own request.' } : {}), ...speechWaitNote(res) });
    },

    async generate_image(args) {
      if (!api.agentGenerateImage) return { error: 'Image generation requires an updated ClipCraft with Codex SDK selected.' };
      const scene = prepareImageScene(args);
      if (scene.error) return scene;
      const batchId = uid();
      const off = api.onAgentImageProgress?.(progress => {
        if (progress.requestId === ctx.requestId && progress.batchId === batchId) ctx.onImageProgress?.(progress);
      });
      try {
        const res = await api.agentGenerateImage({ requestId: ctx.requestId, batchId, ...scene.request });
        return await insertImageScene(scene, res);
      } finally { off?.(); }
    },

    async search_stock({ kind = 'video', query, provider, licenses = 'cc0' }) {
      const k = String(kind).toLowerCase().startsWith('p') ? 'photo' : 'video';
      const res = await api.mediaSearch({ requestId: ctx.requestId, kind: k, provider, licenses, q: String(query || '') });
      if (res.error) return { error: res.error };
      const items = (res.results || []).slice(0, 10).map((it) => ({
        license: it.licenseName || it.license || 'Unknown', source: it.landing || it.pageURL, ...(it.license === 'by' ? { needs_credit: true } : {}),
        stock_id: keep(k === 'video' ? 'v' : 'p', it), tags: it.tags, ...(it.duration ? { duration_sec: it.duration } : {}), size: `${it.width}x${it.height}`,
      }));
      return items.length ? { items } : { items, note: 'Nothing found; try other English words.' };
    },

    async add_stock({ stock_id, as = 'overlay', start_sec = 0, duration_sec, main_index }) {
      if (!['main','overlay'].includes(as) || start_sec < 0 || (as === 'main' && start_sec !== 0) ||
          (main_index !== undefined && (as !== 'main' || !Number.isInteger(main_index) || main_index < 0 || main_index > project().videoClips.length))) {
        return { error: 'Place stock as overlay at nonnegative start_sec or main at a valid main_index.' };
      }
      if (duration_sec !== undefined && !(duration_sec > 0)) return { error: 'Use a positive duration_sec.' };
      const item = found.get(stock_id);
      if (!item || !/^[vp]/.test(String(stock_id))) return { error: `Unknown stock_id "${stock_id}". Use an id from search_stock.` };
      const res = await api.mediaSourceAdd(item, { requestId: ctx.requestId });
      if (res.error) return { error: res.error };
      const length = duration_sec === undefined || res.type === 'image' ? duration_sec : Math.min(res.duration, duration_sec);
      const added = await place(addProbed(res), { as, start_sec, main_index, name: res.name,
        ...(duration_sec !== undefined ? { source_in: 0, source_out: length } : {}) });
      if (added.error) return added;
      return after({ ...added, ...(length < duration_sec ? { note: 'The source ends before the requested length.' } : {}),
        ...(res.credit?.license === 'by' ? { publication_credit: res.credit.line } : {}) });
    },

    async list_options({ what }) {
      const named = (list) => list.map((x) => (x.name && x.name !== x.id ? `${x.id} (${x.name})` : x.id));
      const lists = {
        media_sources: async () => (await api.mediaSources()).map(({id,name,kinds,configured}) => ({id,name,kinds,configured})),
        text_templates: () => named(TEXT_TEMPLATES),
        caption_styles: () => named(CAPTION_STYLES),
        fonts: () => ctx.fontIds?.() || ['montserrat', 'poppins', 'anton', 'bebas', 'cairo', 'tajawal', 'almarai', 'amiri'],
        text_animations: () => ({ anim_in: ANIM_IN.map((x) => x.id), anim_out: ANIM_OUT.map((x) => x.id), anim_loop: ANIM_LOOP.map((x) => x.id) }),
        text_effects: () => TEXT_EFFECTS.map((x) => x.id),
        highlights: () => HIGHLIGHTS.map((x) => x.id),
        bubbles: () => BUBBLES.map((x) => x.id),
        filters: () => named(FILTERS),
        effects: () => named(allEffects()),
        transitions: () => named(allTransitions()),
        clip_animations: () => ({ in: ANIMATIONS.in.map((x) => x.id), out: ANIMATIONS.out.map((x) => x.id), combo: ANIMATIONS.combo.map((x) => x.id) }),
        blend_modes: () => BLEND_MODES.map((b) => b.id),
      };
      const fn = lists[String(what || '').toLowerCase()];
      if (!fn) return { error: `what must be one of: ${Object.keys(lists).join(', ')}.` };
      return { [what]: await fn() };
    },

    async edit_text(a) {
      if (a.clip_id === 'captions') return restyleCaptions(a);
      if (a.range !== undefined) return { error: 'range applies only with clip_id "captions".' };
      const f = findClip(a.clip_id);
      if (!f || f.track !== 'text') return { error: `No text clip with id "${a.clip_id}". Call get_project to see the real ids.` };
      const look = textLook(a, f.clip);
      if (look.error) return look;
      const patch = { ...look.patch };
      if (a.text !== undefined) {
        if (!String(a.text).trim()) return { error: 'text is empty; use delete_clip to remove a text.' };
        patch.text = String(a.text);
      }
      if (a.start_sec !== undefined) patch.start = Math.max(0, Number(a.start_sec) || 0);
      if (a.duration_sec !== undefined) patch.duration = Math.max(0.2, Number(a.duration_sec) || 0.2);
      dispatch({ type: 'update', track: 'text', id: f.clip.id, patch });
      return after();
    },

    async add_effect({ effect_id, start_sec, duration_sec = 3 }) {
      if (!allEffects().some((x) => x.id === effect_id)) return { error: `Unknown effect "${effect_id}". Use one of: ${ids(allEffects())}.` };
      const clipId = uid();
      dispatch({ type: 'addEffectClip', clipId, fx: effect_id, at: Math.max(0, Number(start_sec) || 0), duration: Math.max(0.2, Number(duration_sec) || 3) });
      return after({ clip_id: clipId });
    },

    async move_clip({ clip_id, to_index, start_sec }) {
      const f = findClip(clip_id);
      if (!f) return { error: `No clip with id "${clip_id}". Call get_project to see the real ids.` };
      if (f.track === 'video') {
        const i = Number(to_index);
        if (start_sec !== undefined || !Number.isInteger(i) || i < 0 || i >= project().videoClips.length) return { error: 'Use only to_index (0 to ' + (project().videoClips.length - 1) + ') to reorder Main.' };
        dispatch({ type: 'moveVideo', id: clip_id, toIndex: i });
      } else {
        if (to_index !== undefined || !Number.isFinite(start_sec) || start_sec < 0) return { error: 'Use only a nonnegative start_sec to move a free-track clip.' };
        dispatch({ type: 'update', track: f.track, id: clip_id, patch: { start: start_sec } });
      }
      return after();
    },

    async trim_clip({ clip_id, start_sec, end_sec }) {
      if (start_sec === undefined && end_sec === undefined) return { error: 'Supply timeline start_sec or end_sec to trim a clip.' };
      const selected = findClip(clip_id);
      if (!selected || selected.clip.gap) return { error: `No clip with id "${clip_id}". Call get_project to see the real ids.` };
      const p = project();
      // As with the audio handle, a mic linked to Main trims the picture.
      // The supplied times belong to the mic, which may have a sync offset.
      const partner = selected.track === 'audio' && findLinkPartner(p, selected.clip);
      const f = partner?.track === 'video' ? partner : selected;
      const offset = f === selected ? 0 : selected.clip.linkOff || 0;
      const c = f.clip;
      const start = f.track === 'video' ? videoLayout(p.videoClips).find((l) => l.clip.id === c.id).start : c.start;
      const end = start + (f.track === 'video' || f.track === 'overlay' || f.track === 'audio' ? clipLen(c) : c.duration);
      const ns = start_sec === undefined ? start : Number(start_sec) - offset;
      const ne = end_sec === undefined ? end : Number(end_sec) - offset;
      if (!Number.isFinite(ns) || !Number.isFinite(ne) || ns < -1e-9 || ns + offset < -1e-9 || !validEditLength(ne - ns)) return { error: 'The new end must be at least 0.1 s after the new start.' };
      let patch;
      if (f.track === 'text' || f.track === 'effect') patch = { start: Math.max(0, ns), duration: ne - Math.max(0, ns) };
      else {
        // Media: move the source in / out points (speed-scaled for picture clips).
        const sp = c.speed || 1;
        const m = p.media.find((x) => x.id === c.mediaId);
        const max = m?.type === 'image' ? Infinity : m?.duration ?? c.out;
        const inP = c.in + (ns - start) * sp;
        const outP = c.out + (ne - end) * sp;
        if (inP < -1e-3) return { error: `The clip cannot start earlier: its source begins ${r2((start - ns) - c.in / sp)} s later than asked.` };
        if (outP > max + 1e-3) return { error: `The clip cannot end later: its source runs out at ${r2(end + offset + (max - c.out) / sp)} s.` };
        patch = { in: Math.max(0, inP), out: Math.min(max, outP), ...(f.track === 'video' ? {} : { start: Math.max(0, ns) }) };
      }
      const timing = trimTimingPatch(f.track, c, patch);
      if (!timing) return { error: 'This trim would remove every timed word. Keep part of the caption or delete the cue.' };
      dispatch({ type: 'update', track: f.track, id: c.id, patch: { ...patch, ...timing }, trimWindow: true });
      return after();
    },

    async clip_tools({ clip_id, action, start_sec = 0, main_index, layer, partner_clip_id, time_sec, duration_sec }) {
      if (['reverse', 'freeze', 'set_layer', 'link', 'unlink'].includes(action)) return extended.clipOperation({ clip_id, action, layer, partner_clip_id, time_sec, duration_sec });
      const f = findClip(clip_id);
      if (!f || f.clip.gap) return { error: `No clip with id "${clip_id}". Call get_project to see the real ids.` };
      const newId = uid();
      switch (action) {
        case 'duplicate':
          if (f.track === 'effect' && !project().effectClips.some((x) => x.id === clip_id)) return { error: 'This effect is part of a clip; duplicate the clip.' };
          dispatch({ type: 'duplicate', track: f.track, id: clip_id, newId });
          return after({ new_clip_id: newId });
        case 'extract_audio':
          if (f.track !== 'video' && f.track !== 'overlay') return { error: 'Only main-track and overlay videos have sound to extract.' };
          dispatch({ type: 'extractAudio', track: f.track, id: clip_id, newId });
          await ctx.settle();
          if (!project().audioClips.some((x) => x.id === newId)) return { error: 'Nothing to extract: the clip has no sound, is already muted, or plays at another speed.' };
          return after({ audio_clip_id: newId });
        case 'to_overlay':
          if (f.track !== 'video') return { error: 'Only main-track clips can move to the overlay track.' };
          dispatch({ type: 'moveToOverlay', id: clip_id, at: Math.max(0, Number(start_sec) || 0) });
          return after();
        case 'to_main':
          if (f.track !== 'overlay') return { error: 'Only overlay clips can move to the main track.' };
          dispatch({ type: 'moveToMain', id: clip_id, index: Number.isInteger(Number(main_index)) ? Number(main_index) : undefined });
          return after();
        case 'mute':
        case 'unmute':
          if (f.track !== 'video' && f.track !== 'overlay') return { error: 'mute / unmute is for main-track and overlay videos; use set_volume for the audio track.' };
          // A clip silenced with volume 0 must be heard again after unmute.
          dispatch({ type: 'update', track: f.track, id: clip_id, patch: { muted: action === 'mute', ...(action === 'unmute' && f.clip.volume === 0 ? { volume: 1 } : {}) } });
          return after(action === 'unmute' && f.clip.volume === 0 ? { volume: 1 } : {});
        default:
          return { error: 'action must be duplicate, extract_audio, to_overlay, to_main, mute or unmute.' };
      }
    },

    async set_color({ clip_id, ...vals }) {
      const p = project();
      const targets = clip_id === 'all'
        ? [...p.videoClips.filter((c) => !c.gap).map((c) => ({ track: 'video', clip: c })), ...(p.overlayClips || []).map((c) => ({ track: 'overlay', clip: c }))]
        : [needPicture(clip_id)];
      if (targets[0]?.error) return targets[0];
      if (!targets.length) return { error: 'There are no video or photo clips.' };
      const RANGE = { brightness: [-1, 1], contrast: [0, 2], saturation: [0, 3], hue: [-180, 180], blur: [0, 20] };
      const set = {};
      for (const [k, [lo, hi]] of Object.entries(RANGE)) {
        if (vals[k] === undefined || vals[k] === null) continue;
        const n = Number(vals[k]);
        if (!Number.isFinite(n) || n < lo || n > hi) return { error: `${k} must be between ${lo} and ${hi}.` };
        set[k] = n;
      }
      if (!Object.keys(set).length) return { error: 'Give at least one of brightness, contrast, saturation, hue, blur.' };
      dispatch({ type: 'updateMany', updates: targets.map((t) => ({ track: t.track, id: t.clip.id, patch: { adjust: { ...DEFAULT_ADJUST, ...(t.clip.adjust || {}), ...set } } })) });
      return after({ clips: targets.length });
    },

    async set_compositing({ clip_id, chroma_key, key_color, key_strength, blend, crop_left, crop_top, crop_right, crop_bottom }) {
      const f = needPicture(clip_id);
      if (f.error) return f;
      const patch = {};
      if (chroma_key !== undefined || key_color !== undefined || key_strength !== undefined) {
        if (key_color !== undefined && !HEX.test(String(key_color))) return { error: 'key_color must be #rrggbb.' };
        patch.chroma = {
          ...(f.clip.chroma || {}),
          on: chroma_key === undefined ? true : !!chroma_key,
          ...(key_color !== undefined ? { color: String(key_color) } : {}),
          ...(key_strength !== undefined ? { intensity: clamp(key_strength, 0, 100, 20) } : {}),
        };
      }
      if (blend !== undefined) {
        if (!BLEND_MODES.some((b) => b.id === blend)) return { error: `blend must be one of: ${BLEND_MODES.map((b) => b.id).join(', ')}.` };
        patch.blend = blend;
      }
      const cropIn = { l: crop_left, t: crop_top, r: crop_right, b: crop_bottom };
      if (Object.values(cropIn).some((v) => v !== undefined)) {
        const next = { ...cropOf(f.clip) };
        for (const [k, v] of Object.entries(cropIn)) {
          if (v === undefined) continue;
          const n = Number(v);
          if (!Number.isFinite(n) || n < 0 || n > 90) return { error: 'crop values are percent of the source, 0 to 90.' };
          next[k] = n / 100;
        }
        if (next.l + next.r > .95 + 1e-9 || next.t + next.b > .95 + 1e-9) {
          return { error: 'Leave at least 5% of the picture on each axis. Include the opposite crop edge if you need to reset it.' };
        }
        patch.crop = cropOf({ crop: next });
      }
      if (!Object.keys(patch).length) return { error: 'Give chroma_key / key_color / key_strength, blend and / or crop_*.' };
      dispatch({ type: 'update', track: f.track, id: clip_id, patch });
      return after();
    },

    async set_project({ background, resolution, fps, name }) {
      const p = project();
      const patch = {};
      if (background !== undefined) {
        if (!HEX.test(String(background))) return { error: 'background must be #rrggbb.' };
        patch.background = String(background);
      }
      if (resolution !== undefined) {
        const r = Number(resolution);
        if (![480, 720, 1080, 1440, 2160].includes(r)) return { error: 'resolution must be 480, 720, 1080, 1440 or 2160.' };
        Object.assign(patch, { resolution: r, ...sizeFor(p.ratio, r) });
      }
      if (fps !== undefined) {
        const r = Number(fps);
        if (![24, 25, 30, 50, 60].includes(r)) return { error: 'fps must be 24, 25, 30, 50 or 60.' };
        patch.fps = r;
      }
      if (name !== undefined && String(name).trim()) patch.name = String(name).trim().slice(0, 120);
      if (!Object.keys(patch).length) return { error: 'Nothing to change.' };
      dispatch({ type: 'setProject', patch });
      return after({ format: `${project().width}x${project().height} @ ${project().fps}fps` });
    },

    async motion_guide({ topic }) {
      const t = String(topic || '').toLowerCase().replace(/[\s-]+/g, '_');
      if (!MOTION_GUIDE[t]) return { error: `topic must be one of: ${MOTION_TOPICS.join(', ')}.` };
      return { topic: t, recipe: MOTION_GUIDE[t] };
    },

    async add_scene({ color, color2, direction = 'diagonal', duration_sec = 3, main_index }) {
      if (!HEX.test(String(color)) || (color2 !== undefined && !HEX.test(String(color2)))) return { error: 'color and color2 must be #rrggbb.' };
      if (!['horizontal', 'vertical', 'diagonal'].includes(direction)) return { error: 'direction must be horizontal, vertical or diagonal.' };
      if (!api.makeScene) return { error: 'Scenes are not available here.' };
      const p = project();
      const res = await api.makeScene({ color, color2, direction, width: p.width, height: p.height });
      if (res.error) return { error: res.error };
      const added = await place(addProbed(res), { main_index, name: res.name, source_in: 0, source_out: clamp(duration_sec, 0.2, 600, 3) });
      if (added.error) return added;
      return after({ ...added, start: added.start_sec, end: added.end_sec });
    },

    async undo() {
      if (!ctx.undoOwn) return { error: 'Undo is not available here.' };
      if (!ctx.undoOwn({ call: true })) return { error: 'Nothing of yours to undo in this request.' };
      return after();
    },

    async export_video(args = {}) {
      const result = await startDelivery(args);
      if (result.error) return result;
      const before = result.revision;
      let inspection;
      if (api.agentReviewRendered) {
        ctx.onToolProgress?.({progress:1,phase:'verify',stage:'Checking the exported video',remainingSeconds:null});
        try {
          inspection = await api.agentReviewRendered({ requestId: ctx.requestId, file: result.file, revision: before });
          if (inspection?.error || !inspection?.video || !inspection?.frames?.length) throw Error(inspection?.error || 'No decoded output evidence was returned.');
        } catch (error) { return { ...result, ok: false, completed: true, error: `The file was saved, but local output inspection did not complete: ${error.message}`, ...(ctx.isCanceled?.() ? { canceled: true } : {}), revision: before }; }
      }
      const { frames, ...output_review } = inspection || {};
      return { ...result, ...(inspection ? { frames, output_review } : { warning: 'Output metadata was verified; local decoded review is unavailable in this host.' }), artifact: { type: 'video', path: result.file, bytes: result.size, mime_type: 'video/mp4', ...result.metadata }, revision: before, ...(projectRevision(project()) !== before ? { warning: 'This file represents the earlier project revision; the live edit changed during export.' } : {}) };
    },

    async export_project_folder(args = {}) {
      return startDelivery(args, true);
    },
  };

  const readCache = new Map();
  const cachedTools = new Set(['list_options', 'motion_guide', 'edit_guide']);
  // The reducer actions the most recent run() dispatched: the exact clips a call touched, for the
  // timeline's agent trail (toolTargets.js). Kept out of the tool result, which the model reads.
  let lastActions = [];
  return {
    runImages,
    lastActions: () => lastActions,
    pendingNarrationReview: reviewTools.pendingNarrationReview,
    async run(name, args) {
      const fn = Object.hasOwn(tools, name) ? tools[name] : null;
      if (!fn) return { error: `Unknown tool "${name}".` };
      const before = project(), revision = projectRevision(before);
      const edits = mutates(name, args);
      lastActions = [];
      const invalid = name === 'edit_timeline' ? validateEditorCall({ name, args }, TOOL_DECLARATIONS) : editorArgumentError(name, args);
      if (invalid || (guardedTools.has(name) && args?.expected_revision !== undefined && args.expected_revision !== revision)) {
        return { error: invalid || 'Stale expected_revision. Read inspect_timeline or get_project and retry with the live revision.',
          status: 'blocked', changed: false, revision };
      }
      const blocked = (edits || name === 'create_project_from_template') && planApprovalBlock();
      if (blocked) { lastActions = []; return blocked; }
      const active = { revision, content: contentRevision(before), actions: [], wrote: false, validation: new WeakMap() };
      operation = edits ? active : null;
      if (edits && name !== 'undo') ctx.markCall?.(); // where this call's steps begin, for undo
      lastActions = active.actions;
      let result;
      try {
        const key = cachedTools.has(name) ? JSON.stringify([name, args || {}, revision]) : null;
        if (key && readCache.has(key)) return structuredClone(readCache.get(key));
        result = await fn(args || {});
        if (key && !result.error) {
          if (readCache.size >= 32) readCache.delete(readCache.keys().next().value);
          readCache.set(key, structuredClone(result));
        }
      } catch (e) { result = { error: e.message || String(e) }; }
      finally { operation = null; }
      // Nothing to analyse (no audible clip: an empty, silent or fully muted timeline) is an answer,
      // not a failed operation: the completion gate must not wait for a retry that cannot succeed.
      if (result?.error && NOTHING_AUDIBLE.test(result.error)) result.not_applicable = true;
      if (!edits) return result;
      if (name === 'undo' && !result.error) active.wrote = true;
      await ctx.settle();
      const now = project(), nextRevision = projectRevision(now), changed = active.wrote && revision !== nextRevision;
      if (!result.error) {
        if (active.timelineExpected && nextRevision !== active.timelineExpected) {
          // The draft's IDs and changes are not evidence of a live edit.
          return { ok: false, changed: false, status: 'blocked', before_revision: revision, revision: nextRevision,
            error: 'The timeline changed or the sequence could not be applied. Refresh before retrying.' };
        }
        const errors = active.extensionExpected ? (nextRevision === active.extensionExpected ? [] : ['The extension result changed before verification.'])
          : verifyActionResults(now, active.actions, before);
        if (errors.length) result = { ...result, error: errors.join(' ') };
      }
      const validation = changed ? active.validation.get(now) || validateAgentProject(now) : null;
      // Undo returns to a state that already existed; what was wrong with it then is not this step's doing.
      const issues = validation && name !== 'undo' ? newValidationIssues(active.validation.get(before) || validateAgentProject(before), validation, now) : [];
      if (issues.length) result = { ...result, error: `Edit validation failed: ${issues.join(' ')}` };
      return { ...result, ok: !result.error, changed, status: result.error ? 'blocked' : changed ? 'applied' : 'unchanged', before_revision: revision, revision: nextRevision,
        ...(changed && !ctx.simulating ? { changes: timelineChanges(before, now) } : {}), ...(validation ? { validation } : {}) };
    },
    // True for tools that change the project (used to decide whether there is anything to undo).
    mutates,
    requiresSuccess: (name, args) => mutates(name, args) || REQUIRED_PROOF.has(name),
  };
}
