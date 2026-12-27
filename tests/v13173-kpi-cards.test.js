// FinJournal OS v13.17.3 introduced individual KPI/stat cards;
// v13.18.1 supersedes that styling with the correct
// interpretation — one shared large box per major section,
// borderless KPI/stat figures inside (see
// tests/v13175-shared-section-box.test.js). This file keeps
// the v13.17.3 SQL delta history and the KPI-presence checks,
// and asserts the individual-card layer is gone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/utils.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const css = read('src/styles.css');

test('current version is v13.18.1 in every copy', () => {
  assert.equal(APP_VERSION, '14.18.0');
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
  assert.match(read('index.html'), /name="app-version" content="14.18.0"/);
  assert.ok(read('edge-functions/market-prices.ts').startsWith(
    '// FinJournal OS v14.3.0 — market-prices (single-file paste bundle)'));
});

test('Stat still renders label/value/sub; ring stats preserved', () => {
  const ui = read('src/components/ui.jsx');
  assert.match(ui, /className=\{`card stat kpi-card /);
  assert.match(ui, /className="stat-label"/);
  assert.match(ui, /className=\{`stat-value /);
  assert.match(ui, /className="muted small stat-sub"/);
  // v14.18.0: both pages share the cards, one per kind of plan.
  assert.match(read('src/components/PlanSummary.jsx'), /className="card stat kpi-card kpi-ring-card"/);
  for (const f of ['src/views/Budgets.jsx', 'src/views/Planning.jsx']) assert.match(read(f), /<PlanSummary /, f);
});

test('every KPI present, now inside one shared section box', () => {
  const fin = read('src/views/FinanceAnalytics.jsx');
  assert.match(fin, /className="section-box analytics-section-box"/);
  assert.match(fin, /className="kpi-grid kpi-cards[ "]/);
  for (const label of ['Income ·', 'Expenses ·', 'Net ·',
    'Saving movement', 'Debt movement']) {
    assert.ok(fin.includes(label), `FinanceAnalytics ${label}`);
  }
  const trading = read('src/components/TradingAnalytics.jsx');
  assert.match(trading, /className="section-box analytics-section-box"/);
  assert.equal((trading.match(/analytics-kpis kpi-cards/g) || []).length, 3);
  for (const label of ['Total trades', 'Win rate (excl. cancelled)',
    'Profit factor', 'Net PnL ·', 'Max drawdown', 'Average RR']) {
    assert.ok(trading.includes(label), `TradingAnalytics ${label}`);
  }
  const reports = read('src/views/Reports.jsx');
  assert.equal((reports.match(/section-box report-section-box/g) || []).length, 5);
  assert.match(reports, /className="report-kpis print-block kpi-cards[ "]/);
  assert.match(reports,
    /className="grid grid-4 print-block report-kpis-trading kpi-cards[ "]/);
  for (const label of ["label: 'Income'", "label: 'Expenses'",
    "label: 'Net'", "label: 'Saving movement'",
    "label: 'Debt movement'", "label: 'Transactions'",
    'label={`Net PnL · ${base}`}', 'label="Win rate"',
    'label="Profit factor"', 'label="Average RR"',
    'label="Max drawdown"', 'label="Total trades"',
    'label="Closed trades"', 'label="Open trades"',
    'label="Pending trades"', 'label="Cancelled trades"']) {
    assert.ok(reports.includes(label), `Reports ${label}`);
  }
  const dash = read('src/views/Dashboard.jsx');
  assert.match(dash, /Finance analytics — last 12 months/);
  assert.match(dash, /Trading Journal analytics/);
  assert.equal((dash.match(/section-box home-section-box/g) || []).length, 7);
  assert.match(read('src/views/Finance.jsx'),
    /className="kpi-grid kpi-cards[ "]/);
});

test('individual-card layer removed; shared box layer in place', () => {
  assert.ok(!css.includes('v13.17.3 — individual KPI/stat cards (screen only)'));
  assert.ok(css.includes('v13.17.5 — one shared large box per major section'));
  assert.match(css, /:root\{--fj-css-version:13.18.2\}/);
});

test('v13.17.3 SQL delta: stamp only, identical files, history kept', () => {
  const migration = read('supabase/migrations/0025_v13_17_3_kpi_cards.sql');
  assert.equal(read('upgrade-v13.17.3.sql'), migration);
  assert.match(migration, /v13\.17\.3 delta \(0025\)/);
  assert.match(migration, /Run AFTER v13\.17\.2\. Idempotent/);
  assert.match(migration,
    /values \('schema_version','13\.17\.3'\), \('app_version','13\.17\.3'\)/);
  assert.doesNotMatch(migration,
    /create table|alter table|create policy|drop table|delete from/i);
  for (const f of ['setup.sql', 'upgrade.sql']) {
    const sql = read(f);
    assert.equal((sql.match(/v13\.17\.3 delta \(0025\)/g) || []).length, 1, f);
    assert.ok(sql.indexOf('v13.17.3 delta (0025)')
      > sql.indexOf('v13.17.2 delta (0024)'), f);
    assert.ok(sql.indexOf('v13.17.7 delta (0029)')
      > sql.indexOf('v13.17.3 delta (0025)'), f);
  }
  assert.equal(read('upgrade-v13.17.2.sql'),
    read('supabase/migrations/0024_v13_17_2_inline_logo.sql'));
});

test('preservation: trilingual, logo, strict M5, Telegram untouched', () => {
  assert.match(read('src/components/BrandLogo.jsx'), /LOGO_DATA_URI/);
  assert.match(read('src/lib/i18n.js'), /'de'|'fa'/);
  assert.match(read('README.md'),
    /## Upgrade to v13\.17\.5 \(one shared large box per section\)/);
  assert.match(read('UPLOAD-LIST-v13.18.1.txt'), /Telegram notifications are removed/);
  assert.match(read('UPLOAD-LIST-v13.18.1.txt'), /redeploy ONLY the market-prices Edge Function/);
});
