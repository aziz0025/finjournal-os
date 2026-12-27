/* FinJournal OS v13.18.2 — trilingual UI (English / Deutsch / فارسی).
 *
 * English is the source language and the default. The German and
 * Persian dictionaries live in i18n-de.js / i18n-fa.js as
 * exact-string entries [english, translation]; dynamic strings
 * use {0}, {1}, … placeholders and may reorder them per language.
 * Only the chosen language's dictionary chunk is loaded lazily
 * (v13.18.2; before, both languages shipped in one chunk), so the
 * English app pays no bundle cost and a فارسی device never
 * downloads Deutsch.
 *
 * How translation reaches the screen:
 *   - A DOM translator walks text nodes and the placeholder /
 *     title / aria-label / alt / label / data-label attributes
 *     (data-label feeds the mobile card-table field labels via CSS
 *     content:attr(data-label)), replacing exact
 *     dictionary matches and placeholder patterns. A
 *     MutationObserver keeps up with React renders, lazy pages,
 *     modals, toasts, errors and notifications.
 *   - Original English is remembered per node/attribute (WeakMaps),
 *     so switching language re-translates from the source and
 *     switching back to English restores it exactly. React state,
 *     form values and stored data are never touched: inputs,
 *     textareas, contenteditable regions and anything marked
 *     data-no-translate / .no-translate are skipped, and only exact
 *     matches or anchored patterns translate — free user text
 *     (names, descriptions, notes) does not match and stays as-is.
 *   - translateText() is also called explicitly where text leaves
 *     the DOM: browser notifications, the report email, CSV
 *     headers and the German report PDF.
 *
 * Persistence: the device choice is kept in localStorage
 * (fj-language) so the sign-in screen is already in the chosen
 * language; the per-user choice is profiles.language (v13.17.9
 * SQL), applied after sign-in and saved from Settings. Before the
 * SQL upgrade runs, saving still succeeds on the device and the
 * profile write is retried without the column (see api.js).
 *
 * Dates/numbers: central formatters (utils.js, lib/money.js) read
 * getLocale()/getNumberLocale() here. Persian uses the Gregorian
 * calendar with Dari/Persian month names and Persian digits
 * (fa-AF-u-ca-gregory), so a record date never changes meaning;
 * date entry fields stay dd/mmm/yyyy in every language.
 */

export const LANGUAGE_STORAGE_KEY = 'fj-language';
export const LANGUAGE_EVENT = 'finjournal:language';

export const LANGUAGES = [
  {
    code: 'en', label: 'English', nativeLabel: 'English',
    locale: 'en-GB', numberLocale: 'en-US', dir: 'ltr',
  },
  {
    code: 'de', label: 'German', nativeLabel: 'Deutsch',
    locale: 'de-DE', numberLocale: 'de-DE', dir: 'ltr',
  },
  {
    code: 'fa', label: 'Persian', nativeLabel: 'فارسی',
    locale: 'fa-AF-u-ca-gregory', numberLocale: 'fa-AF', dir: 'rtl',
  },
];

export function normalizeLanguage(value) {
  const code = String(value || '').trim().toLowerCase().slice(0, 2);
  return LANGUAGES.some((l) => l.code === code) ? code : null;
}

function storage() {
  try { return globalThis.localStorage || null; } catch { return null; }
}

export function getStoredLanguage() {
  return normalizeLanguage(storage()?.getItem(LANGUAGE_STORAGE_KEY));
}

let current = getStoredLanguage() || 'en';

export const getLanguage = () => current;
export const languageInfo = (code = current) =>
  LANGUAGES.find((l) => l.code === normalizeLanguage(code)) || LANGUAGES[0];
export const getLocale = () => languageInfo().locale;
export const getNumberLocale = () => languageInfo().numberLocale;
export const getDirection = () => languageInfo().dir;

/**
 * Month name as its first three letters only (user rule, v13.20.3:
 * wherever a month name appears, use the first three letters).
 * Locale-aware: January->Jan, September->Sep, Januar->Jan,
 * März->Mär, Dezember->Dez, جنوری->جنو, دسمبر->دسم.
 */
