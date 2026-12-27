import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/lib/money.js';
import { FxContext, debtContribution, serializeDebt } from '../src/lib/compute.js';
import {
  debtIncreaseDescription, debtIncreaseHistory, debtIncreaseLabel,
  debtRemaining, findDebtMergeCandidates, isDebtIncreaseTx,
  notesWithRecordOnlyIncreases, parseRecordOnlyIncreases,
  planDebtIncrease, planDebtIncreaseEdit, stripRecordOnlyIncreases,
} from '../src/lib/debts.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const finance = read('src/views/Finance.jsx');
const api = read('src/api.js');
const css = read('src/styles.css');
const TODAY = '2026-12-20';

test('v13.14.5 version in every copy', () => {
  assert.equal(APP_VERSION, '14.17.0');
  for (const f of ['package.json', 'package-lock.json', 'src/lib/money.js',
    'src/lib/compute.js', 'src/utils.js', 'edge-functions/admin-actions.ts',
    'edge-functions/ai-assistant.ts', 'edge-functions/delete-account.ts',
    'edge-functions/send-email.ts']) {
    assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|14\.\d+\.\d+/.test(read(f)), f); // frontend 13.18.2 / schema+Edge 13.18.1
    assert.ok(!read(f).includes('13.11.0'), `${f} has no stale version`);
  }
  assert.ok(read('README.md').includes('## Upgrade to v13.14.5'));
  assert.ok(read('UPLOAD-LIST-v13.11.1.txt').includes('src/lib/debts.js'));
});

test('Add more exact: Debt I Owe 100 + 200 = 300, paid preserved', () => {
  const debt = {
    id: 'd1', name: 'Nazari', direction: 'owed_by_me',
    amount: 100, paid_amount: 30, currency: 'EUR',
  };
  const plan = planDebtIncrease(debt, 200, { applyToAccount: true });
  assert.equal(plan.amountBefore, 100);
  assert.equal(plan.amountAfter, 300); // 100 + 200 = 300 exactly
  assert.equal(plan.paidAmount, 30); // paid preserved
  assert.equal(plan.remainingBefore, 70);
  assert.equal(plan.remainingAfter, 270); // remaining rises by exactly 200
  assert.equal(plan.accountDelta, 200); // borrowed more: balance +200
  assert.equal(debtRemaining({ ...debt, amount: plan.amountAfter }), 270);
  // Record only: same total/remaining, no balance effect.
  const recordOnly = planDebtIncrease(debt, 200, { applyToAccount: false });
  assert.equal(recordOnly.amountAfter, 300);
  assert.equal(recordOnly.remainingAfter, 270);
  assert.equal(recordOnly.accountDelta, 0);
  assert.equal(debtIncreaseLabel('owed_by_me'), 'Borrowed more');
  assert.equal(debtIncreaseDescription(debt), 'Borrowed more from Nazari');
});

test('Add more exact: Debt Owed To Me 100 + 200 = 300, received preserved', () => {
  const debt = {
    id: 'd2', name: 'Ahmad', direction: 'owed_to_me',
    amount: 100, paid_amount: 40, currency: 'EUR',
  };
  const plan = planDebtIncrease(debt, 200, { applyToAccount: true });
  assert.equal(plan.amountAfter, 300);
  assert.equal(plan.paidAmount, 40); // received preserved
  assert.equal(plan.remainingBefore, 60);
  assert.equal(plan.remainingAfter, 260);
  assert.equal(plan.accountDelta, -200); // lent more: balance -200
  const recordOnly = planDebtIncrease(debt, 200, { applyToAccount: false });
  assert.equal(recordOnly.amountAfter, 300);
  assert.equal(recordOnly.accountDelta, 0);
  assert.equal(debtIncreaseLabel('owed_to_me'), 'Lent more');
  assert.equal(debtIncreaseDescription(debt), 'Lent more to Ahmad');
  // Settled debt reopens exactly: 100 paid in full + 200 = 300, remaining 200.
  const settled = planDebtIncrease({ ...debt, paid_amount: 100 }, 200, {});
  assert.equal(settled.amountAfter, 300);
  assert.equal(settled.remainingAfter, 200);
});

