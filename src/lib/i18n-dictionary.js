/* FinJournal OS v13.18.2 — combined trilingual dictionary (tooling).
 *
 * The app itself loads ONE language at a time (i18n-de.js or
 * i18n-fa.js, chosen in src/lib/i18n.js) so a Persian device no
 * longer downloads the German dictionary and vice versa. This
 * module recombines both into the original [English, Deutsch,
 * فارسی] triples for tests and scripts/extract-i18n-strings.mjs;
 * nothing in the app imports it, so it is never bundled.
 * Coverage is enforced by tests/v13170-trilingual.test.js: every
 * visible string in the source must appear here or be an approved
 * invariant. User data is never translated; confirmation words
 * DELETE / RESTORE stay byte-identical.
 */
import { I18N_ENTRIES_DE } from './i18n-de.js';
import { I18N_ENTRIES_FA } from './i18n-fa.js';

export const I18N_ENTRIES = I18N_ENTRIES_DE.map(([en, de], i) => {
  const faEntry = I18N_ENTRIES_FA[i];
  if (!faEntry || faEntry[0] !== en) {
    throw new Error(`i18n dictionary mismatch at entry ${i}: ${en}`);
  }
  return [en, de, faEntry[1]];
});
