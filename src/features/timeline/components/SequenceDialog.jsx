import React, { useEffect, useRef } from 'react';
import { MonitorCog, ShieldCheck } from 'lucide-react';
import { t } from '../../../i18n/index.js';

// Shown when the first video placed on the main track has another shape or frame rate than the
// project. Nothing changes until the user picks: keep the project as it is, or take the video's format.
export default function SequenceDialog({ media, mismatch, onChangeSettings, onKeepSettings, onCancel }) {
  const { video, project, fields } = mismatch;
  const shape = fields.includes('ratio');
  const keep = useRef(null);
  useEffect(() => {
    const previous = document.activeElement;
    keep.current?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, []);
  const keys = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel(); return; }
    if (e.key !== 'Tab') return;
    const buttons = [...e.currentTarget.querySelectorAll('button')], at = buttons.indexOf(document.activeElement);
    e.preventDefault();
    buttons[(at + (e.shiftKey ? buttons.length - 1 : 1)) % buttons.length]?.focus();
  };
  const unknown = t('sequence-dialog.unknown');
  const fps = (value) => (value ? t('sequence-dialog.fps_value', { fps: Math.round(value * 100) / 100 }) : unknown);
  const rows = [
    { key: 'ratio', label: t('topbar.aspect_ratio'), v: video.ratio || unknown, p: project.ratio || unknown },
    { key: 'resolution', label: t('export.resolution'), v: `${video.w} × ${video.h}`, p: `${project.w} × ${project.h}` },
    { key: 'fps', label: t('home.frame_rate'), v: fps(video.fps), p: fps(project.fps) },
  ];
  const column = (title, side) => (
    <div className="seq-col">
      <span className="seq-col-title">{title}</span>
      {rows.map((r) => (
        <div key={r.key} className={`seq-row ${fields.includes(r.key) ? 'diff' : ''}`}>
          <span>{r.label}</span><b>{r[side]}</b>
        </div>
      ))}
    </div>
  );
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="seq-title" aria-describedby="seq-help" onKeyDown={keys}>
      <div className="modal seq-modal">
        <h3 id="seq-title">{t(shape ? 'sequence-dialog.different_shape' : 'sequence-dialog.different_frame_rate')}</h3>
        <p className="muted" id="seq-help">{t(shape ? 'sequence-dialog.keep_or_change_shape' : 'sequence-dialog.keep_or_change_frame_rate', { name: media.name })}</p>
        <div className="seq-diff">
          {column(t('sequence-dialog.imported_video'), 'v')}
          {column(t('library.this_project'), 'p')}
        </div>
        <div className="modal-actions seq-actions">
          <button className="btn btn-ghost" onClick={onCancel}>{t('app.cancel')}</button>
          <button className="btn" onClick={onChangeSettings}>
            <MonitorCog size={15} /> {t('sequence-dialog.change_project_settings')}
          </button>
          <button className="btn btn-primary" ref={keep} onClick={onKeepSettings}>
            <ShieldCheck size={15} /> {t('sequence-dialog.keep_current_settings')}
          </button>
        </div>
      </div>
    </div>
  );
}
