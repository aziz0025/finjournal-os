import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PGRST204_MAX_DROPS, RESTORE_TABLE_COLUMNS, applyRestoreDefaults,
  dropRestorePayloadColumn, parsePgrst204, pruneRestoreValues,
  restoreNaturalKey, runWithPgrst204Retry, sanitizeRestoreRow,
  sanitizedDbDetail,
} from '../src/lib/restore-sanitize.js';
import { APP_VERSION } from '../src/utils.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('v13.14.5 version in every copy', () => {
  assert.equal(APP_VERSION, '15.0.3');
  for (const f of ['src/lib/money.js', 'src/lib/compute.js', 'src/utils.js',
    'package.json', 'package-lock.json',
    'edge-functions/admin-actions.ts', 'edge-functions/ai-assistant.ts',
    'edge-functions/delete-account.ts', 'edge-functions/send-email.ts']) {
    assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|1[45]\.\d+\.\d+/.test(read(f)), f); // frontend 13.18.2 / schema+Edge 13.18.1
    assert.ok(!read(f).includes('13.3.2'), `${f} has no stale version`);
  }
});

const pgrst204 = (table, column) => ({
  code: 'PGRST204',
  message: `Could not find the '${column}' column of '${table}' in the schema cache`,
  details: null,
  hint: null,
});

test('parsePgrst204: standard, schema-qualified, digit column, rejects others', () => {
  assert.deepEqual(parsePgrst204(pgrst204('transfers', 'notes')),
    { table: 'transfers', column: 'notes' });
  assert.deepEqual(parsePgrst204({
    code: 'PGRST204',
    message: "Could not find the 'oauth2_token' column of 'public.profiles' in the schema cache",
  }), { table: 'profiles', column: 'oauth2_token' });
  // Code lost in wrapping, message intact: still recognised.
  assert.deepEqual(parsePgrst204({
    message: "Could not find the 'note' column of 'transfers' in the schema cache",
  }), { table: 'transfers', column: 'note' });
  assert.equal(parsePgrst204({ code: '23514', message: pgrst204('t', 'c').message }), null);
  assert.equal(parsePgrst204({ code: 'PGRST205', message: "Could not find the table 'public.x' in the schema cache" }), null);
  assert.equal(parsePgrst204({ code: '23502', message: 'null value in column "name"' }), null);
  assert.equal(parsePgrst204(null), null);
  assert.equal(parsePgrst204('PGRST204'), null);
});

test('dropRestorePayloadColumn: copies, never mutates, heterogeneous rows', () => {
  const rows = [{ id: '1', note: 'a', amount: 5 }, { id: '2', amount: 7 }];
  const { payload, dropped } = dropRestorePayloadColumn(rows, 'note');
  assert.equal(dropped, true);
  assert.deepEqual(payload, [{ id: '1', amount: 5 }, { id: '2', amount: 7 }]);
  assert.deepEqual(rows, [{ id: '1', note: 'a', amount: 5 }, { id: '2', amount: 7 }],
    'original payload untouched');
  assert.equal(dropRestorePayloadColumn(rows, 'missing').dropped, false);
  assert.deepEqual(dropRestorePayloadColumn({ a: 1, b: 2 }, 'a'),
    { payload: { b: 2 }, dropped: true });
  assert.deepEqual(dropRestorePayloadColumn(null, 'a'),
    { payload: null, dropped: false });
});