test('applied increase movement never settles; balance direction exact', () => {
  const fx = new FxContext('EUR', []);
  // Borrowed more: receive movement, paid_amount contribution 0.
  const owe = { direction: 'owed_by_me', amount: 300, paid_amount: 30, currency: 'EUR' };
  const borrowedMore = {
    debt_id: 'd1', debt_event: 'opening', direction: 'receive',
    amount: 200, currency: 'EUR', date: TODAY,
    description: 'Borrowed more from Nazari',
  };
  assert.ok(isDebtIncreaseTx(borrowedMore));
  assert.equal(debtContribution(borrowedMore, owe, fx), 0);
  // Lent more: payment movement, contribution 0.
  const owed = { direction: 'owed_to_me', amount: 300, paid_amount: 40, currency: 'EUR' };
  const lentMore = {
    debt_id: 'd2', debt_event: 'opening', direction: 'payment',
    amount: 200, currency: 'EUR', date: TODAY,
    description: 'Lent more to Ahmad',
  };
  assert.ok(isDebtIncreaseTx(lentMore));
  assert.equal(debtContribution(lentMore, owed, fx), 0);
  // Initial openings are not increases.
  assert.ok(!isDebtIncreaseTx({ ...borrowedMore, description: 'Received from Nazari' }));
  assert.ok(!isDebtIncreaseTx({ ...lentMore, description: 'Lent to Ahmad' }));
  // serializeDebt agrees: 300 total, 30 paid, 270 remaining.
  const payload = serializeDebt(
    { id: 'd1', name: 'Nazari', direction: 'owed_by_me', amount: 300, paid_amount: 30, currency: 'EUR' },
    fx, TODAY,
  );
  assert.equal(payload.amount, 300);
  assert.equal(payload.paid_amount, 30);
  assert.equal(payload.remaining_amount, 270);
});

test('history: initial + applied + record-only split is exact', () => {
  const notes = notesWithRecordOnlyIncreases('Monthly, no interest.', [
    { id: 'inc-2', date: '2026-12-18', amount: 50, notes: 'Cash top-up' },
  ]);
  const debt = {
    id: 'd1', name: 'Nazari', direction: 'owed_by_me', amount: 350,
    paid_amount: 30, currency: 'EUR', account_id: 'a1',
    opening_transaction_id: 'tx-initial', notes,
  };
  const txs = [
    { id: 'tx-initial', debt_id: 'd1', debt_event: 'opening', direction: 'receive', amount: 100, currency: 'EUR', date: '2026-11-15', account_id: 'a1', description: 'Received from Nazari', notes: '' },
    { id: 'tx-inc-1', debt_id: 'd1', debt_event: 'opening', direction: 'receive', amount: 200, currency: 'EUR', date: '2026-12-10', account_id: 'a1', description: 'Borrowed more from Nazari', notes: 'Second loan' },
    { id: 'tx-pay', debt_id: 'd1', debt_event: 'settlement', direction: 'payment', amount: 30, currency: 'EUR', date: '2026-12-12', account_id: 'a1', description: 'Repaid Nazari', notes: '' },
  ];
  const history = debtIncreaseHistory(debt, txs, new Map([['a1', 'VR Bank']]));
  assert.equal(history.entries.length, 2);
  assert.equal(history.increaseTotal, 250);
  assert.equal(history.initialAmount, 100); // 350 - 250
  assert.equal(history.initialApplied, true);
  assert.equal(history.appliedAmount, 300); // initial 100 + applied 200
  assert.equal(history.recordOnlyAmount, 50);
  assert.equal(history.unappliedAmount, 0);
  assert.equal(history.entries[0].id, 'tx:tx-inc-1');
  assert.equal(history.entries[0].account_name, 'VR Bank');
  assert.equal(history.entries[1].id, 'note:inc-2');
  assert.equal(history.entries[1].applied, false);
  // Marker lines never leak into displayed notes; user notes survive.
  assert.equal(stripRecordOnlyIncreases(notes), 'Monthly, no interest.');
  assert.deepEqual(parseRecordOnlyIncreases(notes),
    [{ id: 'inc-2', date: '2026-12-18', amount: 50, notes: 'Cash top-up' }]);
  // Record-only initial + applied increase: unapplied is the initial
  // portion only, so Apply to account can never double-apply the 200.
  const recordOnlyInitial = debtIncreaseHistory(
    { ...debt, amount: 300, opening_transaction_id: null, notes: '' },
    txs.filter((tx) => tx.id !== 'tx-initial'),
    new Map([['a1', 'VR Bank']]),
  );
  assert.equal(recordOnlyInitial.initialAmount, 100);
  assert.equal(recordOnlyInitial.appliedAmount, 200);
  assert.equal(recordOnlyInitial.unappliedAmount, 100);
});

