import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  EntryConversionError, isTransactionPayload, isTransferPayload,
  runEntryConversion, transactionBodyFromTransfer,
  transferBodyFromTransaction,
} from '../src/lib/convert-entry.js';
import { FxContext, serializeAccount } from '../src/lib/compute.js';
import { APP_VERSION } from '../src/utils.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('v13.14.5 version in every copy, no stale 13.7.2', () => {
  assert.equal(APP_VERSION, '15.0.0');
  for (const f of ['src/lib/money.js', 'src/lib/compute.js', 'src/utils.js',
    'package.json', 'package-lock.json',
    'edge-functions/admin-actions.ts', 'edge-functions/ai-assistant.ts',
    'edge-functions/delete-account.ts', 'edge-functions/send-email.ts']) {
    assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|1[45]\.\d+\.\d+/.test(read(f)), f); // frontend 13.18.2 / schema+Edge 13.18.1
    assert.ok(!read(f).includes('13.7.2'), `${f} has no stale version`);
  }
});

const vrBank = { id: 'acc-vr', name: 'VR Bank', currency: 'EUR', opening_balance: 1000 };
const cash = { id: 'acc-cash', name: 'Cash', currency: 'EUR', opening_balance: 100 };
const balances = (transactions, transfers) => Object.fromEntries(
  [vrBank, cash].map((a) => [a.name,
    serializeAccount(a, transactions, transfers,
      new FxContext('EUR', []), '2026-12-19').balance]),
);

test('transaction -> transfer merge preserves date/description/notes/category', () => {
  const existing = {
    id: 'tx-1', account_id: 'acc-vr', category_id: 'cat-transfer',
    amount: 500, date: '2026-12-10', description: 'Cash withdrawal',
    notes: 'ATM in town',
  };
  // Form sent only the new To account: everything else is preserved,
  // From defaults to the transaction's account.
  assert.deepEqual(
    transferBodyFromTransaction(existing, { to_account_id: 'acc-cash' }),
    {
      from_account_id: 'acc-vr', to_account_id: 'acc-cash',
      category_id: 'cat-transfer', amount: 500, fee: 0,
      date: '2026-12-10', description: 'Cash withdrawal',
      notes: 'ATM in town',
    });
  // Edited fields win; an explicit null category (form cleared the
  // incompatible old category, none chosen) is respected, not
  // silently replaced with the original category.
  const edited = transferBodyFromTransaction(existing, {
    from_account_id: 'acc-vr', to_account_id: 'acc-cash',
    category_id: null, amount: 450, fee: 2, date: '2026-12-11',
    description: 'Edited', notes: 'Edited note',
  });
  assert.equal(edited.category_id, null);
  assert.equal(edited.amount, 450);
  assert.equal(edited.fee, 2);
  assert.equal(edited.date, '2026-12-11');
  assert.equal(edited.description, 'Edited');
  assert.equal(edited.notes, 'Edited note');
});

test('transfer -> transaction merge preserves fields, defaults From account', () => {
  const existing = {
    id: 'tr-1', from_account_id: 'acc-vr', to_account_id: 'acc-cash',
    category_id: 'cat-transfer', amount: 500, to_amount: null, fee: 0,
    date: '2026-12-10', description: 'Cash withdrawal', notes: 'ATM',
  };
  const merged = transactionBodyFromTransfer(existing, {
    type_id: 'type-expenses', subtype_id: 'sub-needed', type: 'expense',
    direction: 'payment', category_id: 'cat-food',
  });
  assert.equal(merged.account_id, 'acc-vr');
  assert.equal(merged.amount, 500);
  assert.equal(merged.date, '2026-12-10');
  assert.equal(merged.description, 'Cash withdrawal');
  assert.equal(merged.notes, 'ATM');
  assert.equal(merged.category_id, 'cat-food');
  // No currency sent -> none invented; the adapter falls back to the
  // account currency instead of re-denominating into the base.
  assert.ok(!('currency' in merged));
  assert.equal(
    transactionBodyFromTransfer(existing, { currency: 'USD' }).currency,
    'USD');
  assert.equal(
    transactionBodyFromTransfer(existing, { category_id: null }).category_id,
    null);
});