test('retry guards: protected id/user_id, table mismatch, absent column, other errors', async () => {
  const cases = [
    // Ownership columns are never dropped; failure stays specific.
    ['transfers', [{ id: '1', user_id: 'u', note: 'x' }], pgrst204('transfers', 'user_id')],
    ['transfers', [{ id: '1', user_id: 'u', note: 'x' }], pgrst204('transfers', 'id')],
    // Error about another table must not mutate this payload.
    ['transfers', [{ id: '1', user_id: 'u', note: 'x' }], pgrst204('accounts', 'note')],
    // Column not in the payload: dropping cannot help.
    ['transfers', [{ id: '1', user_id: 'u', amount: 1 }], pgrst204('transfers', 'note')],
    // Non-PGRST204 errors are not retried.
    ['transfers', [{ id: '1', user_id: 'u', note: 'x' }],
      { code: '23514', message: 'new row for relation "transfers" violates check constraint "x"' }],
  ];
  for (const [table, payload, error] of cases) {
    let calls = 0;
    const result = await runWithPgrst204Retry(table, payload, async () => {
      calls += 1;
      return { data: null, error };
    });
    assert.equal(calls, 1, `no retry for ${error.code} ${error.message}`);
    assert.equal(result.error, error);
    assert.deepEqual(result.droppedColumns, []);
    assert.deepEqual(result.payload, payload, 'payload preserved');
  }
  // Final failure detail names the exact table.column.
  assert.equal(sanitizedDbDetail(pgrst204('transfers', 'user_id')),
    'PGRST204, transfers.user_id');
});

test('retry is bounded: stops at maxDrops and returns the last specific error', async () => {
  const payload = { user_id: 'u' };
  for (let i = 0; i < 10; i += 1) payload[`col_${i}`] = i;
  let calls = 0;
  const result = await runWithPgrst204Retry('work_settings', payload,
    async (current) => {
      calls += 1;
      const column = Object.keys(current).find((k) => k.startsWith('col_'));
      return { data: null, error: pgrst204('work_settings', column) };
    }, { maxDrops: 3 });
  assert.equal(calls, 4, 'initial attempt + 3 bounded retries');
  assert.deepEqual(result.droppedColumns, ['col_0', 'col_1', 'col_2']);
  assert.equal(sanitizedDbDetail(result.error), 'PGRST204, work_settings.col_3');
  assert.equal(result.payload.user_id, 'u', 'protected column kept');
  assert.ok(PGRST204_MAX_DROPS >= 10 && PGRST204_MAX_DROPS <= 64,
    'default bound is finite and covers a whole table of drift');
});

test('retry: sequential drops, thrown PGRST204, empty update becomes no-op', async () => {
  // Two missing columns in a row (personal_backups metadata drift).
  const seen = [];
  const result = await runWithPgrst204Retry('personal_backups',
    { user_id: 'u', file_name: 'f.tar.gz', checksum: 'c', app_version: '1', counts: {} },
    async (current) => {
      seen.push({ ...current });
      if ('checksum' in current) return { data: null, error: pgrst204('personal_backups', 'checksum') };
      if ('app_version' in current) return { data: null, error: pgrst204('personal_backups', 'app_version') };
      return { data: { id: 'row-1', ...current }, error: null };
    });
  assert.equal(result.error, null);
  assert.equal(result.attempts, 3);
  assert.deepEqual(result.droppedColumns, ['checksum', 'app_version']);
  assert.deepEqual(result.data,
    { id: 'row-1', user_id: 'u', file_name: 'f.tar.gz', counts: {} },
    'every other value preserved');
  assert.equal(seen.length, 3);

  // A thrown (not returned) PGRST204-shaped error also retries.
  let calls = 0;
  const thrown = await runWithPgrst204Retry('profiles',
    { name: 'Synthetic', timezone: 'Europe/Berlin' },
    async (current) => {
      calls += 1;
      if ('timezone' in current) throw pgrst204('profiles', 'timezone');
      return { data: current, error: null };
    });
  assert.equal(calls, 2);
  assert.deepEqual(thrown.data, { name: 'Synthetic' });

  // Update whose only column is absent live: nothing to set, success.
  let updateCalls = 0;
  const noop = await runWithPgrst204Retry('categories', { parent_id: null },
    async () => {
      updateCalls += 1;
      return { data: null, error: pgrst204('categories', 'parent_id') };
    });
  assert.equal(updateCalls, 1, 'no empty update is sent');
  assert.equal(noop.error, null);
  assert.deepEqual(noop.droppedColumns, ['parent_id']);
});

