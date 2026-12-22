/* FinJournal OS v13.17.2 — language selector (sign-in + Settings).
 * Options always show their native names (English / Deutsch /
 * فارسی) so the way back is recognisable in every language; the
 * surrounding label and hint translate through the DOM translator. */
import React, { useEffect, useState } from 'react';
import {
  LANGUAGES, LANGUAGE_EVENT, getLanguage, setLanguage,
} from '../lib/i18n.js';

/** Current UI language; re-renders the caller when it changes so
 *  locale-formatted dates/numbers repaint in the new language. */
export function useLanguage() {
  const [language, setLang] = useState(getLanguage);
  useEffect(() => {
    const onChange = (e) => setLang(e.detail || getLanguage());
    window.addEventListener(LANGUAGE_EVENT, onChange);
    return () => window.removeEventListener(LANGUAGE_EVENT, onChange);
  }, []);
  return language;
}

export default function LanguageSelector({
  value, onChange, compact = false, id, hideLabel = false,
}) {
  const language = useLanguage();
  const current = value || language;
  return (
    <label className={compact ? 'language-selector compact' : 'language-selector'}>
      {!hideLabel && <span>Language</span>}
      <select
        id={id}
        value={current}
        aria-label="Language"
        onChange={async (e) => {
          const code = e.target.value;
          await setLanguage(code);
          onChange?.(code);
        }}
      >
        {LANGUAGES.map((l) => (
          <option key={l.code} value={l.code} data-no-translate>
            {l.nativeLabel}
          </option>
        ))}
      </select>
    </label>
  );
}
