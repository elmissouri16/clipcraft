// Mirrors the player's gain envelope, including slices through an active fade.
// afade rejects a negative start; prepend silence for that part of the ramp,
// apply the original slope, then discard the padding and reset timestamps.
function audioFadeFilters(clip, length, num = n => Number(n).toFixed(6), prefix = 'fade') {
  const filters = [];
  const add = (type, start, duration) => {
    const pad = Math.max(0, -start);
    if (pad) filters.push(`adelay=${num(pad * 1000)}:all=1`);
    filters.push(`afade=t=${type}:st=${num(Math.max(0, start))}:d=${num(duration)}`);
    if (pad) filters.push(`atrim=start=${num(pad)}`, 'asetpts=PTS-STARTPTS');
  };
  const fadeIn = clip[prefix + 'In'], fadeOut = clip[prefix + 'Out'];
  const inOffset = clip[prefix + 'InOffset'] || 0, outOffset = clip[prefix + 'OutOffset'] || 0;
  if (fadeIn > 0 && inOffset < fadeIn) add('in', -inOffset, fadeIn);
  if (fadeOut > 0 && outOffset < fadeOut) add('out', length + outOffset - fadeOut, fadeOut);
  return filters;
}
// Evaluate the envelope per output sample. Decoders and loudnorm can emit audio
// blocks longer than an entire muted interval. Choose the active segment with
// a balanced lookup so even the 512-point limit takes few comparisons per sample.
function audioAutomationFilters(clip) {
  const keys = clip.volumeKeys;
  if (!Array.isArray(keys) || !keys.length) return [];
  if (keys.length > 512 || keys.some((k, i) => !k || !Number.isFinite(k.t) || k.t < 0 || !Number.isFinite(k.v) || k.v < 0 || k.v > 2 || i && k.t <= keys[i - 1].t)) throw Error('Invalid audio volume automation.');
  if (keys.every(key => key.v === keys[0].v)) return [`volume=${keys[0].v}`];
  const points = keys.map(key => ({ t: (key.t - (clip.in || 0)) / (clip.speed || 1), v: key.v }));
  function gain(lo, hi) {
    if (lo !== hi) {
      const mid = (lo + hi) >> 1;
      return `if(lt(t,${points[mid].t}),${gain(lo, mid)},${gain(mid + 1, hi)})`;
    }
    if (lo === 0) return points[0].v;
    if (lo === points.length) return points[lo - 1].v;
    const a = points[lo - 1], b = points[lo];
    return a.v === b.v ? a.v : `lerp(${a.v},${b.v},(t-(${a.t}))/${b.t - a.t})`;
  }
  return [`aeval='val(ch)*${gain(0, points.length)}':c=same`];
}
module.exports = { audioFadeFilters, audioAutomationFilters };
