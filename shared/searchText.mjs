// Text folded for matching: letter case, accents, Arabic and Hebrew marks, tatweel and the spelling
// variants people mix freely (أ/إ/آ/ا, ى/ي, ة/ه, Persian ی/ک, Eastern digits) compare equal. Marks that
// change the letter in other scripts (Indic vowel signs, Japanese voicing) are kept.
const MARKS = /[\u0300-\u036f\u0591-\u05bd\u05bf-\u05c7\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06ed]/g;
const INVISIBLE = /[\u0640\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const VARIANTS = { 'ٱ': 'ا', 'ى': 'ي', 'ی': 'ي', 'ک': 'ك', 'ة': 'ه', '־': ' ' };
const digit = (char) => String(char.charCodeAt(0) & 15);

export const foldText = (text) => String(text ?? '').normalize('NFKD').replace(MARKS, '').replace(INVISIBLE, '')
  .replace(/[ٱىیکة־]/g, (char) => VARIANTS[char]).replace(/[٠-٩۰-۹]/g, digit)
  .normalize('NFC').toLocaleLowerCase().replace(/\s+/g, ' ').trim();
// A query matcher; an empty query matches everything.
export const textMatcher = (query) => { const q = foldText(query); return (text) => !q || foldText(text).includes(q); };
