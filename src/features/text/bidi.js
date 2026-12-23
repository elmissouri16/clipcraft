// Bidirectional text order for the shared text renderer: which characters of a paragraph read left to
// right and which right to left, and the visual order of the pieces on one line. Follows the Unicode
// Bidirectional Algorithm (UAX #9) for plain paragraphs: numbers, punctuation and brackets resolve from
// the text around them. Explicit embedding controls are treated as neutral. Pure: no DOM.
import { RTL_CHARS, strongDir } from './scripts.js';

const MARK = /[\p{Mn}\p{Me}\u200B-\u200D\uFE00-\uFE0F]/u;
const ARABIC = /[\u0600-\u07BF\u0860-\u08FF\uFB50-\uFDFF\uFE70-\uFEFC]/;
const BRACKETS = { '(': ')', '[': ']', '{': '}', '«': '»', '‹': '›', '⟨': '⟩', '「': '」', '『': '』' };
const CLOSERS = new Map(Object.entries(BRACKETS).map(([open, close]) => [close, open]));

function classOf(ch) {
  if (ch === '\u200E') return 'L';
  if (ch === '\u200F') return 'R';
  if (ch === '\u061C') return 'AL';
  if (/\s/.test(ch)) return ch === '\u00A0' || ch === '\u202F' ? 'CS' : 'WS';
  if (MARK.test(ch)) return 'NSM';
  if (/[0-9\u06F0-\u06F9\uFF10-\uFF19\u00B2\u00B3\u00B9\u2070-\u2079\u2080-\u2089]/.test(ch)) return 'EN';
  if (/[\u0660-\u0669\u066B\u066C]/.test(ch)) return 'AN';
  if (/[+\-\u2212\u207A\u207B]/.test(ch)) return 'ES';
  if (/[#%\u00B0\u2030\u2031\u066A\u2032\u2033]/.test(ch) || /\p{Sc}/u.test(ch)) return 'ET';
  if (/[,./:\u060C]/.test(ch)) return 'CS';
  if (RTL_CHARS.test(ch)) return ARABIC.test(ch) ? 'AL' : 'R';
  if (/[\p{L}\p{Mc}\p{Nl}]/u.test(ch)) return 'L';
  return 'ON';
}

const NEUTRAL = new Set(['WS', 'ON', 'ES', 'ET', 'CS']);
const sideOf = (c) => (c === 'L' ? 'L' : c === 'R' || c === 'AL' || c === 'EN' || c === 'AN' ? 'R' : null);

// Embedding level of every UTF-16 unit of a paragraph (even: left to right, odd: right to left).
export function bidiLevels(text, base = strongDir(text) === 'rtl' ? 1 : 0) {
  const chars = [...text], n = chars.length, e = base ? 'R' : 'L';
  const cls = chars.map(classOf);
  // W1: a mark joins the character it sits on.
  for (let i = 0; i < n; i++) if (cls[i] === 'NSM') cls[i] = i ? cls[i - 1] : e;
  // W2, W3: digits after Arabic letters are Arabic numbers; Arabic letters are right to left.
  for (let i = 0, strong = e; i < n; i++) {
    if (cls[i] === 'L' || cls[i] === 'R' || cls[i] === 'AL') strong = cls[i];
    else if (cls[i] === 'EN' && strong === 'AL') cls[i] = 'AN';
  }
  for (let i = 0; i < n; i++) if (cls[i] === 'AL') cls[i] = 'R';
  // W4: one separator between two numbers of a kind belongs to them (1,500 and 3.5).
  for (let i = 1; i < n - 1; i++) {
    const p = cls[i - 1], q = cls[i + 1];
    if (cls[i] === 'ES' && p === 'EN' && q === 'EN') cls[i] = 'EN';
    else if (cls[i] === 'CS' && p === q && (p === 'EN' || p === 'AN')) cls[i] = p;
  }
  // W5: currency and percent signs join the number beside them.
  for (let i = 0; i < n; i++) {
    if (cls[i] !== 'ET') continue;
    let j = i; while (j < n && cls[j] === 'ET') j++;
    if (cls[i - 1] === 'EN' || cls[j] === 'EN') for (let k = i; k < j; k++) cls[k] = 'EN';
    i = j - 1;
  }
  // W6, W7: what is left of them is neutral; a number after Latin text reads as Latin.
  for (let i = 0; i < n; i++) if (cls[i] === 'ES' || cls[i] === 'ET' || cls[i] === 'CS') cls[i] = 'ON';
  for (let i = 0, strong = e; i < n; i++) {
    if (cls[i] === 'L' || cls[i] === 'R') strong = cls[i];
    else if (cls[i] === 'EN' && strong === 'L') cls[i] = 'L';
  }
  // N0: a pair of brackets takes one direction, from its content and what comes before it.
  const pairs = [], open = [];
  for (let i = 0; i < n; i++) {
    if (cls[i] !== 'ON') continue;
    if (BRACKETS[chars[i]]) open.push(i);
    else if (CLOSERS.has(chars[i])) {
      for (let k = open.length - 1; k >= 0; k--) if (chars[open[k]] === CLOSERS.get(chars[i])) { pairs.push([open[k], i]); open.length = k; break; }
    }
  }
  for (const [a, b] of pairs.sort((x, y) => x[0] - y[0])) {
    let inside = null;
    for (let i = a + 1; i < b; i++) { const s = sideOf(cls[i]); if (s === e) { inside = e; break; } if (s) inside = s; }
    if (!inside) continue;
    if (inside !== e) {
      let before = e;
      for (let i = a - 1; i >= 0; i--) { const s = sideOf(cls[i]); if (s) { before = s; break; } }
      inside = before === inside ? inside : e;
    }
    cls[a] = cls[b] = inside;
  }
  // N1, N2: neutrals between two sides that agree take that side, else the paragraph's.
  for (let i = 0; i < n; i++) {
    if (!NEUTRAL.has(cls[i])) continue;
    let j = i; while (j < n && NEUTRAL.has(cls[j])) j++;
    const before = i ? sideOf(cls[i - 1]) : e, after = j < n ? sideOf(cls[j]) : e;
    const side = before === after ? before : e;
    for (let k = i; k < j; k++) cls[k] = side;
    i = j - 1;
  }
  // I1, I2: resolved classes to levels.
  const levels = new Uint8Array(text.length);
  let at = 0;
  for (let i = 0; i < n; i++) {
    const c = cls[i], level = base ? (c === 'R' ? 1 : 2) : c === 'L' ? 0 : c === 'R' ? 1 : 2;
    for (let k = 0; k < chars[i].length; k++) levels[at++] = level;
  }
  return levels;
}

// L2: the items of one line ({ level }) from logical to visual order, left to right.
export function visualOrder(items) {
  const out = [...items];
  let high = 0, low = Infinity;
  for (const { level } of out) { if (level > high) high = level; if (level % 2 && level < low) low = level; }
  for (let level = high; level >= low; level--) {
    for (let i = 0; i < out.length; i++) {
      if (out[i].level < level) continue;
      let j = i; while (j < out.length && out[j].level >= level) j++;
      out.splice(i, j - i, ...out.slice(i, j).reverse());
      i = j;
    }
  }
  return out;
}
