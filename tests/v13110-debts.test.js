import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/lib/money.js';
import { FxContext, debtContribution, serializeDebt } from '../src/lib/compute.js';
import {
  debtRemaining, debtRemainingOpen, debtStatus, filterDebts, groupDebts,
  normalizeDebtDirection, summarizeDebtMovements, summarizeDebts,
} from '../src/lib/debts.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const finance = read('src/views/Finance.jsx');
const css = read('src/styles.css');
const TODAY = '2026-12-20';

test('v13.14.5 version in every copy', () => {
  assert.equal(APP_VERSION, '15.0.3');
  for (const f of ['package.json', 'package-lock.json', 'src/lib/money.js',
    'src/lib/compute.js', 'src/utils.js', 'edge-functions/admin-actions.ts',
    'edge-functions/ai-assistant.ts', 'edge-functions/delete-account.ts',
    'edge-functions/send-email.ts']) {
    assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|1[45]\.\d+\.\d+/.test(read(f)), f); // frontend 13.18.2 / schema+Edge 13.18.1
    assert.ok(!read(f).includes('13.10.2'), `${f} has no stale version`);
  }
  assert.ok(read('README.md').includes('## Upgrade to v13.14.5'));
});

test('exact remaining: amount minus paid, overpaid clamped for totals', () => {
  assert.equal(debtRemaining({ amount: 500, paid_amount: 125.5 }), 374.5);
  assert.equal(debtRemaining({ amount: 50, paid_amount: 0 }), 50);
  assert.equal(debtRemaining({ amount: 200, paid_amount: 200 }), 0);
  assert.equal(debtRemaining({ amount: 100, paid_amount: 110 }), -10);
  assert.equal(debtRemainingOpen({ amount: 100, paid_amount: 110 }), 0);
  // API remaining_amount wins when present.
  assert.equal(debtRemaining({ amount: 500, paid_amount: 0, remaining_amount: 374.5 }), 374.5);
});

test('exact payment / received contribution keeps remaining exact', () => {
  const fx = new FxContext('EUR', []);
  // Debt I owe 500 EUR: a 125.50 payment raises paid, remaining 374.50.
  const owe = { direction: 'owed_by_me', amount: 500, paid_amount: 0, currency: 'EUR' };
  const pay = { direction: 'payment', amount: 125.5, currency: 'EUR', debt_event: 'settlement', date: TODAY };
  assert.equal(debtContribution(pay, owe, fx), 125.5);
  assert.equal(debtRemaining({ ...owe, paid_amount: owe.paid_amount + debtContribution(pay, owe, fx) }), 374.5);
  // Opening (borrowing) never changes paid/remaining.
  assert.equal(debtContribution({ ...pay, direction: 'receive', debt_event: 'opening' }, owe, fx), 0);
  // Debt owed to me 300 EUR: 300 received settles it exactly.
  const owed = { direction: 'owed_to_me', amount: 300, paid_amount: 120, currency: 'EUR' };
  const received = { direction: 'receive', amount: 180, currency: 'EUR', debt_event: 'settlement', date: TODAY };
  assert.equal(debtContribution(received, owed, fx), 180);
  const settled = { ...owed, paid_amount: owed.paid_amount + debtContribution(received, owed, fx) };
  assert.equal(debtRemaining(settled), 0);
  assert.equal(debtStatus(settled, TODAY).key, 'settled');
  // serializeDebt agrees on remaining.
  const payload = serializeDebt(
    { id: 1, name: 'Nazari', direction: 'owed_by_me', amount: 500, paid_amount: 125.5, currency: 'EUR' },
    fx, TODAY,
  );
  assert.equal(payload.remaining_amount, 374.5);
  assert.equal(payload.remaining_amount_base, 374.5);
});

test('status: open, partially paid, overdue, settled precedence', () => {
  assert.equal(debtStatus({ amount: 100, paid_amount: 0 }, TODAY).key, 'open');
  assert.equal(debtStatus({ amount: 100, paid_amount: 40 }, TODAY).key, 'partially_paid');
  assert.equal(debtStatus({ amount: 100, paid_amount: 40, due_date: '2026-12-01' }, TODAY).key, 'overdue');
  assert.equal(debtStatus({ amount: 100, paid_amount: 100, due_date: '2026-12-01' }, TODAY).key, 'settled');
  assert.equal(debtStatus({ amount: 100, paid_amount: 0, due_date: TODAY }, TODAY).key, 'open');
});

