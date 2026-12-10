import { resolveStyle, titleMotionTime } from './style.js';
import { activeCaptionWord, captionPlayback } from './timing.js';

// Export time advances monotonically. Sweep clip boundaries once instead of
// scanning every caption on every frame. Seeking backwards rebuilds the set.
export function createTextFrameState(project, overlayRanges = []) {
  const clips = project.textClips || [], active = new Set();
  const events = clips.flatMap((clip, index) => [
    { time: clip.start, index, add: true }, { time: clip.start + clip.duration, index, add: false },
  ]).sort((a, b) => a.time - b.time || Number(a.add) - Number(b.add));
  const styles = clips.map(resolveStyle);
  const plans = styles.map(style => style.highlight.mode !== 'none' ? captionPlayback(style, project.renderSize?.fps || project.fps) : null);
  let cursor = 0, previous = -Infinity, visible = [];
  return t => {
    if (t < previous) { cursor = 0; active.clear(); }
    previous = t;
    let changed = cursor === 0;
    while (cursor < events.length && events[cursor].time <= t) {
      const event = events[cursor++];
      if (event.add) active.add(event.index); else active.delete(event.index);
      changed = true;
    }
    if (changed) visible = [...active].sort((a, b) => a - b);
    const overlays = overlayRanges.some(([from, to]) => t >= from && t < to);
    let dynamic = overlays;
    const key = visible.map(index => {
      const clip = clips[index], style = styles[index], plan = plans[index], local = t - clip.start;
      const motion = titleMotionTime(clip, local);
      if (clip.pin || !plan?.grouped && (style.animLoop.id !== 'none'
        || (style.animIn.id !== 'none' && style.animIn.dur > 0 && motion.entrance < style.animIn.dur)
        || (style.animOut.id !== 'none' && style.animOut.dur > 0 && motion.exit < style.animOut.dur))) dynamic = true;
      if (style.highlight.mode === 'karaoke') dynamic = true;
      let word = -1;
      if (plan && !plan.grouped) {
        const { times } = plan;
        word = activeCaptionWord(times, local);
        // The reveal and single highlights pop each word in over its first moments (render.js):
        // those frames change with time, not only with the word.
        const pop = style.highlight.mode === 'reveal' ? 0.15 : style.highlight.mode === 'single' ? 0.12 : 0;
        if (pop && word >= 0 && local - times[word].start < pop) dynamic = true;
      }
      return `${index}:${word}`;
    }).join('|');
    return { clips: visible.map(index => clips[index]), blank: !visible.length && !overlays, key: dynamic ? `${key}@${t}` : key };
  };
}
