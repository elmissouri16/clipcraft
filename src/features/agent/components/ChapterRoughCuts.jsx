import React, { useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { activityTime } from '../toolActivity.js';
import { ToolOutput } from './ToolVisuals.jsx';
import { t } from '../../../i18n/index.js';

function RoughCutBeats({ beats, timing }) {
  return <details className="rough-cut-beats">
    <summary>{t('plan.rough_cut_beats')}</summary>
    <ul>{beats.map((beat, index) => {
      const row = timing[index];
      return <li key={beat.id}>
        <strong dir="auto">{beat.line}</strong>
        <div dir="auto">{beat.visual}</div>
        <div className="rough-cut-beat-timing">{t('plan.rough_cut_beat_cue', { cue: row.cue_sec.toFixed(2) })} · {t(`plan.rough_cut_beat_${row.status}`)}</div>
        {row.status !== 'unmapped' && <div className="rough-cut-beat-timing">{t('plan.rough_cut_beat_range', {
          start: row.visible_start_sec.toFixed(2), end: row.visible_end_sec.toFixed(2),
          hold: row.hold_after_cue_sec.toFixed(2), target: row.target_hold_sec.toFixed(2),
        })}</div>}
      </li>;
    })}</ul>
  </details>;
}

export default function ChapterRoughCuts({ chapter, cuts, mediaNames, disabled, onChoose, onApply }) {
  const { comparison, selection } = cuts;
  const chosen = selection?.variant;
  const chosenHere = selection?.comparison_id === comparison?.id && !chosen?.stale;
  const [open, setOpen] = useState(!chosenHere);
  const [files, setFiles] = useState(null);
  const previewKey = open ? comparison?.variants.map(variant => variant.preview_id).join(',') : '';
  useEffect(() => {
    if (!previewKey) return;
    let current = true;
    Promise.resolve(window.api.agentRoughCutPreviews?.(previewKey.split(','))).then(
      paths => { if (current) setFiles(paths || {}); },
      () => { if (current) setFiles({}); },
    );
    return () => { current = false; };
  }, [previewKey]);

  return <details className="chapter-rough-cuts" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>
      <strong>{t('plan.chapter_rough_cuts', { chapter: chapter.title || chapter.note })}</strong>
      {chosen && <span dir="auto">{t(chosen.stale ? 'plan.rough_cut_choice_stale' : 'plan.rough_cut_choice', { title: chosen.title })}</span>}
    </summary>
    {open && chosen && <div className="rough-cut-apply">
      {chosen.reason !== selection.reason && selection.reason && <p dir="auto">{selection.reason}</p>}
      <button type="button" className="btn btn-sm" disabled={disabled || chosen.stale} onClick={() => onApply(chosen.id)}>
        {t('plan.apply_cut_at_playhead')}
      </button>
    </div>}
    {open && comparison && <>
      {comparison.narration && <p className="rough-cut-narration" dir="auto">{t('plan.rough_cut_shared_narration', {
        name: mediaNames.get(comparison.narration.media_id) || comparison.narration.media_id,
      })}</p>}
      <div className="rough-cut-options" onPlayCapture={event => {
        for (const video of event.currentTarget.querySelectorAll('video')) {
          if (video !== event.target && !video.paused) video.pause();
        }
      }}>
        {comparison.variants.map(variant => {
          const file = files?.[variant.preview_id], selected = chosenHere && chosen?.id === variant.id;
          return <article className="rough-cut-option" key={variant.id}>
            <h4 dir="auto">{variant.title}</h4>
            <p dir="auto">{variant.reason}</p>
            {file ? <ToolOutput key={variant.preview_id} compact label={variant.title} artifact={{ file, review: true }} />
              : <p className="pilot-output-unavailable" role="status">{t(files ? 'plan.rough_cut_preview_missing' : 'plan.rough_cut_loading')}</p>}
            <details className="rough-cut-shots">
              <summary>{t('plan.rough_cut_shots')}</summary>
              <ol>{variant.shots.map((shot, index) => <li key={index}>
                <span dir="auto">{mediaNames.get(shot.media_id) || shot.media_id}</span>
                <time>{activityTime(shot.start_sec)}–{activityTime(shot.end_sec)}</time>
                <p dir="auto">{shot.reason}</p>
              </li>)}</ol>
            </details>
            {!!variant.beat_timing?.length && <RoughCutBeats beats={comparison.beats} timing={variant.beat_timing} />}
            {variant.stale && <p role="status">{t('plan.rough_cut_source_changed')}</p>}
            <button type="button" className={selected ? 'btn btn-sm' : 'btn btn-sm btn-primary'} disabled={disabled || !file || variant.stale || selected}
              onClick={() => onChoose({ chapterId: chapter.chapter_id, comparisonId: comparison.id, variantId: variant.id })}>
              {selected && <Check size={14} />}{t(selected ? 'plan.rough_cut_selected' : 'plan.rough_cut_choose')}
            </button>
          </article>;
        })}
      </div>
    </>}
  </details>;
}
