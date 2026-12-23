// The preview skips keying and effect work only when the source frame and every input of the picture
// are the ones already on the canvas.
import assert from 'node:assert/strict';
import { createDrawMemo } from '../../../src/features/preview/drawMemo.js';

let open = 0;
globalThis.VideoFrame = class {
  constructor(source) { if (source.broken) throw new Error('not readable'); this.timestamp = source.at; open++; }
  close() { open--; }
};
const video = () => {
  const listeners = {};
  return { currentSrc: 'file:///a.mp4', videoWidth: 1920, at: 0, addEventListener: (name, fn) => { listeners[name] = fn; }, fire: name => listeners[name]() };
};
const memo = createDrawMemo(), canvas = {}, look = [1920, 1080, true, '#00ff00'];
const still = [{ expr: 'S(X, Y)*0.8', T: 1 }];
const draw = (source, values, passes) => {
  const inputs = memo.inputs(source, values, passes);
  if (memo.same(canvas, inputs)) return false;
  memo.forget(canvas); memo.keep(canvas, inputs); return true;
};

const v = video();
assert.equal(draw(v, look, still), true, 'the first tick draws');
assert.equal(draw(v, look, [{ ...still[0], T: 1.016 }]), false, 'the same frame with a still look is not drawn again');
v.at = 33333;
assert.equal(draw(v, look, still), true, 'a new video frame is drawn');
v.fire('seeked');
assert.equal(draw(v, look, still), true, 'a seek is drawn');
assert.equal(draw(v, [1920, 1080, true, '#00ff01'], still), true, 'a changed key color is drawn');
assert.equal(draw(v, look, [...still, { lut: {}, K: 0.5 }]), true, 'an added look is drawn');
const lut = {};
assert.equal(draw(v, look, [{ lut, K: 0.5 }]), true);
assert.equal(draw(v, look, [{ lut, K: 0.5 }]), false);
assert.equal(draw(v, look, [{ lut, K: 0.6 }]), true, 'a changed strength is drawn');

const timed = T => [{ expr: 'S(X + sin(T*3)*4, Y)', T }];
assert.equal(draw(v, look, timed(1)), true);
assert.equal(draw(v, look, timed(1.016)), true, 'an animated effect moves on the same video frame');
const plugin = () => [{ expr: { kind: 'glsl', source: 'x' }, T: 1 }];
assert.equal(draw(v, look, plugin()), true);
assert.equal(draw(v, look, plugin()), true, 'a plugin shader is always drawn');

v.broken = true;
assert.equal(draw(v, look, still), true);
assert.equal(draw(v, look, still), true, 'a frame that cannot be identified is always drawn');
assert.equal(open, 0, 'every frame handle is closed');

const image = { currentSrc: 'data:1', listeners: {}, addEventListener(name, fn) { this.listeners[name] = fn; } };
assert.equal(draw(image, look, still), true);
assert.equal(draw(image, look, still), false, 'a still picture is drawn once');
image.listeners.load();
assert.equal(draw(image, look, still), true, 'a newly loaded picture is drawn');

memo.forget(canvas);
assert.equal(draw(image, look, still), true, 'a failed draw is tried again');
console.log('ok draw memo');
