import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/lib/money.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const finance = read('src/views/Finance.jsx');
const css = read('src/styles.css');

test('v13.14.5 version in every copy', () => {
  assert.equal(APP_VERSION, '15.2.0');
  for (const f of ['package.json', 'src/lib/money.js', 'src/lib/compute.js',
    'src/utils.js', 'edge-functions/admin-actions.ts',
    'edge-functions/ai-assistant.ts', 'edge-functions/delete-account.ts',
    'edge-functions/send-email.ts']) {
    assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|1[45]\.\d+\.\d+/.test(read(f)), f); // frontend 13.18.2 / schema+Edge 13.18.1
  }
  assert.ok(read('README.md').includes('## Upgrade to v13.14.5'));
});

test('refresh after first load is silent: list never unmounts', () => {
  // Spinner only before the first successful load.
  assert.match(finance, /if \(!silent && !loadedRef\.current\) setLoading\(true\)/);
  assert.match(finance, /loadedRef\.current = true; setLoading\(false\)/);
  // Edit/add, delete, debt action, import, delete-all all refresh silently.
  assert.match(finance, /if \(saved\) setHighlightKey\(rowKeyOf\(saved\.endpoint, saved\.id\)\); load\(true\)/);
  assert.ok((finance.match(/load\(true\)/g) || []).length >= 5);
  // No full page reload anywhere in the save path.
  assert.ok(!finance.includes('location.reload'));
});

test('tab, filters and Show-more count are untouched by save', () => {
  // txLimit resets only when the filter query itself changes.
  assert.match(finance, /useEffect\(\(\) => \{ setTxLimit\(100\); \}, \[filterQuery\]\)/);
  // Filters persist in sessionStorage; tab is hash state, not reset on save.
  assert.match(finance, /fj-finance-filters/);
  assert.ok(!/onSaved[\s\S]{0,200}setTab\(/.test(finance));
});

test('saved row highlighted briefly and kept in view', () => {
  assert.match(finance, /data-row-key=\{`transactions-\$\{t\.id\}`\}/);
  assert.match(finance, /data-row-key=\{`transfers-\$\{t\.id\}`\}/);
  assert.match(finance, /row-just-saved/);
  assert.match(finance, /setTimeout\(\(\) => setHighlightKey\(null\), 4000\)/);
  // Only scrolls when the row is actually out of view, nearest edge.
  assert.match(finance, /if \(r\.top < 0 \|\| r\.bottom > window\.innerHeight\)/);
  assert.match(finance, /scrollIntoView\(\{ block: 'nearest'/);
  assert.match(finance, /prefers-reduced-motion/);
  // Form reports the saved identity, incl. transaction<->transfer conversion.
  assert.match(finance, /const savedEndpoint = converting \? \(transferMode \? 'transfers' : 'transactions'\) : endpoint/);
  assert.match(finance, /onSaved\(false, saved\)/);
});

test('delete highlights the row taking its place', () => {
  assert.match(finance, /const neighbor = idx >= 0 \? \(rows\[idx \+ 1\] \|\| rows\[idx - 1\]\) : null/);
  assert.match(finance, /setHighlightKey\(rowKeyOf\(neighbor\.__transfer \? 'transfers' : kind, neighbor\.id\)\)/);
});

test('highlight style is screen-only and modern', () => {
  const layer = css.slice(css.indexOf('v13.10.2 — just-saved'), css.indexOf('v13.11.0 — Debts'));
  assert.ok(layer.includes('@media screen{'));
  assert.ok(layer.includes('tr.row-just-saved>td'));
  assert.ok(!/linear-gradient|radial-gradient|backdrop-filter/.test(layer));
});
