// User-interface text in the main process (docs/design/localization.md): dialog titles and the
// messages the renderer shows as returned. The same dictionaries as the renderer
// (shared/i18n/<language>.json); the language comes from settings ('system' follows app.getLocale()).
const fs = require('node:fs');
const path = require('node:path');
const dir = path.join(__dirname, '..', '..', 'shared', 'i18n');
const DICTS = {};
for (const id of ['en', 'fr', 'es', 'ar']) { try { DICTS[id] = JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), 'utf8')); } catch { DICTS[id] = {}; } }
let lang = 'en';
function resolveLanguage(preference, systemLanguage = 'en') {
  if (preference && preference !== 'system' && DICTS[preference]) return preference;
  const base = String(systemLanguage || 'en').toLowerCase().slice(0, 2);
  return DICTS[base] ? base : 'en';
}
const setLanguage = (preference, systemLanguage) => (lang = resolveLanguage(preference, systemLanguage));
const getLanguage = () => lang;
const isRTL = (language = lang) => /^(ar|he|fa|ur)\b/i.test(String(language || ''));
// The same rules as the renderer (src/i18n/index.js explains them): isolate values set into right-to-left text,
// keep a number with its unit, and use Latin digits in Arabic.
const fileText = (name) => (/[\u0590-\u08ff]/.test(name) ? String(name).replace(/(?<![\d([])[([]?\d[\d()[\]_.-]*\.[A-Za-z0-9]{2,5}$/, '\u200e$&') : name);
const isolate = (value) => (isRTL() && !/^([\d.,:]+|[\p{Script=Arabic}\s]*)$/u.test(value) ? `\u2068${fileText(value)}\u2069` : value);
const UNIT = /(?<![-+_A-Za-z0-9.,:\u200e\u2068<])(?=[-+.≈~@/][A-Za-z0-9]|[≈~] \d|\d[\d.,:]*\s?[A-Za-z×%])/g;
const fill = (s, params) => {
  const text = params ? s.replace(/\{(\w+)\}/g, (m, k) => (params[k] === undefined || params[k] === null ? m : isolate(String(params[k])))) : s;
  return isRTL() ? text.replace(UNIT, '\u200e') : text;
};
const formatNumber = (value) => new Intl.NumberFormat(lang === 'ar' ? 'ar-u-nu-latn' : lang).format(value);
const t = (key, params) => fill(DICTS[lang]?.[key] ?? DICTS.en[key] ?? key, params);
module.exports = { t, setLanguage, getLanguage, resolveLanguage, isRTL, formatNumber, LANGUAGE_IDS: ['system', 'en', 'fr', 'es', 'ar'] };
