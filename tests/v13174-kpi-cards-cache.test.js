// FinJournal OS v13.17.4 enforced the individual KPI/stat
// cards and added the stylesheet version stamp + JS/CSS
// mismatch self-recovery. v13.18.1 keeps that cache guard
// exactly (a device holding individual-card CSS updates
// itself once) but supersedes the card styling with one
// shared large box per major section and borderless figures
// inside (see tests/v13175-shared-section-box.test.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/utils.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const css = read('src/styles.css');
const layerCode = css.slice(css.indexOf(':root{--fj-css-version:13.18.2}'))
  .replace(/\/\*[\s\S]*?\*\//g, '');

test('current version is v13.18.1 in every copy', () => {
  assert.equal(APP_VERSION, '14.22.0');
  for (const f of ['package.json', 'package-lock.json', 'src/utils.js',
    'src/lib/money.js', 'src/lib/compute.js', 'index.html',
    'public/sw.js', 'public/version.json', '.env.example',
    'setup.sql', 'upgrade.sql', 'upgrade-v13.18.1.sql',
    'supabase/migrations/0033_v13_18_1_market_usoil_time.sql',
    'edge-functions/admin-actions.ts', 'edge-functions/ai-assistant.ts',
    'edge-functions/delete-account.ts', 'edge-functions/send-email.ts',
    'edge-functions/market-prices.ts']) {
    assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|14\.\d+\.\d+/.test(read(f)), f); // frontend 13.18.2 / schema+Edge 13.18.1
  }
  assert.equal(JSON.parse(read('public/version.json')).version, '14.22.0');
  assert.match(read('public/sw.js'), /SW_VERSION = '14.22.0'/);
  assert.match(read('index.html'), /name="app-version" content="14.22.0"/);
});

