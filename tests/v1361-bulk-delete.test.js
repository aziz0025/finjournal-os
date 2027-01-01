import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  bulkDeleteCountsMatch, bulkDeletePreview, normalizeBulkDeleteScope,
  transactionInBulkScope, transferInBulkScope,
} from '../src/lib/bulk-delete.js';
import { APP_VERSION } from '../src/utils.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('v13.14.5 version in every copy', () => {
  assert.equal(APP_VERSION, '15.0.0');
  for (const f of ['src/lib/money.js', 'src/lib/compute.js', 'src/utils.js',
    'package.json', 'package-lock.json',
    'edge-functions/admin-actions.ts', 'edge-functions/ai-assistant.ts',
    'edge-functions/delete-account.ts', 'edge-functions/send-email.ts']) {
    assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|1[45]\.\d+\.\d+/.test(read(f)), f); // frontend 13.18.2 / schema+Edge 13.18.1
    assert.ok(!read(f).includes('13.6.0'), `${f} has no stale version`);
  }
});

const ACCOUNTS = [
  { id: 'acc-eur', name: 'Main EUR', currency: 'EUR' },
  { id: 'acc-usd', name: 'USD account', currency: 'USD' },
  { id: 'acc-cash', name: 'Cash EUR', currency: 'EUR' },
];
const TX = [
  { id: 't1', account_id: 'acc-eur', date: '2025-01-15', amount: 2500, currency: 'EUR', direction: 'receive', type: 'income' },
  { id: 't2', account_id: 'acc-eur', date: '2025-02-01', amount: 850.25, currency: 'EUR', direction: 'payment', type: 'expense' },
  { id: 't3', account_id: 'acc-eur', date: '2024-12-31', amount: 100, currency: 'EUR', direction: 'payment', type: 'saving', goal_id: 'g1' },
  { id: 't4', account_id: 'acc-usd', date: '2025-03-10', amount: 40, currency: 'USD', direction: 'payment', type: 'expense' },
  { id: 't5', account_id: 'acc-usd', date: '2025-03-11', amount: 60, currency: 'USD', direction: 'receive', type: 'debt', debt_id: 'd1', debt_event: 'opening' },
  { id: 't6', account_id: 'acc-cash', date: '2025-03-12', amount: 20, currency: 'EUR', direction: 'receive', type: 'income' },
];
const TRANSFERS = [
  { id: 'tr1', from_account_id: 'acc-eur', to_account_id: 'acc-cash', date: '2025-02-05', amount: 200, to_amount: null, fee: 1.5 },
  { id: 'tr2', from_account_id: 'acc-eur', to_account_id: 'acc-usd', date: '2025-02-06', amount: 90, to_amount: 100, fee: 0 },
  { id: 'tr3', from_account_id: 'acc-usd', to_account_id: 'acc-cash', date: '2025-02-07', amount: 10, to_amount: 9, fee: 0.5 },
];
const PLAN_LINKS = [
  { id: 'pl1', plan_id: 'p1', transaction_id: 't1' },
  { id: 'pl2', plan_id: 'p1', transaction_id: 't4' },
  { id: 'pl3', plan_id: 'p2', transaction_id: 'missing' },
];

test('scope normalization: all accounts vs one account', () => {
  assert.equal(normalizeBulkDeleteScope(null), null);
  assert.equal(normalizeBulkDeleteScope(''), null);
  assert.equal(normalizeBulkDeleteScope('all'), null);
  assert.equal(normalizeBulkDeleteScope(' acc-eur '), 'acc-eur');
  assert.equal(transactionInBulkScope(TX[0], null), true);
  assert.equal(transactionInBulkScope(TX[0], 'acc-eur'), true);
  assert.equal(transactionInBulkScope(TX[0], 'acc-usd'), false);
  // A transfer is in an account scope from either side.
  assert.equal(transferInBulkScope(TRANSFERS[0], 'acc-cash'), true);
  assert.equal(transferInBulkScope(TRANSFERS[0], 'acc-usd'), false);
  assert.equal(transferInBulkScope(TRANSFERS[0], 'all'), true);
});