export function shortMonthName(date, timeZone) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  const long = d.toLocaleDateString(getLocale(), { month: 'long', ...(timeZone ? { timeZone } : {}) });
  return [...long.replace(/[^\p{L}]/gu, '')].slice(0, 3).join('');
}
/** '2026-12' -> 'Dec 2026' (first three letters, localised year). */
export function shortMonthYear(year, month) {
  const d = new Date(year, month - 1, 1);
  const y = new Intl.DateTimeFormat(getLocale(), { year: 'numeric' }).format(d);
  return `${shortMonthName(d)} ${y}`;
}
export const isRtl = () => getDirection() === 'rtl';

/* ---------------- dictionary ---------------- */

let exact = null; // Map<english, {de|fa: translation}> (one language)
let patterns = null; // [{regex, order, de|fa, staticLength, required}]
let dictionaryPromise = null;
let loadedLanguage = null; // 'de' | 'fa' | null
const translateCache = new Map();

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function setDictionaryEntries(entries, lang = 'fa') {
  translateCache.clear();
  exact = new Map();
  patterns = [];
  loadedLanguage = lang;
  for (const [en, translation] of entries || []) {
    if (!en || exact.has(en)) continue;
    exact.set(en, { [lang]: translation || en });
    if (/\{\d+\}/.test(en)) {
      const parts = en.split(/(\{\d+\})/);
      const order = [];
      let source = '^';
      let staticLength = 0;
      for (const [at, part] of parts.entries()) {
        const m = /^\{(\d+)\}$/.exec(part);
        if (m) {
          order.push(Number(m[1]));
          source += slotSource(parts, at);
        } else {
          source += escapeRegExp(part);
          staticLength += part.length;
        }
      }
      source += '$';
      const required = parts.filter((part) => !/^\{\d+\}$/.test(part))
        .sort((a, b) => b.length - a.length)[0]?.trim() || '';
      patterns.push({
        regex: new RegExp(source, 's'), order, [lang]: translation || en,
        staticLength, required,
      });
    }
  }
  // Longest static text first: the most specific pattern wins.
  patterns.sort((a, b) => b.staticLength - a.staticLength);
}

export function loadDictionary(lang = current) {
  const code = normalizeLanguage(lang) || 'en';
  if (code === 'en') return Promise.resolve(true);
  if (exact && loadedLanguage === code) return Promise.resolve(true);
  if (!dictionaryPromise || dictionaryPromise.lang !== code) {
    const load = code === 'de'
      ? import('./i18n-de.js').then((mod) => mod.I18N_ENTRIES_DE)
      : import('./i18n-fa.js').then((mod) => mod.I18N_ENTRIES_FA);
    dictionaryPromise = load
      .then((entries) => { setDictionaryEntries(entries, code); return true; })
      .catch(() => { dictionaryPromise = null; return false; });
    dictionaryPromise.lang = code;
  }
  return dictionaryPromise;
}

export const dictionaryLoaded = (lang = current) => Boolean(exact)
  && (normalizeLanguage(lang) === 'en' || loadedLanguage === normalizeLanguage(lang));

/* Captured placeholder values that are themselves system labels
 * (status/type/direction words) translate; anything else — names,
 * amounts, dates, emails, symbols — is inserted unchanged. */
const CAPTURE_LABELS = new Set([
  'approved', 'pending', 'blocked', 'rejected', 'unverified', 'owner',
  'admin', 'manager', 'support', 'user', 'income', 'expenses', 'saving',
  'debt', 'transfer', 'receive', 'payment', 'buy', 'sell', 'open',
  'closed', 'cancelled', 'canceled', 'active', 'archived', 'demo',
  'live', 'real', 'bank', 'wallet', 'cash', 'crypto', 'other', 'fixed',
  'variable', 'needed', 'wanted', 'long', 'short', 'win', 'loss',
  'type', 'subtype', 'category', 'transaction', 'transactions',
  'trade', 'trades', 'Expenses', 'Saving',
  'transfer', 'transfers', 'entry', 'entries', 'row', 'rows',
  'Account', 'Transaction', 'Transfer', 'Trade', 'Budget', 'Plan',
  'Goal', 'Debt', 'Category', 'Subtype', 'Type', 'Symbol', 'List',
  'Item', 'Entry', 'Report', 'Finance', 'Trading', 'Combined',
  'Income', 'Expenses', 'Saving', 'Debt I Owe', 'Debt Owed To Me',
  'Internal Transfer', 'Receive (+)', 'Payment (-)', 'Buy', 'Sell',
  'Buy Limit', 'Buy Stop', 'Sell Limit', 'Sell Stop', 'Long', 'Short',
  'Open', 'Closed', 'Pending', 'Cancelled', 'Win', 'Loss',
  'Break even', 'Break-even', 'Sydney', 'Tokyo', 'London', 'New York',
  'Overlap', 'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
  'All time', '6 months', '12 months', '24 months', 'Overall',
  'Filtered', 'All accounts', 'all accounts', 'Expense', 'expense',
  'Fixed', 'Variable', 'Needed', 'Wanted', 'London–New York',
  'Tokyo–London', 'Sydney–Tokyo',
]);

