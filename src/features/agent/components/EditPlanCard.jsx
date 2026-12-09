import React from 'react';
import { Check, ClipboardList, PencilLine } from 'lucide-react';
import { activityTime } from '../toolActivity.js';
import { t } from '../../../i18n/index.js';

const PLATFORM = { tiktok: 'TikTok', reels: 'Reels', shorts: 'Shorts', youtube: 'YouTube', podcast: t('plan.podcast_clip'), tutorial: t('plan.tutorial'), vlog: t('plan.vlog'), ad: t('plan.ad'), other: '' };
const text = value => typeof value === 'string' ? value : '';
const items = value => Array.isArray(value) ? value.filter(v => typeof v === 'string' && v) : [];

function Section({ label, list }) {
  const values = items(list);
  if (!values.length) return null;
  return <div className="plan-section"><span className="plan-label">{label}</span><ul>{values.map((v, i) => <li key={i} dir="auto">{v}</li>)}</ul></div>;
}

export default function EditPlanCard({ plan, mediaNames, label = 'plan.edit_plan', notice, actionable, onApprove, onChange, onDismiss }) {
  if (!plan || typeof plan !== 'object') return null;
  const story = Array.isArray(plan.story) ? plan.story.filter(s => s && text(s.note)) : [];
  const meta = [PLATFORM[plan.platform] || '', Number.isFinite(plan.target_duration_sec) ? t('plan.seconds_target', { seconds: Math.round(plan.target_duration_sec) }) : '',
    plan.style_profile?.id === 'action-first' ? t('plan.action_first') : plan.style_profile?.name].filter(Boolean);
  return <section className="edit-plan" aria-label={t(label)}>
    <header><ClipboardList size={14} aria-hidden="true" /><b>{t(label)}</b>{meta.length > 0 && <span>{meta.join(' · ')}</span>}</header>
    {text(plan.goal) && <p className="plan-goal" dir="auto">{plan.goal}</p>}
    {notice && <p role="status">{notice}</p>}
    {text(plan.audience) && <div className="plan-section"><span className="plan-label">{t('plan.audience')}</span><p dir="auto">{plan.audience}</p></div>}
    {text(plan.promise) && <div className="plan-section"><span className="plan-label">{t('plan.promise')}</span><p dir="auto">{plan.promise}</p></div>}
    {text(plan.hook) && <div className="plan-section"><span className="plan-label">{t('plan.hook')}</span><p dir="auto">{plan.hook}</p></div>}
    {story.length > 0 && <div className="plan-section"><span className="plan-label">{t('plan.story')}</span>
      <ol className="plan-story">{story.map((s, i) => <li key={s.chapter_id ?? i}>
        {Number.isFinite(s.start_sec) && <time>{activityTime(s.start_sec)}{Number.isFinite(s.end_sec) ? `–${activityTime(s.end_sec)}` : ''}</time>}
        <div>
          {s.title && <p dir="auto"><strong>{s.title}</strong></p>}
          <p dir="auto">{s.note}</p>
          {s.beats?.map(beat => <div className="plan-beat" key={beat.id}>
            <p dir="auto"><strong>{beat.line}</strong> · {t('plan.beat_time_hold', { time: activityTime(beat.at_sec), hold: `${beat.min_hold_sec}` })}</p>
            <p dir="auto">{beat.visual}</p>
            {beat.payoff_at_sec !== undefined && <small>{t('plan.payoff_target', { time: beat.payoff_at_sec.toFixed(2) })}</small>}
            <small dir="auto">{beat.source ? `${mediaNames?.get(beat.source.media_id) || beat.source.media_id} · ${activityTime(beat.source.start_sec)}–${activityTime(beat.source.end_sec)}` : t('plan.beat_source_needed')}</small>
          </div>)}
          {s.status && <small>{t('plan.chapter_' + s.status)}</small>}
          {s.checkpoint_note && <p dir="auto">{s.checkpoint_note}</p>}
          {s.missing?.length > 0 && <p dir="auto">{t('plan.outstanding_work', { items: s.missing.join(' · ') })}</p>}
        </div>
      </li>)}</ol>
    </div>}
    <Section label={t('plan.cuts')} list={plan.cuts} />
    <Section label={t('plan.visuals')} list={plan.visuals} />
    <Section label={t('edit-plan-card.audio')} list={plan.audio} />
    {text(plan.captions) && <div className="plan-section"><span className="plan-label">{t('edit-plan-card.captions')}</span><p dir="auto">{plan.captions}</p></div>}
    <Section label={t('plan.questions')} list={plan.questions} />
    {actionable && <div className="plan-actions">
      {onApprove && <button type="button" className="btn btn-sm btn-primary" onClick={onApprove}><Check size={13} /> {t('plan.approve_plan')}</button>}
      {onChange && <button type="button" className="btn btn-sm" onClick={onChange}><PencilLine size={13} /> {t('plan.change')}</button>}
      {onDismiss && <button type="button" className="btn btn-sm" onClick={onDismiss}>{t('plan.dismiss_proposal')}</button>}
    </div>}
  </section>;
}
