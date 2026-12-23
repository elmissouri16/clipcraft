// Real-world scripts in the shared text renderer (preview and export) and in subtitle import/export:
// wrapping text without spaces, grapheme-safe letter effects, word-level fallback for shaped scripts,
// bidi run ordering, subtitle markup, cues without blank lines and the SRT round trip.
// Usage: node tests/unit/text/test-text-scripts.mjs
import assert from 'assert/strict';
import { registerHooks } from 'module';

// render.js pulls font stylesheets in through fonts.js; Node only needs them to resolve.
registerHooks({ resolve: (spec, ctx, next) => (spec.endsWith('.css') ? { url: 'data:text/javascript,export default {}', shortCircuit: true } : next(spec, ctx)) });
const { drawTextClip } = await import('../../../src/features/text/render.js');
const { graphemes, strongDir, wordSegments } = await import('../../../src/features/text/scripts.js');
const { parseSRT, prepareCaptionSegments, regroupSegments } = await import('../../../src/features/text/subtitles.js');
const { createTextFrameState } = await import('../../../src/features/text/frameState.js');
const { activeCaptionWord, captionPlayback } = await import('../../../src/features/text/timing.js');
const { captionsToSrt } = await import('../../../src/features/agent/captionTools.js');

// A 2D context stand-in: each code point is `size` px wide (a space 0.3 size); records painted strings.
function mockCtx(size) {
  const calls = []; let tx = 0, ty = 0; const stack = [];
  const ctx = {
    font: '', letterSpacing: '0px', textBaseline: '', textAlign: '', direction: 'inherit', globalAlpha: 1, filter: 'none', fillStyle: '', strokeStyle: '',
    lineWidth: 1, lineJoin: '', miterLimit: 1, shadowColor: '', shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0, globalCompositeOperation: '',
    measureText: (s) => ({ width: [...s].length * (s === ' ' ? size * 0.3 : size) }),
    save() { stack.push([tx, ty, this.globalAlpha, this.direction]); }, restore() { [tx, ty, this.globalAlpha, this.direction] = stack.pop(); },
    translate(x, y) { tx += x; ty += y; }, rotate() {}, scale() {},
    fillText(s, x, y) { calls.push({ s, x: Math.round(tx + x), y: Math.round(ty + y), dir: this.direction }); },
    strokeText() {}, fillRect() {}, strokeRect() {}, beginPath() {}, roundRect() {}, fill() {}, stroke() {}, rect() {}, clip() {}, moveTo() {}, lineTo() {}, closePath() {}, arc() {},
    createLinearGradient: () => ({ addColorStop() {} }),
  };
  return { ctx, calls };
}
const W = 1080, H = 1920;
function paint(clip, lt = 1) {
  const { ctx, calls } = mockCtx(clip.size || 64);
  drawTextClip(ctx, { start: 0, duration: 3, size: 64, stroke: { width: 0 }, shadow: { on: false }, animIn: { id: 'none' }, animOut: { id: 'none' }, ...clip }, lt, W, H);
  const seen = new Set();
  return calls.filter((c) => { const k = `${c.s}@${c.x},${c.y}`; if (seen.has(k)) return false; seen.add(k); return true; });
}
// Words of each painted line in visual order, left to right.
const visual = (calls) => {
  const rows = new Map();
  for (const c of calls) rows.set(c.y, [...(rows.get(c.y) || []), c]);
  return [...rows.keys()].sort((a, b) => a - b).map((y) => rows.get(y).sort((a, b) => a.x - b.x).map((c) => c.s));
};

// --- Wrapping: a caption without spaces breaks into pieces that fit the frame.
{
  const ja = '今日はとても良い天気ですね、散歩に行きましょう';
  const calls = paint({ text: ja, caption: true });
  assert.ok(calls.length >= 2, 'the space-free caption wraps onto more than one line');
  assert.equal(calls.map((c) => c.s).join(''), ja, 'every character is painted once, in order');
  for (const c of calls) {
    assert.ok(c.x >= 0 && c.x + [...c.s].length * 64 <= W, `piece "${c.s}" stays inside the frame (x=${c.x})`);
    assert.ok(!/^[、。]/.test(c.s), 'punctuation never starts a line');
  }
  const url = 'https://example.com/a-very-long-path/with-no-spaces/at-all';
  const u = paint({ text: url });
  assert.equal(u.map((c) => c.s).join(''), url, 'a long URL breaks without losing characters');
  assert.ok(u.every((c) => c.x >= 0 && c.x + [...c.s].length * 64 <= W), 'URL pieces fit the frame');
  assert.deepEqual(visual(paint({ text: 'short words stay whole' })).flat(), ['short', 'words', 'stay', 'whole'], 'ordinary words are never broken');
}

