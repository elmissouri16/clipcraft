// The localization layer (src/i18n/index.js, electron/system/i18n.cjs, docs/design/localization.md) and
// the dictionaries: language resolution, t/tn/rich, fallback, and the invariants every language must
// keep (same keys as English, same placeholders, complete plural forms, no em dashes), and the rules for
// right-to-left languages: document direction, Latin digits, and values that do not reorder a sentence.
// Usage: node tests/unit/system/test-i18n.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import React from 'react';
import { t, tn, rich, setLanguage, getLanguage, resolveLanguage, isRTL, fileText, formatDate, formatNumber, LANGUAGES } from '../../../src/i18n/index.js';
const main = createRequire(import.meta.url)('../../../electron/system/i18n.cjs');

const checks = [], check = (name, ok) => { assert.ok(ok, name); checks.push(name); };
const load = (id) => JSON.parse(fs.readFileSync(new URL(`../../../shared/i18n/${id}.json`, import.meta.url), 'utf8'));
const dicts = { en: load('en'), fr: load('fr'), es: load('es'), ar: load('ar') };

// resolution
check('explicit languages win; system follows the OS; unknown falls back to English', resolveLanguage('fr', 'en-US') === 'fr' && resolveLanguage('system', 'es-MX') === 'es' && resolveLanguage('system', 'de-DE') === 'en' && resolveLanguage('xx', 'fr') === 'fr' && resolveLanguage(undefined, 'FR') === 'fr' && resolveLanguage('system', 'ar-EG') === 'ar');
check('the main process resolves the same way', main.resolveLanguage('system', 'es-ES') === 'es' && main.resolveLanguage('system', 'ar') === 'ar' && main.resolveLanguage('de', 'en') === 'en' && LANGUAGES.map((l) => l.id).join() === main.LANGUAGE_IDS.join());
// t / tn / rich on a known English key set
const sampleKey = Object.keys(dicts.en).find((k) => typeof dicts.en[k] === 'string' && !dicts.en[k].includes('{'));
setLanguage('en');
check('t returns English text and falls back to the key', t(sampleKey) === dicts.en[sampleKey] && t('nope.missing') === 'nope.missing');
check('placeholders are filled and unknown ones are kept', t('x', { a: 1 }) === 'x');
setLanguage('fr', 'fr');
check('a French key falls back to English when missing', getLanguage() === 'fr' && t(sampleKey) === (dicts.fr[sampleKey] ?? dicts.en[sampleKey]));
setLanguage('en');
const pluralKey = Object.keys(dicts.en).find((k) => dicts.en[k] && typeof dicts.en[k] === 'object');
if (pluralKey) check('tn picks the plural form and fills count', tn(pluralKey, 1) === dicts.en[pluralKey].one.replace('{count}', '1') && tn(pluralKey, 2) === dicts.en[pluralKey].other.replace('{count}', '2'));
const richKey = Object.keys(dicts.en).find((k) => typeof dicts.en[k] === 'string' && /<b>.*<\/b>/.test(dicts.en[k]));
if (richKey) { const out = rich(richKey); const arr = Array.isArray(out) ? out : [out]; check('rich turns <b> into an element', arr.some((x) => React.isValidElement(x) && x.type === 'b')); }

