// FinJournal OS v13.19.1 — live-verification fixes (frontend only).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/utils.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const css = read('src/styles.css');
const layer = css.slice(css.indexOf('v13.19.2 — Live-verification'));

test('v13.19.9 stamps; schema/Edge stay v13.18.1', () => {
  assert.equal(APP_VERSION, '13.19.10');
  assert.equal(JSON.parse(read('package.json')).version, '13.19.10');
  assert.equal(JSON.parse(read('public/version.json')).version, '13.19.10');
  assert.match(read('public/sw.js'), /SW_VERSION = '13\.19\.10'/);
  assert.match(read('index.html'), /name="app-version" content="13\.19\.10"/);
  const stamps = [...css.matchAll(/--fj-css-version:([\d.]+)/g)].map((m) => m[1]);
  assert.equal(stamps[stamps.length - 1], '13.19.10');
  assert.ok(read('setup.sql').includes("'schema_version','13.18.1'"));
  assert.ok(read('README.md').includes('Upgrade to v13.19.9'));
  assert.ok(read('UPLOAD-LIST-v13.19.6.txt').includes('13.19.6'));
});

test('journal actions column contains all buttons; shares sum to 100', () => {
  const widths = [...layer.matchAll(
    /\.journal-table th:nth-child\((\d+)\),\.journal-table td:nth-child\(\1\)\{width:([\d.]+)%\}/g,
  )].map((m) => [Number(m[1]), Number(m[2])]);
  assert.equal(widths.length, 13);
  assert.equal(widths.reduce((a, [, w]) => a + w, 0), 100);
  const minWidth = Number(layer.match(/\.journal-table\{[^}]*min-width:(\d+)px/)[1]);
  const actionsPx = (widths.find(([n]) => n === 13)[1] / 100) * minWidth;
  const strategyPx = (widths.find(([n]) => n === 10)[1] / 100) * minWidth;
  // Four pending-state buttons (Activate/Cancel/Edit/Delete) fit
  // on one line; Strategy/Session heading fits its column.
  assert.ok(actionsPx >= 230, `actions ${actionsPx}px`);
  assert.ok(strategyPx >= 165, `strategy ${strategyPx}px`);
  assert.ok(layer.includes('.journal-actions .btn{flex:0 1 auto'));
  assert.ok(!/\.journal-actions \.btn\{[^}]*text-overflow:ellipsis/.test(layer));
  assert.ok(layer.includes('th:nth-child(10),.journal-table th:nth-child(13)'));
});

test('month picker shows the full label without ellipsis', () => {
  assert.ok(layer.includes('.month-nav .month-picker{width:228px'));
  assert.ok(layer.includes('.month-picker-wide{min-width:228px}'));
  assert.ok(layer.includes(
    '.month-picker-btn .month-picker-text{flex:1 1 auto;min-width:0;'));
  assert.ok(layer.includes('overflow:visible;text-overflow:clip;white-space:nowrap'));
  // Budgets, Planning and Work Hours all use the wide picker.
  for (const f of ['src/views/Budgets.jsx', 'src/views/Planning.jsx',
    'src/views/WorkHours.jsx']) {
    assert.ok(read(f).includes('month-picker-wide'), f);
  }
});

test('bottom nav is phone-only; desktop content uses its width', () => {
  assert.ok(layer.includes('@media(min-width:641px)'));
  assert.ok(layer.includes('.bottom-nav,.bottom-nav-slots{display:none!important}'));
  assert.ok(layer.includes('@media(max-width:640px)'));
  assert.ok(layer.includes('.bottom-nav-slots{display:grid}'));
  assert.ok(layer.includes('.main{max-width:1680px}'));
});

test('market sends a fresh token and retries once after refresh on 401', () => {
  const api = read('src/api.js');
  assert.ok(api.includes('async function freshSessionToken'));
  assert.ok(api.includes('supabase.auth.refreshSession()'));
  assert.ok(api.includes('expiresAtMs - Date.now() < 60_000'));
  assert.ok(api.includes(
    'headers: { Authorization: `Bearer ${await freshSessionToken({ forceRefresh })}` }'));
  assert.ok(api.includes('if (err?.status !== 401) throw err;'));
  assert.ok(api.includes('return call(true);'));
  // Truly expired session: same message as the rest of the app.
  assert.ok(api.includes("fail(401, STATUS_MESSAGES[401], 'unauthorized')"));
  // Market stays light/read-only: snapshot action only.
  assert.ok(api.includes("invokeEdge('market-prices', body,"));
  assert.ok(read('src/views/Market.jsx').includes("fetchMarketPrices({ action: 'snapshot' })"));
});
