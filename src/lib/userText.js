/* FinJournal OS v13.21.1 — text the user typed is never translated.
 *
 * userText() wraps a value in the Unicode isolate characters
 * U+2068 … U+2069. They are invisible, keep names readable inside
 * right-to-left sentences, and tell translateText() (lib/i18n.js) to
 * leave everything between them alone: an account called "Main" or
 * "Income" stays exactly that, also inside a longer sentence.
 *
 * For display only: never put the result in a form value, a request
 * or a CSV file.
 */
import { DEFAULT_CATEGORIES, TYPE_STRUCTURE } from './compute.js';

const ISOLATES = /[\u2066-\u2069]/g;

export function userText(value) {
  if (value === null || value === undefined || value === '') return '';
  return `\u2068${String(value).replace(ISOLATES, '')}\u2069`;
}

/* Built-in names and the labels the app uses when there is no name. */
const PRESET_NAMES = new Set([
  ...TYPE_STRUCTURE.flatMap((t) => [t.name, ...t.subtypes.map((s) => s.name)]),
  ...DEFAULT_CATEGORIES.map((c) => c.name),
  'Other', 'Uncategorised', 'Uncategorized', 'Unknown', '—', '-',
  'income', 'expense', 'expenses', 'saving', 'debt', 'transfer', 'custom',
]);

/** A type, subtype or category name: built-in names translate, names
 *  the user made do not. "Type · Subtype" labels work part by part. */
export function presetText(value) {
  if (value === null || value === undefined || value === '') return '';
  const text = String(value);
  if (PRESET_NAMES.has(text)) return text;
  if (PRESET_NAMES.has(text.replace(/ \(no subtype\)$/, ''))) return text;
  const parts = text.split(' · ');
  if (parts.length > 1 && PRESET_NAMES.has(parts[0])) return parts.map(presetText).join(' · ');
  return userText(text);
}

/** Descriptions the app wrote for a debt movement ("Repaid Ali")
 *  translate around the name; everything else is the user's text. */
export function descriptionText(tx) {
  const text = tx?.description;
  const own = tx?.debt_event
    && /^(Repaid|Repayment from|Received from|Lent to|Borrowed more from|Lent more to) (.+)$/s.exec(text || '');
  return own ? `${own[1]} ${userText(own[2])}` : userText(text);
}