// --- Letter effects split by grapheme cluster, and shaped scripts animate by word.
{
  assert.deepEqual(graphemes('👨‍👩‍👧 🇺🇸 👍🏽 café'), ['👨‍👩‍👧', ' ', '🇺🇸', ' ', '👍🏽', ' ', 'c', 'a', 'f', 'é']);
  const emoji = paint({ text: '👨‍👩‍👧 🇺🇸 👍🏽', animIn: { id: 'charFade', dur: 0.5 } }, 0.45).map((c) => c.s);
  assert.deepEqual(emoji, ['👨‍👩‍👧', '🇺🇸', '👍🏽'], 'emoji sequences are painted whole during a letter effect');
  const accent = paint({ text: 'café', animLoop: { id: 'wave', speed: 1 } }, 2).map((c) => c.s);
  assert.deepEqual(accent, ['c', 'a', 'f', 'é'], 'a combining accent stays on its letter in the Wave loop');
  const settled = paint({ text: 'Hello', animIn: { id: 'charFade', dur: 0.5 } }, 2.9).map((c) => c.s);
  assert.deepEqual(settled, ['Hello'], 'a finished letter entrance paints the word whole again');
  for (const [label, clip] of [['wave loop', { animLoop: { id: 'wave', speed: 1 } }], ['letter-by-letter fade', { animIn: { id: 'fade', dur: 0.6, unit: 'char' } }], ['typewriter', { animIn: { id: 'typewriter', dur: 3 } }]]) {
    const hindi = paint({ text: 'नमस्ते दुनिया', ...clip }, 2).map((c) => c.s);
    assert.ok(hindi.every((s) => s === 'नमस्ते' || s === 'दुनिया'), `Devanagari animates by whole word (${label}): ${JSON.stringify(hindi)}`);
    const thai = paint({ text: 'สวัสดี ครับ', ...clip }, 2).map((c) => c.s);
    assert.ok(thai.every((s) => s === 'สวัสดี' || s === 'ครับ'), `Thai animates by whole word (${label})`);
  }
  // Typewriter counts clusters: half way through two emoji, exactly the first is shown.
  assert.deepEqual(paint({ text: '👍🏽👍🏽', animIn: { id: 'typewriter', dur: 2 } }, 1).map((c) => c.s), ['👍🏽']);
}

// --- Bidi: runs keep their reading order; only an RTL paragraph reverses the runs.
{
  assert.equal(strongDir('123 שלום'), 'rtl');
  assert.equal(strongDir('!? Hello'), 'ltr');
  assert.equal(strongDir('123'), null);
  const ar = paint({ text: 'أنا أستخدم Final Cut Pro يوميا', font: 'cairo', size: 24 });
  assert.equal(visual(ar).length, 1, 'the bidi samples fit on one line');
  const arFlat = visual(ar).flat();
  const at = (s) => arFlat.indexOf(s);
  assert.ok(at('Final') < at('Cut') && at('Cut') < at('Pro'), `the Latin phrase keeps its word order: ${JSON.stringify(visual(ar))}`);
  assert.ok(at('يوميا') < at('Final') && at('Pro') < at('أستخدم') && at('أستخدم') < at('أنا'), 'the Arabic runs read right to left around it');
  assert.ok(ar.filter((c) => /[؀-ۿ]/.test(c.s)).every((c) => c.dir === 'rtl') && ar.filter((c) => /[A-Za-z]/.test(c.s)).every((c) => c.dir === 'ltr'), 'canvas direction follows each word');
  const he = visual(paint({ text: 'Welcome to שלום Tel Aviv tour', size: 24 })).flat();
  assert.deepEqual(he, ['Welcome', 'to', 'שלום', 'Tel', 'Aviv', 'tour'], 'an English caption with one Hebrew word is not flipped');
  const pureAr = visual(paint({ text: 'مرحبا بكم في القناة', size: 24 })).flat();
  assert.deepEqual(pureAr, ['القناة', 'في', 'بكم', 'مرحبا'], 'a purely Arabic line reads right to left as before');
  const pureEn = visual(paint({ text: 'Hello and welcome back', size: 24 })).flat();
  assert.deepEqual(pureEn, ['Hello', 'and', 'welcome', 'back'], 'a purely English line is unchanged');
}