test('history edit/delete arithmetic exact, paid preserved', () => {
  const debt = { direction: 'owed_by_me', amount: 300, paid_amount: 30, currency: 'EUR' };
  const edit = planDebtIncreaseEdit(debt, 200, 250);
  assert.equal(edit.delta, 50);
  assert.equal(edit.amountAfter, 350);
  assert.equal(edit.paidAmount, 30);
  assert.equal(edit.remainingAfter, 320);
  const del = planDebtIncreaseEdit(debt, 200, 0);
  assert.equal(del.amountAfter, 100); // back to the initial 100
  assert.equal(del.remainingAfter, 70);
  assert.equal(del.paidAmount, 30);
});

test('merge candidates: same person + direction + currency only', () => {
  const debts = [
    { id: 1, name: 'Car loan', counterparty: 'Nazari', direction: 'owed_by_me', currency: 'EUR', amount: 100, paid_amount: 30 },
    { id: 2, name: 'Nazari', counterparty: '', direction: 'owed_to_me', currency: 'EUR', amount: 80, paid_amount: 0 },
    { id: 3, name: 'Nazari', counterparty: '', direction: 'owed_by_me', currency: 'USD', amount: 90, paid_amount: 0 },
    { id: 4, name: 'Ahmad', counterparty: '', direction: 'owed_by_me', currency: 'EUR', amount: 70, paid_amount: 0 },
  ];
  // New debt for Nazari, owed by me, EUR merges into #1 (counterparty).
  assert.deepEqual(
    findDebtMergeCandidates(debts, {
      name: 'Nazari', counterparty: '', direction: 'owed_by_me', currency: 'EUR',
    }).map((d) => d.id),
    [1],
  );
  // Case/space-insensitive exact person.
  assert.deepEqual(
    findDebtMergeCandidates(debts, {
      name: '  nazari ', direction: 'owed_by_me', currency: 'eur',
    }).map((d) => d.id),
    [1],
  );
  // Different direction or currency or person: separate, no merge offer.
  assert.deepEqual(findDebtMergeCandidates(debts, {
    name: 'Sara', direction: 'owed_by_me', currency: 'EUR',
  }), []);
  assert.deepEqual(findDebtMergeCandidates(debts, {
    name: '', counterparty: '', direction: 'owed_by_me', currency: 'EUR',
  }), []);
  // Merged total exact: existing 100 (paid 30) + new 200 = 300, remaining 270.
  const merged = planDebtIncrease(debts[0], 200, { applyToAccount: true });
  assert.equal(merged.amountAfter, 300);
  assert.equal(merged.remainingAfter, 270);
  assert.equal(merged.paidAmount, 30);
});

