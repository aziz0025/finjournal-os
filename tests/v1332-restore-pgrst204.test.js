import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  RESTORE_DEFAULTS, RESTORE_TABLE_COLUMNS, applyRestoreDefaults,
  pruneRestoreValues, sanitizeRestoreRow, sanitizedDbDetail,
} from '../src/lib/restore-sanitize.js';
import { APP_VERSION } from '../src/utils.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('v13.14.5 version', () => assert.equal(APP_VERSION, '13.19.11'));

test('PGRST204 detail names table.column', () => {
  assert.equal(
    sanitizedDbDetail({ code: 'PGRST204', message: "Could not find the 'notes' column of 'transfers' in the schema cache" }),
    'PGRST204, transfers.notes');
  const api = read('src/api.js');
  assert.match(api, /PGRST204/);
  assert.match(api, /pruneRestoreValues\(collection\.table, values\)/);
  assert.match(api, /pruneRestoreValues\('work_settings', values\)/);
});

test('no restore default is a non-column (transfers.notes regression)', () => {
  for (const [table, defaults] of Object.entries(RESTORE_DEFAULTS)) {
    for (const key of Object.keys(defaults)) {
      assert.ok(RESTORE_TABLE_COLUMNS[table]?.includes(key), `${table}.${key}`);
    }
  }
  assert.equal(RESTORE_DEFAULTS.transfers.notes, undefined);
  assert.equal(RESTORE_DEFAULTS.transfers.note, '');
});

// Screenshot fixture counts: accounts 10, transactions 177, trades 8,
// budgets 1, work 13, categories 44, subtypes 9, rates 2, debts 5,
// trading accounts 1, movements 1, symbols 14, types 5, transfers 75.
const COUNTS = {
  transaction_types: 5, subtypes: 9, accounts: 10, categories: 44,
  transactions: 177, transfers: 75, budgets: 1, debts: 5,
  trading_accounts: 1, trading_cash_movements: 1, trading_symbols: 14,
  trades: 8, exchange_rates: 2, work_entries: 13,
};
const KEY_OF_TABLE = { plan_links: 'plan_transaction_links' };

test('screenshot-shaped restore rows insert only live columns', () => {
  for (const [table, count] of Object.entries(COUNTS)) {
    for (let i = 0; i < count; i += 1) {
      const values = {
        id: `id-${i}`, user_id: 'u1', name: `Row ${i}`,
        // Stray keys a backup/defaults could carry:
        notes: 'x', note: 'x', bogus_column: 1, _archive_name: 'a.png',
        from_account_id: 'a', to_account_id: 'b', from_amount: 10,
        amount: 10, currency: 'EUR', base_currency: 'EUR',
        quote_currency: 'USD', rate: 1.1, rate_date: '2026-01-01',
        occurred_on: '2026-01-01', work_date: '2026-01-01',
        direction: 'payment', kind: 'bank', account_type: 'real',
        contract_size: 100000, pip_size: 0.0001, entry_price: 100,
        lot_size: 0.1, instrument: 'XAUUSD', trading_account_id: 'ta',
      };
      applyRestoreDefaults(table, values);
      sanitizeRestoreRow(KEY_OF_TABLE[table] || table, values);
      pruneRestoreValues(table, values);
      for (const key of Object.keys(values)) {
        assert.ok(RESTORE_TABLE_COLUMNS[table].includes(key), `${table}.${key}`);
      }
      if (table === 'transfers') assert.equal(values.notes, undefined);
    }
  }
});
