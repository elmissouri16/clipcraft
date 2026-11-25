import { useState } from 'react';
import { t } from '../../../i18n/index.js';
import { TemplateDialog } from './TemplateDialog.jsx';

export default function PhotoFieldDialog({ label, media, current, onClose, onPickFile, onReplace }) {
  const [id, setId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const photos = media.filter(item => item.type === 'image' && item.id !== current && !item.missing && !item.templatePlaceholder);
  const replace = async operation => {
    setBusy(true);
    setError('');
    try {
      if (await operation()) onClose();
      else setBusy(false);
    } catch (failure) {
      setError(failure.message);
      setBusy(false);
    }
  };
  return (
    <TemplateDialog title={t('templates.replace_named', { label })} onClose={onClose} busy={busy}>
      {!!photos.length && <label className="template-name">{t('templates.project_photo')}
        <select value={id} disabled={busy} onChange={event => setId(event.target.value)}>
          <option value="">{t('templates.choose_photo')}</option>
          {photos.map(photo => <option key={photo.id} value={photo.id}>{photo.name}</option>)}
        </select>
      </label>}
      {error && <p role="alert">{error}</p>}
      <div className="modal-actions">
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>{t('app.cancel')}</button>
        <button type="button" className="btn" disabled={busy} onClick={() => replace(onPickFile)}>{t('templates.browse')}</button>
        {!!photos.length && <button type="button" className="btn btn-primary" disabled={!id || busy}
          onClick={() => replace(() => onReplace(id))}>{t('slot-strip.replace')}</button>}
      </div>
    </TemplateDialog>
  );
}
