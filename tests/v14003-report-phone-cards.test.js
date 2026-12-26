/* v14.0.3 — report tables become cards on a phone, never squeezed. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('every report table is a phone card table with labels', () => {
  const src = read('src/views/Reports.jsx');
  const tables = src.match(/<table [^>]*>/g);
  assert.equal(tables.length, 9);
  for (const table of tables) assert.match(table, /report-cards/);
  assert.ok(src.match(/data-label=/g).length >= 40);
});

test('the cards are for the screen only, print keeps the table', () => {
  assert.match(read('src/design.css'), /@media screen\{\s*\.table-wrap:has\(>table\.report-cards\)\{container-type/);
});
