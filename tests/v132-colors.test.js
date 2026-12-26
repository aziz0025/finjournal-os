import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildReportEmail, buildReportPdfBlob } from '../src/lib/adapter-pdf.js';
import { APP_VERSION } from '../src/utils.js';

// v13.2 report palette (main #00cdc6 at 50% + solid semantic
// fills) was superseded in v13.3.0 by every report colour at 40%
// (see tests/v133-colors.test.js). This file now only guards that
// the v13.2 solid/50% fills do not return on any report surface.
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const pdf = read('src/lib/adapter-pdf.js');
const reports = read('src/views/Reports.jsx');
const styles = read('src/styles.css');
const printCss = reports.slice(reports.indexOf('@media print{'));
const genericPrint = styles.slice(styles.indexOf('v13.3 — report colours only'));

const report = {
  scope: 'combined', scope_label: 'Combined', base_currency: 'EUR',
  period: { label: 'December 2026', start: '2026-12-01', end: '2026-12-31' },
  prepared_for: { name: 'Test User' },
  finance: {
    income: 3200, expenses: 2100, expense: 2100, net: 1100, saving: 400,
    debt_received: 150, debt_paid: 80, debt_movement_abs: 230,
    transactions_count: 42, total_balance_base: 5000,
    monthly: [{
      month: '2026-12', income: 3200, expenses: 2100, expense: 2100,
      saving: 400, debt_received: 150, debt_paid: 80, debt_net: 70,
      debt_gross: 230, net: 1100, transactions_count: 42,
    }],
    spending_by_category: [
      { category_name: 'Food', amount: 900, count: 20 },
      { category_name: 'Rent', amount: 800, count: 1 },
      { category_name: 'Transport', amount: 400, count: 9 },
    ],
    by_type: [], by_subtype: [], by_direction: [], by_category: [],
    accounts: [],
  },
  trading: {
    total_trades: 4, closed_trades: 4, open_trades: 0, pending_trades: 0,
    cancelled_trades: 0, wins: 3, losses: 1, win_rate: 75, net_pnl: 120,
    profit_factor: 2.1, average_risk_reward: 1.8, max_drawdown: 30,
    monthly: [{ month: '2026-12', trades: 4, net_pnl: 120 }],
    by_instrument: [{ name: 'XAUUSD', trades: 4, win_rate: 75, net_pnl: 120 }],
    by_strategy: [], by_session: [], trades: [],
  },
  budgets: null, planning: null, work: null,
};

test('v13.14.5 version (v13.2 palette superseded)', () => {
  assert.equal(APP_VERSION, '13.19.12');
});

test('v13.2 solid/50% fills are gone from PDF, print and email', async () => {
  for (const [name, surface] of [['adapter-pdf', pdf],
    ['Reports print CSS', printCss], ['generic print CSS', genericPrint]]) {
    assert.ok(!surface.includes('#81fbee'), `${name} drops 50% main blend`);
    assert.ok(!surface.includes('rgba(0,205,198,.5)'),
      `${name} drops main at 50%`);
    for (const hex of ['#4DE58C', '#DF2020', '#20dfcc', '#DF8F20']) {
      assert.ok(!surface.includes(`background:${hex}`),
        `${name} has no solid ${hex} background`);
      assert.ok(!surface.includes(`fill:${hex}`),
        `${name} has no solid ${hex} chart fill`);
      assert.ok(!surface.includes(`border-color:${hex}`),
        `${name} has no solid ${hex} border`);
    }
  }
  assert.ok(!pdf.includes("hex('#4DE58C')") && !pdf.includes("hex('#DF2020')")
    && !pdf.includes("hex('#20dfcc')") && !pdf.includes("hex('#DF8F20')"),
  'PDF fill constants are blends, not solid semantic colours');
  const { html } = buildReportEmail(report, 'Test User', 'report.pdf');
  assert.ok(!html.includes('rgba(0,205,198,.5)'), 'email drops main at 50%');
  for (const hex of ['#4DE58C', '#DF2020', '#20dfcc', '#DF8F20']) {
    assert.ok(!html.includes(`background:${hex}`),
      `email has no solid ${hex} KPI row`);
  }
  const raw = Buffer.from(await buildReportPdfBlob(report, null).arrayBuffer())
    .toString('latin1');
  for (const rgb of ['0.506 0.984 0.984', '0.302 0.898 0.549',
    '0.875 0.125 0.125', '0.125 0.502 0.875', '0.875 0.561 0.125']) {
    assert.ok(!raw.includes(`${rgb} rg`), `PDF drops v13.2 fill ${rgb}`);
  }
});