// ---------------------------------------------------------------------------
// Regression fixture: the actual backup structure (counts and keys
// only; every value below is synthetic). Backup rows use server
// collection/column names, transfers carries a `notes` key, and the
// transform mirrors replaceUserData in src/api.js: id remap, FK
// remap, renames, defaults, sanitize, prune, natural-key dedupe.
// A fake PostgREST then rejects one payload column per table as
// absent from the live schema cache (PGRST204) until it is dropped.
// ---------------------------------------------------------------------------

const COLLECTIONS = [
  { key: 'transaction_types', table: 'transaction_types', count: 5, fk: {},
    renames: { key: 'system_key' },
    columns: ['name', 'key', 'color', 'icon', 'archived', 'sort_order', 'is_system'],
    missingLive: 'color', sentinel: 'name' },
  { key: 'subtypes', table: 'subtypes', count: 9,
    fk: { type_id: 'transaction_types' }, renames: { key: 'system_key' },
    columns: ['type_id', 'name', 'key', 'color', 'icon', 'archived', 'sort_order', 'is_system', 'default_direction'],
    missingLive: 'default_direction', sentinel: 'name' },
  { key: 'accounts', table: 'accounts', count: 10, fk: {},
    renames: { type: 'kind' },
    columns: ['name', 'type', 'currency', 'opening_balance', 'archived', 'color', 'icon', 'notes', 'sort_order', 'is_default'],
    missingLive: 'color', sentinel: 'opening_balance' },
  { key: 'debts', table: 'debts', count: 5, fk: { account_id: 'accounts' },
    renames: {},
    columns: ['name', 'counterparty', 'direction', 'amount', 'paid_amount', 'currency', 'due_date', 'notes', 'account_id', 'start_date', 'record_only', 'opening_transaction_id', 'status'],
    missingLive: 'counterparty', sentinel: 'amount' },
  { key: 'categories', table: 'categories', count: 44,
    fk: { subtype_id: 'subtypes', parent_id: 'categories' },
    renames: { type: 'type_key' },
    columns: ['name', 'type', 'subtype_id', 'parent_id', 'color', 'icon', 'archived', 'sort_order'],
    missingLive: 'color', sentinel: 'name' },
  { key: 'transactions', table: 'transactions', count: 177,
    fk: { account_id: 'accounts', category_id: 'categories', type_id: 'transaction_types', subtype_id: 'subtypes', goal_id: 'goals', debt_id: 'debts' },
    renames: { date: 'occurred_on', type: 'type_key' },
    columns: ['account_id', 'category_id', 'type_id', 'subtype_id', 'type', 'direction', 'goal_id', 'debt_id', 'debt_event', 'amount', 'currency', 'date', 'description', 'notes'],
    missingLive: 'note', sentinel: 'amount' },
  { key: 'transfers', table: 'transfers', count: 75,
    fk: { from_account_id: 'accounts', to_account_id: 'accounts', category_id: 'categories' },
    renames: { amount: 'from_amount', exchange_rate: 'rate', date: 'occurred_on', notes: 'note' },
    columns: ['from_account_id', 'to_account_id', 'category_id', 'amount', 'to_amount', 'exchange_rate', 'fee', 'date', 'description', 'notes'],
    missingLive: 'note', sentinel: 'from_amount' },
  { key: 'budgets', table: 'budgets', count: 1,
    fk: { category_id: 'categories', type_id: 'transaction_types', subtype_id: 'subtypes', account_id: 'accounts', goal_id: 'goals', debt_id: 'debts' },
    renames: { planned_amount: 'amount', start_date: 'period_start', end_date: 'period_end' },
    columns: ['category_id', 'month', 'planned_amount', 'currency', 'kind', 'name', 'period_type', 'year', 'start_date', 'end_date', 'type_id', 'subtype_id', 'account_id', 'goal_id', 'debt_id', 'archived', 'notes', 'alert_threshold', 'capital_amount', 'max_risk_percent', 'daily_loss_limit', 'weekly_loss_limit'],
    missingLive: 'alert_threshold', sentinel: 'amount' },
  { key: 'trading_accounts', table: 'trading_accounts', count: 1, fk: {},
    renames: {},
    columns: ['broker_name', 'account_number', 'account_type', 'platform', 'server_name', 'currency', 'leverage', 'initial_balance', 'notes', 'is_default', 'archived'],
    missingLive: 'server_name', sentinel: 'initial_balance' },
  { key: 'trading_cash_movements', table: 'trading_cash_movements', count: 1,
    fk: { trading_account_id: 'trading_accounts' },
    renames: { date: 'occurred_on' },
    columns: ['trading_account_id', 'kind', 'amount', 'date', 'note'],
    missingLive: 'note', sentinel: 'amount' },
  { key: 'trading_symbols', table: 'trading_symbols', count: 14, fk: {},
    renames: {},
    columns: ['name', 'contract_size', 'pip_size', 'pip_value_per_lot', 'digits', 'currency', 'archived', 'sort_order'],
    missingLive: 'pip_value_per_lot', sentinel: 'name' },
  { key: 'trades', table: 'trades', count: 8,
    fk: { trading_account_id: 'trading_accounts', symbol_id: 'trading_symbols' },
    renames: { profit_loss: 'pnl', open_profit_loss: 'open_pnl' },
    columns: ['trading_account_id', 'instrument', 'symbol_id', 'risk_auto', 'session_auto', 'direction', 'order_type', 'entry_price', 'exit_price', 'stop_loss', 'take_profit', 'lot_size', 'risk_amount', 'risk_percent', 'profit_loss', 'open_profit_loss', 'status', 'result', 'close_reason', 'mae', 'mfe', 'currency', 'strategy', 'session', 'close_session', 'opened_at', 'closed_at', 'notes', 'emotions', 'source', 'commission', 'swap'],
    missingLive: 'emotions', sentinel: 'pnl' },
  { key: 'exchange_rates', table: 'exchange_rates', count: 2, fk: {},
    renames: { currency: 'quote_currency', date: 'rate_date' },
    columns: ['currency', 'base_currency', 'rate', 'date', 'note'],
    missingLive: 'note', sentinel: 'rate' },
  { key: 'work_entries', table: 'work_entries', count: 13, fk: {},
    renames: { date: 'work_date', entry_type: 'kind', notes: 'note' },
    columns: ['date', 'start_time', 'end_time', 'break_minutes', 'entry_type', 'absence_type', 'shift_name', 'workplace', 'notes', 'paid'],
    missingLive: 'workplace', sentinel: 'work_date' },
];

