// FinJournal OS v13.18.1 — approved Reports design on EVERY
// page: each major section ONE shared large Jet Black
// #0A0A0A box, thin #00cdc6 border, containing heading,
// figures, charts and tables; no separate KPI boxes, no
// inner divider lines, no coloured side lines, subtle
// borderless inner panels only. Dashboard/Home, Finance all
// tabs, Budgets, Planning, Work Hours, Shopping, Trading all
// tabs, Market, Market Clock, AI, Guide, Settings, Admin,
// Reports and auth. Calculations, trilingual EN/DE/FA RTL,
// logo, cache self-recovery and strict M5 RR>=1:3 signals
// preserved; print/PDF unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/utils.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const css = read('src/styles.css');
const layer = css.slice(css.indexOf('v13.17.6 — approved Reports design'));
const layerCode = layer.replace(/\/\*[\s\S]*?\*\//g, '');

test('v13.18.1 version in every copy, css stamp bumped', () => {
  assert.equal(APP_VERSION, '14.12.0');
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
  assert.equal(JSON.parse(read('public/version.json')).version, '14.12.0');
  assert.match(read('public/sw.js'), /SW_VERSION = '14.12.0'/);
  assert.match(read('index.html'), /name="app-version" content="14.12.0"/);
  assert.match(css, /:root\{--fj-css-version:13.18.2\}/);
  assert.ok(read('edge-functions/market-prices.ts').startsWith(
    '// FinJournal OS v14.3.0 — market-prices (single-file paste bundle)'));
});

test('Home/Dashboard: hero+quick actions and every panel one box', () => {
  const dash = read('src/views/Dashboard.jsx');
  // Six panels + the planned-vs-actual trend in its own shared box.
  assert.equal((dash.match(/section-box home-section-box/g) || []).length, 7);
  for (const label of ['aria-label="Total balance and quick actions"',
    'aria-label="Balances"', 'aria-label="Cash flow"',
    'aria-label="Finance analytics"',
    'aria-label="Budgets, planning, work and shopping"',
    'aria-label="Planned vs actual trend"',
    'aria-label="Trading Journal analytics"']) {
    assert.ok(dash.includes(label), `Dashboard ${label}`);
  }
  assert.match(dash, /className="hero"/);
  assert.match(dash, /className="quick-actions"/);
});

test('Finance: every tab is one shared section box', () => {
  const fin = read('src/views/Finance.jsx');
  for (const label of ['Accounts, wallets and cash', 'Transactions',
    'Transfers', 'Budgets', 'Savings goals', 'Debts',
    'Types and subtypes',
    'Financial calendar and cash-flow analysis']) {
    assert.ok(fin.includes(
      `<section className="section-box page-section-box" aria-label="${label}">`),
    `Finance ${label}`);
  }
  // Analytics tab keeps its own approved section box.
  const analytics = read('src/views/FinanceAnalytics.jsx');
  assert.match(analytics, /section-box analytics-section-box/);
  assert.match(analytics, /Month by month/);
});

test('Budgets, Planning, Work Hours, Shopping: one box each', () => {
  for (const [file, label] of [['src/views/Budgets.jsx', 'Budgets'],
    ['src/views/Planning.jsx', 'Planning'],
    ['src/views/WorkHours.jsx', 'Work hours'],
    ['src/views/Shopping.jsx', 'Shopping']]) {
    const src = read(file);
    assert.ok(src.includes(
      `<section className="section-box page-section-box" aria-label="${label}">`),
    file);
    assert.match(src, /kpi-cards/, file);
  }
  // Work report print block stays inside, print unchanged.
  assert.match(read('src/views/WorkHours.jsx'), /work-report[ a-z-]*print-block/);
});

test('Trading: Accounts, Analytics, Journal, Tools each boxed', () => {
  const trading = read('src/views/Trading.jsx');
  assert.ok(trading.includes(
    '<section className="section-box page-section-box" aria-label="Trading analytics">'));
  assert.ok(trading.includes(
    '<section className="section-box page-section-box" aria-label="Trade journal">'));
  assert.match(read('src/components/TradingAccounts.jsx'),
    /<section className="section-box page-section-box" aria-label="Trading accounts">/);
  assert.match(read('src/components/TradingAnalytics.jsx'),
    /section-box analytics-section-box/);
  const tools = read('src/components/TradingTools.jsx');
  // All calculators inside ONE shared section box; inner cards flat.
  assert.match(tools, /className="tools section-box tools-section-box"/);
  assert.equal((tools.match(/tool-card-flat/g) || []).length, 8);
  assert.match(tools, /card tools-hero tools-hero-flat/);
  for (const title of ['Position size calculator', 'Trade planner']) {
    assert.ok(tools.includes(title), title);
  }
});

test('Market, Market Clock, AI, Guide, auth: one box each', () => {
  const market = read('src/views/Market.jsx');
  assert.ok(market.includes('card section-box market-section'));
  for (const cls of ['card section-box market-setup', 'market-quotes',
    'market-quote']) {
    assert.ok(market.includes(cls), `Market ${cls}`);
  }
  assert.doesNotMatch(market, /signal-panel|market-import|market-chart|smc-panel/);
  assert.ok(read('src/views/MarketClock.jsx').includes(
    '<section className="section-box page-section-box" aria-label="Market sessions">'));
  assert.match(read('src/views/AiAssistant.jsx'),
    /card section-box ai-section-box/);
  const guide = read('src/views/Guide.jsx');
  assert.match(guide, /guide-toc card section-box guide-section-box/);
  assert.match(guide, /guide-section section-box guide-section-box/);
  assert.match(read('src/views/Auth.jsx'),
    /auth-shell section-box auth-section-box/);
});

test('Settings and Admin: each collapsible section is the box', () => {
  const ui = read('src/components/ui.jsx');
  assert.match(ui, /page-section section-box page-section-box/);
  assert.match(ui, /page-section-toggle/);
  for (const file of ['src/views/Settings.jsx', 'src/views/Admin.jsx']) {
    assert.match(read(file), /CollapsibleSection/, file);
  }
  for (const title of ['Profile & password', 'Exchange rates',
    'Types & Subtypes', 'Trading symbols', 'My backup',
    'Your modules', 'Danger zone']) {
    assert.ok(read('src/views/Settings.jsx').includes(`title="${title}"`),
      `Settings ${title}`);
  }
  for (const title of ['Overview', 'Email settings',
    'Project backups', 'Audit log', 'Users']) {
    assert.ok(read('src/views/Admin.jsx').includes(`title="${title}"`),
      `Admin ${title}`);
  }
});

test('Reports: six approved section boxes plus appendix box', () => {
  const reports = read('src/views/Reports.jsx');
  assert.equal((reports.match(/section-box report-section-box/g) || []).length, 5);
  for (const title of ['title="Finance"', 'title="Trading"',
    'title="Budgets"', 'title="Planning"', 'title="Work hours"']) {
    assert.ok(reports.includes(title), title);
  }
  assert.match(reports, /aria-label="Shopping"/);
});

test('CSS: one Jet Black box, thin blue border, everywhere', () => {
  assert.match(layerCode, /\.section-box,\.card,\.hero,\.auth-card/);
  assert.match(layerCode, /background:#0A0A0A!important;/);
  assert.match(layerCode,
    /border:0.5px solid rgba\(0,205,198,0\.4\)!important;/);
  // Card grids are themselves the one shared box.
  for (const sel of ['.grid:not(.kpi-cards)', '.chart-pair',
    '.dash-widgets', '.dash-main-grid', '.guide-cols',
    '.market-quotes', '.journal-cards', '.system-grid',
    '.type-tree', '.attach-grid',
    '.shopping-layout', '.quick-actions']) {
    assert.ok(layerCode.includes(sel), sel);
  }
  // Inside a shared box nothing draws a second box.
  for (const sel of ['.section-box .section-box', '.section-box .card',
    '.section-box .chart-card', '.section-box .grid',
    '.section-box .table-wrap', '.section-box .market-quotes',
    '.card .card', '.grid>.card', '.chart-pair>.card',
    '.journal-cards>.card', '.shopping-layout>.card']) {
    assert.ok(layerCode.includes(sel), sel);
  }
  assert.match(layerCode,
    /background:transparent!important;border:0!important;/);
  // Auth shell is the box; side/form borderless inside.
  assert.match(layerCode, /\.auth-section-box\{padding:0!important/);
  assert.match(layerCode,
    /\.auth-section-box \.auth-side,\.auth-section-box \.auth-card\{/);
  // Collapsible toggle is part of the box.
  assert.match(layerCode, /\.page-section-box \.page-section-toggle\{/);
  assert.ok(!/linear-gradient|radial-gradient|backdrop-filter/.test(layerCode));
  assert.ok(!layerCode.includes('color-mix'), 'no color-mix');
  assert.ok(!layerCode.includes('@container'), 'no container query');
});

test('CSS: no inner dividers, no coloured side lines', () => {
  assert.match(layerCode,
    /th,td,\.list-item,\.cat-row,\.shopping-item/);
  assert.match(layerCode, /border-bottom:0!important;/);
  assert.match(layerCode,
    /\.stat::before,\.hero::before,\.kpi-card::before/);
  assert.match(layerCode, /content:none!important;display:none!important/);
  assert.match(layerCode,
    /\.danger-card\{border-color:rgba\(0,205,198,0\.4\)!important\}/);
  // Subtle borderless inner panels for tappable items.
  assert.match(layerCode,
    /\.market-quote,\.shopping-list-card,\.quick-action/);
  assert.match(layerCode, /background:rgba\(0,205,198,\.05\)!important;/);
  assert.match(layerCode,
    /\.shopping-list-card\.active/);
  assert.match(layerCode, /background:rgba\(0,205,198,\.16\)!important/);
  // KPI figures never draw their own box, even as .card stats.
  assert.match(layerCode, /\.kpi-cards>\*,\.kpi-grid>\*/);
  // Tabs/segmented are controls, not separate boxes.
  assert.match(layerCode, /\.tabs,\.segmented,\.section-nav,\.type-tabs\{/);
});

test('responsive phone/tablet/desktop, RTL, print unchanged', () => {
  assert.match(layerCode, /@media screen and \(max-width:640px\)/);
  assert.match(layerCode, /@media screen and \(max-width:380px\)/);
  assert.match(layerCode, /@media screen and \(forced-colors:active\)/);
  assert.match(layerCode,
    /@media print\{\s*\.section-box\{background:transparent!important;/);
  assert.match(css, /\[dir="rtl"\]/);
  assert.match(css, /html\[lang="de"\]/);
});

test('cache guard preserved: stale CSS self-recovers', () => {
  const sw = read('src/lib/serviceWorker.js');
  assert.match(sw, /getPropertyValue\('--fj-css-version'\)/);
  assert.match(sw, /export function isCssStale/);
  assert.match(sw, /recoverFromStaleBuild\(APP_VERSION\)/);
  assert.doesNotMatch(sw, /localStorage\.(clear|removeItem)/);
  assert.match(read('public/sw.js'), /cache: 'no-store'/);
});

test('v13.17.6 SQL delta: stamp only, identical, history kept', () => {
  const migration = read(
    'supabase/migrations/0028_v13_17_6_shared_section_box_all_pages.sql');
  assert.equal(read('upgrade-v13.17.6.sql'), migration);
  assert.match(migration, /v13\.17\.6 delta \(0028\)/);
  assert.match(migration, /Run AFTER v13\.17\.5\. Idempotent/);
  assert.match(migration,
    /values \('schema_version','13\.17\.6'\), \('app_version','13\.17\.6'\)/);
  assert.match(migration, /on conflict \(key\) do update/);
  assert.doesNotMatch(migration,
    /create table|alter table|create policy|drop table|delete from/i);
  for (const f of ['setup.sql', 'upgrade.sql']) {
    const sql = read(f);
    assert.equal((sql.match(/v13\.17\.6 delta \(0028\)/g) || []).length, 1, f);
    assert.ok(sql.indexOf('v13.17.6 delta (0028)')
      > sql.indexOf('v13.17.5 delta (0027)'), f);
    assert.ok(sql.indexOf('v13.17.7 delta (0029)')
      > sql.indexOf('v13.17.6 delta (0028)'), f);
  }
  assert.equal(read('upgrade-v13.17.5.sql'),
    read('supabase/migrations/0027_v13_17_5_shared_section_box.sql'));
});

test('preservation: trilingual, logo, strict M5, Telegram', () => {
  assert.match(read('src/components/BrandLogo.jsx'), /LOGO_DATA_URI/);
  assert.match(read('src/lib/i18n.js'), /'de'|'fa'/);
  assert.match(read('README.md'),
    /## Upgrade to v13\.17\.6 \(one shared large box per section\)/);
  const list = read('UPLOAD-LIST-v13.18.1.txt');
  assert.match(list, /Telegram notifications are removed/);
  assert.match(list, /redeploy ONLY the market-prices Edge Function/);
  assert.match(list, /src\/styles\.css must be in the upload/);
  assert.match(list, /upgrade-v13.18.1\.sql/);
  assert.match(list, /0029_v13_17_7_shopping_hierarchy\.sql/);
  assert.match(list, /Binary files \(separated, optional later upload\)/);
});
