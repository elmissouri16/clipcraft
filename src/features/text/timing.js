export const captionWords = text => String(text || '').trim().split(/\s+/u).filter(Boolean);
const compactText = text => String(text || '').normalize('NFC').replace(/\s+/gu, '');

// Caption timestamps are local to the clip. Measured times survive a crop
// and text-only corrections. Stretching a cue makes the timings estimated.
export function validWordTiming(words, duration, offset = 0) {
  return Array.isArray(words) && words.every((word, i) =>
    word && Number.isFinite(word.start) && Number.isFinite(word.end) && word.end > word.start
    && word.start >= offset && word.end <= offset + duration + 0.001
    && (!i || word.start >= words[i - 1].start));
}

// Cached/engine transcripts can contain collapsed or out-of-cue words. Keep
// the cue and wording, but use the renderer's estimated highlight timing rather
// than admitting invalid measurements to the project.
export function captionWordTiming(segment) {
  const original = segment.words ?? [];
  if (!validWordTiming(original, segment.end - segment.start, segment.start)) return { words: undefined, word_timing: 'estimated' };
  const words = original.map(word => ({ ...word,
    start: word.start - segment.start, end: word.end - segment.start,
  }));
  return { words, ...(segment.word_timing ? { word_timing: segment.word_timing } : {}) };
}

export function editWordTiming(clip, patch) {
  if (Object.hasOwn(patch, 'words') || !clip.words?.length) return patch;
  if (patch.text !== undefined && patch.text !== clip.text) {
    const before = captionWords(clip.text), after = captionWords(patch.text);
    const sameDuration = patch.duration === undefined || patch.duration === clip.duration;
    if (clip.caption && sameDuration && before.length === clip.words.length && after.length === before.length
      && validWordTiming(clip.words, clip.duration) && before.every((word, i) => word === clip.words[i].text)
      && before.filter((word, i) => word !== after[i]).length <= 1) {
      return { ...patch, words: clip.words.map((word, i) => ({ ...word, text: after[i] })) };
    }
    return { ...patch, words: undefined, word_timing: 'estimated' };
  }
  if (patch.duration !== undefined && patch.duration !== clip.duration) {
    const factor = patch.duration / clip.duration;
    return { ...patch, word_timing: 'estimated', words: clip.words.map(word => ({ ...word,
      start: word.start * factor, end: word.end * factor, timing: 'estimated',
    })) };
  }
  return patch;
}

// A subtitle preset's entrance and exit share the cue. Leave at least one frame at
// full visibility when fitting them to a short cue. Explicit inspector edits keep their durations.
export function fitSubtitlePreset(patch, duration, fps) {
  if (!patch?.template) return patch;
  const length = slot => slot?.id && slot.id !== 'none' ? Math.max(0, slot.dur || 0) : 0;
  const total = length(patch.animIn) + length(patch.animOut);
  const available = Math.max(0, duration - 1 / (fps > 0 ? fps : 30));
  if (total <= available) return patch;
  const fitted = { ...patch };
  for (const key of ['animIn', 'animOut']) {
    if (length(patch[key])) fitted[key] = { ...patch[key], dur: patch[key].dur * available / total };
  }
  return fitted;
}

export function wordDisplayMinimum(fps = 30) {
  return Math.max(.08, 2 / (fps > 0 ? fps : 30));
}

export function activeCaptionWord(times, time) {
  let active = -1;
  for (let i = 0; i < times.length && times[i].start <= time + 1e-7; i++) active = i;
  return active;
}

// Build a display schedule, keeping the stored acoustic timings available to
// caption edits and speech tools. If a cue is too dense, show its whole text.
export function captionPlayback(style, fps = 30) {
  const separate = style.caption && style.highlight?.mode === 'single';
  const stored = style.words?.length && validWordTiming(style.words, style.duration) ? style.words : null;
  const useStoredWords = separate && stored?.length && compactText(stored.map(w => w.text).join('')) === compactText(style.text);
  const labels = useStoredWords ? stored.map(w => w.text) : captionWords(style.text);
  const span = style.duration / (labels.length || 1);
  const times = stored?.length === labels.length
    ? stored : labels.map((_, i) => ({ start: i * span, end: (i + 1) * span }));
  if (!separate || !labels.length) return { labels, times, grouped: false, adjusted: 0 };
  const minimum = wordDisplayMinimum(fps);
  const first = times[0].start;
  if (labels.length === 1) {
    const start = Math.min(first, Math.max(0, style.duration - minimum));
    return { labels, times: start === first ? times : [{ ...times[0], start }], grouped: false, adjusted: Number(start !== first) };
  }
  if (style.duration - first < labels.length * minimum - 1e-7) return { labels, times, grouped: true, adjusted: 0 };
  const scheduled = [];
  let adjusted = 0;
  for (let i = 0; i < times.length; i++) {
    const word = times[i];
    const start = i === 0 ? first : Math.max(scheduled[i - 1].start + minimum,
      Math.min(word.start, style.duration - (times.length - i) * minimum));
    if (Math.abs(start - word.start) > .12) return { labels, times, grouped: true, adjusted: 0 };
    if (Math.abs(start - word.start) > 1e-7) adjusted++;
    scheduled.push({ ...word, start });
  }
  return { labels, times: scheduled, grouped: false, adjusted };
}

export function cropWordTiming(clip, from, to) {
  if (!clip.words?.length) return {};
  const words = clip.words.filter(word => word.start < to && word.end > from)
    .map(word => ({ ...word, start: Math.max(0, word.start - from), end: Math.min(to - from, word.end - from) }));
  return { words, text: words.map(word => word.text).join(' ') };
}