test('totals summary: both directions remaining and net, exact', () => {
  const rows = [
    { direction: 'owed_by_me', amount: 500, paid_amount: 125.5, currency: 'EUR', remaining_amount_base: 374.5, amount_base: 500, paid_amount_base: 125.5 },
    { direction: 'owed_by_me', amount: 50, paid_amount: 50, currency: 'EUR', remaining_amount_base: 0, amount_base: 50, paid_amount_base: 50 },
    { direction: 'owed_to_me', amount: 300, paid_amount: 120, currency: 'EUR', remaining_amount_base: 180, amount_base: 300, paid_amount_base: 120 },
    { direction: 'receivable', amount: 20, paid_amount: 0, currency: 'EUR', due_date: '2026-01-01' },
  ];
  const s = summarizeDebts(rows, 'EUR', TODAY);
  assert.equal(s.owed_by_me.remainingBase, 374.5);
  assert.equal(s.owed_by_me.paidBase, 175.5);
  assert.equal(s.owed_by_me.amountBase, 550);
  assert.equal(s.owed_by_me.openCount, 1);
  assert.equal(s.owed_by_me.settledCount, 1);
  assert.equal(s.owed_to_me.remainingBase, 200);
  assert.equal(s.owed_to_me.overdueCount, 1);
  assert.equal(s.netRemainingBase, -174.5);
  assert.deepEqual(s.fxMissingCurrencies, []);
});

test('totals: missing exchange rate excluded from base, never 1:1', () => {
  const rows = [
    { direction: 'owed_by_me', amount: 100, paid_amount: 0, currency: 'EUR' },
    { direction: 'owed_by_me', amount: 108.67, paid_amount: 0, currency: 'USD', amount_base: null, paid_amount_base: null, remaining_amount_base: null },
    { direction: 'owed_to_me', amount: 217.34, paid_amount: 108.67, currency: 'USD', amount_base: 200, paid_amount_base: 100, remaining_amount_base: 100 },
  ];
  const s = summarizeDebts(rows, 'EUR', TODAY);
  assert.equal(s.owed_by_me.remainingBase, 100); // USD debt not counted 1:1
  assert.equal(s.owed_by_me.byCurrency.USD.remaining, 108.67); // exact detail kept
  assert.deepEqual(s.owed_by_me.fxMissingCurrencies, ['USD']);
  assert.equal(s.owed_to_me.remainingBase, 100);
  assert.equal(s.netRemainingBase, 0);
});

test('filtered totals: movement only, overall remaining never leaks', () => {
  const rows = [
    { direction: 'owed_by_me', amount: 500, paid_amount: 125.5, display_received: 500, display_paid: 125.5, display_net: 374.5, filtered_movement: { count: 2 } },
    { direction: 'owed_to_me', amount: 300, paid_amount: 120, display_received: 120, display_paid: 300, display_net: -180, filtered_movement: { count: 2 } },
  ];
  const m = summarizeDebtMovements(rows);
  assert.equal(m.owed_by_me.net, 374.5);
  assert.equal(m.owed_to_me.received, 120);
  assert.equal(m.received, 620);
  assert.equal(m.paid, 425.5);
  assert.equal(m.net, 194.5);
  assert.ok(!('remainingBase' in m.owed_by_me));
});

test('search, direction and status filter; grouping order', () => {
  const rows = [
    { id: 1, name: 'Car loan', counterparty: 'Nazari', direction: 'owed_by_me', amount: 500, paid_amount: 125.5, currency: 'EUR', due_date: '2027-02-01', account_name: 'VR Bank', notes: 'monthly' },
    { id: 2, name: 'Rent help', counterparty: 'Ahmad', direction: 'owed_to_me', amount: 300, paid_amount: 300, currency: 'EUR', due_date: '2026-11-01' },
    { id: 3, name: 'Phone', direction: 'owed_to_me', amount: 80, paid_amount: 0, currency: 'EUR', due_date: '2026-12-01' },
  ];
  assert.deepEqual(filterDebts(rows, { query: 'nazari', today: TODAY }).map((d) => d.id), [1]);
  assert.deepEqual(filterDebts(rows, { query: 'VR BANK', today: TODAY }).map((d) => d.id), [1]);
  assert.deepEqual(filterDebts(rows, { direction: 'owed_to_me', today: TODAY }).map((d) => d.id), [2, 3]);
  assert.deepEqual(filterDebts(rows, { status: 'open', today: TODAY }).map((d) => d.id), [1, 3]);
  assert.deepEqual(filterDebts(rows, { status: 'overdue', today: TODAY }).map((d) => d.id), [3]);
  assert.deepEqual(filterDebts(rows, { status: 'settled', today: TODAY }).map((d) => d.id), [2]);
  assert.deepEqual(filterDebts(rows, { status: 'partially_paid', today: TODAY }).map((d) => d.id), [1]);
  const groups = groupDebts(rows, TODAY);
  assert.deepEqual(groups.map((g) => g.direction), ['owed_by_me', 'owed_to_me']);
  // Open (overdue) before settled inside the owed-to-me panel.
  assert.deepEqual(groups[1].rows.map((d) => d.id), [3, 2]);
  assert.equal(normalizeDebtDirection('receivable'), 'owed_to_me');
  assert.equal(normalizeDebtDirection(undefined), 'owed_by_me');
});

