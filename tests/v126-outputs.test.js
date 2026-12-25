import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildReportPdfBlob, buildReportEmail, formatReportDate, sanitizePdfText,
} from '../src/lib/adapter-pdf.js';
import { buildCsv } from '../src/utils.js';
import { toCsv } from '../src/lib/money.js';

const report = {
  scope: 'combined', scope_label: 'Combined', base_currency: 'EUR',
  period: {
    type: 'custom', label: '2024-01-01 to 2026-12-18',
    start: '2024-01-01', end: '2026-12-18',
  },
  generated_at_label: '18 December 2026, 02:03 CET',
  prepared_for: { name: 'Test User', email: 'secret@example.com' },
  fx_missing_currencies: ['AFN'],
  finance: {
    income: 1000, expenses: 400, net: 600, saving: 50,
    debt_received: 0, debt_paid: 20, debt_movement_abs: 20,
    debt_label: 'Net debt paid', transactions_count: 3,
    total_balance_base: 1231.27, fx_missing_currencies: ['AFN'],
    by_type: [{ name: 'Income', receive: 1000, payment: 0, net: 1000, count: 1 }],
    spending_by_category: [{ category_name: 'Food', amount: 400, count: 2 }],
    monthly: [
      {
        month: '2024-01', income: 0, expenses: 0, saving: 0, debt_net: 0, net: 0,
      },
      {
        month: '2026-12', income: 1000, expenses: 400, saving: 50, debt_net: -20, net: 600,
      },
    ],
    accounts: [{
      name: 'Cash', type: 'cash', currency: 'EUR', balance: 10, balance_base: 10,
    }],
  },
  trading: {
    total_trades: 2, closed_trades: 1, open_trades: 1, pending_trades: 0,
    cancelled_trades: 0, wins: 1, losses: 0, win_rate: 100, net_pnl: 32.89,
    profit_factor: null, average_risk_reward: 2, max_drawdown: 0,
    by_instrument: [{ name: 'XAUUSD', trades: 1, win_rate: 100, net_pnl: 32.89 }],
    by_strategy: [], by_session: [{ name: 'London–New York overlap', trades: 1, win_rate: 100, net_pnl: 32.89 }],
    monthly: [{ month: '2026-12', trades: 1, net_pnl: 32.89 }],
    trades: [
      {
        date: '2026-12-14', instrument: 'XAUUSD', direction: 'sell', status: 'closed',
        result: 'win', entry_price: 2640, exit_price: 2607.11, lot_size: 0.01,
        profit_loss: 32.89, profit_loss_base: 32.89, currency: 'EUR',
        strategy: 'SMC', session: 'London–New York overlap',
      },
      {
        date: '2026-12-14', instrument: 'XAUUSD', direction: 'sell', status: 'open',
        result: null, entry_price: 2635, exit_price: null, lot_size: 0.01,
        profit_loss: null, profit_loss_base: null, currency: 'EUR',
        strategy: '', session: 'New York',
      },
    ],
  },
  budgets: {
    planned: 81, actual: 20.25, remaining: 60.75, progress_percent: 25,
    items: [{
      name: 'Food budget', kind: 'monthly', planned_base: 81,
      actual_amount: 20.25, remaining: 60.75, progress_percent: 25, status: 'on_track',
    }],
  },
  planning: null,
  work: {
    totals: {
      worked_hours: 90, paid_hours: 97.5, overtime_hours: 2, shifts: 12,
      work_days: 12, absence_days: 1, holiday_days: 0,
    },
    by_type: [], weekly: [],
  },
};

async function pdfText(blob) {
  // Content streams are uncompressed ASCII with octal escapes; decode
  // the WinAnsi octal escapes back for assertions.
  const raw = Buffer.from(await blob.arrayBuffer()).toString('latin1')
    // v13.17.3: the header logo (and appendix photos) are embedded
    // JPEG binary; strip image XObjects so text assertions (incl.
    // the mojibake check) only see the text/content streams.
    .replace(/<< \/Type \/XObject \/Subtype \/Image[\s\S]*?endstream/g, '');
  return raw.replace(/\\([0-7]{3})/g, (m, oct) => String.fromCharCode(parseInt(oct, 8)))
    .replace(/\\([()\\])/g, '$1');
}