/* Two slots side by side ("Income · {0}{1}"): the first is the
 * content, the second an optional suffix. */
function slotSource(parts, at) {
  if (parts[at + 1] === '' && parts[at + 2]) return parts[at - 1] === '' && at > 1 ? '(.*?)' : '(.+)';
  if (parts[at - 1] === '' && at > 1) return '(.*?)';
  return glued(parts, at) ? '(.*?)' : '(.+?)';
}
/* A slot that touches a word ("win{1}", "included{0}",
 * "{0}expense") is an optional suffix/prefix and may be empty. */
function glued(parts, at) {
  const before = parts[at - 1] || '';
  const after = parts[at + 1] || '';
  return before.length + after.length >= 4
    && (/[A-Za-z]$/.test(before) || (/^[A-Za-z]/.test(after) && /(^|\s)$/.test(before)));
}

const MONTH_NAME_SET = new Set([
  'January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December',
]);
/* Month names show as their first three letters in every language. */
const firstThreeLetters = (s) => [...String(s).replace(/[^\p{L}]/gu, '')].slice(0, 3).join('');

function translateCapture(value, lang) {
  const clean = String(value).trim();
  if (CAPTURE_LABELS.has(clean) && exact?.has(clean)) {
    const translated = exact.get(clean)[lang] || clean;
    return String(value).replace(clean,
      MONTH_NAME_SET.has(clean) ? firstThreeLetters(translated) : translated);
  }
  // Joined system labels ("Overall · All accounts") and counted
  // nouns ("22 wins", "3 h ago"): never a user's own name, those
  // arrive marked and are masked before patterns run.
  if (lang === 'fa' && PLAIN_FIGURE.test(clean)) return toPersianDigits(value);
  if (clean.startsWith('· ')) return String(value).replace(clean, `· ${translateCapture(clean.slice(2), lang)}`);
  if (clean.includes(' · ')) {
    return clean.split(' · ').map((part) => translateCapture(part, lang)).join(' · ');
  }
  if (/^(Received|Paid|Net|Net movement) [+−-]?[\d\u06F0-\u06F9]/.test(clean)
    || /^[\d\u06F0-\u06F9.,٬٫]+ [a-z]/.test(clean)
    || /^(\w+) \d{4}$/.test(clean) && MONTH_WORDS.includes(clean.split(' ')[0])) return translateText(clean, lang);
  return value;
}

function fillPattern(template, captures, lang) {
  return template.replace(/\{(\d+)\}/g, (m, n) => {
    const value = captures[Number(n)];
    if (value === undefined) return m;
    // English plural suffix captures (entr{y|ies}, budget{s}) have
    // no German/Persian counterpart in the translated noun phrase.
    if (['s', 'es', 'y', 'ies'].includes(value)) return '';
    return translateCapture(value, lang);
  });
}

/* A bare figure ("46", "1.45", "192%", "2.00R"): Persian pages show
 * one kind of digit. Up to three whole digits, so years, account
 * numbers and prices are left as they are. */
const PLAIN_FIGURE = /^[+−-]?\d{1,3}(?:\.\d+)?(?:%|R)?$/;
const toPersianDigits = (text) => String(text)
  .replace(/(\d)\.(\d)/g, '$1٫$2')
  .replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d])
  .replace('%', '٪');

const MONTH_WORDS = [
  'January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December',
  'Jan', 'Feb', 'Mar', 'Apr', 'Jun', 'Jul', 'Aug', 'Sep', 'Sept',
  'Oct', 'Nov', 'Dec', 'Monday', 'Tuesday', 'Wednesday', 'Thursday',
  'Friday', 'Saturday', 'Sunday', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri',
  'Sat', 'Sun',
];

