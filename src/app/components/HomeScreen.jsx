import { textMatcher } from '../../../shared/searchText.mjs';
import { preferenceStorage } from '../../state/preferences.js';
import React, { useEffect, useId, useRef, useState } from 'react';
import { Film, FolderOpen, Import, LayoutGrid, LayoutTemplate, List, Monitor, Pencil, Search, Trash2, X, Settings } from 'lucide-react';
import { TemplateDialog } from '../../features/templates/components/TemplateDialog.jsx';
import { t, tn, formatDate, formatDateTime } from '../../i18n/index.js';

// ClipCraft home: a header with the three ways in (open, import, record), a compact row of formats
// for a new project, and the projects themselves as a grid or a list. One quiet surface: no hero,
// no slogans; the projects are the main content.

// ratio -> the sizeFor() short side that yields the labelled pixel size.
export const PRESETS = [
  { ratio: '16:9', label: t('home.landscape'), use: t('home.youtube_desktop'), size: '1920 × 1080', short: 1080 },
  { ratio: '9:16', label: t('home.vertical'), use: t('home.reels_tiktok_shorts'), size: '1080 × 1920', short: 1080 },
  { ratio: '1:1', label: t('home.square'), use: t('home.feed_posts'), size: '1080 × 1080', short: 1080 },
  { ratio: '4:5', label: t('home.portrait'), use: t('home.feed_portrait'), size: '1080 × 1350', short: 1080 },
  { ratio: '21:9', label: t('home.ultrawide'), use: t('home.cinematic'), size: '2520 × 1080', short: 1080 },
];
const FPS = [24, 30, 60];
const VIEW_KEY = 'clipcraft.homeView';

const fmtDate = (ts) => {
  try {
    return formatDate(ts);
  } catch {
    return '';
  }
};

// "Today" / "Yesterday" / "N days ago" inside the last week, a plain date before that.
const relDate = (ts) => {
  if (!ts) return '';
  const startOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOf(new Date()) - startOf(new Date(ts))) / 864e5);
  if (days <= 0) return t('home.today');
  if (days === 1) return t('home.yesterday');
  if (days < 7) return tn('home.days_ago', days);
  return fmtDate(ts);
};

// Where a project lives: its file name, or the automatic save.
const placeOf = (r) => (r.path ? String(r.path).split(/[\\/]/).pop() : r.slotId ? t('home.auto_saved') : '');

// The format as an outline at its true proportions, fitted in a fixed box.
function FormatShape({ ratio }) {
  const [a, b] = ratio.split(':').map(Number);
  // Fitted inside a 50 × 32 box, so every format reads at the same visual weight.
  const scale = Math.min(50 / a, 32 / b), w = a * scale, h = b * scale;
  return <span className="home-format-shape" aria-hidden="true"><span style={{ width: Math.round(w), height: Math.round(h) }} /></span>;
}

// A project's thumbnail: the video sprite's first frame, an image, or the placeholder glyph.
// Fixed cells contain the whole poster; sprite frames are clipped before fitting.
function RecentThumb({ r, placeholder = 22 }) {
  const thumb = r.thumb;
  const src = typeof thumb === 'string' ? thumb : thumb?.src;
  const [failed, setFailed] = useState(false);
  const clipId = `recent-frame-${useId().replace(/:/g, '')}`;
  useEffect(() => { setFailed(false); }, [src]);
  if (!src || failed) return <Film size={placeholder} />;
  if (thumb.kind === 'sprite') {
    const w = Math.max(1, Number(thumb.w) || 160), h = Math.max(1, Number(thumb.h) || 90);
    const count = Math.max(1, Math.floor(Number(thumb.count) || 1));
    const frame = Math.round(Math.min(1, Math.max(0, Number(thumb.at) || 0)) * (count - 1));
    return (
      <svg className="home-card-sprite" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="xMidYMid meet" aria-hidden="true">
        <defs><clipPath id={clipId}><rect width={w} height={h} /></clipPath></defs>
        <image href={src} width={w * count} height={h} x={-frame * w} clipPath={`url(#${clipId})`} onError={() => setFailed(true)} />
      </svg>
    );
  }
  return <img src={src} alt="" draggable={false} loading="lazy" onError={() => setFailed(true)} />;
}