test('v12.6 PDF: formal tables, dates, footer, no email, no mojibake', async () => {
  const text = await pdfText(buildReportPdfBlob(report, null));
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.ok(text.includes('FINANCIAL REPORT'));
  assert.ok(text.includes('Executive Summary'));
  assert.ok(text.includes('PREPARED FOR'));
  assert.ok(text.includes('Test User'));
  assert.ok(!text.includes('secret@example.com'), 'email must not be printed');
  assert.ok(text.includes('01/Jan/2024 to 18/Dec/2026'));
  assert.ok(text.includes('18/Dec/2026, 02:03 CET'));
  assert.ok(!text.includes('2026-12-14'), 'no ISO dates in the PDF');
  assert.ok(text.includes('14/Dec/2026'));
  assert.ok(text.includes('Spending by category'));
  assert.ok(text.includes('Monthly cash flow'));
  assert.ok(text.includes('1 month(s) with no activity are omitted'));
  assert.ok(!text.includes('January 2024'), 'all-zero month omitted');
  assert.ok(text.includes('London-New York overlap'), 'en dash becomes hyphen');
  assert.ok(text.includes('+32.89'), 'signed PnL');
  assert.ok(text.includes('FinJournal OS | Confidential Financial Report'), 'report footer');
  assert.ok(text.includes('Page 1 of'), 'footer with page numbers');
  assert.ok(!text.includes('Â'), 'no UTF-8-as-WinAnsi mojibake');
  assert.ok(text.includes('No exchange rate is set for AFN'));
  assert.ok(text.includes('/Helvetica-Bold'));
});

test('v12.6 PDF: empty report and appendix still render', async () => {
  const empty = {
    scope: 'finance', scope_label: 'Finance', base_currency: 'EUR',
    period: { label: 'December 2026', start: '2026-12-01', end: '2026-12-31' },
    prepared_for: { name: 'Test User' }, finance: null, trading: null,
    budgets: null, planning: null, work: null,
  };
  const text = await pdfText(buildReportPdfBlob(empty, []));
  assert.ok(text.includes('No data is available'));
  assert.ok(text.includes('Appendix - Trade Photos'));
  assert.ok(text.includes('No trade photos'));
});

test('v12.6 date + sanitize helpers', () => {
  assert.equal(formatReportDate('2025-07-01'), '01/Jul/2025');
  assert.equal(formatReportDate('2026-12-14T10:00:00Z'), '14/Dec/2026');
  assert.equal(sanitizePdfText('a — b – c − d'), 'a - b - c - d');
  assert.equal(sanitizePdfText('café · €'), 'café · €');
});

test('v12.6 CSV: BOM, CRLF, formal headers, dates, quoting, totals', () => {
  const csv = buildCsv([
    {
      date: '2026-12-01', description: 'Salary, December', type: 'Income',
      subtype: 'Fixed', category: '', direction: 'receive', amount: 1000,
      currency: 'EUR', account: 'Bank', notes: '=2+2',
    },
    {
      date: '2026-12-02', description: 'Food "market"', type: 'Expenses',
      subtype: 'Needed', category: 'Food', direction: 'payment', amount: 400,
      currency: 'EUR', account: 'Cash', notes: 'line1\nline2',
    },
    {
      date: '2026-12-03', description: 'Kabul', type: 'Expenses',
      subtype: 'Needed', category: 'Food', direction: 'payment', amount: 500,
      currency: 'AFN', account: 'Cash', notes: '',
    },
  ]);
  assert.ok(csv.startsWith('\uFEFFDate,Date (ISO),Description,Type,Subtype,'
    + 'Category,Direction,Amount,Currency,Account,Notes\r\n'));
  assert.ok(csv.includes('01/Dec/2026,2026-12-01,"Salary, December"'));
  assert.ok(csv.includes('Receive (+),1000.00,EUR'));
  assert.ok(csv.includes("'=2+2"), 'formula injection guarded');
  assert.ok(csv.includes('"Food ""market"""'));
  assert.ok(csv.includes('"line1\nline2"'));
  // Totals per currency: EUR net +600, AFN net -500.
  assert.ok(csv.includes('Total,,Net total (EUR),,,,Net,600.00,EUR'));
  assert.ok(csv.includes('Total,,Net total (AFN),,,,Net,-500.00,AFN'));
  assert.ok(csv.endsWith('\r\n'));
  assert.ok(!/[^\r]\n/.test(csv.replace('"line1\nline2"', '')), 'CRLF endings');
});

