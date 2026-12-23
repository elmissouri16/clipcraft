import { validWordTiming, wordDisplayMinimum } from './timing.js';
import { UNSPACED_CHARS, wordSegments } from './scripts.js';
// SubRip (.srt) parsing — pure module, also tested in plain Node.
//
// Handles the files real tools produce: an optional UTF-8 BOM, CRLF or LF endings, blocks
// with or without a numeric index line, timing lines with comma or dot milliseconds
// (1–3 digits), position coordinates after the end time, and multi-line cue text.
// Malformed blocks are skipped, never thrown on.

const TIME = /^(\d{1,2}):(\d{2}):(\d{2})(?:[.,](\d{1,3}))?$/;

// "00:01:02,500" | "00:01:02.5" | "01:02,500" -> seconds (float), or null.
export function parseSrtTime(value) {
  const m = TIME.exec(String(value || '').trim());
  if (!m) {
    // Some exporters drop the hours: "01:23,400" means 1 min 23.4 s. The strict regex above
    // requires three groups, so try the two-group shape explicitly.
    const short = /^(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/.exec(String(value || '').trim());
    if (!short) return null;
    const ms = short[3] ? Number(short[3].padEnd(3, '0')) : 0;
    return Number(short[1]) * 60 + Number(short[2]) + ms / 1000;
  }
  const ms = m[4] ? Number(m[4].padEnd(3, '0')) : 0;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + ms / 1000;
}

// Parses one timing line: "00:00:01,000 --> 00:00:04,000 X1:.. X2:.." -> { start, end } | null.
export function parseTimingLine(line) {
  const parts = String(line || '').split('-->');
  if (parts.length !== 2) return null;
  const start = parseSrtTime(parts[0]);
  const end = parseSrtTime(parts[1].trim().split(/\s+/)[0]);
  if (start == null || end == null || end < start) return null;
  return { start, end };
}

// Styling markup that subtitle files carry but a burned-in caption must not show: SubRip/WebVTT tags
// (<i>, <b>, <u>, <s>, <font ...>, <v Speaker>, <c.class>, <lang ..>, <ruby>/<rt>, inline <00:01.000>
// timestamps) and ASS/SSA override blocks such as {\an8} or {\i1}. Plain angle brackets in text
// ("a < b") are kept: only these tag names are removed.
const MARKUP = /<\/?(?:i|b|u|s|font|v|c|lang|ruby|rt|span)(?:[\s.][^<>]*)?>|<\d{1,2}(?::\d{2}){1,2}[.,]\d{1,3}>|\{\\[^{}]*\}/gi;
export const stripSubtitleMarkup = (line) => String(line || '').replace(MARKUP, '');

// Full file -> [{ start, end, text }] in file order, exact timings preserved. A cue is its timing line and
// the text lines after it, up to a blank line or the next cue — a timing line, or an index line followed
// by one — so files that leave out the blank line between cues still split correctly.
export function parseSRT(input) {
  const lines = String(input || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const isTiming = (l) => l != null && l.includes('-->') && !!parseTimingLine(l);
  const out = [];
  let cur = null;
  const flush = () => {
    if (cur) {
      const text = cur.lines.map((l) => stripSubtitleMarkup(l).trim()).filter(Boolean).join('\n');
      if (text) out.push({ start: cur.start, end: cur.end, text });
    }
    cur = null;
  };
  for (let k = 0; k < lines.length; k++) {
    const line = lines[k].trimEnd();
    if (isTiming(line)) { flush(); cur = { ...parseTimingLine(line), lines: [] }; continue; }
    if (!cur) continue;
    if (!line.trim()) { flush(); continue; }
    if (/^\d+$/.test(line.trim()) && isTiming(lines[k + 1]?.trimEnd())) { flush(); continue; }
    cur.lines.push(line);
  }
  flush();
  return out;
}

// Segments in the shape the store's caption actions use ({ id, start, end, text }).
export function srtSegments(input, makeId) {
  return parseSRT(input).map((s, i) => ({ ...s, id: makeId ? makeId(i) : `srt-${i}` }));
}

// Re-group caption segments so none carries more than `n` words: a longer segment is
// split into consecutive chunks of at most n words where the text breaks best (captionLengths),
// each chunk timed by its measured words, or else by its word share of the original [start, end].
// Word count and order are preserved exactly; multi-line text is re-joined with single
// spaces. Text in a script written without spaces (Chinese, Japanese, Thai, ...) counts the words inside
// it (Intl.Segmenter word boundaries) and is re-joined without adding spaces. n < 1 (or unset) returns the segments untouched — the historical behaviour.
// Used for .srt imports and for auto captions alike (the engines' segments pass through
// the same regroup in App's runCaptions). Chunked pieces carry no id — callers assign
// fresh ids to the result, as both import flows already do.
// Words of a caption in reading order; `space` says whether a space separated it from the one before.
function captionTokens(text) {
  const out = [];
  for (const part of String(text || '').trim().split(/\s+/).filter(Boolean)) {
    const pieces = UNSPACED_CHARS.test(part) ? wordSegments(part).filter((x) => x.trim()) : [part];
    pieces.forEach((p, k) => out.push({ text: p, space: k === 0 }));
  }
  return out;
}

// Short words that belong to the word after them (articles, prepositions, conjunctions, auxiliaries) in the
// languages of the interface and Hebrew: a caption that ends on one reads as cut off.
const LEADS_ON = new Set(`a an the of to in on at by for from with into and or but so if because as than is are was were be been
 my your his her its our their this that these those i you we they he she it who which when where not no very
 le la les un une des du de au aux et ou mais que qui en dans sur pour par avec sans ce cette ces mon ma mes ton ta tes
 son sa ses notre votre leur est sont ne pas je tu il elle nous vous ils
 el los las unos unas del al y o pero con por para sin su sus mi mis tus es se lo como muy
 في من إلى الى على عن أن ان إن أو او ثم مع كل بعد قبل هذا هذه ذلك التي الذي ما لا لم لن هو هي و يا
 של את על אל עם זה זו או כי גם לא אם הוא היא`.split(/\s+/));
const SENTENCE_END = /[.!?…؟。！？]["'”’»)\]]*$/, CLAUSE_END = /[,;:،؛—–]["'”’»)\]]*$/;
const bareWord = (text) => text.toLocaleLowerCase().replace(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu, '');

// Where to split words into captions of at most `limit` words: at the ends of sentences and clauses and at
// pauses in the speech, not after a word that leads on to the next, and without leaving one word alone.
// Returns the length of every caption. `timings` are measured word times, when known.
export function captionLengths(words, limit, timings) {
  const count = words.length, best = [0], from = [0];
  const breakCost = (i) => { // after word i
    if (i === count - 1) return 0;
    const pause = timings ? timings[i + 1].start - timings[i].end : 0;
    return (SENTENCE_END.test(words[i]) ? -3 : LEADS_ON.has(bareWord(words[i])) ? (CLAUSE_END.test(words[i]) ? 0 : 1.4) : CLAUSE_END.test(words[i]) ? -1.6 : 0)
      - (pause >= 0.6 ? 1.6 : pause >= 0.25 ? 0.8 : 0);
  };
  const costs = words.map((_, i) => breakCost(i));
  for (let end = 1; end <= count; end++) {
    best[end] = Infinity;
    for (let start = Math.max(0, end - limit); start < end; start++) {
      const size = end - start;
      // A sentence of one word ("Yes.") stands on its own; a leftover word does not.
      const whole = (start === 0 || SENTENCE_END.test(words[start - 1])) && SENTENCE_END.test(words[end - 1]);
      const cost = best[start] + 1 + ((limit - size) / limit) ** 2 * 1.5 + (size === 1 && limit > 2 && !whole ? 2.5 : 0) + costs[end - 1];
      if (cost < best[end] - 1e-9) { best[end] = cost; from[end] = start; }
    }
  }
  const lengths = [];
  for (let end = count; end > 0; end = from[end]) lengths.unshift(end - from[end]);
  return lengths;
}

export function regroupSegments(segments, n) {
  const limit = Math.floor(Number(n) || 0);
  if (limit < 1) return segments;
  const out = [];
  for (const s of segments || []) {
    const tokens = captionTokens(s.text);
    const words = tokens.map((t) => t.text);
    if (words.length <= limit) { out.push(s); continue; }
    const { id, words: originalWords, ...base } = s;
    const wordIdentity = text => String(text).normalize('NFKC').replace(/[\p{P}\p{S}]/gu, '').toLocaleLowerCase();
    const measured = Array.isArray(originalWords) && originalWords.length === words.length
      && validWordTiming(originalWords, s.end - s.start, s.start)
      && originalWords.every((w, i) => wordIdentity(w.text) === wordIdentity(words[i]));
    const span = Math.max(0, (Number(s.end) || 0) - (Number(s.start) || 0));
    // Text written without spaces has no such words to go by: it fills each caption in turn.
    const spaced = tokens.every((t) => t.space);
    const lengths = spaced ? captionLengths(words, limit, measured ? originalWords : null)
      : Array.from({ length: Math.ceil(words.length / limit) }, (_, k) => Math.min(limit, words.length - k * limit));
    let i = 0;
    for (const size of lengths) {
      const chunk = words.slice(i, i + size);
      const chunkText = tokens.slice(i, i + size).map((t, k) => (k && t.space ? ' ' : '') + t.text).join('');
      const timings = measured ? originalWords.slice(i, i + size).map((word, k) => ({ ...word, text: chunk[k] })) : null;
      out.push({
        ...base,
        start: timings ? timings[0].start : (Number(s.start) || 0) + (span * i) / words.length,
        end: timings ? timings.at(-1).end : (Number(s.start) || 0) + (span * (i + chunk.length)) / words.length,
        text: chunkText,
        ...(timings ? { words: timings } : { word_timing: 'estimated' }),
      });
      i += size;
    }
  }
  return out;
}

// Keep the acoustic timestamps when adjoining very short generated cues.
// One-word playback can then borrow display time from the neighboring words.
export function prepareCaptionSegments(segments, count, style, { fps, duration } = {}) {
  const cues = regroupSegments(segments, count);
  if (style?.highlight?.mode !== 'single' || !cues?.length) return cues;
  const minimum = wordDisplayMinimum(fps);
  const short = cue => cue.end - cue.start < minimum - 1e-7;
  const grouped = [];
  for (const cue of cues) {
    const previous = grouped.at(-1);
    const gap = previous ? cue.start - previous.end : Infinity;
    if (previous && gap >= -1e-7 && gap <= minimum && (short(previous) || short(cue))
      && captionTokens(previous.text).length + captionTokens(cue.text).length <= 20) {
      const words = [previous, cue].flatMap(item => {
        if (item.words?.length && validWordTiming(item.words, item.end - item.start, item.start)) {
          return item.words.map(word => ({ ...word, timing: word.timing || item.word_timing || 'estimated' }));
        }
        const tokens = captionTokens(item.text);
        return tokens.map(({ text }, i) => ({ text, timing: 'estimated',
          start: item.start + (item.end - item.start) * i / tokens.length,
          end: item.start + (item.end - item.start) * (i + 1) / tokens.length }));
      });
      const separator = UNSPACED_CHARS.test(previous.text.trim().at(-1) || '') && UNSPACED_CHARS.test(cue.text.trim()[0] || '') ? '' : ' ';
      grouped[grouped.length - 1] = { ...previous, end: cue.end, text: previous.text + separator + cue.text, words,
        word_timing: words.every(w => w.timing === 'measured') ? 'measured' : 'estimated' };
    } else grouped.push(cue);
  }
  return grouped.map((cue, index) => {
    if (!short(cue)) return cue;
    const end = Math.min(cue.start + minimum, grouped[index + 1]?.start ?? Infinity, duration || Infinity);
    return end > cue.end ? { ...cue, end } : cue;
  });
}