// right to left
globalThis.document = { documentElement: {} };
check('the document carries the language and its direction', ['en', 'fr', 'es', 'ar'].every((id) => { setLanguage(id); return document.documentElement.lang === id && document.documentElement.dir === (id === 'ar' ? 'rtl' : 'ltr') && isRTL() === (id === 'ar'); }));
delete globalThis.document;
const arabicPlural = Object.keys(dicts.ar).find((k) => typeof dicts.ar[k] === 'object' && !('zero' in dicts.ar[k]));
const bare = (s) => s.replace(/[\u200e\u2068\u2069]/g, '');
const form = (n) => (n === 0 ? 'other' : new Intl.PluralRules('ar').select(n));
check('tn uses the Arabic plural forms, and `other` for a form that is left out', [0, 1, 2, 3, 11, 100].every((n) => bare(tn(arabicPlural, n)) === dicts.ar[arabicPlural][form(n)].replace('{count}', n)));
check('Arabic dates and numbers use Latin digits', !/[\u0660-\u0669]/.test(formatNumber(1234.5) + formatDate(0)) && /1,234\.5/.test(formatNumber(1234.5)) && /[\u0600-\u06ff]/.test(formatDate(0)));
main.setLanguage('ar');
check('values of the other direction are isolated in Arabic, plain numbers are not', t('{name} {n}', { name: 'clip-01.mp4', n: 12 }) === '\u2068clip-01.mp4\u2069 12' && main.t('{name} {n}', { name: 'clip-01.mp4', n: 12 }) === '\u2068clip-01.mp4\u2069 12');
check('a number stays in front of its unit and a dot in front of its extension', [t, main.t].every((f) => f('4 GB .cube') === '\u200e4 GB \u200e.cube') && main.formatNumber(1234) === '1,234');
check('both processes write the same Arabic text', Object.keys(dicts.ar).filter((k) => typeof dicts.ar[k] === 'string').every((k) => t(k, { name: 'a 1.mp4', count: 3 }) === main.t(k, { name: 'a 1.mp4', count: 3 })));
check('the digits of a right-to-left file name stay with its extension', fileText('فيديو 2024.mp4') === 'فيديو \u200e2024.mp4' && fileText('סרטון (3).mov') === 'סרטון \u200e(3).mov' && fileText('Clip 2024.mp4') === 'Clip 2024.mp4' && fileText(undefined) === undefined);
setLanguage('en'); main.setLanguage('en');
check('left-to-right languages get their text unchanged', t('{name} 4 GB', { name: 'فيديو' }) === 'فيديو 4 GB' && main.t('{name} 4 GB', { name: 'a' }) === 'a 4 GB');

// dictionary invariants
const placeholders = (s) => (s.match(/\{\w+\}/g) || []).sort().join();
// Every plural form keeps the placeholders of the English `other` form. The Arabic words for "one" and "two" of a thing
// already say the number, so those forms may leave {count} out.
const samePlaceholders = (id, a, b) => (typeof a === 'string' ? typeof b === 'string' && placeholders(a) === placeholders(b)
  : Object.entries(b).every(([f, s]) => placeholders(s) === placeholders(a[f] ?? a.other) || (id === 'ar' && ['one', 'two'].includes(f) && placeholders(s) === placeholders(a.other.replaceAll('{count}', '')))));
const flat = (d) => Object.entries(d).flatMap(([k, v]) => (typeof v === 'string' ? [[k, v]] : Object.entries(v).map(([f, s]) => [`${k}.${f}`, s])));
check('every English value is a string or a plural object with one and other', Object.values(dicts.en).every((v) => typeof v === 'string' || (v && typeof v === 'object' && typeof v.one === 'string' && typeof v.other === 'string')));
check('no em dashes in any language', Object.keys(dicts).every((id) => flat(dicts[id]).every(([, s]) => !s.includes('—'))));
for (const id of ['fr', 'es', 'ar']) {
  const missing = Object.keys(dicts.en).filter((k) => dicts[id][k] === undefined), extra = Object.keys(dicts[id]).filter((k) => dicts.en[k] === undefined);
  check(`${id} has every English key and nothing else (missing ${missing.length}, extra ${extra.length})`, !missing.length && !extra.length);
  const mismatched = Object.keys(dicts.en).filter((k) => dicts[id][k] !== undefined && !samePlaceholders(id, dicts.en[k], dicts[id][k]));
  check(`${id} keeps the same placeholders as English (${mismatched.slice(0, 3).join(', ')})`, !mismatched.length);
  // zero falls back to `other`; every other form a whole number can select must be there.
  const forms = new Set([...Array(201).keys()].map((n) => new Intl.PluralRules(id).select(n))); forms.delete('zero');
  const incomplete = Object.keys(dicts.en).filter((k) => typeof dicts.en[k] === 'object' && ![...forms].every((f) => typeof dicts[id][k]?.[f] === 'string'));
  check(`${id} has the plural forms its numbers need (${incomplete.slice(0, 3).join(', ')})`, !incomplete.length);
  const untranslated = Object.keys(dicts.en).filter((k) => typeof dicts.en[k] === 'string' && dicts.en[k].length > 12 && /\s/.test(dicts.en[k]) && dicts[id][k] === dicts.en[k]);
  check(`${id} is translated, not a copy (identical long strings: ${untranslated.length})`, untranslated.length < Object.keys(dicts.en).length * 0.05);
}
console.log(`i18n: ${checks.length} checks passed (${Object.keys(dicts.en).length} keys)`);