// --- Bidi inside words: numbers, punctuation and brackets take their side from the text around them. The
// expected orders were read from Chromium's own layout of the same paragraphs (left to right on screen).
{
  const { bidiLevels, visualOrder } = await import('../../../src/features/text/bidi.js');
  const screen = (text) => {
    const levels = bidiLevels(text); let at = 0;
    return visualOrder([...text].map((ch) => { const level = levels[at]; at += ch.length; return { ch, level }; })).map((c) => c.ch).join('');
  };
  const flip = (s) => [...s].reverse().join('');
  assert.equal(screen('أحب ClipCraft.'), `.ClipCraft ${flip('أحب')}`, 'the full stop of an Arabic sentence ends it on the left');
  assert.equal(screen('و2024 عام'), `${flip('عام')} 2024${flip('و')}`, 'digits keep their order after an Arabic prefix');
  assert.equal(screen('خصم 50% اليوم'), `${flip('اليوم')} 50% ${flip('خصم')}`.replace('50%', '%50'), 'a percent sign follows an Arabic-context number');
  assert.equal(screen('שלום 50% off'), `off 50% ${flip('שלום')}`, 'Hebrew paragraph with a Latin run');
  assert.equal(screen('I said "مرحبا" ok'), `I said "${flip('مرحبا')}" ok`, 'quotes stay with the Latin sentence');
  assert.equal(screen('Hello, world (v2.0)!'), 'Hello, world (v2.0)!', 'plain Latin text is untouched');
  const parts = paint({ text: 'أحب ClipCraft.', size: 24 });
  const dot = parts.find((c) => c.s === '.'), name = parts.find((c) => c.s === 'ClipCraft');
  assert.ok(dot && name && dot.x < name.x, `the renderer paints the full stop left of the name: ${JSON.stringify(parts)}`);
  assert.equal(name.x - dot.x, 24, 'with no gap between them');
  assert.equal(paint({ text: 'أنا أحب الموسيقى', size: 24 }).length, 3, 'a word that reads one way is painted whole');
}

// --- Subtitles: markup is not burned in, missing blank lines still split cues, round trip keeps text.
{
  const tags = parseSRT('1\r\n00:00:01,000 --> 00:00:02,000\r\n<i>Hello</i> <font color="#ff0">there</font>\r\n{\\an8}Top <b>line</b>\r\n');
  assert.deepEqual(tags, [{ start: 1, end: 2, text: 'Hello there\nTop line' }], 'tags and override blocks are stripped');
  assert.equal(parseSRT('00:00:01.000 --> 00:00:02.000\n<v Bob>Hi <c.loud>you</c> a < b\n')[0].text, 'Hi you a < b', 'WebVTT voice/class tags stripped, plain brackets kept');
  const tight = parseSRT('1\n00:00:01,000 --> 00:00:02,000\nA\n2\n00:00:02,000 --> 00:00:03,000\nB\n00:00:03,000 --> 00:00:04,000\nC\n');
  assert.deepEqual(tight, [{ start: 1, end: 2, text: 'A' }, { start: 2, end: 3, text: 'B' }, { start: 3, end: 4, text: 'C' }], 'cues split on timing lines without blank lines');
  assert.deepEqual(parseSRT('1\n00:00:01,000 --> 00:00:02,000\nIn 2024\nwe won\n'), [{ start: 1, end: 2, text: 'In 2024\nwe won' }], 'a number line inside a cue stays text');
  const srt = captionsToSrt([{ id: 'a', start: 1, duration: 1, text: 'Para one\n\nPara two' }, { id: 'b', start: 3, duration: 1, text: 'Next' }]);
  assert.ok(!/Para one\n\n/.test(srt), 'no empty line inside a cue');
  assert.deepEqual(parseSRT(srt).map((c) => c.text), ['Para one\nPara two', 'Next'], 'the round trip keeps every line');
  // Regrouping words per line works for scripts written without spaces, and rejoins without spaces.
  const ja = '今日はとても良い天気ですね散歩に行きましょう';
  const groups = regroupSegments([{ start: 1, end: 5, text: ja }], 3);
  assert.ok(groups.length > 1, 'a space-free caption is regrouped');
  assert.equal(groups.map((g) => g.text).join(''), ja, 'no character lost or space added');
  assert.ok(groups.every((g, i) => !i || g.start >= groups[i - 1].end - 1e-9), 'chunks stay in time order');
  assert.ok(wordSegments('ね、散歩').every((p) => !/^、/.test(p)), 'punctuation is glued to the word before it');
  // Captions break where the sentence does: never one leftover word, never after "the" or "to", at punctuation and pauses.
  const split = (text, n, words) => regroupSegments([{ start: 0, end: 10, text, words }], n).map((s) => s.text);
  assert.deepEqual(split('Because um, they open with a long, uh, introduction instead of the point.', 6),
    ['Because um,', 'they open with a long,', 'uh, introduction instead of the point.']);
  assert.deepEqual(split("So here's the fix, start with your strongest line, cut every pause and add captions.", 6),
    ["So here's the fix,", 'start with your strongest line,', 'cut every pause and add captions.']);
  assert.deepEqual(split('Yes. That is exactly what I mean.', 5)[0], 'Yes.', 'a sentence of one word stands alone');
  assert.deepEqual(split('أهم شيء هو الإضاءة، ولا تصور عكس الشمس أبدا في الصيف.', 4)[0], 'أهم شيء هو الإضاءة،');
  const spoken = 'one two three four five six'.split(' ').map((text, i) => ({ text, start: i + (i > 1 ? 2 : 0), end: i + (i > 1 ? 2 : 0) + 0.9 }));
  assert.deepEqual(split('one two three four five six', 4, spoken), ['one two', 'three four five six'], 'a pause in the speech');
  for (let n = 1; n <= 12; n++) {
    const text = 'The biggest mistake most people make is a slow start, and the fix for it is to open on the line that matters to you';
    const parts = split(text, n);
    assert.equal(parts.join(' '), text); assert.ok(parts.every((x) => x.split(' ').length <= n));
    if (n > 2) assert.ok(parts.every((x) => x.includes(' ')));
    if (n > 4) assert.ok(parts.every((x) => !/ (the|to|a|is|and)$/.test(x)), `${n}: ${parts.join(' | ')}`);
  }
  const mixed = regroupSegments([{ start: 0, end: 4, text: 'one two three four five six' }], 3);
  assert.deepEqual(mixed.map((g) => g.text), ['one two three', 'four five six'], 'spaced text regroups as before');
}