/**
 * Translate one UI string. Exact dictionary match first, then
 * anchored placeholder patterns, then conservative composition
 * (·-separated segments, trailing punctuation, month/weekday
 * words, "<count> <label>"). Unknown text returns unchanged, so
 * user content is never mangled.
 */
export function translateText(text, lang = current) {
  if (typeof text !== 'string' || !text) return text;
  const code = normalizeLanguage(lang) || 'en';
  if (code === 'en' || !exact) return text;
  const lead = /^\s*/.exec(text)[0];
  const trail = /\s*$/.exec(text)[0];
  const core = text.slice(lead.length, text.length - trail.length || undefined);
  if (!core) return text;
  const wrap = (s) => `${lead}${s}${trail}`;
  if (code === 'fa' && PLAIN_FIGURE.test(core)) return wrap(toPersianDigits(core));
  // "Dec 2026" (also inside "Trades CSV (Dec 2026)").
  const monthYear = code === 'fa' && /^([A-Z][a-z]+) (\d{4})$/.exec(core);
  if (monthYear && exact.get(monthYear[1]) && MONTH_WORDS.includes(monthYear[1])) {
    return wrap(`${translateText(monthYear[1], code)} ${toPersianDigits(monthYear[2])}`);
  }

  // Text the user typed (lib/userText.js) is set aside, the rest is
  // translated, and it goes back exactly as it was.
  if (core.includes('\u2068')) {
    const own = [];
    const masked = core.replace(/\u2068[^\u2069]*\u2069/g,
      (m) => `\uE000${own.push(m) - 1}\uE001`);
    if (own.length) {
      let done = translateText(masked, code);
      // No whole-sentence match: known labels beside the name still
      // translate ("Main (archived)").
      if (done === masked) {
        done = masked.split(/(\uE000\d+\uE001)/).map((part) => (
          exact.has(part.trim()) ? translateText(part, code) : part)).join('');
      }
      return wrap(done
        .replace(/\uE000(\d+)\uE001/g, (m, i) => own[Number(i)] ?? m));
    }
  }

  const cacheKey = `${code}\u0000${core}`;
  if (translateCache.has(cacheKey)) return wrap(translateCache.get(cacheKey));
  const remember = (value) => {
    if (translateCache.size > 4000) translateCache.clear();
    translateCache.set(cacheKey, value);
    return wrap(value);
  };

  const hit = exact.get(core);
  if (hit && hit[code]) {
    return remember(MONTH_NAME_SET.has(core) ? firstThreeLetters(hit[code]) : hit[code]);
  }

  // "London → New York": two known labels joined by an arrow.
  const legs = core.split(' → ');
  if (legs.length === 2 && legs.every((leg) => exact.has(leg))) {
    return remember(legs.map((leg) => translateText(leg, code)).join(' → '));
  }
  for (const p of patterns) {
    if (p.required && !core.includes(p.required)) continue;
    const m = p.regex.exec(core);
    if (m) {
      const captures = [];
      p.order.forEach((slot, i) => { captures[slot] = m[i + 1]; });
      if (p[code]) return remember(fillPattern(p[code], captures, code));
    }
  }

  // "Received X · Paid Y · Net Z" and similar joined labels.
  if (core.includes(' · ')) {
    const segments = core.split(' · ');
    const done = segments.map((s) => translateText(s, code));
    if (done.some((s, i) => s !== segments[i])) return remember(done.join(' · '));
  }
  // Trailing punctuation around a known label: "Entry:", "Save…".
  const punct = /^(.+?)([:.…!?])$/.exec(core);
  if (punct && exact.has(punct[1])) {
    return remember(`${exact.get(punct[1])[code] || punct[1]}${punct[2]}`);
  }
  // "<count> <label>" / "<amount> <currency-word>".
  // Count may already carry Persian/Arabic digits (countLabel
  // localises the number before the English noun is translated).
  const counted = /^([+-]?[\d.,\u0660-\u0669\u06F0-\u06F9\u066B\u066C]+[%\u066A]?)\s+(.+)$/.exec(core);
  if (counted && exact.has(counted[2])) {
    return remember(`${counted[1]} ${exact.get(counted[2])[code] || counted[2]}`);
  }
  // Lead-in mark before a known phrase: "· 19 work days", "→ London".
  const marked = /^([·→≈]\s+)(.+)$/s.exec(core);
  if (marked) {
    const rest = translateText(marked[2], code);
    if (rest !== marked[2]) return remember(marked[1] + rest);
  }
  // Month / weekday words inside an otherwise invariant date label
  // ("December 2026", "18 December 2026, 02:03 CET").
  let replaced = core;
  for (const word of MONTH_WORDS) {
    if (exact.has(word)) {
      const translated = exact.get(word)[code] || word;
      replaced = replaced.replace(
        new RegExp(`\\b${word}\\b`, 'g'),
        MONTH_NAME_SET.has(word) ? firstThreeLetters(translated) : translated);
    }
  }
  // A date is read in one kind of digit: "دسامبر ۲۰۲۶", not "دسامبر 2026".
  if (replaced !== core) return remember(code === 'fa' ? toPersianDigits(replaced) : replaced);
  return remember(core);
}

