import {t, tn} from '../../i18n/index.js';

// Media sources answer {error, errorKey?, errorParams?}: an English message for CraftAI and, when the
// cause is known, a text of the editor. The message alone is the fallback, e.g. for other extensions.
export function mediaErrorText({error, errorKey, errorParams} = {}) {
  if (!errorKey) return error;
  const text = errorParams?.count === undefined ? t(errorKey, errorParams) : tn(errorKey, errorParams.count, errorParams);
  return text === errorKey ? error : text;
}

export async function openMediaSource(item) {
  const result = await window.api.mediaSourceLink(item);
  return result?.error ? mediaErrorText(result) : '';
}

// A double-click adds the item, except on its own buttons: those have already acted on each click.
export const onItemDoubleClick = add => event => { if (!event.target.closest('button')) add(); };