{
  // The opening word starts between video frames and the recognizer gives
  // it only 20 ms. Preserve the raw timing even though playback holds it.
  const cue = { caption: true, text: 'Five animals', start: .007, duration: .6, highlight: { mode: 'single' }, words: [
    { text: 'Five', start: 0, end: .02, timing: 'measured' },
    { text: 'animals', start: .02, end: .6, timing: 'measured' },
  ] };
  for (const fps of [24, 30, 60]) {
    const plan = captionPlayback(cue, fps);
    const first = Math.ceil(cue.start * fps);
    assert.equal(plan.adjusted, 1);
    assert.equal(activeCaptionWord(plan.times, first / fps - cue.start), 0);
    assert.equal(activeCaptionWord(plan.times, (first + 1) / fps - cue.start), 0);
  }
  assert.deepEqual(paint(cue, 1 / 30 - cue.start).map(c => c.s), ['Five']);
  assert.deepEqual(paint(cue, .1).map(c => c.s), ['animals']);
  assert.equal(cue.words[1].start, .02, 'drawing keeps the stored speech timing');
  const state = createTextFrameState({ textClips: [cue], fps: 30 });
  assert.match(state(1 / 30).key, /^0:0/);
  assert.match(state(4 / 30).key, /^0:1/);
  const dense = { ...cue, words: undefined, text: 'Now stop', duration: .08 };
  assert.equal(captionPlayback(dense, 30).grouped, true);
  assert.deepEqual(paint(dense, .01).map(c => c.s), ['Now', 'stop']);
  const chinese = { ...cue, text: '你好世界', words: [{ text: '你好', start: 0, end: .2 }, { text: '世界', start: .2, end: .6 }] };
  assert.deepEqual(paint(chinese, .3).map(c => c.s), ['世界']);
  const segments = [{ text: cue.text, start: 0, end: .6, words: cue.words }];
  const prepared = prepareCaptionSegments(segments, 1, cue, { fps: 30, duration: .6 });
  assert.deepEqual(prepared[0].words, cue.words, 'single-word generation coalesces a too-short cue without changing measurements');
  assert.deepEqual(prepared.map(c => c.text), ['Five animals']);
  const isolated = prepareCaptionSegments([{ text: 'Five', start: 1, end: 1.02 }], 1, cue, { fps: 30, duration: 1.05 });
  assert.equal(isolated[0].end, 1.05, 'generated cues use available time without extending the export');
}

console.log('text scripts and timing OK: wrapping, graphemes, bidi, subtitles and frame-safe one-word playback');
