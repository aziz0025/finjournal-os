import { supabase } from './supabase.js';

/* Data layer: every query gets a timeout and a friendly error message.
   RLS scopes rows to the signed-in user; we still filter by user_id where
   the contract provides it (defence in depth + index-friendly). */

const TIMEOUT_MS = 20000;

export function friendlyError(err) {
  if (!err) return 'Something went wrong. Please try again.';
  const msg = String(err.message || err.error_description || err);
  if (/failed to fetch|network|load failed/i.test(msg)) return 'Network problem — check your connection and try again.';
  if (/jwt|session|not authenticated|invalid claim/i.test(msg)) return 'Your session has expired. Please sign in again.';
  if (/row-level security|permission denied|violates row-level/i.test(msg)) return 'You do not have permission to do that.';
  if (/duplicate key|already exists/i.test(msg)) return 'That record already exists.';
  if (/foreign key/i.test(msg)) return 'This record is still used by other data and cannot be removed yet.';
  if (/timed out/i.test(msg)) return 'The request timed out. Please try again.';
  if (/relation .* does not exist|could not find the table|schema cache/i.test(msg)) {
    return 'This feature needs a database table that is not set up yet. Ask the administrator to run the latest upgrade SQL, then reload. The rest of the app keeps working.';
  }
  if (/bucket not found/i.test(msg)) return 'Storage bucket is not set up yet. Ask the administrator to finish the Supabase setup.';
  if (/function.*not found|404|failed to send a request to the edge function/i.test(msg)) {
    return 'This feature needs an Edge Function that is not deployed yet. The rest of the app keeps working.';
  }
  return msg;
}

function withTimeout(promise, ms = TIMEOUT_MS) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('Request timed out')), ms)),
  ]);
}

/** PostgREST unknown-column error -> column name, else null. */
export function unknownColumn(err) {
  const msg = String(err?.message || err || '');
  const m = msg.match(/could not find the '([^']+)' column/i)
    || msg.match(/column [\w.]*"?([a-z_]+)"? (?:of relation .* )?does not exist/i);
  return m ? m[1] : null;
}
export const isMissingTable = (err) =>
  /relation .* does not exist|could not find the table|schema cache/i.test(String(err?.message || err || ''));

async function run(builder) {
  const { data, error } = await withTimeout(Promise.resolve(builder));
  if (error) throw new Error(friendlyError(error));
  return data;
}

export const db = {
  async list(table, { userId, order = 'created_at', ascending = true, filters = {} } = {}) {
    let q = supabase.from(table).select('*');
    if (userId) q = q.eq('user_id', userId);
    for (const [k, v] of Object.entries(filters)) q = q.eq(k, v);
    if (order) q = q.order(order, { ascending });
    return run(q);
  },
  async insert(table, row) {
    let payload = { ...row };
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const { data, error } = await withTimeout(Promise.resolve(
        supabase.from(table).insert(payload).select().single()));
      if (!error) return data;
      const col = unknownColumn(error);
      if (!col || !(col in payload)) throw new Error(friendlyError(error));
      delete payload[col]; // column not in schema yet: save the rest, never lose the record
    }
    throw new Error('Could not save this record.');
  },
  async insertMany(table, rows) {
    if (!rows.length) return [];
    return run(supabase.from(table).insert(rows).select());
  },
  async update(table, id, patch) {
    let payload = { ...patch };
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const { data, error } = await withTimeout(Promise.resolve(
        supabase.from(table).update(payload).eq('id', id).select().single()));
      if (!error) return data;
      const col = unknownColumn(error);
      if (!col || !(col in payload)) throw new Error(friendlyError(error));
      delete payload[col];
    }
    throw new Error('Could not save this record.');
  },
  async remove(table, id) {
    await run(supabase.from(table).delete().eq('id', id));
  },
  async removeWhere(table, filters) {
    let q = supabase.from(table).delete();
    for (const [k, v] of Object.entries(filters)) q = q.eq(k, v);
    await run(q);
  },
  async rpc(name, args) {
    return run(supabase.rpc(name, args));
  },
  /** Edge Function call with friendly failure (not deployed -> clear message). */
  async invokeFn(name, body) {
    try {
      const { data, error } = await withTimeout(supabase.functions.invoke(name, { body }));
      if (error) {
        // FunctionsHttpError carries the response; try to read its message.
        let detail = '';
        try { detail = (await error.context?.json())?.error || ''; } catch { /* ignore */ }
        throw new Error(detail || friendlyError(error));
      }
      if (data?.error) throw new Error(data.error);
      return data;
    } catch (err) {
      throw new Error(friendlyError(err));
    }
  },
};

/** Tables that hold one user's own data (personal backup / import order). */
export const USER_TABLES = [
  'accounts', 'transaction_types', 'subtypes', 'categories', 'goals', 'debts',
  'transactions', 'transfers', 'budgets', 'plans', 'plan_links',
  'work_settings', 'work_entries', 'trading_accounts', 'trading_cash_movements',
  'trading_symbols', 'trades', 'trade_attachments', 'exchange_rates',
];
/** v11.1 tables added by the upgrade SQL; missing = feature shows a clear notice. */
export const OPTIONAL_TABLES = ['trading_accounts', 'trading_cash_movements', 'trading_symbols'];

/** Load everything the signed-in user needs, in parallel. */
export async function loadUserData(userId) {
  const spec = [
    ['accounts', 'created_at'], ['transaction_types', 'sort_order'], ['subtypes', 'sort_order'],
    ['categories', 'created_at'], ['goals', 'created_at'], ['debts', 'created_at'],
    ['transactions', 'occurred_on'], ['transfers', 'occurred_on'], ['budgets', 'created_at'],
    ['plans', 'created_at'], ['plan_links', 'created_at'], ['work_entries', 'work_date'],
    ['trades', 'opened_at'], ['trade_attachments', 'created_at'], ['exchange_rates', 'rate_date'],
  ];
  const results = await Promise.all(spec.map(([t, order]) =>
    db.list(t, { userId, order }).catch((e) => { throw new Error(`${t}: ${e.message}`); })));
  const data = {};
  spec.forEach(([t], i) => { data[t] = results[i] || []; });
  const ws = await db.list('work_settings', { userId, order: null }).catch(() => []);
  data.work_settings = ws?.[0] || null;
  data.missing_tables = [];
  await Promise.all(OPTIONAL_TABLES.map(async (t) => {
    try { data[t] = await db.list(t, { userId, order: 'created_at' }); }
    catch { data[t] = []; data.missing_tables.push(t); }
  }));
  data.transactions.sort((a, b) => String(b.occurred_on).localeCompare(String(a.occurred_on)));
  data.trades.sort((a, b) => String(b.opened_at || '').localeCompare(String(a.opened_at || '')));
  return data;
}