test('two prominent add actions preselect direction; single Add debt gone', () => {
  assert.match(finance, /className="debt-add-actions"/);
  assert.match(finance, /<strong>Add debt I owe<\/strong>/);
  assert.match(finance, /<strong>Add debt owed to me<\/strong>/);
  assert.match(finance, /openDebtForm\('owed_by_me'\)/);
  assert.match(finance, /openDebtForm\('owed_to_me'\)/);
  assert.match(finance, /presetDirection: direction/);
  assert.match(finance, /presetDirection=\{editing\.presetDirection\}/);
  assert.match(finance, /normalizeDebtDirection\(item\?\.direction \|\| presetDirection\)/);
  assert.ok(!finance.includes("addBtn('debts', 'Add debt')"));
});

test('debt form fields: person/title, counterparty, dates, notes, account, apply/record-only', () => {
  for (const label of ['Person / title', 'Owed by (optional)', 'Owed to (optional)',
    'Date borrowed', 'Date lent', 'Due date', 'Notes',
    'Apply to account', 'Record only', 'Money went into', 'Money came out of']) {
    assert.ok(finance.includes(label), label);
  }
  assert.match(finance, /counterparty: form\.counterparty \|\| ''/);
  assert.match(finance, /apply_to_account: Boolean\(form\.debt_apply\) && !form\.debt_record_only/);
  assert.match(finance, /record_only: Boolean\(form\.debt_record_only\) \|\| !form\.debt_apply/);
  assert.match(finance, /positiveAmountError\(form\.amount,\s*\n?\s*kind === 'debts' \? 'debt amount'/);
});

test('grouped panels, summary, toolbar and status badges in the tab', () => {
  for (const marker of ['debt-summary', 'Remaining — Debt I Owe',
    'Remaining — Debt Owed To Me', 'Net debt position', 'debt-toolbar',
    'Search debts', 'Filter by debt direction', 'Filter by debt status',
    'debt-group', 'debt-status-', 'Record payment', 'Record received',
    'data-row-key={`debts-${d.id}`}']) {
    assert.ok(finance.includes(marker), marker);
  }
  // Filtered scope keeps overall remaining excluded.
  assert.match(finance, /Overall remaining excluded while filters are active/);
  assert.match(finance, /summarizeDebtMovements\(visibleDebtRows\)/);
});

test('edit keeps place for debts: silent refresh and card highlight', () => {
  assert.match(finance, /row-just-saved/);
  assert.match(finance, /setHighlightKey\(rowKeyOf\('debts', debtAction\.debt\.id\)\)/);
  assert.match(finance, /kind === 'debts' \? data\.debts : \[\]/);
  assert.ok(!finance.includes('location.reload'));
});

test('v13.11.0 CSS: grouped, responsive, formal blue, no gradient/glow/side lines', () => {
  const layer = css.slice(css.indexOf('v13.11.0 — Debts'), css.indexOf('/* v13.17.3 — trilingual UI'));
  assert.ok(layer.includes('@media screen{'));
  assert.ok(layer.includes('.debt-add-actions'));
  assert.ok(layer.includes('.debt-group'));
  assert.ok(layer.includes('var(--blue-strong)'));
  assert.match(layer, /@media\(max-width:640px\)\{[^}]*\.debt-add-actions\{grid-template-columns:minmax\(0,1fr\)\}/s);
  assert.ok(!/linear-gradient|radial-gradient|backdrop-filter|box-shadow:[^n]/.test(layer));
  assert.ok(!/border-left:\s*[2-9]/.test(layer));
});
