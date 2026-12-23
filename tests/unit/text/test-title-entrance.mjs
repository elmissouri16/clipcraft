// Where the playhead stops after adding a title: once its entrance animation is complete.
// Usage: node tests/unit/text/test-title-entrance.mjs
import assert from 'node:assert/strict';
import { entranceEnd } from '../../../src/features/text/style.js';

const at = entranceEnd({ duration: 3 }, 30);
assert.ok(at > 0 && at < 1, `the default title fades in, got ${at}`);
assert.ok(Math.abs(at * 30 - Math.round(at * 30)) < 1e-9, 'on a whole frame');
assert.equal(entranceEnd({ duration: 3, animIn: { id: 'none', dur: 0.3 } }, 30), 0, 'no entrance, no move');
assert.equal(entranceEnd({ duration: 1, animIn: { id: 'fade', dur: 2 } }, 30), 0.5, 'never past the middle of a short title');
console.log('title entrance ok');
