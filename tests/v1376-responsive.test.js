import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/utils.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const css = read('src/styles.css');
const v1376 = css.slice(css.indexOf('v13.7.6 — responsive tables'), css.indexOf('/* v13.17.3 — trilingual UI'));

test('v13.14.5 version in every copy, no stale 13.7.5', () => {
  assert.equal(APP_VERSION, '15.0.3');
  for (const f of ['src/lib/money.js', 'src/lib/compute.js', 'src/utils.js',
    'package.json', 'package-lock.json',
    'edge-functions/admin-actions.ts', 'edge-functions/ai-assistant.ts',
    'edge-functions/delete-account.ts', 'edge-functions/send-email.ts']) {
    assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|1[45]\.\d+\.\d+/.test(read(f)), f); // frontend 13.18.2 / schema+Edge 13.18.1
    assert.ok(!read(f).includes('13.7.5'), `${f} has no stale version`);
  }
});

test('v13.7.6 no table forces horizontal scrolling', () => {
  assert.ok(v1376.includes('table{min-width:0}'));
  assert.ok(v1376.includes('.statement-preview,.statement-preview-robot'));
  assert.ok(v1376.includes('.bulk-delete-table,.audit-table,.journal-table{min-width:0}'));
  assert.ok(!/\.tx-table\{[^}]*min-width:[1-9]/.test(v1376));
});

test('v13.7.6 phone card layout with labelled fields and full-width actions', () => {
  assert.ok(v1376.includes('@media(max-width:760px)'));
  assert.ok(v1376.includes('content:attr(data-label)'));
  assert.ok(v1376.includes('table.card-table tbody tr{display:block'));
  assert.ok(v1376.includes('table.card-table .actions-cell .btn{flex:1 1 0;min-height:44px}'));
  const fin = read('src/views/Finance.jsx');
  for (const label of ['Date', 'Description', 'Type / Subtype / Category',
    'Account', 'Direction', 'Amount', 'From', 'To', 'Category', 'Fee']) {
    assert.ok(fin.includes(`data-label="${label}"`), label);
  }
  assert.ok(fin.includes('className="tx-table card-table"'));
  assert.ok(fin.includes('className="transfer-table card-table"'));
});

test('v13.7.6 tablet keeps all columns: icon rail + fixed-layout shares', () => {
  assert.ok(v1376.includes('@media(max-width:1100px)'));
  assert.ok(v1376.includes('.sidebar{width:78px;flex-basis:78px'));
  assert.ok(v1376.includes('.tx-table th:nth-child(7),.tx-table td:nth-child(7){width:11%}'));
  assert.ok(v1376.includes('.journal-table-region{display:none}'));
  assert.ok(v1376.includes('.journal-cards{display:flex'));
});

test('v13.7.6 amounts and dates never wrap', () => {
  assert.ok(v1376.includes('.amount-cell{white-space:nowrap;text-align:right'));
  assert.ok(v1376.includes('td.date-cell,th.date-cell{min-width:0;white-space:nowrap}'));
  assert.ok(read('src/views/Finance.jsx').includes('amount-cell'));
});

test('v13.7.6 every wide table is card or fit layout', () => {
  const files = {
    'src/views/Finance.jsx': ['tx-table card-table', 'transfer-table card-table', 'breakdown-table card-table'],
    'src/views/FinanceAnalytics.jsx': ['monthly-table card-table card-table-wide'],
    'src/views/WorkHours.jsx': ['work-table card-table', 'work-report-table card-table'],
    'src/components/AdminTools.jsx': ['audit-table card-table'],
    'src/components/SystemPanel.jsx': ['storage-table user-size-table card-table'],
    'src/components/TradingAccounts.jsx': ['acct-movements-table card-table'],
    'src/components/StatementImport.jsx': ['card-table card-table-wide'],
    'src/components/DeleteAllTransactions.jsx': ['bulk-delete-table card-table'],
    'src/views/Settings.jsx': ['rates-table card-table'],
    'src/components/TradingTools.jsx': ['fit-table rr-table'],
    'src/views/Reports.jsx': ['fit-table'],
    'src/views/Planning.jsx': ['fit-table'],
    'src/components/MyBackup.jsx': ['fit-table'],
  };
  for (const [f, needles] of Object.entries(files)) {
    const src = read(f);
    for (const n of needles) assert.ok(src.includes(n), `${f}: ${n}`);
    // every rendered table carries a responsive class
    for (const m of src.matchAll(/<table([^>]*)>/g)) {
      assert.ok(/card-table|fit-table|journal-table/.test(m[1]), `${f}: <table${m[1]}>`);
    }
  }
  // movements note is no longer hidden on phones
  assert.ok(v1376.includes('table.card-table .movements-note{display:grid}'));
});

test('v13.7.6 proportional scaling per breakpoint, touch targets kept', () => {
  assert.ok(v1376.includes('@media(max-width:640px)'));
  assert.ok(v1376.includes('html{font-size:15px}'));
  assert.ok(v1376.includes('@media(min-width:641px) and (max-width:1100px)'));
  assert.ok(v1376.includes('@media(min-width:1101px)'));
  assert.ok(v1376.includes('.btn{min-height:46px'));
  assert.ok(v1376.includes('.icon-btn{width:40px;height:40px}'));
  assert.ok(v1376.includes('.chart-box{height:240px}'));
  assert.ok(v1376.includes('.chart-box{height:300px}'));
});

test('v13.7.6 responsive rules are screen-only (print unchanged)', () => {
  assert.ok(v1376.trimStart().startsWith('/*') || v1376.includes('@media screen{'));
  assert.ok(!v1376.includes('@media print'));
});
