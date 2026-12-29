// FinJournal OS v13.18.2 — load speed, frontend only.
// No calculation/data/design/SQL/Edge change: Recharts lazy on
// Home, per-language dictionaries, staged Home data, delayed
// background prefetch. Schema/Edge stay at v13.18.1.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { APP_VERSION } from '../src/utils.js';
import { I18N_ENTRIES } from '../src/lib/i18n-dictionary.js';
import { I18N_ENTRIES_DE } from '../src/lib/i18n-de.js';
import { I18N_ENTRIES_FA } from '../src/lib/i18n-fa.js';
import { PREFETCH_INITIAL_DELAY_MS } from '../src/lib/prefetch.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('v13.18.2 frontend stamps; schema/Edge stay v13.18.1', () => {
  assert.equal(APP_VERSION, '14.23.0');
  assert.equal(JSON.parse(read('package.json')).version, '14.23.0');
  assert.equal(JSON.parse(read('public/version.json')).version, '14.23.0');
  assert.match(read('public/sw.js'), /SW_VERSION = '14\.23\.0'/);
  assert.match(read('index.html'), /name="app-version" content="14\.23\.0"/);
  const stamps = [...read('src/styles.css')
    .matchAll(/--fj-css-version:"?([\d.]+)/g)].map((m) => m[1]);
  assert.equal(stamps[stamps.length - 1], '14.23.0');
  assert.ok(read('setup.sql').includes("'schema_version','13.18.1'"));
  assert.ok(read('edge-functions/market-prices.ts').startsWith(
    '// FinJournal OS v14.3.0 — market-prices'));
  assert.ok(read('UPLOAD-LIST-v13.18.2.txt').includes('FRONTEND ONLY'));
  assert.match(read('README.md'), /## Upgrade to v13\.18\.2 \(load speed, frontend only\)/);
});

test('Home charts lazy: Dashboard never imports Recharts eagerly', () => {
  const dash = read('src/views/Dashboard.jsx');
  assert.ok(!dash.includes("from '../components/charts.jsx'"));
  assert.ok(dash.includes("from '../components/lazyCharts.jsx'"));
  // The rings live in the plan cards since v14.23.0, still without Recharts.
  const cards = read('src/components/PlanSummary.jsx');
  assert.ok(cards.includes("from './progressRing.jsx'") && !cards.includes('charts.jsx'));
  const lazy = read('src/components/lazyCharts.jsx');
  assert.ok(lazy.includes("import('./charts.jsx')"));
  // Same-size placeholders: exact chart-box height classes.
  for (const cls of ['chart-box-lg', 'chart-box-sm']) {
    assert.ok(lazy.includes(cls), cls);
  }
  assert.ok(lazy.includes('chart-card'));
  const ring = read('src/components/progressRing.jsx');
  assert.ok(!ring.includes('recharts'));
  assert.ok(read('src/components/charts.jsx')
    .includes("export { ProgressRing } from './progressRing.jsx'"));
});

test('dictionaries split per language, strings identical', () => {
  assert.equal(I18N_ENTRIES_DE.length, I18N_ENTRIES.length);
  assert.equal(I18N_ENTRIES_FA.length, I18N_ENTRIES.length);
  for (let i = 0; i < I18N_ENTRIES.length; i += 1) {
    const [en, de, fa] = I18N_ENTRIES[i];
    assert.deepEqual(I18N_ENTRIES_DE[i], [en, de]);
    assert.deepEqual(I18N_ENTRIES_FA[i], [en, fa]);
  }
  const i18n = read('src/lib/i18n.js');
  assert.ok(i18n.includes("import('./i18n-de.js')"));
  assert.ok(i18n.includes("import('./i18n-fa.js')"));
  assert.ok(!i18n.includes("import('./i18n-dictionary.js')"));
  // Nothing in the app bundles the combined dictionary.
  const walk = (dir) => readdirSync(new URL(`../${dir}`, import.meta.url),
    { withFileTypes: true }).flatMap((e) => (e.isDirectory()
      ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));
  for (const f of walk('src')) {
    if (f.endsWith('i18n-dictionary.js')) continue;
    assert.ok(!/i18n-dictionary\.js['"]/.test(read(f).replace(/\/\*[\s\S]*?\*\//g, '')), f);
  }
});

test('per-language loading works and switching reloads', async () => {
  const i18n = await import('../src/lib/i18n.js');
  await i18n.loadDictionary('fa');
  assert.equal(i18n.dictionaryLoaded('fa'), true);
  assert.equal(i18n.dictionaryLoaded('de'), false);
  assert.equal(i18n.translateText('Dashboard', 'fa'), 'داشبورد');
  await i18n.loadDictionary('de');
  assert.equal(i18n.dictionaryLoaded('de'), true);
  assert.equal(i18n.translateText('Dashboard', 'de'), 'Dashboard');
  // Other language not loaded: falls back to English, never undefined.
  assert.equal(i18n.translateText('Dashboard', 'fa'), 'Dashboard');
});

test('Home data staged: critical first, secondary on idle', () => {
  const dash = read('src/views/Dashboard.jsx');
  const criticalAt = dash.indexOf('critical.push(api(`/finance/summary');
  const ratesAt = dash.indexOf("critical.push(api('/exchange-rates')");
  const secondaryAt = dash.indexOf('secondary.push');
  const idleAt = dash.indexOf('whenIdle(() => {');
  assert.ok(criticalAt > -1 && ratesAt > criticalAt);
  assert.ok(secondaryAt > ratesAt && idleAt > secondaryAt);
  // Same endpoints as v13.18.1, none dropped.
  for (const ep of ['/finance/analytics?range=12', '/trades/analytics',
    '/budgets/overview?month=', '/planning/overview?month=',
    '/work/summary?month=', '/shopping/overview']) {
    assert.ok(dash.includes(ep), ep);
  }
  assert.ok(dash.includes('loadSeq')); // stale-load guard
});

test('background prefetch delayed until Home settles', () => {
  assert.equal(PREFETCH_INITIAL_DELAY_MS, 8000);
  const prefetch = read('src/lib/prefetch.js');
  assert.ok(prefetch.includes('delayMs = PREFETCH_INITIAL_DELAY_MS'));
  assert.ok(prefetch.includes('clearTimeout(timer)'));
  // Nav-intent prefetch stays immediate.
  assert.ok(prefetch.includes('export async function prefetchView'));
});
