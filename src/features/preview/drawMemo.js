// Whether a processed preview canvas already shows what a playback tick is about to draw. The
// display refreshes at 60 Hz or more, most sources have 24 to 30 frames a second: without this,
// keying and effects repeat the same upload and shader work two to four times per frame.
import { shownGifFrame } from './gifFrame.js';

// Changes whenever the element holds another picture. Loads and seeks are counted; a playing video
// also tells which frame a draw would take now: a VideoFrame is a handle on it, nothing is copied.
// (requestVideoFrameCallback is no use here: the video under a processed canvas is hidden, and a
// hidden video only moves on when it is read, so its callback comes a frame late.)
const loads = new WeakMap();
export function pictureOf(source) {
  let state = loads.get(source);
  if (!state) {
    state = { count: 0 };
    loads.set(source, state);
    for (const event of ['load', 'loadeddata', 'seeked']) source.addEventListener?.(event, () => { state.count++; });
  }
  if (source.videoWidth === undefined) return state.count;
  try {
    const frame = new VideoFrame(source);
    const { timestamp } = frame;
    frame.close();
    return `${state.count}:${timestamp}`;
  } catch { return ++state.count; } // unreadable: never the same picture
}

// Effects that read the clock (T) draw a new picture at every tick; the others only when an input
// changes. A plugin's shader source is a new object each time, so it is always drawn.
const readsTime = (expr) => typeof expr !== 'string' || /\bT\b/.test(expr);

export function createDrawMemo() {
  const drawn = new WeakMap(); // canvas -> inputs of the picture on it
  return {
    inputs: (source, values, passes) => [source, source.currentSrc, pictureOf(source), shownGifFrame(source), ...values,
      ...passes.flatMap((p) => [p.expr, p.lut, p.K, p.spatial, p.expr !== undefined && readsTime(p.expr) ? p.T : null])],
    same: (canvas, inputs) => {
      const last = drawn.get(canvas);
      return !!last && last.length === inputs.length && last.every((value, i) => Object.is(value, inputs[i]));
    },
    keep: (canvas, inputs) => { drawn.set(canvas, inputs); },
    forget: (canvas) => { drawn.delete(canvas); },
  };
}