// Asked before a project leaves the list. Removing also deletes its auto-saved copy, so the text says
// what is lost: for a project that was only auto-saved, the project itself. Cancel has the focus;
// Escape and a click outside cancel.
function RemoveDialog({ project, onCancel, onConfirm }) {
  const cancel = useRef(null);
  useEffect(() => {
    cancel.current?.focus();
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); onCancel(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);
  const name = String(project.name || t('home.untitled')).slice(0, 80), onlyAutoSaved = !project.path;
  return (
    <div className="modal-backdrop close-backdrop" role="alertdialog" aria-modal="true" aria-labelledby="remove-title" aria-describedby="remove-text"
      onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="modal close-modal">
        <div className="modal-icon error"><Trash2 size={22} /></div>
        <h3 id="remove-title" dir="auto">{onlyAutoSaved ? t('home.delete_name', { name }) : t('home.remove_name_from_projects', { name })}</h3>
        <p id="remove-text" className="muted">{onlyAutoSaved
          ? t('home.this_project_was_only_auto_saved')
          : t('home.the_project_file_stays_on_disk', { file: placeOf(project) })}</p>
        <div className="modal-actions">
          <button ref={cancel} type="button" className="btn btn-ghost" onClick={onCancel}>{t('app.cancel')}</button>
          <button type="button" className="btn btn-danger" onClick={onConfirm}><Trash2 size={14} /> {onlyAutoSaved ? t('home.delete_project') : t('home.remove')}</button>
        </div>
      </div>
    </div>
  );
}

function CardActions({ name, onRename, onRemove }) {
  return <div className="home-card-actions">
    <button type="button" className="icon-btn" aria-label={t('home.rename_named', { name })} title={t('home.rename')} onClick={onRename}><Pencil size={14} /></button>
    <button type="button" className="icon-btn home-card-x" aria-label={t('settings.remove_name', { name })} title={t('home.remove')} onClick={onRemove}><X size={15} /></button>
  </div>;
}

function RenameDialog({ item, onClose, onSave }) {
  const [name, setName] = useState(item.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const valid = name.trim() && name.trim() !== item.name;
  const submit = async event => {
    event.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError('');
    try {
      await onSave(item.entry, name.trim());
      onClose();
    } catch (error) {
      setError(error.message);
      setBusy(false);
    }
  };
  return <TemplateDialog title={t(item.template ? 'home.rename_template' : 'home.rename_project')} busy={busy} onClose={onClose}>
    <form className="home-rename-form" onSubmit={submit}>
      <label className="template-name">
        {t('home.name')}
        <input autoFocus value={name} onFocus={event => event.currentTarget.select()} maxLength={120} disabled={busy}
          onChange={event => setName(event.target.value)} />
      </label>
      {error && <p className="home-rename-error" role="alert">{error}</p>}
      <div className="modal-actions template-save-actions">
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>{t('app.cancel')}</button>
        <button type="submit" className="btn btn-primary" disabled={!valid || busy}>{t('home.rename')}</button>
      </div>
    </form>
  </TemplateDialog>;
}

const matches = (name, ratio, query) => textMatcher(query)(name) || (ratio || '').includes(query);

const readView = () => { try { return preferenceStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid'; } catch { return 'grid'; } };

export default function HomeScreen({ recents, templates = [], onUseTemplate, onRemoveTemplate, onRenameTemplate, onRenameRecent, onNew, onOpen, onOpenRecent, onRemoveRecent, onImportMedia, onRecordStart, unsavedNote, onRestoreUnsaved, onDiscardUnsaved, agentBadge = null, onSettings }) {
  const [fps, setFps] = useState(30);
  // The full app version (package.json via app:version), shown the same way as in About.
  const [version, setVersion] = useState('');
  useEffect(() => {
    window.api?.appVersion?.().then((v) => { if (v) setVersion(v); }).catch(() => {});
  }, []);
  const [view, setView] = useState(readView);
  const chooseView = (v) => { setView(v); try { preferenceStorage.setItem(VIEW_KEY, v); } catch { /* the choice just isn't remembered */ } };
  const [query, setQuery] = useState('');
  const [section, setSection] = useState('projects');
  const [renaming, setRenaming] = useState(null);
  const showTemplates = section === 'templates';
  const chooseSection = next => { setSection(next); setQuery(''); };
  const q = query.trim().toLowerCase();
  const shown = q ? recents.filter(r => matches(r.name, r.ratio, q)) : recents;
  const shownTemplates = q ? templates.filter(template => matches(template.title, template.ratio, q)) : templates;
  const searchKey = showTemplates ? 'home.search_templates' : 'home.search_projects';
  const latest = recents[0] || null;
  const [removing, setRemoving] = useState(null); // the project awaiting confirmation

  const [removingTemplate, setRemovingTemplate] = useState(null);

  return (
    <div className="home">
      <header className="home-top">
        <div className="home-brand">
          <img src="./logo.svg" alt="" className="home-logo" draggable={false} />
          <span className="home-name">ClipCraft</span>
          <span className="home-ver">{version ? t('home.version', { version }) : 'ClipCraft'}</span>
        </div>
        <nav className="home-actions" aria-label={t('home.start')}>
          {agentBadge}
          <button type="button" className="btn home-action" onClick={onOpen}><FolderOpen size={15} /><span>{t('home.open_project')}</span></button>
          <button type="button" className="btn home-action" onClick={onImportMedia}><Import size={15} /><span>{t('home.import_media')}</span></button>
          <button type="button" className="btn home-action" onClick={() => onRecordStart?.(fps)}><Monitor size={15} /><span>{t('home.record_screen')}</span></button>
          {/* Settings reachable before a project is open (voices, agents, external MCP agents, keys): the
              same control as the editor's top bar. */}
          {onSettings && <button type="button" className="icon-btn settings-btn home-settings" onClick={onSettings} aria-label={t('home.settings')} title={t('home.settings')}><Settings size={17} /></button>}
        </nav>
      </header>

      <main className="home-body">
        {unsavedNote && (
          <div className="home-recover" role="status">
            <div>
              <b>{t('home.recover_a_previous_session')}</b>
              <span> {t('home.a_local_recovery_copy_is_available_time', { time: formatDateTime(unsavedNote.savedAt) })}</span>
            </div>
            <div className="home-recover-actions">
              <button className="btn btn-primary btn-sm" onClick={onRestoreUnsaved}>{t('home.restore')}</button>
              <button className="btn btn-sm" onClick={onDiscardUnsaved}>{t('home.discard')}</button>
            </div>
          </div>
        )}

        <section className="home-section" aria-labelledby="home-new-title">
          <div className="home-section-head">
            <h2 id="home-new-title">{t('home.new_project')}</h2>
            <span className="home-seg home-fps" role="group" aria-label={t('home.frame_rate')}>
              {FPS.map((f) => (
                <button key={f} type="button" className={fps === f ? 'on' : ''} aria-pressed={fps === f} onClick={() => setFps(f)}>{t('home.fps_value', { fps: f })}</button>
              ))}
            </span>
          </div>
          <div className="home-formats">
            {PRESETS.map((p) => (
              <button key={p.ratio} type="button" className="home-frame-card" onClick={() => onNew(p, fps)} aria-label={t('home.new_ratio_project', { ratio: p.ratio })} title={`${p.label} · ${p.use}`}>
                <FormatShape ratio={p.ratio} />
                <span className="home-format-text">
                  <b>{p.ratio}</b>
                  <span>{p.label}</span>
                </span>
                <span className="home-format-size">{p.size}</span>
              </button>
            ))}
          </div>
        </section>

        <section className={`home-section ${showTemplates ? 'home-templates' : 'home-recents'}`}
          aria-label={t(showTemplates ? 'templates.my_templates' : 'home.projects')}>
          <div className="home-section-head">
            <div className="home-seg home-library-tabs" role="group" aria-label={t('home.library_view')}>
              <button type="button" className={!showTemplates ? 'on' : ''} aria-pressed={!showTemplates}
                onClick={() => chooseSection('projects')}><Film size={15} /> {t('home.projects')}</button>
              <button type="button" className={showTemplates ? 'on' : ''} aria-pressed={showTemplates}
                onClick={() => chooseSection('templates')}><LayoutTemplate size={15} /> {t('home.templates')}</button>
            </div>
            {(showTemplates ? templates.length > 0 : recents.length > 0) && (
              <div className="home-tools">
                <span className="home-search-wrap">
                  <Search size={14} aria-hidden="true" />
                  <input type="search" className="home-search" placeholder={t(searchKey)} value={query}
                    onChange={e => setQuery(e.target.value)} aria-label={t(showTemplates ? searchKey : 'home.search_recent_projects')} />
                </span>
                {!showTemplates && <span className="home-seg home-view" role="group" aria-label={t('home.project_view')}>
                  <button type="button" className={view === 'grid' ? 'on' : ''} aria-pressed={view === 'grid'} aria-label={t('home.grid_view')} title={t('home.grid')} onClick={() => chooseView('grid')}><LayoutGrid size={14} /></button>
                  <button type="button" className={view === 'list' ? 'on' : ''} aria-pressed={view === 'list'} aria-label={t('home.list_view')} title={t('home.list')} onClick={() => chooseView('list')}><List size={14} /></button>
                </span>}
              </div>
            )}
          </div>

          {showTemplates && <>
            {!templates.length && <div className="home-empty">
              <LayoutTemplate size={22} aria-hidden="true" />
              <p><b>{t('home.no_templates_yet')}</b></p>
              <p className="muted">{t('home.save_project_as_template')}</p>
            </div>}
            {templates.length > 0 && !shownTemplates.length && <p className="home-none muted">{t('home.no_templates_match', { query })}</p>}
            {shownTemplates.length > 0 && <div className="home-grid">
              {shownTemplates.map(template => (
                <div key={template.id} className="home-card home-template-card">
                  <button type="button" className="home-card-open" onClick={() => onUseTemplate(template.id)}
                    aria-label={t('templates.use_named', { title: template.title })}>
                    <span className="home-card-thumb"><LayoutTemplate size={26} aria-hidden="true" /></span>
                    <span className="home-card-body">
                      <b className="home-card-name" dir="auto">{template.title}</b>
                      <span className="home-card-meta">{template.ratio} · {t('templates.use')}</span>
                    </span>
                  </button>
                  <CardActions name={template.title}
                    onRename={() => setRenaming({ name: template.title, entry: template, template: true })}
                    onRemove={() => setRemovingTemplate(template)} />
                </div>
              ))}
            </div>}
          </>}
          {!showTemplates && !recents.length && (
            <div className="home-empty">
              <Film size={22} aria-hidden="true" />
              <p><b>{t('home.no_projects_yet')}</b></p>
              <p className="muted">{t('home.choose_a_format_above_or_open_a_project_fi')}</p>
            </div>
          )}
          {!showTemplates && recents.length > 0 && !shown.length && <p className="home-none muted">{t('home.no_projects_match_query', { query })}</p>}

          {!showTemplates && shown.length > 0 && view === 'grid' && (
            <div className="home-grid">
              {shown.map((r) => {
                const resume = r === latest, name = r.name || t('home.untitled');
                return (
                  <div key={r.slotId || r.path} className={`home-card${resume ? ' home-card-latest' : ''}`}>
                    <button type="button" className="home-card-open" onClick={() => onOpenRecent(r)} title={r.path || name} aria-label={resume ? t('home.resume_name', { name }) : t('home.open_name', { name })}>
                      <span className="home-card-thumb"><RecentThumb r={r} /></span>
                      <span className="home-card-body">
                        <b className="home-card-name" dir="auto">{name}</b>
                        <span className="home-card-meta">{[r.ratio || '16:9', relDate(r.modifiedAt), r.slotId && !r.path ? t('home.auto_saved') : ''].filter(Boolean).join(' · ')}</span>
                      </span>
                    </button>
                    <CardActions name={name} onRename={() => setRenaming({ name, entry: r })} onRemove={() => setRemoving(r)} />
                  </div>
                );
              })}
            </div>
          )}

          {!showTemplates && shown.length > 0 && view === 'list' && (
            <div className="home-list" role="table" aria-label={t('home.projects')}>
              <div className="home-row home-row-head" role="row">
                <span role="columnheader">{t('home.name')}</span><span role="columnheader">{t('home.format')}</span><span role="columnheader">{t('home.modified')}</span><span role="columnheader">{t('home.location')}</span><span />
              </div>
              {shown.map((r) => {
                const resume = r === latest, name = r.name || t('home.untitled');
                return (
                  <div key={r.slotId || r.path} className={`home-row home-card${resume ? ' home-card-latest' : ''}`} role="row">
                    <button type="button" className="home-card-open" onClick={() => onOpenRecent(r)} title={r.path || name} aria-label={resume ? t('home.resume_name', { name }) : t('home.open_name', { name })}>
                      <span className="home-card-thumb"><RecentThumb r={r} placeholder={16} /></span>
                      <b className="home-card-name" dir="auto">{name}</b>
                    </button>
                    <span className="home-row-cell" role="cell">{r.ratio || '16:9'}</span>
                    <span className="home-row-cell home-card-meta" role="cell">{relDate(r.modifiedAt)}</span>
                    <span className="home-row-cell home-row-place" role="cell" title={r.path || ''}>{placeOf(r)}</span>
                    <CardActions name={name} onRename={() => setRenaming({ name, entry: r })} onRemove={() => setRemoving(r)} />
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </main>
      {renaming && <RenameDialog item={renaming} onClose={() => setRenaming(null)} onSave={renaming.template ? onRenameTemplate : onRenameRecent} />}
      {removing && <RemoveDialog project={removing} onCancel={() => setRemoving(null)} onConfirm={() => { const r = removing; setRemoving(null); onRemoveRecent(r); }} />}
      {removingTemplate && (
        <TemplateDialog title={t('templates.remove_named', { title: removingTemplate.title })}
          onClose={() => setRemovingTemplate(null)}>
          <div className="modal-actions">
            <button autoFocus className="btn btn-ghost" onClick={() => setRemovingTemplate(null)}>{t('app.cancel')}</button>
            <button className="btn btn-danger" onClick={() => {
              onRemoveTemplate(removingTemplate.id);
              setRemovingTemplate(null);
            }}>{t('home.remove')}</button>
          </div>
        </TemplateDialog>
      )}
    </div>
  );
}