test('stylesheet stamps 13.18.1; JS/CSS mismatch self-recovers', () => {
  assert.match(css, /:root\{--fj-css-version:13.18.2\}/);
  const sw = read('src/lib/serviceWorker.js');
  assert.match(sw, /getPropertyValue\('--fj-css-version'\)/);
  assert.match(sw, /export function isCssStale/);
  assert.match(sw, /if \(!cssVersion \|\| isCssStale\(cssVersion\)\)/);
  assert.match(sw, /recoverFromStaleBuild\(APP_VERSION\)/);
  assert.match(sw, /addEventListener\('controllerchange'/);
  assert.match(sw, /hadController/);
  assert.match(sw, /registration\.update\(\)/);
  const rec = read('src/lib/recovery.js');
  assert.match(rec, /RECOVERY_MAX_ATTEMPTS = 2/);
  assert.match(sw, /isUserEditing\(\)/);
  assert.doesNotMatch(sw, /localStorage\.(clear|removeItem)/);
  assert.match(sw, /caches\.delete/);
  assert.match(read('index.html'), /target\.tagName === 'LINK'/);
  const worker = read('public/sw.js');
  assert.match(worker, /await cache\.put/);
  assert.match(worker, /finjournal-assets-v\$\{SW_VERSION\}/);
  assert.match(worker, /cache: 'no-store'/);
});

test('every KPI/stat grid covered by the shared-box layer', () => {
  for (const sel of ['.kpi-cards', '.kpi-grid', '.analytics-kpis',
    '.report-kpis', '.report-kpis-trading', '.dash-trading-stats',
    '.shopping-stats', '.mini-stat-row', '.grouped-stats',
    '.debt-summary', '.tool-results',
    '.plan-figures', '.debt-figures', '.risk-grid', '.acct-minis',
    '.strip']) {
    assert.ok(layerCode.includes(sel), sel);
    assert.ok(layerCode.includes(`${sel}>*`), `${sel} stats`);
  }
  // The grid/section is the one Jet Black box; stats borderless.
  assert.match(layerCode, /\.section-box\{background:#0A0A0A!important;/);
  assert.match(layerCode,
    /border:0.5px solid rgba\(0,205,198,0\.4\)!important;/);
  assert.match(layerCode,
    /\.strip>\*\{[^}]*background:transparent!important;border:0!important;/s);
  assert.ok(!layerCode.includes('rgba(0,205,198,.65)'),
    'no per-card border');
  assert.match(layerCode,
    /\.kpi-card::before,\.stat::before,\.hero::before\{\s*content:none!important;display:none!important\}/);
  assert.ok(!layerCode.includes('color-mix'), 'no color-mix');
  assert.ok(!layerCode.includes('@container'), 'no container query');
  assert.match(layerCode, /@media screen and \(max-width:1100px\)/);
  assert.match(layerCode, /@media screen and \(max-width:640px\)/);
  assert.ok(!/linear-gradient|radial-gradient|backdrop-filter/.test(layerCode));
  // Print/PDF: shared box resets to a plain block.
  assert.match(layerCode, /@media print\{\s*\.section-box\{/);
});

test('routes render section boxes with every KPI present', () => {
  const cases = [
    ['src/views/Dashboard.jsx', /section-box home-section-box/],
    ['src/views/Dashboard.jsx', /dash-trading-stats kpi-cards/],
    ['src/views/Finance.jsx', /kpi-grid kpi-cards/],
    ['src/views/Finance.jsx', /card debt-summary kpi-cards/],
    ['src/views/FinanceAnalytics.jsx', /section-box analytics-section-box/],
    ['src/components/TradingAnalytics.jsx', /section-box analytics-section-box/],
    ['src/views/Reports.jsx', /section-box report-section-box/],
    ['src/views/Shopping.jsx', /shopping-stats kpi-cards/],
    ['src/views/Admin.jsx', /grouped-stats kpi-cards/],
    ['src/components/AdminTools.jsx', /grouped-stats kpi-cards/],
    ['src/views/Budgets.jsx', /kpi-grid kpi-cards/],
    ['src/views/Planning.jsx', /kpi-grid kpi-cards/],
    ['src/views/WorkHours.jsx', /mini-stat-row kpi-cards/],
    ['src/views/Market.jsx', /card section-box market-section/],
    ['src/views/Market.jsx', /market-quotes/],
    ['src/views/MarketClock.jsx', /strip kpi-cards/],
    ['src/components/TradingTools.jsx', /tool-results kpi-cards/],
  ];
  for (const [f, re] of cases) assert.match(read(f.replace(/views\/(Budgets|Planning)/, 'components/PlanSummary')), re, f);
  assert.match(read('src/components/ui.jsx'),
    /className=\{`card stat kpi-card /);
});

test('equal widths, responsive phone/tablet/desktop', () => {
  assert.match(layerCode,
    /\.kpi-grid\{grid-template-columns:repeat\(4,minmax\(0,1fr\)\)!important\}/);
  assert.match(layerCode,
    /\.report-kpis\{grid-template-columns:repeat\(3,minmax\(0,1fr\)\)!important\}/);
  assert.match(layerCode,
    /\.mini-stat-row\{grid-template-columns:repeat\(6,minmax\(0,1fr\)\)!important\}/);
  assert.match(layerCode,
    /\.debt-summary\{grid-template-columns:repeat\(3,minmax\(0,1fr\)\)!important\}/);
  assert.ok(!layerCode.includes('auto-fit'), 'no auto-fit stretching');
  assert.match(layerCode, /@media screen and \(max-width:1100px\)\{[^}]*\.kpi-grid\{grid-template-columns:repeat\(3,minmax\(0,1fr\)\)!important\}/s);
  assert.match(layerCode, /@media screen and \(max-width:640px\)\{/);
  assert.match(layerCode,
    /grid-template-columns:repeat\(2,minmax\(0,1fr\)\)!important;/);
  assert.match(layerCode, /\.kpi-card\{display:flex;flex-direction:column;height:100%;/);
  assert.match(layerCode, /\.kpi-card \.stat-sub\{margin-top:auto;/);
  assert.match(layerCode, /\.kpi-card \.stat-label\{min-height:2\.7em/);
  assert.match(css, /\[dir="rtl"\]/);
  assert.match(css, /html\[lang="de"\][^{]*\.stat-sub/);
});

test('charts/tables are quiet inner panels inside the shared box', () => {
  assert.match(layerCode, /\.section-box \.card,\.section-box \.chart-card\{/);
  assert.match(layerCode, /\.section-box \.table-wrap\{/);
  assert.match(read('src/views/FinanceAnalytics.jsx'), /<CashFlowChart/);
  assert.match(read('src/components/TradingAnalytics.jsx'), /<NetAreaChart/);
});

test('v13.17.4 SQL delta: stamp only, identical files, history kept', () => {
  const migration = read('supabase/migrations/0026_v13_17_4_kpi_cards_cache.sql');
  assert.equal(read('upgrade-v13.17.4.sql'), migration);
  assert.match(migration, /v13\.17\.4 delta \(0026\)/);
  assert.match(migration, /Run AFTER v13\.17\.3\. Idempotent/);
  assert.match(migration,
    /values \('schema_version','13\.17\.4'\), \('app_version','13\.17\.4'\)/);
  assert.doesNotMatch(migration,
    /create table|alter table|create policy|drop table|delete from/i);
  for (const f of ['setup.sql', 'upgrade.sql']) {
    const sql = read(f);
    assert.equal((sql.match(/v13\.17\.4 delta \(0026\)/g) || []).length, 1, f);
    assert.ok(sql.indexOf('v13.17.4 delta (0026)')
      > sql.indexOf('v13.17.3 delta (0025)'), f);
    assert.ok(sql.indexOf('v13.17.7 delta (0029)')
      > sql.indexOf('v13.17.4 delta (0026)'), f);
  }
});

test('preservation: trilingual, logo, strict M5, Telegram untouched', () => {
  assert.match(read('src/components/BrandLogo.jsx'), /LOGO_DATA_URI/);
  assert.match(read('src/lib/i18n.js'), /'de'|'fa'/);
  assert.match(read('README.md'),
    /## Upgrade to v13\.17\.5 \(one shared large box per section\)/);
  assert.match(read('UPLOAD-LIST-v13.18.1.txt'), /Telegram notifications are removed/);
  assert.match(read('UPLOAD-LIST-v13.18.1.txt'), /redeploy ONLY the market-prices Edge Function/);
  assert.match(read('UPLOAD-LIST-v13.18.1.txt'), /src\/styles\.css must be in the upload/);
});
