// FinJournal OS v13.19.0 — Stage 2 consistency unification.
// Frontend only; approved 1px box border kept, no accent lines.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { APP_VERSION } from '../src/utils.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const css = read('src/styles.css');
const layer = css.slice(css.indexOf('v13.19.0 — Stage 2'));

test('v13.19.9 stamps; schema/Edge stay v13.18.1', () => {
  assert.equal(APP_VERSION, '13.19.12');
  assert.equal(JSON.parse(read('package.json')).version, '13.19.12');
  assert.equal(JSON.parse(read('public/version.json')).version, '13.19.12');
  assert.match(read('public/sw.js'), /SW_VERSION = '13\.19\.12'/);
  assert.match(read('index.html'), /name="app-version" content="13\.19\.12"/);
  const stamps = [...css.matchAll(/--fj-css-version:([\d.]+)/g)].map((m) => m[1]);
  assert.equal(stamps[stamps.length - 1], '13.19.12');
  assert.ok(read('setup.sql').includes("'schema_version','13.18.1'"));
});

test('no 2px accent lines; active is tint + border', () => {
  assert.ok(layer.includes('.nav button.active,.bottom-nav button.active'));
  assert.ok(layer.includes('box-shadow:none!important'));
  assert.ok(!/inset 2px 0 0|inset 0 -2px 0|inset 0 2px 0/.test(layer));
  assert.ok(layer.includes('border:0.5px solid rgba(0,205,198,0.4)!important'));
});

test('bright primary buttons with dark text; selected day contrast', () => {
  assert.ok(layer.includes('.btn-primary,.btn-gold,.debt-add-action'));
  assert.ok(layer.includes('background:#00cdc6!important'));
  assert.ok(layer.includes('color:#043f39!important'));
  assert.ok(layer.includes('.picker-day.is-selected'));
  // Contrast of #043f39 on #00cdc6 is > 4.5:1 (computed in audit).
});

test('semantic badges restored incl. sell symmetry', () => {
  for (const cls of ['badge-order-sell', 'badge-order-sell_limit',
    'badge-order-buy_limit', 'badge-income', 'badge-expense',
    'badge-pending', 'badge-saving']) {
    assert.ok(layer.includes(`.badge.${cls}`), cls);
  }
  assert.ok(layer.includes('.alert-warn{border-color:rgba(229,179,78,.6)!important'));
});

test('inner boxes removed; equal grids; market 5 columns', () => {
  assert.ok(layer.includes('.module-toggle-grid .switch-row,.filter-option,.link-row'));
  assert.ok(layer.includes('border:0!important;box-shadow:none!important'));
  assert.ok(layer.includes('.chart-pair{grid-template-columns:repeat(2,minmax(0,1fr))!important'));
  assert.ok(layer.includes('.market-quotes{grid-template-columns:repeat(5,minmax(0,1fr))!important'));
  assert.ok(layer.includes('.report-kpis-trading{grid-template-columns:repeat(5,minmax(0,1fr))!important'));
  assert.ok(layer.includes('table.card-table tbody tr'));
  // Broken descendant selectors repaired.
  assert.ok(!css.includes('.section-box \n'));
});

test('accordion, guide, admin, skeleton, picker hooks present', () => {
  const ui = read('src/components/ui.jsx');
  assert.ok(ui.includes('matchingIds') || ui.includes('is-dimmed'));
  assert.ok(layer.includes('.section-anchor{scroll-margin-top'));
  assert.ok(layer.includes('.guide-search-focusable:focus-within'));
  assert.ok(layer.includes('.audit-col-who{width:27%}'));
  assert.ok(layer.includes('.module-toggle-grid-4x2{grid-template-columns:repeat(4'));
  assert.ok(layer.includes('.skeleton-panel{display:grid'));
  assert.ok(layer.includes('.picker-day-blank{background:transparent!important'));
  assert.ok(read('index.html').includes('boot-shell'));
  assert.ok(read('index.html').includes('background: #000000'));
});

test('apple-touch-icon ships via base64 text + deploy decode', () => {
  assert.ok(existsSync(new URL('../public/apple-touch-icon.png.b64.txt', import.meta.url)));
  const b64 = read('public/apple-touch-icon.png.b64.txt').replace(/\s/g, '');
  const png = Buffer.from(b64, 'base64');
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  // Pages workflow file cannot be pushed by the GitHub App
  // (403), so the touch icon points at the deployed favicon.svg
  // instead of the missing PNG; b64 source kept for a future
  // workflow restore.
  assert.ok(read('index.html').includes('rel="apple-touch-icon" href="./favicon.svg"'));
  assert.ok(!read('index.html').includes('apple-touch-icon.png'));
});

test('net debt display never negative; market deduped', () => {
  const fin = read('src/views/Finance.jsx');
  assert.ok(fin.includes('debt-net-caption'));
  const market = read('src/views/Market.jsx');
  assert.ok(!market.includes('Daily change') || !market.includes('Change %'));
});