const TYPE_KEYS = ['income', 'expense', 'saving', 'debt', 'transfer'];
const SUBTYPE_KEYS = ['fixed', 'variable', 'needed', 'wanted', 'fixed_saving',
  'variable_saving', 'debt_i_owe', 'debt_owed_to_me', 'internal_transfer'];

function backupRow(collection, i) {
  const row = { id: `old-${collection.key}-${i}`, created_at: '2026-01-01T00:00:00Z' };
  for (const column of collection.columns) row[column] = null;
  const set = (values) => Object.assign(row, values);
  switch (collection.key) {
    case 'transaction_types':
      set({ name: `Type ${i}`, key: TYPE_KEYS[i], color: '#00cdc6', icon: '',
        archived: false, sort_order: i, is_system: true });
      break;
    case 'subtypes':
      set({ type_id: `old-transaction_types-${i % 5}`, name: `Subtype ${i}`,
        key: SUBTYPE_KEYS[i], color: '#00cdc6', icon: '', archived: false,
        sort_order: i, is_system: true, default_direction: 'payment' });
      break;
    case 'accounts':
      set({ name: `Account ${i}`, type: 'bank', currency: 'EUR',
        opening_balance: 100 + i, archived: false, color: '#00cdc6',
        icon: '', notes: '', sort_order: i, is_default: i === 0 });
      break;
    case 'debts':
      set({ name: `Debt ${i}`, counterparty: 'Synthetic',
        direction: 'owed_by_me', amount: 50 + i, paid_amount: 0,
        currency: 'EUR', notes: '', account_id: 'old-accounts-0',
        record_only: false, status: 'open' });
      break;
    case 'categories':
      set({ name: `Category ${i}`, type: 'expense',
        subtype_id: `old-subtypes-${i % 9}`, color: '#00cdc6', icon: '',
        archived: false, sort_order: i });
      break;
    case 'transactions':
      set({ account_id: `old-accounts-${i % 10}`,
        category_id: `old-categories-${i % 44}`,
        type_id: 'old-transaction_types-1', subtype_id: 'old-subtypes-2',
        type: 'expense', direction: 'payment', debt_event: '',
        amount: 10 + i, currency: 'EUR', date: '2026-01-15',
        description: `Synthetic ${i}`, notes: '' });
      break;
    case 'transfers':
      // Actual backup key is `notes`; the DB column is `note`.
      set({ from_account_id: `old-accounts-${i % 10}`,
        to_account_id: `old-accounts-${(i + 1) % 10}`,
        category_id: 'old-categories-0', amount: 20 + i,
        to_amount: 20 + i, exchange_rate: 1, fee: 0,
        date: '2026-01-15', description: `Synthetic ${i}`, notes: 'synthetic' });
      break;
    case 'budgets':
      set({ category_id: 'old-categories-0', month: '2026-01',
        planned_amount: 500, currency: 'EUR', kind: 'monthly',
        name: 'Synthetic budget', period_type: 'month', year: 2026,
        archived: false, notes: '', alert_threshold: 80 });
      break;
    case 'trading_accounts':
      set({ broker_name: 'Synthetic', account_number: '', account_type: 'real',
        platform: 'MT5', server_name: 'Synthetic', currency: 'USD',
        leverage: 100, initial_balance: 1000, notes: '',
        is_default: true, archived: false });
      break;
    case 'trading_cash_movements':
      set({ trading_account_id: 'old-trading_accounts-0', kind: 'deposit',
        amount: 1000, date: '2026-01-15', note: '' });
      break;
    case 'trading_symbols':
      set({ name: `SYM${i}USD`, contract_size: 100000, pip_size: 0.0001,
        pip_value_per_lot: 10, digits: 5, currency: 'USD',
        archived: false, sort_order: i });
      break;
    case 'trades':
      set({ trading_account_id: 'old-trading_accounts-0',
        instrument: 'XAUUSD', symbol_id: 'old-trading_symbols-0',
        risk_auto: true, session_auto: true, direction: 'buy',
        order_type: 'buy', entry_price: 2000 + i, exit_price: 2010 + i,
        stop_loss: 1990, take_profit: 2020, lot_size: 0.1,
        profit_loss: 100 + i, status: 'closed', result: 'win',
        close_reason: 'take_profit', currency: 'USD', strategy: 'Synthetic',
        session: 'London', opened_at: '2026-01-15T10:00:00Z',
        closed_at: '2026-01-15T11:00:00Z', notes: '', emotions: '',
        source: 'manual' });
      break;
    case 'exchange_rates':
      set({ currency: 'USD', base_currency: 'EUR', rate: 1.1 + i / 100,
        date: `2026-01-${15 + i}`, note: '' });
      break;
    case 'work_entries':
      set({ date: `2026-01-${String(i + 1).padStart(2, '0')}`,
        start_time: '09:00', end_time: '17:00', break_minutes: 30,
        entry_type: 'work', shift_name: '', workplace: 'Synthetic',
        notes: '', paid: true });
      break;
    default:
      break;
  }
  return row;
}

