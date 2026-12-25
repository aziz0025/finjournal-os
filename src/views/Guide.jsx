import React, { useMemo, useState } from 'react';
import { GUIDE_SECTIONS, searchGuide } from '../lib/guideContent.js';
import { Empty, Icon, SectionHead } from '../components/ui.jsx';
import { translateText } from '../lib/i18n.js';

/* FinJournal OS v13.18.1 — Guide / How to use the app.
 * Complete, precise instructions for every section, in the existing
 * formal design. Static content (guideContent.js): the chunk is
 * preloaded in the background after sign-in and cached by the
 * service worker, so the Guide opens instantly on phone, tablet and
 * computer. Search filters sections; each section links straight to
 * the part of the app it describes. */

export default function Guide({ go }) {
  const [query, setQuery] = useState('');
  const sections = useMemo(() => {
    const found = searchGuide(query);
    const q = query.trim().toLowerCase();
    if (!q || found.length) return found;
    // Search in the displayed language too (Deutsch / فارسی).
    return GUIDE_SECTIONS.filter((s) => [s.title, s.summary, ...s.steps, ...s.rules]
      .map((line) => translateText(line)).join(' ').toLowerCase().includes(q));
  }, [query]);

  const jumpTo = (id) => {
    document.getElementById(`guide-${id}`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div>
      <div className="page-head row">
        <div>
          <h2>Guide — how to use FinJournal OS</h2>
          <p className="page-intro intro-text">Every section explained precisely: what it is for, the exact steps, and the rules that keep your numbers correct.</p>
        </div>
        <span className="spacer" />
        <label className="guide-search guide-search-focusable">
          <Icon name="search" size={16} />
          <input
            type="search"
            className="guide-search-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search the guide…"
            aria-label="Search the guide"
          />
          {query && (
            <button type="button" className="btn btn-ghost btn-sm guide-search-clear"
              onClick={() => setQuery('')}>Clear</button>
          )}
        </label>
      </div>

      <nav className={`guide-toc card section-box guide-section-box${query.trim() ? ' guide-toc-filtered' : ''}`} aria-label="Guide contents">
        <h3>Contents</h3>
        {query.trim() && (
          <p className="muted small guide-toc-count" role="status">
            {sections.length} of {GUIDE_SECTIONS.length} sections match your search.
          </p>
        )}
        <div className="guide-toc-grid">
          {GUIDE_SECTIONS
            .map((s, i) => ({ s, i }))
            .filter(({ s }) => sections.some((match) => match.id === s.id))
            .map(({ s, i }) => (
              <button key={s.id} type="button" className="guide-toc-item"
                onClick={() => jumpTo(s.id)}>
                <span className="guide-toc-num">{i + 1}</span>{s.title}
              </button>
            ))}
        </div>
        {query.trim() && sections.length === 0 && (
          <p className="muted small guide-toc-empty">No contents match — clear the search to see every section.</p>
        )}
      </nav>

      {sections.length === 0 ? (
        <div className="card" style={{ marginTop: 16 }}>
          <Empty icon="guide" title="No guide section matches"
            hint="Try a shorter word — for example “debt”, “backup”, “market” or “exchange rate”." />
        </div>
      ) : sections.map((s) => (
        <section key={s.id} id={`guide-${s.id}`} className="guide-section section-box guide-section-box">
          <SectionHead
            title={s.title}
            sub={s.summary}
            action={s.link && go ? (
              <button type="button" className="btn btn-ghost btn-sm"
                onClick={() => go(s.link.view, s.link.sub || '')}>
                {s.link.label}
              </button>
            ) : null}
          />
          <div className="card guide-card">
            <div className="guide-cols guide-cols-balanced">
              <div className="guide-col guide-col-steps">
                <h3>How to use it</h3>
                <ol className="guide-steps">
                  {s.steps.map((step, i) => <li key={i}>{step}</li>)}
                </ol>
              </div>
              <div className="guide-col guide-col-rules">
                <h3>Rules &amp; safety</h3>
                <ul className="guide-rules">
                  {s.rules.map((rule, i) => <li key={i}>{rule}</li>)}
                </ul>
              </div>
            </div>
          </div>
        </section>
      ))}
    </div>
  );
}
