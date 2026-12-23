import React from 'react';
import { ChevronLeft, ChevronRight, Diamond } from 'lucide-react';
import { addKeys, keyAt, keyTimes, removeKeys } from "../../features/timeline/anim.js";
import { t } from '../../i18n/index.js';

// Keyframe control of one or more properties: jump to the previous keyframe, add / remove the
// keyframe at the playhead (filled diamond when there is one), jump to the next keyframe.
// lt: playhead in clip time (null when the playhead is outside the clip). start: clip start on the timeline.
export default function KeyNav({ clip, props, lt, getLt = () => lt, start, fps, set, onSeek, label }) {
  const inside = lt !== null;
  const on = inside && props.some((p) => keyAt(clip, p, lt, fps));
  const times = keyTimes(clip, props);
  const eps = 0.5 / fps;
  const prev = inside ? [...times].reverse().find((t) => t < lt - eps) : undefined;
  const next = inside ? times.find((t) => t > lt + eps) : undefined;
  const toggle = () => {
    const at=getLt();if(at===null)return;
    const current=props.some(prop=>keyAt(clip,prop,at,fps));
    set(current?removeKeys(clip,props,at,fps):addKeys(clip,props,at));
  };
  const jump = direction => {
    const at=getLt();if(at===null)return;
    const target=direction<0?[...times].reverse().find(t=>t<at-eps):times.find(t=>t>at+eps);
    if(target!==undefined)onSeek(start+target);
  };
  return (
    <span className="keynav" role="group" aria-label={t('key-nav.label_keyframes', { label })}>
      {times.length > 0 && (
        <button type="button" className="kf-step" disabled={prev === undefined} aria-label={t('key-nav.previous_label_keyframe', { label })}
          title={t('key-nav.previous_keyframe')} onClick={() => jump(-1)}><ChevronLeft size={12} /></button>
      )}
      <button type="button" className={`kf-btn ${on ? 'on' : ''}`} disabled={!inside} aria-pressed={on}
        aria-label={on ? t('key-nav.remove_label_keyframe', { label }) : t('key-nav.add_label_keyframe', { label })}
        title={inside ? (on ? t('key-nav.remove_keyframe') : `${t('key-nav.add_keyframe')}\n${t('key-nav.keyframe_help')}`) : t('key-nav.move_the_playhead_over_the_clip')}
        onClick={toggle}>
        <Diamond size={12} fill={on ? 'currentColor' : 'none'} />
      </button>
      {times.length > 0 && (
        <button type="button" className="kf-step" disabled={next === undefined} aria-label={t('key-nav.next_label_keyframe', { label })}
          title={t('key-nav.next_keyframe')} onClick={() => jump(1)}><ChevronRight size={12} /></button>
      )}
    </span>
  );
}