/** Mirror of the replaceUserData transform for one collection. */
function transformCollection(collection, rows, idMaps) {
  const idMap = new Map();
  idMaps[collection.key] = idMap;
  const inserts = [];
  const naturalKeys = new Map();
  for (const row of rows) {
    const newId = `new-${collection.key}-${inserts.length}`;
    idMap.set(String(row.id), newId);
    const values = { id: newId, user_id: 'synthetic-user' };
    for (const column of collection.columns) {
      let value = row[column] === undefined ? null : row[column];
      if (collection.key === 'debts' && column === 'opening_transaction_id') value = null;
      if (collection.fk[column] && value !== null) {
        value = idMaps[collection.fk[column]]?.get(String(value)) ?? null;
      }
      values[collection.renames[column] || column] = value;
    }
    if (collection.key === 'debts') {
      values.kind = values.direction === 'owed_to_me' ? 'owed' : 'owe';
    }
    if (collection.key === 'transactions') {
      values.note = values.notes || '';
      values.type_key = 'expense';
    }
    applyRestoreDefaults(collection.table, values);
    if (sanitizeRestoreRow(collection.key, values) === null) continue;
    pruneRestoreValues(collection.table, values);
    const naturalKey = restoreNaturalKey(collection.key, values);
    if (naturalKey && naturalKeys.has(naturalKey)) {
      idMap.set(String(row.id), naturalKeys.get(naturalKey));
      continue;
    }
    if (naturalKey) naturalKeys.set(naturalKey, newId);
    inserts.push(values);
  }
  return inserts;
}

