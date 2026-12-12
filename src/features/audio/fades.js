const clamp = value => Math.max(0, Math.min(1, value));

// Points use source seconds, just like picture keyframes. Splits and trims keep
// the same curve; changing speed changes how quickly playback travels along it.
export function volumeAt(keys, sourceTime) {
  if (!keys?.length) return 1;
  if (sourceTime <= keys[0].t) return keys[0].v;
  let lo = 0, hi = keys.length - 1;
  if (sourceTime >= keys[hi].t) return keys[hi].v;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1;if (keys[mid].t <= sourceTime) lo = mid;else hi = mid; }
  const a = keys[lo], b = keys[hi];
  return a.v + (b.v - a.v) * (sourceTime - a.t) / (b.t - a.t);
}

// Extract uses the original source clock. A detached file begins at the source in-point.
export function clipAudioMix(clip, detached = false) {
  const fields = ['fadeInOffset', 'fadeOutOffset', 'volumeKeys', 'audioFx', 'enhance'];
  const mix = { volume: clip.volume ?? 1, fadeIn: clip.fadeIn || 0, fadeOut: clip.fadeOut || 0 };
  for (const key of fields) if (clip[key] !== undefined) mix[key] = clip[key];
  if (!detached) return mix;
  const from = clip.in || 0, to = clip.out;
  if (mix.volumeKeys?.length) {
    const keys = mix.volumeKeys;
    mix.volumeKeys = [
      { t: 0, v: volumeAt(keys, from) },
      ...keys.filter(k => k.t > from && k.t < to).map(k => ({ ...k, t: k.t - from })),
      { t: to - from, v: volumeAt(keys, to) },
    ];
  }
  if (mix.enhance) {
    if (Math.abs((mix.enhance.from ?? -1) - from) <= .02 && Math.abs((mix.enhance.to ?? -1) - to) <= .02) {
      mix.enhance = { ...mix.enhance, from: 0, to: to - from };
    } else delete mix.enhance;
  }
  return mix;
}

const ramp = (duration, distance, offset) => duration > 0 ? clamp((distance + (offset || 0)) / duration) : 1;

// Main's exported audio crossfade is linear, independent of picture easing.
// Include gap rows in the active layout, just as in the preview.
export function mainAudioWeight(here, item, time) {
  const incoming = here[1];
  if (here.length !== 2 || !(incoming.trans > 0)) return 1;
  const mix = clamp((time - incoming.start) / incoming.trans);
  return item === incoming ? mix : 1 - mix;
}

export function audioGain(clip, localTime, length) {
  const remaining = length - localTime;
  return (clip.volume ?? 1) * volumeAt(clip.volumeKeys, (clip.in || 0) + localTime * (clip.speed || 1))
    * ramp(clip.fadeIn, localTime, clip.fadeInOffset) * ramp(clip.fadeOut, remaining, clip.fadeOutOffset)
    * ramp(clip.transitionFadeIn, localTime, clip.transitionFadeInOffset)
    * ramp(clip.transitionFadeOut, remaining, clip.transitionFadeOutOffset);
}

// Keep the original envelope when a slice begins/ends inside a fade. Offsets
// measure the discarded head/tail in timeline seconds, including earlier cuts.
export function sliceFades(clip, from, to, length) {
  const patch = {};
  for (const field of ['fadeIn', 'fadeOut', 'transitionFadeIn', 'transitionFadeOut']) {
    if (clip[field] === undefined) continue;
    const duration = clip[field] || 0;
    const offset = (clip[field + 'Offset'] || 0) + (field.endsWith('In') ? from : length - to);
    // A captured dissolve can lie entirely before or after the editable
    // pair. Its exterior piece still plays that handle when it is rendered.
    const h = clip.detachedAudioHandles;
    const ownsHandle = h && (field.endsWith('In')
      ? from === 0 && h.in > (h.fileStart || 0) && Math.abs(clip.in - h.in) < 1e-8
      : to === length && h.fileEnd > h.out && Math.abs(clip.out - h.out) < 1e-8);
    const keep = offset < duration || ownsHandle;
    patch[field] = keep ? duration : 0;
    patch[field + 'Offset'] = keep ? offset : 0;
  }
  return patch;
}
