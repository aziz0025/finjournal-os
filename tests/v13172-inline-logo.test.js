// FinJournal OS v13.17.2 — chosen logo everywhere it belongs:
// sidebar/header, sign-in/register, Home, favicon, PWA icons and
// manifest, formal report header (print/PDF/email). Design, nav,
// trilingual RTL, features/calculations and strict M5 signals with
// Telegram/background evaluator preserved; no Telegram change.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildReportEmail, buildReportPdfBlob }
  from '../src/lib/adapter-pdf.js';
import { APP_VERSION } from '../src/utils.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const bytes = (p) => readFileSync(new URL(`../${p}`, import.meta.url));
const pngSize = (p) => {
  const b = bytes(p);
  assert.equal(b.toString('latin1', 1, 4), 'PNG', p);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
};

const report = {
  scope: 'combined', scope_label: 'Combined', base_currency: 'EUR',
  period: { label: 'December 2026', start: '2026-12-01', end: '2026-12-31' },
  prepared_for: { name: 'Test User' },
  finance: {
    income: 3200, expenses: 2100, net: 1100, saving: 400,
    debt_movement_abs: 230, transactions_count: 42,
    total_balance_base: 5000, monthly: [], spending_by_category: [],
    by_type: [], by_subtype: [], by_direction: [], by_category: [],
    accounts: [],
  },
  trading: null, budgets: null, planning: null, work: null,
};

test('v13.18.1 version in every copy (logo preserved)', () => {
  assert.equal(APP_VERSION, '14.12.0');
  for (const f of ['package.json', 'package-lock.json', 'src/utils.js',
    'src/lib/money.js', 'src/lib/compute.js', 'index.html',
    'public/sw.js', 'public/version.json', '.env.example',
    'setup.sql', 'upgrade.sql', 'upgrade-v13.18.1.sql',
    'edge-functions/admin-actions.ts', 'edge-functions/ai-assistant.ts',
    'edge-functions/delete-account.ts', 'edge-functions/send-email.ts',
    'edge-functions/market-prices.ts']) {
    assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|14\.\d+\.\d+/.test(read(f)), f); // frontend 13.18.2 / schema+Edge 13.18.1
  }
  assert.equal(JSON.parse(read('public/version.json')).version, '14.12.0');
  assert.match(read('public/sw.js'), /SW_VERSION = '14.12.0'/);
  assert.ok(read('edge-functions/market-prices.ts').startsWith(
    '// FinJournal OS v14.3.0 — market-prices (single-file paste bundle)'));
});

// v14.4.0: the bird replaced the v13.17.2 mark; only files the site
// really uses are kept (they are pushed as real PNGs now).
test('v14.4.0 source logo and generated icon sizes', () => {
  assert.deepEqual(pngSize('assets/finjournal-os-bird-logo.png'), [1658, 1924]);
  for (const [f, size] of Object.entries({
    'public/apple-touch-icon.png': 180, 'public/icon-192.png': 192,
    'public/icon-512.png': 512, 'public/icon-maskable-512.png': 512,
  })) assert.deepEqual(pngSize(f), [size, size], f);
  assert.match(read('public/favicon.svg'), /data:image\/png;base64,/);
});

test('v14.4.0 manifest + index.html icon wiring', () => {
  const manifest = JSON.parse(read('public/manifest.webmanifest'));
  assert.equal(manifest.background_color, '#000000');
  assert.equal(manifest.theme_color, '#000000');
  assert.equal(manifest.display, 'standalone');
  for (const icon of manifest.icons) {
    assert.equal(pngSize(icon.src.replace('./', 'public/')).join('x'), icon.sizes);
  }
  assert.ok(manifest.icons.some((icon) => icon.purpose === 'maskable'));
  const html = read('index.html');
  assert.match(html, /rel="icon" type="image\/svg\+xml" href="\.\/favicon\.svg"/);
  assert.match(html, /rel="apple-touch-icon" href="\.\/apple-touch-icon\.png"/);
  assert.match(html, /name="app-version" content="14.12.0"/);
});

