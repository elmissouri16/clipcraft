import { clipLen, renderable, videoLayout } from '../../state/store.js';

export const AUDIO_ROLE_PARAM = { type: 'STRING', enum: ['narration', 'music', 'other'] };

export function audioRole(clip, media) {
  if (AUDIO_ROLE_PARAM.enum.includes(clip.audioRole)) return clip.audioRole;
  if (media?.origin === 'tts') return 'narration';
  const label = [clip.name, media?.name].filter(Boolean).join(' ').replace(/[_-]/g, ' ');
  if (/\b(?:narrat(?:ion|or)|voice(?:\s*over)?|speech|dialogue)\b/i.test(label)) return 'narration';
  if (/\b(?:music|soundtrack|instrumental|song)\b/i.test(label)) return 'music';
  return 'unknown';
}

export function audibleAudioRows(project) {
  const p = renderable({ videoClips: [], audioClips: [], textClips: [], ...project });
  const mediaById = new Map((p.media || []).map(m => [m.id, m]));
  const rows = [...videoLayout(p.videoClips), ...(p.overlayClips || []).map(clip => ({ clip, start: clip.start })),
    ...p.audioClips.map(clip => ({ clip, start: clip.start, standalone: true }))];
  return rows.flatMap(({ clip, start, standalone }) => {
    const media = mediaById.get(clip.mediaId);
    if (clip.gap || clip.muted || (clip.volume ?? 1) <= 0 || !(media?.hasAudio || media?.type === 'audio')) return [];
    return [{ clip, start, end: start + clipLen(clip), role: audioRole(clip, media), standalone }];
  });
}

export function speechAudioRows(rows) {
  const narration = rows.filter(row => row.role === 'narration');
  return narration.length ? narration : rows.filter(row => row.role === 'unknown' && !row.standalone);
}
