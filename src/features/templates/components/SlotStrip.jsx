import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Crop, Image, Repeat, Type } from 'lucide-react';
import { formatTime, toFileUrl } from "../../../state/store.js";
import { photoInputKey } from '../../../../shared/graphicPhotoInputs.mjs';
import { t } from '../../../i18n/index.js';

function TextField({ slot, onPick, onText }) {
  const [draft, setDraft] = useState(slot.clip.text || '');
  return (
    <form className="ts-text-form" onSubmit={event => {
      event.preventDefault();
      onText(slot, draft);
    }}>
      <textarea aria-label={slot.label} rows={2} value={draft} disabled={slot.locked}
        onFocus={() => onPick(slot)} onChange={event => setDraft(event.target.value)} />
      <button className="btn btn-sm ts-replace" disabled={slot.locked || draft === (slot.clip.text || '')}
        type="submit">{t('templates.apply_text')}</button>
    </form>
  );
}

// The replaceable clips of a template, over the timeline: click one, pick your video or photo, it
// takes the slot's place and length. slots: from slotList().
export default function SlotStrip({ slots, media, selection, onPick, onReplace, onText, onReframe, title, modern }) {
  const [hidden, setHidden] = useState(false);
  const fieldFilled = slot => slot.kind === 'graphic-image'
    ? slot.clip?.filledGraphicPhotos?.[photoInputKey(slot.inputPath)] : slot.clip?.filled;
  const filled = slots.filter(fieldFilled).length;
  if (hidden) {
    return (
      <button className="ts-show" onClick={() => setHidden(false)} title={t('slot-strip.show_the_replaceable_clips')}>
        <Repeat size={13} /> {t('slot-strip.filled_of_total_replaced', { filled, total: slots.length })} <ChevronUp size={13} />
      </button>
    );
  }
  return (
    <div className="ts-strip" role="region" aria-label={t('slot-strip.replaceable_clips')}>
      <div className="ts-head">
        <span><b>{title || t('slot-strip.template')}</b> · {t(modern ? 'templates.fill_fields' : 'slot-strip.click_a_clip_then_pick_your_video')} · {t('slot-strip.filled_of_total_replaced', { filled, total: slots.length })}</span>
        <button className="btn btn-ghost btn-sm" onClick={() => setHidden(true)}><ChevronDown size={13} /> {t('slot-strip.hide')}</button>
      </div>
      <div className="ts-list">
        {slots.map((s, i) => {
          if (s.unavailable) return (
            <div key={s.track + ':' + s.clipId + photoInputKey(s.inputPath)} className="ts-slot ts-field">
              <b className="ts-label" title={s.label}>{s.label}</b>
              <small>{t('templates.unavailable')}</small>
            </div>
          );
          const m = media.find((x) => x.id === (s.kind === 'graphic-image' ? s.inputId : s.clip.mediaId));
          const on = selection?.track === s.track && selection?.id === s.clip.id;
          const pic = m?.type === 'image' ? toFileUrl(m.path) : null;
          if (s.kind === 'text') return (
            <div key={s.track + ':' + s.clip.id + photoInputKey(s.inputPath)} className={`ts-slot ts-field ts-text ${on ? 'on' : ''}`}>
              <button type="button" className="ts-label ts-select" title={s.label} onClick={() => onPick(s)}><Type size={13} /> {s.label}</button>
              <TextField key={s.clip.text} slot={s} onPick={onPick} onText={onText} />
              {s.locked && <small>{t('templates.locked')}</small>}
            </div>
          );
          return (
            <div key={s.track + ':' + s.clip.id + photoInputKey(s.inputPath)} className={`ts-slot ${on ? 'on' : ''} ${fieldFilled(s) ? 'filled' : ''} ${s.kind ? 'ts-field' : ''}`}>
              {s.kind && <b className="ts-label" title={s.label}>{s.label}</b>}
              <button className="ts-thumb" onClick={() => onPick(s)} title={t('slot-strip.clip_n_duration', { n: i + 1, seconds: s.duration.toFixed(1) })}
                style={m?.thumb ? { backgroundImage: `url("${toFileUrl(m.thumb)}")`, backgroundSize: `${(m.thumbCount || 1) * 100}% 100%` } : undefined}>
                {pic && <img src={pic} alt="" draggable={false} />}
                {!pic && s.kind === 'graphic-image' && <Image size={16} aria-hidden="true" />}
                {!m?.thumb && !pic && m?.type === 'video' && <video src={`${toFileUrl(m.path)}#t=${(s.clip.in || 0) + 0.1}`} preload="metadata" muted />}
                {!s.kind && <span className="ts-num">{i + 1}</span>}
              </button>
              <div className="ts-actions">
                <button className="btn btn-sm ts-replace" disabled={s.locked} onClick={() => onReplace(s)}
                  aria-label={s.kind ? t('templates.replace_named', { label: s.label }) : undefined}><Repeat size={12} /> {t(fieldFilled(s) ? 'slot-strip.change' : 'slot-strip.replace')}</button>
                {s.kind === 'image' && <button className="btn btn-sm ts-replace" disabled={s.locked} onClick={() => onReframe(s)}
                  aria-label={t('templates.reframe_named', { label: s.label })} title={t('templates.reframe')}><Crop size={12} /></button>}
              </div>
              <span className="ts-dur">{s.locked ? t('templates.locked') : s.kind === 'graphic-image' ? formatTime(s.start) : `${s.duration < 10 ? s.duration.toFixed(1) : Math.round(s.duration)}s`}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