test('preview all accounts: exact count, dates, per-currency totals', () => {
  const p = bulkDeletePreview({
    transactions: TX, transfers: TRANSFERS, accounts: ACCOUNTS,
    planLinks: PLAN_LINKS,
  });
  assert.equal(p.account_id, null);
  assert.equal(p.include_transfers, false, 'transfers off by default');
  assert.equal(p.transactions.count, 6);
  assert.equal(p.transactions.date_min, '2024-12-31');
  assert.equal(p.transactions.date_max, '2025-03-12');
  assert.deepEqual(p.transactions.by_currency, [
    {
      currency: 'EUR', count: 4, receive: 2520, payment: 950.25,
      net: 1569.75, income: 2520, expense: 850.25, saving: 100, debt: 0, other: 0,
    },
    {
      currency: 'USD', count: 2, receive: 60, payment: 40, net: 20,
      income: 0, expense: 40, saving: 0, debt: 60, other: 0,
    },
  ]);
  assert.equal(p.transactions.goal_linked_count, 1);
  assert.equal(p.transactions.debt_linked_count, 1);
  assert.equal(p.transactions.debt_opening_count, 1);
  assert.equal(p.transactions.planning_link_count, 2);
  // Transfers shown separately, not in the delete total by default.
  assert.equal(p.transfers.count, 3);
  assert.equal(p.transfers.included, false);
  assert.equal(p.total_to_delete, 6);
});

test('preview one account: only its transactions, transfers either side', () => {
  const p = bulkDeletePreview({
    transactions: TX, transfers: TRANSFERS, accounts: ACCOUNTS,
    planLinks: PLAN_LINKS, accountId: 'acc-eur', includeTransfers: true,
  });
  assert.equal(p.transactions.count, 3);
  assert.equal(p.transactions.date_min, '2024-12-31');
  assert.equal(p.transactions.date_max, '2025-02-01');
  assert.deepEqual(p.transactions.by_currency, [{
    currency: 'EUR', count: 3, receive: 2500, payment: 950.25,
    net: 1549.75, income: 2500, expense: 850.25, saving: 100, debt: 0, other: 0,
  }]);
  assert.equal(p.transactions.planning_link_count, 1);
  // tr1 (eur->cash) and tr2 (eur->usd) touch acc-eur; tr3 does not.
  assert.equal(p.transfers.count, 2);
  assert.equal(p.transfers.date_min, '2025-02-05');
  assert.equal(p.transfers.date_max, '2025-02-06');
  assert.deepEqual(p.transfers.sent_by_currency, [{ currency: 'EUR', amount: 290 }]);
  assert.deepEqual(p.transfers.received_by_currency, [
    { currency: 'EUR', amount: 200 }, { currency: 'USD', amount: 100 },
  ]);
  assert.deepEqual(p.transfers.fees_by_currency, [{ currency: 'EUR', amount: 1.5 }]);
  assert.deepEqual(p.transfers.other_account_ids.sort(), ['acc-cash', 'acc-usd']);
  assert.equal(p.total_to_delete, 5);
});

test('preview empty scope and unknown type bucket', () => {
  const empty = bulkDeletePreview({ transactions: [], transfers: [], accountId: 'acc-eur' });
  assert.equal(empty.transactions.count, 0);
  assert.equal(empty.transactions.date_min, null);
  assert.deepEqual(empty.transactions.by_currency, []);
  assert.equal(empty.total_to_delete, 0);
  const custom = bulkDeletePreview({
    transactions: [{
      id: 'x', account_id: 'a', date: '2025-01-01', amount: -12.345678901,
      currency: 'eur', direction: 'payment', type: 'custom-thing',
    }],
  });
  assert.equal(custom.transactions.by_currency[0].currency, 'EUR');
  assert.equal(custom.transactions.by_currency[0].payment, 12.3456789);
  assert.equal(custom.transactions.by_currency[0].other, 12.3456789);
  assert.equal(custom.transactions.by_currency[0].net, -12.3456789);
});