test('payload shape detection distinguishes the two record kinds', () => {
  assert.equal(isTransferPayload({ from_account_id: 1, to_account_id: 2 }), true);
  assert.equal(isTransferPayload({ account_id: 1, type_id: 2 }), false);
  assert.equal(isTransactionPayload({ account_id: 1, type_id: 2 }), true);
  assert.equal(isTransactionPayload({ from_account_id: 1 }), false);
  assert.equal(isTransactionPayload({ description: 'x' }), false);
});

test('conversion creates the new record, then deletes the original (VR Bank -> Cash 500)', async () => {
  const transactions = [{
    id: 'tx-1', account_id: 'acc-vr', amount: 500, direction: 'payment',
    currency: 'EUR', date: '2026-12-10',
  }];
  const transfers = [];
  assert.deepEqual(balances(transactions, transfers),
    { 'VR Bank': 500, Cash: 100 });
  const order = [];
  const created = await runEntryConversion({
    fromLabel: 'transaction', toLabel: 'transfer', originalId: 'tx-1',
    createNew: async () => {
      order.push('create');
      const transfer = {
        id: 'tr-1', from_account_id: 'acc-vr', to_account_id: 'acc-cash',
        amount: 500, to_amount: null, fee: 0, date: '2026-12-10',
      };
      transfers.push(transfer);
      return transfer;
    },
    deleteOriginal: async () => {
      order.push('delete-original');
      transactions.splice(0, transactions.length);
    },
    deleteNew: async () => { throw new Error('must not be called'); },
  });
  assert.equal(created.id, 'tr-1');
  assert.deepEqual(order, ['create', 'delete-original']);
  assert.equal(transactions.length, 0, 'original transaction gone, no duplicate');
  assert.equal(transfers.length, 1, 'exactly one real transfer');
  // VR Bank keeps the -500 it already had; Cash gains the 500.
  assert.deepEqual(balances(transactions, transfers),
    { 'VR Bank': 500, Cash: 600 });
});

test('reverse conversion: transfer -> transaction, balances correct, no duplicate', async () => {
  const transfers = [{
    id: 'tr-1', from_account_id: 'acc-vr', to_account_id: 'acc-cash',
    amount: 500, to_amount: null, fee: 0, date: '2026-12-10',
  }];
  const transactions = [];
  assert.deepEqual(balances(transactions, transfers),
    { 'VR Bank': 500, Cash: 600 });
  await runEntryConversion({
    fromLabel: 'transfer', toLabel: 'transaction', originalId: 'tr-1',
    createNew: async () => {
      const tx = {
        id: 'tx-9', account_id: 'acc-vr', amount: 500,
        direction: 'payment', currency: 'EUR', date: '2026-12-10',
      };
      transactions.push(tx);
      return tx;
    },
    deleteOriginal: async () => { transfers.splice(0, transfers.length); },
    deleteNew: async () => { throw new Error('must not be called'); },
  });
  assert.equal(transfers.length, 0);
  assert.equal(transactions.length, 1);
  assert.deepEqual(balances(transactions, transfers),
    { 'VR Bank': 500, Cash: 100 });
});

test('create failure changes nothing and explains clearly', async () => {
  const calls = [];
  const validation = Object.assign(
    new Error('Choose two different accounts for a transfer.'),
    { status: 422, code: 'validation' });
  await assert.rejects(
    runEntryConversion({
      fromLabel: 'transaction', toLabel: 'transfer', originalId: 'tx-1',
      createNew: async () => { calls.push('create'); throw validation; },
      deleteOriginal: async () => { calls.push('delete-original'); },
      deleteNew: async () => { calls.push('delete-new'); },
    }),
    (error) => {
      assert.ok(error instanceof EntryConversionError);
      assert.equal(error.status, 422);
      assert.match(error.message, /Could not convert this transaction to a transfer/);
      assert.match(error.message, /Choose two different accounts/);
      assert.match(error.message, /Nothing was changed/);
      return true;
    });
  assert.deepEqual(calls, ['create'], 'original never touched');
});

