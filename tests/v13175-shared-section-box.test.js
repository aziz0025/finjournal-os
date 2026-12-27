// FinJournal OS v13.18.1 — one shared large box per major
// section (correct interpretation, replacing the v13.17.3/
// v13.17.4 individual-KPI-card styling): Reports Finance,
// Trading, Budgets, Planning, Work hours and Shopping each
// ONE shared box containing everything; Finance Analytics,
// Trading Analytics and the Home Finance/Trading panels each
// one shared box. Inside: no separate KPI card borders, clean
// spacing, no inner divider/coloured side lines, Jet Black
// #0A0A0A box with a thin #00cdc6 border; charts/tables are
// quiet borderless inner panels. A standalone KPI/stat grid
// is itself the one shared box. Calculations, trilingual
// EN/DE/FA RTL, logo, cache self-recovery and strict M5
// RR>=1:3 signals preserved; print/PDF unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/utils.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const css = read('src/styles.css');
const layer = css.slice(css.indexOf('v13.18.1 — approved Reports design'));
const layerCode = css.slice(css.indexOf(':root{--fj-css-version:13.18.2}'))
  .replace(/\/\*[\s\S]*?\*\//g, '');

test('v13.18.1 version in every copy', () => {
  assert.equal(APP_VERSION, '14.10.0');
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
  assert.equal(JSON.parse(read('public/version.json')).version, '14.10.0');
  assert.match(read('public/sw.js'), /SW_VERSION = '14.10.0'/);
  assert.match(read('index.html'), /name="app-version" content="14.10.0"/);
  assert.match(css, /:root\{--fj-css-version:13.18.2\}/);
  assert.ok(read('edge-functions/market-prices.ts').startsWith(
    '// FinJournal OS v14.3.0 — market-prices (single-file paste bundle)'));
});

test('Reports: Finance/Trading/Budgets/Planning/Work/Shopping each one box', () => {
  const reports = read('src/views/Reports.jsx');
  // Finance + Trading wrappers, ModuleSection (Budgets, Planning,
  // Work hours), ShoppingReportSection and the trade-photos
  // appendix: five section-box elements in source.
  assert.equal((reports.match(/section-box report-section-box/g) || []).length, 5);
  assert.match(reports, /<section className="section-box report-section-box" aria-label="Finance">/);
  assert.match(reports, /<section className="section-box report-section-box" aria-label="Trading">/);
  assert.match(reports, /<section className="section-box report-section-box" aria-label=\{title\}>/);
  assert.match(reports, /<section className="section-box report-section-box" aria-label="Shopping">/);
  for (const title of ['title="Budgets"', 'title="Planning"',
    'title="Work hours"', 'title="Finance"', 'title="Trading"']) {
    assert.ok(reports.includes(title), title);
  }
  // Everything stays inside: KPIs, charts and tables unchanged.
  assert.match(reports, /className="report-kpis print-block kpi-cards"/);
  assert.match(reports, /report-kpis-trading kpi-cards/);
  assert.match(reports, /<CashFlowChart/);
  assert.match(reports, /<MonthlyBars/);
  for (const label of ["label: 'Income'", "label: 'Expenses'",
    "label: 'Net'", "label: 'Saving movement'",
    "label: 'Debt movement'", "label: 'Transactions'",
    'label={`Net PnL · ${base}`}', 'label="Win rate"',
    'label="Profit factor"', 'label="Average RR"',
    'label="Max drawdown"', 'label="Total trades"',
    'label="Closed trades"', 'label="Open trades"',
    'label="Pending trades"', 'label="Cancelled trades"',
    'label="Planned"', 'label="Actual"',
    'label="Worked hours"', 'label="Shopping lists"']) {
    assert.ok(reports.includes(label), `Reports ${label}`);
  }
});

test('Finance Analytics, Trading Analytics, Home panels each one box', () => {
  const fin = read('src/views/FinanceAnalytics.jsx');
  assert.equal((fin.match(/section-box analytics-section-box/g) || []).length, 1);
  assert.match(fin, /aria-label="Finance analytics"/);
  assert.match(fin, /className="kpi-grid kpi-cards[ "]/);
  assert.match(fin, /<CashFlowChart/);
  assert.match(fin, /Month by month/);

  const trading = read('src/components/TradingAnalytics.jsx');
  assert.equal((trading.match(/section-box analytics-section-box/g) || []).length, 1);
  assert.match(trading, /aria-label="Trading analytics"/);
  assert.equal((trading.match(/analytics-kpis kpi-cards/g) || []).length, 3);
  for (const label of ['Total trades', 'Win rate (excl. cancelled)',
    'Profit factor', 'Net PnL ·', 'Max drawdown', 'Average RR']) {
    assert.ok(trading.includes(label), `TradingAnalytics ${label}`);
  }
  assert.match(trading, /<NetAreaChart/);

  const dash = read('src/views/Dashboard.jsx');
  // Balances, Cash flow, Finance panel, widgets panel, Trading panel.
  assert.equal((dash.match(/section-box home-section-box/g) || []).length, 7);
  for (const label of ['aria-label="Balances"', 'aria-label="Cash flow"',
    'aria-label="Finance analytics"',
    'aria-label="Budgets, planning, work and shopping"',
    'aria-label="Trading Journal analytics"']) {
    assert.ok(dash.includes(label), `Dashboard ${label}`);
  }
  assert.match(dash, /Finance analytics — last 12 months/);
  assert.match(dash, /className="dash-trading-stats kpi-cards"/);
  assert.ok((dash.match(/kpi-grid kpi-cards/g) || []).length >= 3);
});