test('expected counts must match the recomputed preview', () => {
  const off = bulkDeletePreview({ transactions: TX, transfers: TRANSFERS, accounts: ACCOUNTS });
  assert.equal(bulkDeleteCountsMatch(off, { transaction_count: 6, transfer_count: 0 }), true);
  assert.equal(bulkDeleteCountsMatch(off, { transaction_count: 6, transfer_count: 3 }), false,
    'transfers not included must expect 0');
  assert.equal(bulkDeleteCountsMatch(off, { transaction_count: 5, transfer_count: 0 }), false);
  assert.equal(bulkDeleteCountsMatch(off, {}), false);
  assert.equal(bulkDeleteCountsMatch(off, null), false);
  const on = bulkDeletePreview({
    transactions: TX, transfers: TRANSFERS, accounts: ACCOUNTS, includeTransfers: true,
  });
  assert.equal(bulkDeleteCountsMatch(on, { transaction_count: 6, transfer_count: 3 }), true);
});

test('adapter: preview + delete routes, password, DELETE, own rows, audit', () => {
  const api = read('src/api.js');
  assert.ok(api.includes("is('transactions', 'bulk-delete-preview')"));
  assert.ok(api.includes("is('transactions', 'bulk-delete')"));
  assert.ok(api.includes("body?.confirmation !== 'DELETE'"));
  assert.ok(api.includes('reauthenticate(ctx, password)'));
  assert.ok(api.includes("'preview_changed'"), 'stale preview refused');
  assert.ok(api.includes("deleteRowsCounted('transactions'"), 'one atomic statement');
  assert.ok(api.includes("deleteRowsCounted('transfers'"));
  assert.ok(api.includes("q.eq('user_id', ctx.user.id)"), 'own rows only');
  assert.ok(api.includes('from_account_id.eq.${account.id},to_account_id.eq.${account.id}'),
    'account-scope transfers from either side, owned id only');
  assert.ok(api.includes("audit('transactions.bulk_deleted'"));
  assert.ok(api.includes("rpc('log_audit', { p_action: action, p_details: details })"),
    'audit RPC argument names match log_audit(p_action, p_details)');
  assert.ok(api.includes('goalContribution(tx,'), 'goal amounts reversed');
  assert.ok(api.includes('debtContribution(tx,'), 'debt paid amounts reversed');
  assert.ok(api.includes('record_only: true'), 'opening debt becomes record-only');
  assert.ok(api.includes("'bulk_delete_partial'"), 'partial failure reported');
});

test('dialog: both placements, transfers off by default, backup first', () => {
  const dialog = read('src/components/DeleteAllTransactions.jsx');
  assert.ok(dialog.includes('useState(false)'), 'include transfers default off');
  assert.ok(dialog.includes('Also delete transfers'));
  assert.ok(dialog.includes('Create backup now'));
  assert.ok(dialog.includes("go('settings', 'my-backup')"));
  assert.ok(dialog.includes("confirmation === 'DELETE'"));
  assert.ok(dialog.includes('skipAuthRedirect: true'), 'wrong password stays in dialog');
  assert.ok(dialog.includes('expected_transaction_count'));
  assert.ok(dialog.includes('other account'), 'warns other balance changes');
  const finance = read('src/views/Finance.jsx');
  assert.ok(finance.includes('Delete all transactions'));
  assert.ok(finance.includes('<DeleteAllTransactions accounts={data.accounts}'));
  const settings = read('src/views/Settings.jsx');
  assert.ok(settings.includes('Delete all transactions'));
  assert.ok(settings.includes('<DeleteAllTransactions go={go}'));
});

test('schema guarantees relied on: plan links cascade, opening debt set null', () => {
  const setup = read('setup.sql');
  assert.ok(/transaction_id uuid not null references public\.transactions \(id\) on delete cascade/
    .test(setup), 'plan_links cascade');
  assert.ok(/foreign key \(opening_transaction_id\)\s+references public\.transactions \(id\) on delete set null/
    .test(setup), 'debts opening FK set null');
});