test('actual backup structure: transform + PGRST204 rejection, then success, counts preserved', async () => {
  const idMaps = {};
  let totalRestored = 0;
  for (const collection of COLLECTIONS) {
    const backupRows = Array.from({ length: collection.count },
      (_, i) => backupRow(collection, i));
    if (collection.key === 'transfers') {
      assert.ok(backupRows.every((row) => 'notes' in row),
        'backup transfers carry the notes key');
    }
    const inserts = transformCollection(collection, backupRows, idMaps);
    assert.equal(inserts.length, collection.count,
      `${collection.key}: transform keeps every row`);
    for (const values of inserts) {
      for (const key of Object.keys(values)) {
        assert.ok(RESTORE_TABLE_COLUMNS[collection.table].includes(key),
          `${collection.table}.${key} is a setup.sql column`);
      }
    }
    assert.ok(collection.missingLive in inserts[0],
      `${collection.table}.${collection.missingLive} starts in the payload`);
    const sentinelBefore = inserts.map((row) => row[collection.sentinel]);

    // Fake PostgREST: the live schema cache lacks missingLive, so any
    // payload still carrying it is rejected with PGRST204.
    let attempts = 0;
    const result = await runWithPgrst204Retry(collection.table, inserts,
      async (current) => {
        attempts += 1;
        if (current.some((row) => collection.missingLive in row)) {
          return { data: null, error: pgrst204(collection.table, collection.missingLive) };
        }
        return { data: current, error: null };
      });
    assert.equal(result.error, null, `${collection.key} eventually succeeds`);
    assert.equal(attempts, 2, `${collection.key}: one rejection, one retry`);
    assert.deepEqual(result.droppedColumns, [collection.missingLive]);
    assert.equal(result.data.length, collection.count,
      `${collection.key}: restored count preserved`);
    assert.deepEqual(result.data.map((row) => row[collection.sentinel]),
      sentinelBefore, `${collection.key}: other data preserved exactly`);
    for (const row of result.data) {
      assert.ok(!(collection.missingLive in row),
        `${collection.table}.${collection.missingLive} dropped`);
      assert.ok(row.id && row.user_id === 'synthetic-user',
        `${collection.key}: id/user_id never dropped`);
    }
    assert.ok(collection.missingLive in inserts[0],
      `${collection.key}: caller payload not mutated`);
    totalRestored += result.data.length;
  }
  assert.equal(totalRestored, 5 + 9 + 10 + 5 + 44 + 177 + 75 + 1 + 1 + 1 + 14 + 8 + 2 + 13);
});