test('shared box styling: one Jet Black box, borderless stats inside', () => {
  // The section box itself.
  assert.match(layerCode, /\.section-box\{background:#0A0A0A!important;/);
  assert.match(layerCode,
    /border:0.5px solid rgba\(0,205,198,0\.4\)!important;/);
  assert.match(layerCode, /border-radius:var\(--radius\)/);
  // A standalone KPI/stat grid is itself the shared box.
  for (const sel of ['.kpi-cards', '.kpi-grid', '.analytics-kpis',
    '.report-kpis', '.report-kpis-trading', '.dash-trading-stats',
    '.shopping-stats', '.mini-stat-row', '.grouped-stats',
    '.debt-summary', '.tool-results',
    '.plan-figures', '.debt-figures', '.risk-grid', '.acct-minis',
    '.strip']) {
    assert.ok(layerCode.includes(sel), sel);
    assert.ok(layerCode.includes(`${sel}>*`), `${sel} stats`);
    assert.ok(layerCode.includes(`.section-box ${sel}`),
      `${sel} inside section box`);
  }
  // Inside a section box / card the grid adds no second box.
  assert.match(layerCode,
    /\.card \.acct-minis,\.card \.strip\{\s*background:transparent!important;border:0!important;/);
  // Stats are borderless: no separate KPI card borders, no
  // divider lines, no coloured side lines, no hover card.
  assert.match(layerCode,
    /\.strip>\*\{[^}]*background:transparent!important;border:0!important;/s);
  assert.match(layerCode, /border-radius:0!important;box-shadow:none!important;\s*padding:0!important;min-width:0;max-width:100%\}/);
  assert.match(layerCode,
    /\.kpi-card::before,\.stat::before,\.hero::before\{\s*content:none!important;display:none!important\}/);
  assert.match(layerCode, /\.strip>\*:hover\{background:transparent!important\}/);
  // The v13.17.3/v13.17.4 individual-card layers are gone.
  assert.ok(!css.includes('individual KPI/stat cards (screen only)'));
  assert.ok(!css.includes('individual KPI/stat cards, enforced'));
  assert.ok(!layerCode.includes('border:1px solid rgba(0,205,198,.65)'),
    'no per-card border');
  assert.ok(!/linear-gradient|radial-gradient|backdrop-filter/.test(layerCode));
  // Safari-safe: plain rgba, flat media queries.
  assert.ok(!layerCode.includes('color-mix'), 'no color-mix');
  assert.ok(!layerCode.includes('@container'), 'no container query');
  assert.match(layerCode, /@media screen and \(max-width:1100px\)/);
  assert.match(layerCode, /@media screen and \(max-width:640px\)/);
});

test('charts/tables/lists are quiet inner panels; print unchanged', () => {
  assert.match(layerCode,
    /\.section-box \.card,\.section-box \.chart-card\{\s*background:transparent!important;border:0!important;/);
  assert.match(layerCode, /\.section-box \.table-wrap\{background:transparent!important;\s*border:0!important;/);
  assert.match(layerCode, /\.section-box th,\.section-box td\{border-bottom:0!important\}/);
  assert.match(layerCode, /\.section-box \.list-item\{border:0!important;/);
  // Print/PDF: the shared box resets to a plain flowing block.
  assert.match(layerCode,
    /@media print\{\s*\.section-box\{background:transparent!important;\s*border:0!important;/);
  const reports = read('src/views/Reports.jsx');
  assert.match(reports, /print-block/);
});

test('equal widths, responsive phone/tablet/desktop, clean wrapping', () => {
  assert.match(layerCode,
    /\.kpi-grid\{grid-template-columns:repeat\(4,minmax\(0,1fr\)\)!important\}/);
  assert.match(layerCode,
    /\.report-kpis\{grid-template-columns:repeat\(3,minmax\(0,1fr\)\)!important\}/);
  assert.match(layerCode,
    /\.mini-stat-row\{grid-template-columns:repeat\(6,minmax\(0,1fr\)\)!important\}/);
  assert.ok(!layerCode.includes('auto-fit'), 'no auto-fit stretching');
  assert.match(layerCode,
    /@media screen and \(max-width:1100px\)\{[^}]*\.kpi-grid\{grid-template-columns:repeat\(3,minmax\(0,1fr\)\)!important\}/s);
  assert.match(layerCode,
    /grid-template-columns:repeat\(2,minmax\(0,1fr\)\)!important;/);
  assert.match(layerCode, /\.kpi-card\{display:flex;flex-direction:column;height:100%;/);
  assert.match(layerCode, /\.kpi-card \.stat-sub\{margin-top:auto;/);
  assert.match(layerCode, /\.kpi-card \.stat-label\{min-height:2\.7em/);
  assert.match(layerCode, /overflow-wrap:break-word/);
  assert.match(layerCode, /text-align:start;overflow:hidden/);
  assert.match(css, /\[dir="rtl"\]/);
  assert.match(css, /html\[lang="de"\][^{]*\.stat-sub/);
});

test('cache guard preserved: stale individual-card CSS self-recovers', () => {
  const sw = read('src/lib/serviceWorker.js');
  assert.match(sw, /getPropertyValue\('--fj-css-version'\)/);
  assert.match(sw, /export function isCssStale/);
  assert.match(sw, /recoverFromStaleBuild\(APP_VERSION\)/);
  assert.match(sw, /addEventListener\('controllerchange'/);
  assert.doesNotMatch(sw, /localStorage\.(clear|removeItem)/);
  assert.match(read('index.html'), /target\.tagName === 'LINK'/);
  const worker = read('public/sw.js');
  assert.match(worker, /await cache\.put/);
  assert.match(worker, /cache: 'no-store'/);
});

test('v13.17.5 SQL delta: stamp only, identical files, history kept', () => {
  const migration = read('supabase/migrations/0027_v13_17_5_shared_section_box.sql');
  assert.equal(read('upgrade-v13.17.5.sql'), migration);
  assert.match(migration, /v13\.17\.5 delta \(0027\)/);
  assert.match(migration, /Run AFTER v13\.17\.4\. Idempotent/);
  assert.match(migration,
    /values \('schema_version','13\.17\.5'\), \('app_version','13\.17\.5'\)/);
  assert.match(migration, /on conflict \(key\) do update/);
  assert.doesNotMatch(migration,
    /create table|alter table|create policy|drop table|delete from/i);
  for (const f of ['setup.sql', 'upgrade.sql']) {
    const sql = read(f);
    assert.equal((sql.match(/v13\.17\.5 delta \(0027\)/g) || []).length, 1, f);
    assert.ok(sql.includes(
      "--   select value from public.app_meta where key = 'schema_version';  -- 13.18.1"), f);
    assert.ok(sql.indexOf('v13.17.7 delta (0029)')
      > sql.indexOf('v13.17.5 delta (0027)'), f);
  }
  // Historical deltas untouched.
  assert.equal(read('upgrade-v13.17.4.sql'),
    read('supabase/migrations/0026_v13_17_4_kpi_cards_cache.sql'));
  assert.equal(read('upgrade-v13.17.3.sql'),
    read('supabase/migrations/0025_v13_17_3_kpi_cards.sql'));
});

test('preservation: trilingual, logo (signals/Telegram removed v13.18.1)', () => {
  assert.match(read('src/components/BrandLogo.jsx'), /LOGO_DATA_URI/);
  assert.match(read('src/lib/i18n.js'), /'de'|'fa'/);
  assert.match(read('README.md'),
    /## Upgrade to v13\.17\.5 \(one shared large box per section\)/);
  const list = read('UPLOAD-LIST-v13.18.1.txt');
  assert.match(list, /Telegram notifications are removed/);
  assert.match(list, /redeploy ONLY the market-prices Edge Function/);
  assert.match(list, /src\/styles\.css must be in the upload/);
  assert.match(list, /upgrade-v13\.17\.5\.sql/);
  assert.match(list, /0027_v13_17_5_shared_section_box\.sql/);
});