test('API: increase endpoints, merge-or-separate, paid untouched', () => {
  assert.match(api, /is\('debts', '\*', 'increases'\) && method === 'POST'/);
  assert.match(api, /debtIncreaseUpdate\(ctx, id\(1\), id\(3\), body\)/);
  assert.match(api, /debtIncreaseDelete\(ctx, id\(1\), id\(3\)\)/);
  assert.match(api, /async function debtIncrease\(ctx, id, body\)/);
  assert.match(api, /planDebtIncrease\(debt, amount, \{ applyToAccount \}\)/);
  assert.match(api, /description: debtIncreaseDescription\(debt\)/);
  assert.match(api, /notesWithRecordOnlyIncreases\(debt\.notes, entries\)/);
  assert.match(api, /audit\('debt\.increased'/);
  assert.match(api, /audit\('debt\.increase_edited'/);
  assert.match(api, /audit\('debt\.increase_deleted'/);
  // Merge path validates same person/direction/currency server-side;
  // without merge_into_debt_id creation is the separate path.
  assert.match(api, /merge_into_debt_id/);
  assert.match(api, /findDebtMergeCandidates\(\[existing\]/);
  assert.match(api, /merged_into_debt_id: existing\.id/);
  // Apply-to-account applies only the unapplied initial portion.
  assert.match(api, /history\.unappliedAmount/);
  assert.match(api, /applied_amount_now/);
  // History attached to debt payloads; marker notes stripped.
  assert.match(api, /increase_history: history\.entries/);
  assert.match(api, /notes: stripRecordOnlyIncreases\(debt\.notes\)/);
  // Opening sync never overwrites total when history exists.
  assert.match(api, /history\.entries\.length \? \{\} : \{ amount: debt\.amount \}/);
  // Deleting an increase movement in Transactions keeps total/history.
  assert.match(api, /convertDebtIncreaseTxToRecordOnly\(ctx, existing\)/);
  // No SQL / schema change in this feature.
  assert.ok(!api.includes('debt_increases'));
});

test('UI: Add more on every card, form, history edit/delete, merge choice', () => {
  assert.match(finance, /Add more — \{owedToMe \? 'lent more' : 'borrowed more'\}/);
  assert.match(finance, /setDebtAction\(\{ mode: 'increase', debt: d \}\)/);
  assert.match(finance, /mode: 'increase-edit', debt: d, entry/);
  assert.match(finance, /setDeletingIncrease\(\{ debt: d, entry \}\)/);
  assert.match(finance, /className="debt-history"/);
  assert.match(finance, /increase_history\.map/);
  // Increase form: amount/date/notes/account/apply vs record-only.
  for (const label of ['Date borrowed more', 'Date lent more',
    'Apply to account', 'Record only', 'Money went into', 'Money came out of']) {
    assert.ok(finance.includes(label), label);
  }
  assert.match(finance, /\/debts\/\$\{debt\.id\}\/increases/);
  assert.match(finance, /encodeURIComponent\(entry\.id\)/);
  assert.match(finance, /Total \{fmtMoney\(debt\.amount, debt\.currency\)\}/);
  assert.match(finance, /so far stays \{fmtMoney\(paid, debt\.currency\)\}/);
  // Merge vs separate on create.
  assert.match(finance, /findDebtMergeCandidates\(data\.debts/);
  assert.match(finance, /Merge into existing — \{userText\(candidate\.name\)\}/);
  assert.match(finance, /Create separate debt/);
  assert.match(finance, /merge_into_debt_id: selectedMerge \? selectedMerge\.id : null/);
  assert.match(finance, /'Add to existing debt'/);
  // Edit keeps place after increase/history actions.
  assert.match(finance, /setHighlightKey\(rowKeyOf\('debts', debtAction\.debt\.id\)\)/);
  assert.match(finance, /setHighlightKey\(rowKeyOf\('debts', debt\.id\)\)/);
  // History hidden while Finance filters are active (overall excluded).
  assert.match(finance, /!filterActive && \(d\.increase_history \|\| \[\]\)\.length > 0/);
});

test('v13.11.1 CSS: grouped borderless, responsive, no side lines/gradients', () => {
  const layer = css.slice(css.indexOf('v13.11.1 — Debts'), css.indexOf('/* v13.17.3 — trilingual UI'));
  assert.ok(layer.includes('@media screen{'));
  assert.ok(layer.includes('.debt-history'));
  assert.ok(layer.includes('.debt-merge-option'));
  assert.ok(layer.includes('.debt-add-more'));
  assert.match(layer, /@media\(max-width:640px\)/);
  assert.ok(!/linear-gradient|radial-gradient|backdrop-filter/.test(layer));
  assert.ok(!/border-left:\s*[2-9]/.test(layer));
});