/** Short alias for explicit call sites (notifications, PDF, CSV). */
export const t = (text) => translateText(text, current);

/**
 * Search text for a Settings/Admin section: the English label and
 * keywords plus each word translated into the current language, so
 * searching رمز عبور / Passwort / پشتیبان finds the section whose
 * English keywords say password / backup. ZWNJ variants are added
 * because Persian is often typed without it (هزینه ها for هزینه‌ها).
 * Callers pass the result as the section's `keywords`.
 */
export function sectionSearchKeywords(section) {
  const label = section?.label || '';
  const keywords = section?.keywords || '';
  const out = new Set([label, keywords, translateText(label)].filter(Boolean));
  for (const word of `${label} ${keywords}`.split(/[\s&/]+/).filter(Boolean)) {
    out.add(word);
    for (const form of [word, word.toLowerCase()]) {
      const translated = translateText(form);
      if (translated && translated !== form) {
        out.add(translated);
        out.add(translated.replace(/\u200c/g, ' '));
        out.add(translated.replace(/\u200c/g, ''));
      }
    }
  }
  return [...out].join(' ');
}

/**
 * Date + time WITH the year, in the current locale (Persian digits
 * and Gregorian year for فارسی). utils.fmtDateTime omits the year,
 * which makes old backup/audit/email entries ambiguous.
 */
export function fmtDateTimeYear(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  const time = d.toLocaleTimeString(getLocale(), {
    hour: '2-digit', minute: '2-digit', hour12: false,
  });
  const day = new Intl.DateTimeFormat(getLocale(), { day: '2-digit' }).format(d);
  return `${day} ${shortMonthYear(d.getFullYear(), d.getMonth() + 1)}, ${time}`;
}

/* ---------------- DOM translator ---------------- */

const SKIP_SELECTOR = 'input, textarea, [contenteditable="true"], '
  + '[data-no-translate], .no-translate, script, style, code, pre';
const TRANSLATED_ATTRS = ['placeholder', 'title', 'aria-label', 'alt', 'label', 'data-label'];

const textState = new WeakMap(); // node -> {original, rendered}
const attrState = new WeakMap(); // element -> Map<attr, {original, rendered}>
let observer = null;
let applying = false;

function isSkipped(node) {
  const el = node.nodeType === 1 ? node : node.parentElement;
  return !el || Boolean(el.closest?.(SKIP_SELECTOR));
}

function translateTextNode(node) {
  if (!node || node.nodeType !== 3 || isSkipped(node)) return;
  const state = textState.get(node);
  let original;
  if (state && node.nodeValue === state.rendered) {
    original = state.original;
  } else {
    // React (or anything else) wrote new English here.
    original = node.nodeValue;
  }
  if (!original || !original.trim()) {
    textState.set(node, { original, rendered: node.nodeValue });
    return;
  }
  const rendered = current === 'en' ? original : translateText(original, current);
  textState.set(node, { original, rendered });
  if (node.nodeValue !== rendered) node.nodeValue = rendered;
}

