/* Persian text for the PDF writer (v14.7.0). A PDF draws glyphs from
 * left to right and joins nothing, so this puts a line into visual
 * order and picks the joined shape of every letter. */

// Letter -> first of its presentation forms: isolated, final, and for
// letters that also join to the next one initial, medial.
const FORMS = new Map();
const add = (letters, first, count) => [...letters].forEach((ch, i) => {
  FORMS.set(ch, { first: first + i * count, joins: count === 4 });
});
[['آ', 0xFE81, 2], ['أ', 0xFE83, 2], ['ؤ', 0xFE85, 2], ['إ', 0xFE87, 2], ['ئ', 0xFE89, 4],
  ['ا', 0xFE8D, 2], ['ب', 0xFE8F, 4], ['ة', 0xFE93, 2], ['تثجحخ', 0xFE95, 4],
  ['دذرز', 0xFEA9, 2], ['سشصضطظعغ', 0xFEB1, 4], ['فقكلمنه', 0xFED1, 4],
  ['وى', 0xFEED, 2], ['ي', 0xFEF1, 4], ['پ', 0xFB56, 4], ['ټ', 0xFB66, 4], ['چ', 0xFB7A, 4],
  ['ژ', 0xFB8A, 2], ['ک', 0xFB8E, 4], ['گ', 0xFB92, 4], ['ۀ', 0xFBA4, 2], ['ی', 0xFBFC, 4],
].forEach((row) => add(...row));
const ALEFS = { 'آ': 0xFEF5, 'أ': 0xFEF7, 'إ': 0xFEF9, 'ا': 0xFEFB };
const MARKS = /[\u064B-\u065F\u0670]/g;

export const hasPersian = (text) => /[\u0600-\u06FF]/.test(text);

/** Logical Persian text -> presentation forms, still in reading order. */
export function joinLetters(text) {
  const chars = [...text.replace(/ه\u0654/g, 'ۀ').replace(MARKS, '')];
  let out = '';
  let joined = false; // the letter before connects to this one
  for (let i = 0; i < chars.length; i += 1) {
    const form = FORMS.get(chars[i]);
    if (!form) {
      if (chars[i] !== '\u200c') out += chars[i];
      joined = chars[i] === '\u0640';
      continue;
    }
    if (chars[i] === 'ل' && ALEFS[chars[i + 1]]) {
      out += String.fromCharCode(ALEFS[chars[i + 1]] + (joined ? 1 : 0));
      joined = false;
      i += 1;
      continue;
    }
    const next = form.joins && (FORMS.has(chars[i + 1]) || chars[i + 1] === '\u0640');
    out += String.fromCharCode(form.first + (joined ? 1 : 0) + (next ? 2 : 0));
    joined = Boolean(next);
  }
  return out;
}

const DIGIT = /[0-9\u0660-\u0669\u06F0-\u06F9]/;
const MIRROR = { '(': ')', ')': '(', '[': ']', ']': '[', '<': '>', '>': '<', '«': '»', '»': '«' };

/** One line in the order it is drawn, from left to right, as runs of
 *  { text, persian }. A sign or percent mark stays with its number. */
export function visualRuns(line, rtl) {
  const chars = [...line];
  const kinds = chars.map((ch, i) => {
    if (DIGIT.test(ch)) return 'N';
    const before = DIGIT.test(chars[i - 1] || ''); const after = DIGIT.test(chars[i + 1] || '');
    if (/[.,:/٫٬]/.test(ch) && before && after) return 'N';
    if (/[%٪]/.test(ch) && before) return 'N';
    if (/[+-]/.test(ch) && after && !/[^\s(]/.test(chars[i - 1] || '')) return 'N';
    if (/[\u0600-\u06FF\u200c]/.test(ch) && !/[،؛؟]/.test(ch)) return 'R';
    if (/[A-Za-z\u00AA-\u00FF€]/.test(ch) && !/[·×÷«»]/.test(ch)) return 'L';
    return 'O';
  });
  let strong = rtl ? 'R' : 'L';
  kinds.forEach((kind, i) => {
    // A number after a bracket or dash is not part of the Latin name
    // before it: "REWE (25 ...)".
    if (rtl && kind === 'O' && /[()\-–|·]/.test(chars[i])) strong = 'R';
    if (kind === 'N' && strong === 'L') kinds[i] = 'L';
    else if (kind === 'R' || kind === 'L') strong = kind;
  });
  const side = (kind) => (kind === undefined ? (rtl ? 'R' : 'L') : kind === 'L' ? 'L' : 'R');
  for (let i = 0; i < kinds.length; i += 1) {
    if (kinds[i] !== 'O') continue;
    let end = i;
    while (kinds[end] === 'O') end += 1;
    const same = side(kinds[i - 1]) === side(kinds[end]);
    kinds.fill(same ? side(kinds[end]) : side(undefined), i, end);
    i = end;
  }
  const levels = kinds.map((kind) => (kind === 'R' ? 1 : kind === 'N' ? 2 : rtl ? 2 : 0));
  // Words in reading order, each kept in one piece.
  let parts = [];
  chars.forEach((ch, i) => {
    const last = parts[parts.length - 1];
    if (last && last.level === levels[i]) last.text += ch;
    else parts.push({ text: ch, level: levels[i] });
  });
  for (const level of [2, 1]) {
    const next = [];
    for (let i = 0; i < parts.length; i += 1) {
      if (parts[i].level < level) { next.push(parts[i]); continue; }
      const group = [];
      while (i < parts.length && parts[i].level >= level) { group.push(parts[i]); i += 1; }
      i -= 1;
      next.push(...group.reverse());
    }
    parts = next;
  }
  const runs = [];
  for (const part of parts) {
    const drawn = part.level === 1
      ? [...joinLetters(part.text)].reverse().map((ch) => MIRROR[ch] || ch)
      : [...part.text];
    for (const ch of drawn) {
      const persian = /[\u0600-\u06FF\uFB50-\uFEFF]/.test(ch);
      const last = runs[runs.length - 1];
      if (last && last.persian === persian) last.text += ch;
      else runs.push({ text: ch, persian });
    }
  }
  return runs;
}
