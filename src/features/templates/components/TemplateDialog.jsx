import { useEffect, useId, useRef, useState } from 'react';
import { showAlert } from '../../../app/dialogs.js';
import { t } from '../../../i18n/index.js';

export function TemplateDialog({ title, onClose, busy, children }) {
  const ref = useRef(null);
  const heading = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} className="modal project-template-modal" aria-modal="true" aria-labelledby={heading}
      onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
      <h3 id={heading}>{title}</h3>
      {children}
    </dialog>
  );
}

export function SaveTemplateDialog({ project, candidates, onClose, onSave }) {
  const [title, setTitle] = useState(project.name || '');
  const [fields, setFields] = useState(() => candidates.map((entry, index) => ({
    track: entry.track, clipId: entry.clip.id, kind: entry.kind, inputPath: entry.inputPath,
    label: entry.name?.trim().slice(0, 120).split('\n')[0] || t(entry.kind === 'text' ? 'templates.title_field' : 'templates.photo'),
    checked: !entry.locked && entry.marked,
    index,
  })));
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState('');
  const [photoPlaceholders, setPhotoPlaceholders] = useState(false);
  const hasPhotos = candidates.some(entry => entry.kind !== 'text' && !entry.locked && !entry.background && !entry.flattened);
  const selected = fields.filter(field => field.checked);
  const valid = title.trim() && selected.length > 0 && selected.every(field => field.label.trim());
  const update = (index, patch) => setFields(current => current.map(field => field.index === index ? { ...field, ...patch } : field));
  const togglePhotoPlaceholders = event => {
    const checked = event.target.checked;
    setPhotoPlaceholders(checked);
    if (!checked) return;
    setFields(current => {
      let photo = 0;
      return current.map(field => {
        const entry = candidates[field.index];
        if (field.kind === 'text' || entry.locked || entry.background || entry.flattened) return field;
        photo++;
        const generatedName = field.label === entry.name?.trim().slice(0, 120) &&
          /^[a-f0-9]{16,}(?:[-_.]|$)/i.test(field.label);
        return { ...field, checked: true, label: generatedName ? t('templates.numbered_photo', { n: photo }) : field.label };
      });
    });
  };
  const submit = async event => {
    event.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError('');
    setProgress(null);
    try {
      const fields = selected.map(({ track, clipId, kind, label, inputPath }) => ({ track, clipId, kind, label: label.trim(), ...(inputPath ? { inputPath } : {}) }));
      const substitutions = await onSave({ version: 1, title: title.trim(), fields }, { photoPlaceholders, onProgress: setProgress });
      onClose();
      if (substitutions?.length) {
        const more = substitutions.length > 5 ? '\n…' : '';
        showAlert(t('templates.saved_with_missing_media') + '\n' + substitutions.slice(0, 5).join('\n') + more);
      }
    } catch (failure) {
      setError(failure.message);
      setBusy(false);
    }
  };
  return (
    <TemplateDialog title={t('templates.save')} onClose={onClose} busy={busy}>
      <form onSubmit={submit}>
        <label className="template-name">{t('templates.name')}
          <input autoFocus value={title} maxLength={120} disabled={busy} onChange={event => setTitle(event.target.value)} />
        </label>
        {hasPhotos && <div className="template-photo-placeholders">
          <label>
            <input type="checkbox" checked={photoPlaceholders} disabled={busy} onChange={togglePhotoPlaceholders} />
            {t('templates.photo_placeholders')}
          </label>
          {photoPlaceholders && <p className="muted">{t('templates.photo_placeholders_hint')}</p>}
        </div>}
        <fieldset className="template-candidates" disabled={busy}>
          <legend>{t('templates.choose_fields')}</legend>
          {!candidates.length && <p className="muted">{t('templates.no_eligible_fields')}</p>}
          {fields.map((field, index) => {
            const entry = candidates[index];
            const kind = t(field.kind === 'graphic-image' ? 'templates.graphic_photo' : field.kind === 'image' ? 'templates.photo' : 'templates.title_field');
            return (
              <div className="template-candidate" key={index}>
                <label title={entry.name}>
                  <input type="checkbox" checked={field.checked} disabled={entry.locked}
                    onChange={event => update(index, { checked: event.target.checked })} />
                  <span>{kind} · {entry.start.toFixed(1)}s{entry.locked ? ' · ' + t('templates.locked') : ''}</span>
                </label>
                <input aria-label={t('templates.field_label', { kind, time: entry.start.toFixed(1) })}
                  value={field.label} maxLength={120} disabled={entry.locked || !field.checked}
                  onChange={event => update(index, { label: event.target.value })} />
              </div>
            );
          })}
        </fieldset>
        {error && <p role="alert">{error}</p>}
        {busy && <p className="muted template-save-progress" role="status">
          {progress?.total ? t('templates.preparing_graphics_progress', progress) :
            t(progress?.writing ? 'templates.writing_template' : 'templates.preparing_template')}
        </p>}
        <div className="modal-actions template-save-actions">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>{t('app.cancel')}</button>
          <button type="submit" className="btn btn-primary" disabled={busy || !valid}>{t(busy ? 'topbar.saving' : 'templates.save')}</button>
        </div>
      </form>
    </TemplateDialog>
  );
}