test('delete-original failure rolls back: restored, new record removed, no duplicate', async () => {
  const calls = [];
  await assert.rejects(
    runEntryConversion({
      fromLabel: 'transaction', toLabel: 'transfer', originalId: 'tx-1',
      createNew: async () => { calls.push('create'); return { id: 'tr-1' }; },
      deleteOriginal: async () => {
        calls.push('delete-original');
        throw new Error('database unavailable');
      },
      restoreOriginal: async () => { calls.push('restore'); },
      deleteNew: async (created) => { calls.push(`delete-new:${created.id}`); },
    }),
    (error) => {
      assert.ok(error instanceof EntryConversionError);
      assert.equal(error.duplicateRisk, false);
      assert.match(error.message, /new transfer was removed again/);
      assert.match(error.message, /no duplicate was created/);
      assert.match(error.message, /original transaction is unchanged/);
      return true;
    });
  assert.deepEqual(calls,
    ['create', 'delete-original', 'restore', 'delete-new:tr-1']);
});

test('rollback failure names both records so the duplicate can be removed', async () => {
  await assert.rejects(
    runEntryConversion({
      fromLabel: 'transfer', toLabel: 'transaction', originalId: 'tr-7',
      createNew: async () => ({ id: 'tx-7' }),
      deleteOriginal: async () => { throw new Error('delete failed'); },
      restoreOriginal: async () => {},
      deleteNew: async () => { throw new Error('rollback delete failed'); },
    }),
    (error) => {
      assert.ok(error instanceof EntryConversionError);
      assert.equal(error.code, 'conversion_rollback_failed');
      assert.equal(error.duplicateRisk, true);
      assert.match(error.message, /Both records may now exist/);
      assert.match(error.message, /tr-7/);
      assert.match(error.message, /tx-7/);
      assert.match(error.message, /not counted twice/);
      return true;
    });
});

test('UI wiring: edit keeps original endpoint and sends convert_to', () => {
  const finance = read('src/views/Finance.jsx');
  assert.match(finance, /transferMode !== editingTransfer/);
  assert.match(finance,
    /convert_to: transferMode \? 'transfer' : 'transaction'/);
  assert.match(finance, /editingTransfer \? 'transfers' : kind/);
  // The old broken routing (edit sent to the other table's endpoint
  // with the original id) is gone.
  assert.doesNotMatch(finance,
    /const endpoint = transferMode \? 'transfers' : kind;/);
  // Category survives switching type away and back; transfer
  // currency is not re-denominated into the base currency.
  assert.match(finance, /savedCategories/);
  assert.match(finance, /item\?\.from_currency/);
});

test('adapter wiring: conversion both ways, legacy cross-endpoint fallback', () => {
  const api = read('src/api.js');
  assert.match(api, /convertTransactionToTransfer/);
  assert.match(api, /convertTransferToTransaction/);
  assert.match(api, /body\?\.convert_to === 'transfer'/);
  assert.match(api, /body\?\.convert_to === 'transaction'/);
  // A cached old form PUTting /transfers/<transaction-id> (or the
  // reverse) converts instead of answering "Not found. (not_found)".
  assert.match(api, /getOwnedOrNull\(ctx, 'transactions', id\)/);
  assert.match(api, /getOwnedOrNull\(ctx, 'transfers', id\)/);
  assert.match(api, /converted_from_transaction_id/);
  assert.match(api, /converted_from_transfer_id/);
  // Side effects are reversed/restored like a normal delete.
  assert.match(api, /adjustGoalDebtForTx\(ctx, existing, -1\)/);
  assert.match(api, /plan_links/);
  assert.match(api, /transaction\.converted_to_transfer/);
  assert.match(api, /transfer\.converted_to_transaction/);
});