test('v13.17.2 logo in sidebar/header, sign-in/register and Home', () => {
  const brand = read('src/components/BrandLogo.jsx');
  assert.match(brand, /LOGO_DATA_URI/);
  assert.doesNotMatch(brand, /logo\.png/);
  const logoData = read('src/lib/logo-data.js');
  assert.match(logoData, /data:image\/png;base64,/);
  assert.ok(Buffer.from(logoData, 'utf8').toString('utf8') === logoData);
  assert.match(brand, /alt=""/); // decorative beside the wordmark
  for (const [f, count] of [['src/App.jsx', 2], ['src/views/Auth.jsx', 2]]) {
    const src = read(f);
    assert.equal((src.match(/<BrandLogo \/>/g) || []).length, count, f);
    assert.doesNotMatch(src, /brand-mark">FJ/, f);
  }
  assert.match(read('src/views/Dashboard.jsx'),
    /<BrandLogo className="home-logo" \/>/);
  const css = read('src/styles.css');
  const layer = css.slice(css.indexOf('v13.17.3 — chosen logo'));
  assert.match(layer, /\.brand-logo\{width:44px;height:44px/);
  assert.match(layer, /\.auth-side \.brand-logo\{width:56px/);
  assert.match(layer, /\.home-logo\{width:48px;height:48px/);
  assert.match(layer, /@media print\{\s*\.home-logo,\.brand-logo\{display:none!important\}/);
  // Design identity preserved.
  assert.match(css, /#000000/);
  assert.match(css, /#0A0A0A/i);
  assert.match(css, /#00cdc6/i);
  assert.match(css, /\[dir="rtl"\]/);
  // Notifications use the new logo too.
  // Push notifications removed in v13.18.1: no notification icon wiring.
  assert.doesNotMatch(read('public/sw.js'), /showNotification/);
  assert.doesNotMatch(read('src/views/Market.jsx'), /showNotification/);
});

test('v13.17.2 report header: print, PDF and email logo', async () => {
  const reports = read('src/views/Reports.jsx');
  assert.match(reports, /className="fj-print-logo" src=\{LOGO_REPORT_DATA_URI\}/);
  assert.doesNotMatch(reports, /logo-report\.png/);
  assert.match(reports, /\.fj-print-logo\{width:30px;height:30px/);
  // Formal layout/colours unchanged around it.
  assert.match(reports, /background:rgba\(0,205,198,\.4\)/);
  assert.match(reports, /\.fj-print-wordmark\{font-size:12pt/);
  assert.match(reports, /\.fj-print-title\{font-size:14\.5pt/);

  const raw = Buffer.from(
    await buildReportPdfBlob(report, null).arrayBuffer()).toString('latin1');
  assert.match(raw, /\/Subtype \/Image \/Width 192 \/Height 192/);
  assert.match(raw, /\/Filter \/DCTDecode/);
  assert.match(raw, /q 28 0 0 28 46 [\d.]+ cm \/Im0 Do Q/);
  assert.match(raw, /FinJournal OS \| Confidential Financial Report/);
  assert.match(raw, /Page 1 of \d+/);

  const withLogo = buildReportEmail(report, 'Test User', 'report.pdf', '',
    'https://aziz0025.github.io/finjournal-os/logo-report.png');
  assert.match(withLogo.html,
    /<img src="https:\/\/aziz0025\.github\.io\/finjournal-os\/logo-report\.png" alt="" width="40" height="40"/);
  assert.match(withLogo.html, /background:rgba\(0,205,198,\.4\)/);
  const noLogo = buildReportEmail(report, 'Test User', 'report.pdf');
  assert.doesNotMatch(noLogo.html, /<img/);
  assert.match(noLogo.html, /FinJournal OS/);
  // Non-http(s) logo URLs are never emitted into email HTML.
  const evil = buildReportEmail(report, 'Test User', 'report.pdf', '',
    'javascript:alert(1)');
  assert.doesNotMatch(evil.html, /javascript:/);
  assert.match(read('src/api.js'), /LOGO_REPORT_DATA_URI/);
  assert.doesNotMatch(read('src/api.js'), /logo-report\.png/);
  const dataMail = buildReportEmail(report, 'Test User', 'report.pdf', '',
    'data:image/png;base64,iVBORw0KGgo=');
  assert.match(dataMail.html, /<img src="data:image\/png;base64,/);
});

test('v13.17.2 SQL delta: stamp only, identical files', () => {
  const migration = read('supabase/migrations/0024_v13_17_2_inline_logo.sql');
  assert.equal(read('upgrade-v13.17.2.sql'), migration);
  assert.match(migration, /'schema_version','13\.17\.2'/);
  assert.match(migration, /'app_version','13\.17\.2'/);
  assert.doesNotMatch(migration,
    /create table|alter table|drop table|delete from|create policy/i);
  assert.match(read('setup.sql'), /v13\.17\.2 delta \(0024\)/);
  assert.match(read('upgrade.sql'), /v13\.17\.2 delta \(0024\)/);
  // Historical deltas preserved.
  assert.match(read('upgrade-v13.17.1.sql'), /'schema_version','13.17.1'/);
  assert.match(read('upgrade-v13.17.0.sql'), /'schema_version','13\.17\.0'/);
});

test('v13.17.2 preservation: trilingual (signals/Telegram removed v13.18.1)', () => {
  const market = read('supabase/functions/market-prices/index.ts');
  assert.doesNotMatch(market, /TELEGRAM_BOT_TOKEN|formatTelegramSignalMessage/);
  assert.match(read('src/lib/i18n.js'), /English \/ Deutsch/);
  assert.match(read('README.md'), /## Upgrade to v13.17.2/);
  assert.match(read('UPLOAD-LIST-v13.17.2.txt'), /No Telegram change/);
});
