// Pure helpers for the folder-backed asset pack (electron/library/assets.cjs serves the manifest)
// and for the Media panel's tree (Workstream C). No React, no window — the test suite
// (tests/unit/library/test-assets.cjs) exercises this file directly.

// Assets-tab groups, in order. The pack's AUDIO is deliberately NOT here (Hamza,
// 2026-11-01): Music lives in the Audio tab's Music place and Sound FX in the Audio
// tab's Sound FX place, with the music — Assets holds the visual/other groups only.
// Characters, Icons and 3D arrived with pack 2.
export const ASSET_GROUPS = ['Transitions', 'Overlays', 'Characters', 'Icons', '3D'];

// Where a pack item goes when clicked in a library panel, as the `where` argument of
// App's addFile(path, where): audio files land on the audio lane at the playhead (addFile
// routes by media type), video and image files become overlay clips at the playhead
// (images with the default image duration, like imported photos). Must agree with
// electron/library/assets.cjs laneFor(); test-assets.cjs pins the agreement.
export const assetAddWhere = (item) => (item && (item.kind === 'video' || item.kind === 'image') ? 'overlay' : 'main');

// ---- Media tree classification ----
// Kinds come from the media registry itself (m.type). Speech and Processed are subsets
// identified by HOW the item entered the registry:
// - Speech: text-to-speech output. TTS results carry a credit whose license is 'voicestudio' ('piper' in older projects) or
//   'elevenlabs' or 'gemini' (electron tts:speak), and new ones have origin: 'tts' as well. Plain
//   voice-over RECORDINGS are the user's own microphone files, not generated speech, so
//   they stay plain Audio.
// - Processed: render outputs registered as media — Detach audio, Reverse and Stabilize.
//   App tags new renders origin: 'detach' | 'reverse' | 'stabilize'; renders made before
//   the tag existed are recognised by the render cache's file naming (<hash>-detach.wav,
//   <hash>-rev.mp4, <hash>-stab.mp4 — electron/media/detach.cjs, reverse.cjs, stabilize.cjs).
//   Voice-enhance renders are NOT media (they hang off the clip as clip.enhance), so they
//   truthfully never appear here.
export const PROCESSED_ORIGINS = ['detach', 'reverse', 'stabilize'];
const RENDER_NAME = /-(detach|rev|stab)\.[a-z0-9]+$/i;

export const isSpeechMedia = (m) => !!m && m.type === 'audio'
  && (m.origin === 'tts' || ['voicestudio', 'piper', 'elevenlabs', 'gemini'].includes(m.credit?.license));

// A motion graphic (drawn by CraftAI or from an example): transparent video with its code and inputs.
export const isGraphicMedia = (m) => !!m?.graphic;

export const isProcessedMedia = (m) => {
  if (!m) return false;
  if (PROCESSED_ORIGINS.includes(m.origin)) return true;
  const base = String(m.path || '').split(/[\\/]/).pop() || '';
  return RENDER_NAME.test(m.name || '') || RENDER_NAME.test(base);
};

// Tree nodes: 'all' | 'video' | 'audio' | 'image' | 'speech' | 'processed' | 'graphic'.
// Graphics are their own kind: they are not counted as videos.
export function mediaTreeCounts(media) {
  const c = { all: media.filter(m => m.type !== 'model').length, video: 0, audio: 0, image: 0, speech: 0, processed: 0, graphic: 0 };
  for (const m of media) {
    if (isGraphicMedia(m)) { c.graphic += 1; continue; }
    if (m.type === 'video') c.video += 1;
    else if (m.type === 'audio') c.audio += 1;
    else if (m.type === 'image') c.image += 1;
    if (isSpeechMedia(m)) c.speech += 1;
    if (isProcessedMedia(m)) c.processed += 1;
  }
  return c;
}

export function mediaTreeFilter(media, sel) {
  switch (sel) {
    case 'video': return media.filter((m) => m.type === 'video' && !isGraphicMedia(m));
    case 'graphic': return media.filter((m) => isGraphicMedia(m));
    case 'audio': return media.filter((m) => m.type === 'audio');
    case 'image': return media.filter((m) => m.type === 'image');
    case 'speech': return media.filter((m) => isSpeechMedia(m));
    case 'processed': return media.filter((m) => isProcessedMedia(m));
    default: return media.filter(m => m.type !== 'model');
  }
}
