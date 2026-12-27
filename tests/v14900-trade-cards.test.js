/* v14.9.0 — trade cards are short; one touch opens the details. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('details and actions are only rendered in an open card', () => {
  const src = readFileSync(new URL('../src/views/Trading.jsx', import.meta.url), 'utf8');
  const card = src.slice(src.indexOf('<article className={`card trade-card'), src.indexOf('</article>'));
  const [closed, open] = card.split('{openCards.has(t.id) && (<>');
  assert.match(closed, /<button type="button" className="trade-card-toggle" aria-expanded/);
  assert.match(closed, /trade-card-pnl/);
  assert.doesNotMatch(closed, /trade-card-actions|trade-card-grid/);
  assert.match(open, /trade-card-grid[\s\S]*trade-card-actions/);
});