function translateAttributes(el) {
  if (!el || el.nodeType !== 1) return;
  // Input/textarea *values* are never touched (they are not in
  // TRANSLATED_ATTRS), but their placeholder/title/aria-label are
  // UI text and must translate. Editable/no-translate regions and
  // code-like elements still skip attributes entirely.
  if (el.closest?.('[contenteditable="true"], [data-no-translate], '
    + '.no-translate, script, style, code, pre')) return;
  for (const attr of TRANSLATED_ATTRS) {
    if (attr === 'label' && el.tagName !== 'OPTGROUP') continue;
    const value = el.getAttribute?.(attr);
    if (value == null || !value.trim()) continue;
    let perEl = attrState.get(el);
    if (!perEl) { perEl = new Map(); attrState.set(el, perEl); }
    const state = perEl.get(attr);
    const original = state && value === state.rendered ? state.original : value;
    const rendered = current === 'en' ? original : translateText(original, current);
    perEl.set(attr, { original, rendered });
    if (value !== rendered) el.setAttribute(attr, rendered);
  }
}

function translateSubtree(root) {
  if (!root || typeof document === 'undefined') return;
  applying = true;
  try {
    if (root.nodeType === 3) { translateTextNode(root); return; }
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
    if (root.nodeType === 1) translateAttributes(root);
    const walker = document.createTreeWalker(root, 4 /* SHOW_TEXT */);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach(translateTextNode);
    const scope = root.nodeType === 9 ? root.documentElement : root;
    scope.querySelectorAll?.(
      '[placeholder], [title], [aria-label], [alt], [data-label], optgroup[label]',
    ).forEach(translateAttributes);
  } finally {
    applying = false;
  }
}

export function translateDocument() {
  if (typeof document === 'undefined') return;
  translateSubtree(document.body || document.documentElement);
  // Document title / meta description are UI text too.
  if (document.title) {
    const state = attrState.get(document.documentElement)?.get('data-fj-title');
    const original = state && document.title === state.rendered
      ? state.original : document.title;
    const rendered = current === 'en' ? original : translateText(original, current);
    let perEl = attrState.get(document.documentElement);
    if (!perEl) { perEl = new Map(); attrState.set(document.documentElement, perEl); }
    perEl.set('data-fj-title', { original, rendered });
    if (document.title !== rendered) document.title = rendered;
  }
}

function startObserver() {
  if (observer || typeof document === 'undefined'
    || typeof MutationObserver === 'undefined') return;
  observer = new MutationObserver((mutations) => {
    if (applying) return;
    for (const m of mutations) {
      if (m.type === 'characterData') translateTextNode(m.target);
      else if (m.type === 'attributes') translateAttributes(m.target);
      else if (m.type === 'childList') {
        m.addedNodes.forEach((n) => translateSubtree(n));
      }
    }
  });
  observer.observe(document.documentElement, {
    childList: true, subtree: true, characterData: true,
    attributes: true, attributeFilter: TRANSLATED_ATTRS,
  });
}

export function applyDocumentLanguage() {
  if (typeof document === 'undefined') return;
  const info = languageInfo();
  document.documentElement.lang = info.code;
  document.documentElement.dir = info.dir;
  document.documentElement.dataset.language = info.code;
}

/**
 * Choose a language: load its dictionary if needed, persist on
 * this device, flip lang/dir (Persian mirrors the layout), and
 * re-translate the whole document from the remembered English.
 */
export async function setLanguage(value, { persist = true } = {}) {
  const code = normalizeLanguage(value) || 'en';
  if (code !== 'en') await loadDictionary(code);
  current = code;
  if (persist) {
    try { storage()?.setItem(LANGUAGE_STORAGE_KEY, code); } catch { /* private mode */ }
  }
  applyDocumentLanguage();
  startObserver();
  translateDocument();
  try {
    globalThis.dispatchEvent?.(new CustomEvent(LANGUAGE_EVENT, { detail: code }));
  } catch { /* non-browser */ }
  return code;
}

/** Apply the signed-in user's saved language, if they have one. */
export async function applyProfileLanguage(user) {
  const code = normalizeLanguage(user?.language);
  if (code && code !== current) await setLanguage(code);
  return current;
}

/** Startup: device language first paint, dictionary before render. */
export async function initI18n() {
  applyDocumentLanguage();
  if (current !== 'en') await loadDictionary(current);
  startObserver();
  translateDocument();
  return current;
}
