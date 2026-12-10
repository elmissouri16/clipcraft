// SRT parsing + store integration. Usage: node tests/unit/text/test-srt.mjs
import assert from 'assert/strict';
import fs from 'fs';
import { parseSRT, parseSrtTime, srtSegments } from "../../../src/features/text/subtitles.js";
import { captionsToSrt } from "../../../src/features/agent/captionTools.js";
import { emptyProject, historyReducer } from "../../../src/state/store.js";

// Original repository-owned fixture; no private user files or machine-specific paths.
const fixture = fs.readFileSync(new URL('../../fixtures/captions-import.srt', import.meta.url), 'utf8');
const cues = parseSRT(fixture);
assert.ok(cues.length >= 5, `fixture parses (${cues.length} cues)`);
assert.equal(cues[0].start, 0.2);
assert.equal(cues[0].end, 1.5);
assert.ok(cues[0].text.length > 0, 'cue text kept');
assert.equal(cues[2].text, 'Two lines,\none thought.');
assert.equal(cues[4].text, 'حكاية جديدة', 'Unicode caption text survives parsing');

// Time parsing: comma + dot millis, 1-3 digit fractions, missing hours.
assert.equal(parseSrtTime('00:00:01,500'), 1.5);
assert.equal(parseSrtTime('00:00:01.5'), 1.5);
assert.equal(parseSrtTime('01:02,250'), 62.25);
assert.equal(parseSrtTime('02:00:00,000'), 7200);
assert.equal(parseSrtTime('nonsense'), null);

// Edge cases: BOM + CRLF, no index lines, dot millis, coordinates, multi-line text, bad block skipped.
const messy = '\uFEFF1\r\n00:00:00,000 --> 00:00:02,000 X1:10 X2:600\r\nHello\r\nworld\r\n\r\n'
  + '00:00:03.5 --> 00:00:04.25\r\nNo index here\r\n\r\n'
  + '3\r\nnot a timing line\r\nBroken cue\r\n\r\n'
  + '4\r\n00:00:05,000 --> 00:00:06,000\r\n\r\n';
const m = parseSRT(messy);
assert.equal(m.length, 2, 'only the two valid cues survive');
assert.deepEqual([m[0].start, m[0].end], [0, 2]);
assert.equal(m[0].text, 'Hello\nworld');
assert.deepEqual([m[1].start, m[1].end], [3.5, 4.25]);

// Store: import creates source:'srt' caption clips with exact timing; regenerating auto
// captions must NOT delete them; removeSrtCaptions removes only them.
let st = { past: [], present: emptyProject(), future: [] };
const go = (a) => { st = historyReducer(st, a); return st.present; };
let p = go({ type: 'importSrtCaptions', style: { template: 'cap-classic' }, segments: srtSegments(fixture, (i) => `s${i}`) });
assert.equal(p.textClips.filter((c) => c.source === 'srt').length, cues.length, 'all cues imported');
assert.equal(p.textClips[0].start, 0.2);
assert.equal(p.textClips[0].duration, 1.3);
p = go({ type: 'setCaptions', style: {}, segments: [{ id: 'w1', start: 0, end: 1, text: 'auto', words: [] }] });
assert.equal(p.textClips.filter((c) => c.source === 'srt').length, cues.length, 'srt captions survive setCaptions');
assert.equal(p.textClips.filter((c) => c.caption && c.source !== 'srt').length, 1, 'auto caption present');
p = go({ type: 'styleCaptions', patch: { color: '#ff0000' } });
assert.ok(p.textClips.filter((c) => c.source === 'srt').every((c) => c.color === '#ff0000'), 'styleCaptions styles srt captions too');
p = go({ type: 'removeSrtCaptions' });
assert.equal(p.textClips.filter((c) => c.source === 'srt').length, 0, 'srt captions removed');
assert.equal(p.textClips.filter((c) => c.caption).length, 1, 'auto caption kept');
// Short word cues and the gaps between them survive import and subtitle export.
const short = '1\n00:00:00,040 --> 00:00:00,120\nONE\n\n2\n00:00:00,160 --> 00:00:00,161\nTWO\n';
const fade = { template: 'cap-classic', animIn: { id: 'fade', dur: .35 }, animOut: { id: 'fade', dur: .25 } };
p = go({ type: 'importSrtCaptions', style: fade, segments: srtSegments(short) });
const shortCues = p.textClips.filter(c => c.source === 'srt');
assert.equal(captionsToSrt(shortCues), short);
assert.ok(shortCues[0].animIn.dur + shortCues[0].animOut.dur <= shortCues[0].duration - 1 / p.fps + 1e-9);
assert.equal(shortCues[1].animIn.dur + shortCues[1].animOut.dur, 0);
p = go({ type: 'styleSrtCaptions', patch: fade });
assert.deepEqual(p.textClips.find(c => c.id === shortCues[0].id), shortCues[0]);
p = go({ type: 'styleCaptions', of: shortCues[0].id, patch: { animIn: { id: 'fade', dur: .4 } } });
assert.equal(p.textClips.find(c => c.id === shortCues[0].id).animIn.dur, .4);
p = go({ type: 'update', track: 'text', id: shortCues[0].id, patch: fade });
assert.deepEqual(p.textClips.find(c => c.id === shortCues[0].id).animIn, shortCues[0].animIn);
console.log(`srt OK: fixture ${cues.length} cues, edge cases + store behaviour verified`);
