import React, { useState } from 'react';
import { EDITORIAL_STYLE_FIELDS, normalizeStyleProfile } from '../../../../shared/editorialPlan.mjs';
import { preferenceStorage } from '../../../state/preferences.js';
import { t } from '../../../i18n/index.js';

const KEY = 'clipcraft.editorialStyles';

function readProfiles() {
  try {
    const data = JSON.parse(preferenceStorage.getItem(KEY) || '[]');
    return Array.isArray(data) ? data.slice(0, 40).map(normalizeStyleProfile).filter(style => style?.name) : [];
  } catch { return []; }
}

export default function EditorialStyles({ project, approved, disabled, onSelect }) {
  const [profiles, setProfiles] = useState(readProfiles);
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState('');
  const active = project.editorialStyle;
  const stored = profiles.find(profile => profile.id === active?.id);
  const detached = active?.name && !stored;
  const begin = () => {
    const base = approved?.style_profile || active;
    setDraft({ name: project.name || '', pacing: approved?.cuts?.join('. ') || base?.pacing || '',
      captions: approved?.captions || base?.captions || '', picture: base?.picture || approved?.visuals?.join('. ') || '',
      graphics: base?.graphics || approved?.visuals?.join('. ') || '', audio: approved?.audio?.join('. ') || base?.audio || '' });
    setError('');
  };
  const save = event => {
    event.preventDefault();
    if (disabled) return;
    const current = readProfiles(), live = current.find(profile => profile.id === draft.id);
    const profile = normalizeStyleProfile({ ...draft, id: draft.id || `style-${crypto.randomUUID()}`, version: (live?.version || 0) + 1 });
    if (!profile) { setError(t('plan.style_incomplete')); return; }
    if (!live && current.length >= 40) { setError(t('plan.style_limit')); return; }
    const next = live ? current.map(item => item.id === profile.id ? profile : item) : [...current, profile];
    try { preferenceStorage.setItem(KEY, JSON.stringify(next)); }
    catch { setError(t('plan.style_save_failed')); return; }
    setProfiles(next);
    setDraft(null);
    onSelect(profile);
  };
  return <details className="pilot-editorial-styles">
    <summary>{t('plan.editing_style')}{active && ` · ${active.name || t('plan.action_first')}`}</summary>
    <label>
      <span>{t('plan.editing_style')}</span>
      <select value={active?.id || ''} disabled={disabled} onChange={event => {
        const id = event.target.value;
        setDraft(null);
        setError('');
        onSelect(id === 'action-first' ? normalizeStyleProfile(id) : profiles.find(item => item.id === id) || null);
      }}>
        <option value="">{t('plan.style_from_brief')}</option>
        <option value="action-first">{t('plan.action_first')}</option>
        {detached && <option value={active.id}>{active.name}</option>}
        {profiles.map(profile => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
      </select>
    </label>
    <div className="plan-actions">
      <button className="btn btn-sm" type="button" disabled={disabled} onClick={begin}>{t('plan.save_style_from_project')}</button>
      {stored && <button className="btn btn-sm" type="button" disabled={disabled} onClick={() => { setDraft(stored); setError(''); }}>{t('plan.edit_style')}</button>}
    </div>
    {draft && <form onSubmit={save}>
      <label><span>{t('plan.style_name')}</span><input required maxLength={80} disabled={disabled} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
      {EDITORIAL_STYLE_FIELDS.map(key => <label key={key}><span>{t(`plan.style_${key}`)}</span>
        <textarea rows={2} maxLength={280} disabled={disabled} value={draft[key]?.slice(0, 280) || ''} onChange={event => setDraft({ ...draft, [key]: event.target.value })} />
      </label>)}
      <div className="plan-actions"><button className="btn btn-sm btn-primary" disabled={disabled}>{t('plan.save_style')}</button>
        <button className="btn btn-sm" type="button" onClick={() => { setDraft(null); setError(''); }}>{t('app.cancel')}</button></div>
    </form>}
    {error && <p role="alert">{error}</p>}
  </details>;
}