test('single-payload restore sites: work_settings, profile, user_settings, safety snapshot, legacy attachments', async () => {
  const fakeRejecting = (table, missing) => async (current) => {
    const rows = Array.isArray(current) ? current : [current];
    if (rows.some((row) => missing in row)) {
      return { data: null, error: pgrst204(table, missing) };
    }
    return { data: current, error: null };
  };

  const work = await runWithPgrst204Retry('work_settings',
    { user_id: 'u', contract_hours_week: 40, hourly_wage: 20, currency: 'EUR' },
    fakeRejecting('work_settings', 'hourly_wage'));
  assert.deepEqual(work.data,
    { user_id: 'u', contract_hours_week: 40, currency: 'EUR' });

  const profile = await runWithPgrst204Retry('profiles',
    { name: 'Synthetic', base_currency: 'EUR', timezone: 'Europe/Berlin' },
    fakeRejecting('profiles', 'timezone'));
  assert.deepEqual(profile.data, { name: 'Synthetic', base_currency: 'EUR' });

  const settings = await runWithPgrst204Retry('user_settings',
    { user_id: 'u', settings: { theme: 'dark' } },
    fakeRejecting('user_settings', 'settings'));
  assert.deepEqual(settings.data, { user_id: 'u' });

  const safety = await runWithPgrst204Retry('personal_backups',
    { user_id: 'u', file_name: 'f.tar.gz', storage_path: 'u/f.tar.gz',
      label: 'Before restore', size_bytes: 123, counts: { accounts: 10 },
      source: 'auto-before-restore', app_version: APP_VERSION, checksum: 'abc' },
    fakeRejecting('personal_backups', 'checksum'));
  assert.equal(safety.data.file_name, 'f.tar.gz');
  assert.deepEqual(safety.data.counts, { accounts: 10 });
  assert.ok(!('checksum' in safety.data));

  // Legacy screenshot attachments ride in the trade_attachments batch
  // beside regular attachment rows (heterogeneous keys).
  const batch = [
    { id: 'a1', user_id: 'u', trade_id: 't1', storage_path: 'u/t1/a.png',
      file_name: 'a.png', content_type: 'image/png', size_bytes: 10,
      caption: 'Chart', label: 'entry' },
    { id: 'a2', user_id: 'u', trade_id: 't1', storage_path: 'u/t1/b.png',
      file_name: 'b.png', content_type: 'image/png', size_bytes: 20,
      caption: 'Screenshot' },
  ];
  const attachments = await runWithPgrst204Retry('trade_attachments', batch,
    fakeRejecting('trade_attachments', 'caption'));
  assert.equal(attachments.data.length, 2);
  assert.ok(attachments.data.every((row) => !('caption' in row)
    && row.storage_path && row.trade_id === 't1'));
  assert.equal(attachments.data[0].label, 'entry', 'other keys preserved');
});

test('api.js wiring: every restore write uses adaptive retry, final failure via mapDbError', () => {
  const api = read('src/api.js');
  assert.match(api, /runWithPgrst204Retry/);
  // Collections (incl. legacy attachments in the same batch).
  assert.match(api, /insertRestoreRows\(collection\.table, rows\)/);
  assert.match(api, /learnedDrops/);
  // work_settings / profile / user_settings upserts and updates.
  assert.match(api, /restoreWrite\('work_settings', rows\[0\],/);
  assert.match(api, /restoreWrite\('profiles', profileUpdates,/);
  assert.match(api, /restoreWrite\('user_settings',/);
  // personal_backups safety-snapshot insert.
  assert.match(api, /restoreWrite\('personal_backups', payload,/);
  // Nulling updates + debt opening-link rebuild.
  assert.match(api, /restoreWrite\('categories', \{ parent_id: null \}/);
  assert.match(api, /restoreWrite\('debts', \{ opening_transaction_id: null \}/);
  assert.match(api, /restoreWrite\('debts', \{ opening_transaction_id \}/);
  // Final failure is mapped, naming table.column, in both wrappers.
  assert.match(api, /async function restoreWrite[\s\S]*?if \(error\) throw mapDbError\(error\);/);
  assert.match(api, /async function insertRestoreRows[\s\S]*?if \(error\) throw mapDbError\(error\);/);
  assert.match(api, /code === 'PGRST204'/);
});
