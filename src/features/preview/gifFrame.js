// GIF frame delays are in hundredths of a second. Read the timeline without decoding the
// pixels of every preceding frame. Chromium decodes the requested composited frame, including
// GIF disposal and palette transparency, and FFmpeg uses these same delays in pictureInput.
export function gifFrameEnds(data) {
  const bytes = new Uint8Array(data);
  const invalid = () => { throw new Error('Invalid GIF animation.'); };
  if (bytes.length < 13 || !['GIF87a', 'GIF89a'].includes(String.fromCharCode(...bytes.subarray(0, 6)))) invalid();
  const paletteBytes = flags => (flags & 128) ? 3 * (2 << (flags & 7)) : 0;
  let pos = 13 + paletteBytes(bytes[10]);
  let delay = 10, end = 0;
  const ends = [];
  const skipBlocks = () => {
    while (pos < bytes.length) {
      const length = bytes[pos++];
      if (!length) return;
      pos += length;
    }
    invalid();
  };
  while (pos < bytes.length) {
    const block = bytes[pos++];
    if (block === 0x3b) break; // trailer
    if (block === 0x21) {
      const label = bytes[pos++];
      if (label === 0xf9 && bytes[pos] === 4) {
        const centiseconds = bytes[pos + 2] + 256 * bytes[pos + 3];
        delay = centiseconds >= 2 ? centiseconds : 10; // FFmpeg's min_delay and default_delay
      }
      skipBlocks();
    } else if (block === 0x2c) {
      pos += 9 + paletteBytes(bytes[pos + 8]) + 1; // descriptor, local palette, LZW code size
      skipBlocks();
      end += delay;
      ends.push(end);
      delay = 10;
    } else if (block !== 0) invalid();
  }
  if (!ends.length) invalid();
  return ends;
}

// APNG stores a rational delay on each animation frame. Match the demuxer's
// 1/100000-second clock, including its 15 fps fallback for a zero numerator.
// A separate default PNG poster has no fcTL and is outside the animation.
export function apngFrameEnds(data) {
  const bytes = new Uint8Array(data), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const invalid = () => { throw Error('Invalid APNG animation.'); };
  if (bytes.length < 8 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a) invalid();
  const ends = [];
  let frames = 0, end = 0;
  for (let pos = 8; pos + 12 <= bytes.length;) {
    const length = view.getUint32(pos), type = view.getUint32(pos + 4), payload = pos + 8;
    if (payload + length + 4 > bytes.length) invalid();
    if (type === 0x6163544c) { // acTL
      if (length !== 8) invalid();
      frames = view.getUint32(payload);
    } else if (type === 0x6663544c) { // fcTL
      if (length !== 26) invalid();
      const n = view.getUint16(payload + 20), d = view.getUint16(payload + 22) || 100;
      end += Math.round(100000 * (n ? n / d : 1 / 15));
      ends.push(end);
    } else if (type === 0x49454e44) { // IEND
      if (frames !== ends.length || !frames) invalid();
      return ends;
    }
    pos = payload + length + 4;
  }
  invalid();
}

export function animationFrameAt(ends, seconds, tickUs) {
  const us = Math.round(Math.max(0, seconds || 0) * 1e6) % (ends[ends.length - 1] * tickUs);
  let lo = 0, hi = ends.length - 1;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (us < ends[mid] * tickUs) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

export const gifFrameAt = (ends, seconds) => animationFrameAt(ends, seconds, 10000);

// The native export samples at project frame boundaries, including clips and overlays
// whose starts fall between frames. A continuous playback clock must hold the same picture.
export function gifSourceTime(clip, start, time, fps) {
  const rate = fps > 0 ? fps : 30;
  const frameTime = Math.floor(time * rate + 1e-7) / rate;
  return (clip.in || 0) + Math.max(0, frameTime - start) * (clip.speed || 1);
}

export const isTimelineGif = media => media?.type === 'image' && /\.gif$/i.test(media.path);
export const isTimelineAnimatedImage = media => isTimelineGif(media) || media?.type === 'image' && (
  media.vcodec === 'apng' || media.container === 'apng' || (media.animationFrames > 1 && /\.a?png$/i.test(media.path)));
const players = new WeakMap();

// Which frame an animated image's canvas holds, undefined for anything else.
export const shownGifFrame = canvas => players.get(canvas)?.shown;

export function releaseGif(canvas) {
  const state = players.get(canvas);
  if (!state) return;
  players.delete(canvas);
  state.abort.abort();
  state.decoder?.close();
  canvas.width = canvas.height = 1;
  delete canvas.dataset.src;
  delete canvas.dataset.frameReady;
  delete canvas.dataset.renderError;
}

async function drawFrame(canvas, state) {
  state.busy = true;
  try {
    if (!state.decoder) {
      const response = await fetch(state.url, { signal: state.abort.signal });
      if (!response.ok) throw Error('Could not read the animated image.');
      const data = await response.arrayBuffer();
      if (players.get(canvas) !== state) return;
      const png = new Uint8Array(data)[0] === 0x89;
      state.ends = png ? apngFrameEnds(data) : gifFrameEnds(data);
      state.tickUs = png ? 10 : 10000;
      state.decoder = new ImageDecoder({ data, transfer: [data], type: png ? 'image/png' : 'image/gif', preferAnimation: true });
      await state.decoder.tracks.ready;
    }
    while (players.get(canvas) === state) {
      const index = animationFrameAt(state.ends, state.time, state.tickUs);
      if (index === state.shown) break;
      const { image } = await state.decoder.decode({ frameIndex: index });
      try {
        if (players.get(canvas) !== state || animationFrameAt(state.ends, state.time, state.tickUs) !== index) continue;
        if (canvas.width !== image.displayWidth) canvas.width = image.displayWidth;
        if (canvas.height !== image.displayHeight) canvas.height = image.displayHeight;
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(image, 0, 0);
        state.shown = index;
      } finally { image.close(); }
    }
    if (players.get(canvas) === state) {
      canvas.dataset.frameReady = 'true';
      state.redraw();
    }
  } catch (error) {
    if (players.get(canvas) === state) canvas.dataset.renderError = 'Could not decode the animated image: ' + error.message;
  } finally { state.busy = false; }
}

export function syncGif(canvas, url, time, redraw) {
  let state = players.get(canvas);
  if (state?.url !== url) {
    releaseGif(canvas);
    state = { url, abort: new AbortController(), shown: -1 };
    players.set(canvas, state);
    canvas.dataset.src = url;
  }
  state.time = time;
  state.redraw = redraw;
  const ready = !!state.ends && state.shown === animationFrameAt(state.ends, time, state.tickUs);
  if (canvas.dataset.frameReady !== String(ready)) canvas.dataset.frameReady = String(ready);
  if (!ready && !state.busy && !canvas.dataset.renderError) void drawFrame(canvas, state);
}
