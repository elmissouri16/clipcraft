// User-interface text in the renderer (docs/design/localization.md). Every string the UI shows comes
// from shared/i18n/<language>.json through t(); English is the fallback for a missing key. The
// language is settled once, before React renders (main.jsx reads it from the main process), and a
// change applies when ClipCraft restarts, so t() can be called from anywhere, including module-level
// tables, without a hook.
import React from 'react';
import en from '../../shared/i18n/en.json' with { type: 'json' };
import fr from '../../shared/i18n/fr.json' with { type: 'json' };
import es from '../../shared/i18n/es.json' with { type: 'json' };
import ar from '../../shared/i18n/ar.json' with { type: 'json' };

const DICTS = { en, fr, es, ar };
export const LANGUAGES = [
  { id: 'system', label: 'System language' },
  { id: 'en', label: 'English' },
  { id: 'fr', label: 'Français' },
  { id: 'es', label: 'Español' },
  { id: 'ar', label: 'العربية' },
];
let lang = 'en';

// 'system' or an unknown value resolves from the OS/browser language; anything we do not have is English.
export function resolveLanguage(preference, systemLanguage = (typeof navigator !== 'undefined' && navigator.language) || 'en') {
  if (preference && preference !== 'system' && DICTS[preference]) return preference;
  const base = String(systemLanguage || 'en').toLowerCase().slice(0, 2);
  return DICTS[base] ? base : 'en';
}
export function setLanguage(preference, systemLanguage) {
  lang = resolveLanguage(preference, systemLanguage);
  if (typeof document !== 'undefined') { document.documentElement.lang = lang; document.documentElement.dir = isRTL() ? 'rtl' : 'ltr'; }
  return lang;
}
export const getLanguage = () => lang;
// True when the interface runs right to left. CSS follows the document direction by itself; only code that
// works with pointer or window coordinates needs to ask.
export const isRTL = () => lang === 'ar';

// A name in a right-to-left script that ends in digits before its extension ("فيديو 2024.mp4") would show the
// extension first; a left-to-right mark keeps "2024.mp4" together. Every other text comes back unchanged.
export const fileText = (name) => (/[\u0590-\u08ff]/.test(name) ? String(name).replace(/(?<![\d([])[([]?\d[\d()[\]_.-]*\.[A-Za-z0-9]{2,5}$/, '\u200e$&') : name);
// Right-to-left text: a value set into it (a file name, "1920×1080", a shortcut) is wrapped in Unicode isolates so
// its own characters keep their order and do not reorder the sentence around it; plain numbers and Arabic words
// already sit correctly. A number with its unit ("4 GB", "50%") and a sign or dot before a word (".cube") get a
// left-to-right mark, or they would read "GB 4" and "cube.". Left-to-right languages get the text unchanged.
const isolate = (value) => (isRTL() && !/^([\d.,:]+|[\p{Script=Arabic}\s]*)$/u.test(value) ? `\u2068${fileText(value)}\u2069` : value);
const UNIT = /(?<![-+_A-Za-z0-9.,:\u200e\u2068<])(?=[-+.≈~@/][A-Za-z0-9]|[≈~] \d|\d[\d.,:]*\s?[A-Za-z×%])/g;
const fill = (s, params) => {
  const text = params ? s.replace(/\{(\w+)\}/g, (m, k) => (params[k] === undefined || params[k] === null ? m : isolate(String(params[k])))) : s;
  return isRTL() ? text.replace(UNIT, '\u200e') : text;
};
// The text for a key, with {name} placeholders filled. A missing key falls back to English, then to the key.
export function t(key, params) {
  const s = DICTS[lang][key] ?? en[key] ?? key;
  return fill(s, params);
}
// Plural forms: the key holds an object { one, other, ... } selected with Intl.PluralRules for the
// language; {count} is filled in. tn('library.items', 3) -> "3 items". Arabic also has zero, two, few and
// many; a form a language leaves out uses `other`.
const rules = {};
export function tn(key, count, params) {
  const forms = DICTS[lang][key] ?? en[key];
  if (!forms || typeof forms !== 'object') return t(key, { count, ...params });
  const rule = (rules[lang] ||= new Intl.PluralRules(lang));
  const form = forms[rule.select(count)] ?? forms.other ?? Object.values(forms)[0];
  return fill(form, { count, ...params });
}
// Text with simple markup: <b>…</b>, <i>…</i>, <code>…</code>, <kbd>…</kbd>, and any tag given in
// `tags` as a function of the inner text (for a link or a button). Returns React children.
export function rich(key, params, tags = {}) {
  const text = t(key, params);
  const out = [];
  const re = /<(\w+)>([\s\S]*?)<\/\1>|<(\w+)\s*\/>/g;
  let last = 0, m, i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tag = m[1] || m[3], inner = m[2] ?? '';
    const custom = tags[tag];
    if (custom) out.push(React.createElement(React.Fragment, { key: i++ }, custom(inner)));
    else if (tag === 'br') out.push(React.createElement('br', { key: i++ }));
    else out.push(React.createElement(['b', 'i', 'code', 'kbd', 'small', 'em', 'strong'].includes(tag) ? tag : 'span', { key: i++ }, inner));
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out.length === 1 ? out[0] : out;
}
// Dates and numbers follow the language. Arabic keeps Latin digits, so a value reads the same as the timecodes,
// sliders and number fields around it.
const locale = () => (lang === 'ar' ? 'ar-u-nu-latn' : lang);
export const formatDate = (value, options = { day: 'numeric', month: 'short', year: 'numeric' }) => new Date(value).toLocaleDateString(locale(), options);
export const formatDateTime = (value, options = { dateStyle: 'medium', timeStyle: 'short' }) => new Date(value).toLocaleString(locale(), options);
export const formatNumber = (value, options) => new Intl.NumberFormat(locale(), options).format(value);