test('v12.6 trades CSV: opened/closed dates and PnL total', () => {
  const csv = buildCsv([{
    instrument: 'XAUUSD', direction: 'sell', entry_price: 2640, exit_price: 2607.11,
    stop_loss: '', take_profit: '', lot_size: 0.01, risk_amount: 10,
    profit_loss: 32.89, currency: 'EUR', risk_reward: 3.29, strategy: 'SMC',
    session: 'London', opened_at: '2026-12-14T09:00:00Z',
    closed_at: '2026-12-14T15:00:00Z', emotions: '', notes: '',
  }, {
    instrument: 'XAUUSD', direction: 'sell', entry_price: 2635, exit_price: '',
    stop_loss: '', take_profit: '', lot_size: 0.01, risk_amount: 10,
    profit_loss: '', currency: 'EUR', risk_reward: '', strategy: '',
    session: 'New York', opened_at: '2026-12-14T16:00:00Z', closed_at: '',
    emotions: '', notes: '',
  }]);
  assert.ok(csv.includes('Opened,Opened (ISO),Closed,Closed (ISO)'));
  assert.ok(csv.includes('14/Dec/2026,2026-12-14'));
  assert.ok(csv.includes('Profit / Loss'));
  assert.ok(csv.includes('Total,,,,,,,,32.89,EUR'), 'open trade excluded from PnL total');
});

test('v12.6 money toCsv: BOM/CRLF/quoting', () => {
  assert.equal(toCsv([['a', 'b,c'], ['=x', 1]]), '\uFEFFa,"b,c"\r\n\'=x,1\r\n');
});

test('v12.6 report email: formal subject, greeting, KPI table', () => {
  const { subject, text, html } = buildReportEmail(
    report, 'Test User', 'FinJournal-OS-Combined-Report-2024-01-01-to-2026-12-18.pdf',
  );
  assert.equal(subject, 'FinJournal OS Combined Report - 01/Jan/2024 to 18/Dec/2026');
  assert.ok(text.startsWith('Hello Test User,'));
  assert.ok(text.includes('01/Jan/2024 to 18/Dec/2026'));
  assert.ok(text.includes('Income: 1,000.00 EUR'));
  assert.ok(text.includes('Net (income - expenses): +600.00 EUR'));
  assert.ok(text.includes('Trading net PnL: +32.89 EUR'));
  assert.ok(text.includes('FinJournal-OS-Combined-Report-2024-01-01-to-2026-12-18.pdf'));
  assert.ok(text.includes('no exchange rate is set for AFN'));
  assert.ok(html.includes('<table'));
  assert.ok(html.includes('Hello Test User,'));
  assert.ok(!html.includes('secret@example.com'));
});

test('v12.6 work CSV + filename wiring in api.js', () => {
  const api = readFileSync(new URL('../src/api.js', import.meta.url), 'utf8');
  assert.ok(api.includes('FinJournal-OS-Work-Hours-'));
  assert.ok(api.includes("'Date', 'Date (ISO)', 'Entry type'"));
  assert.ok(api.includes('FinJournal-OS-${report.scope_label'));
  assert.ok(api.includes('profit_loss_base'));
});
