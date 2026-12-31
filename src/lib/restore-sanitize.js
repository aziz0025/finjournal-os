// Restore sanitising for cross-edition personal backups.
//
// Ubuntu rows omit columns that only exist on Supabase (account colour,
// goal status, debt counterparty, ...). The restore used to insert an
// explicit null for every missing column, which overrides the column
// default and fails with Postgres 23502 (not-null violation). Fill the
// schema defaults instead, and dedupe rows that would collide on a
// natural unique key (system types, symbols, FX rates, plan links),
// remapping later references to the kept row.

export const RESTORE_DEFAULTS = {
  transaction_types: { archived: false, sort_order: 0, color: '#00cdc6', icon: '', is_system: false },
  subtypes: { archived: false, sort_order: 0, color: '#00cdc6', icon: '', is_system: false },
  accounts: { currency: 'EUR', opening_balance: 0, archived: false, color: '#00cdc6', icon: '', notes: '', sort_order: 0, is_default: false },
  goals: { currency: 'EUR', status: 'active', current_amount: 0, notes: '', color: '#00cdc6', icon: '', archived: false },
  debts: { currency: 'EUR', status: 'open', paid_amount: 0, notes: '', record_only: false },
  categories: { archived: false, color: '#00cdc6', icon: '', sort_order: 0 },
  transactions: { currency: 'EUR', direction: 'payment', description: '', notes: '', note: '', debt_event: '' },
  transfers: { fee: 0, description: '', note: '' },
  budgets: { currency: 'EUR', alert_threshold: 80, archived: false, notes: '' },
  plans: { currency: 'EUR', archived: false, notes: '' },
  trading_accounts: { broker_name: '', account_number: '', account_type: 'real', platform: '', server_name: '', currency: 'USD', leverage: 100, initial_balance: 0, notes: '', is_default: false, archived: false },
  trading_cash_movements: { kind: 'deposit', note: '' },
  trading_symbols: { contract_size: 100000, pip_size: 0.0001, digits: 5, currency: 'USD', archived: false, sort_order: 0 },
  trades: { status: 'closed', currency: 'USD', risk_auto: true, session_auto: true, emotions: '', source: 'manual' },
  exchange_rates: { note: '' },
  work_entries: { break_minutes: 0, kind: 'work', paid: true },
  shopping_types: { name: '', sort_order: 0 },
  shopping_categories: { name: '', sort_order: 0 },
  shopping_lists: { name: '', store: '', notes: '', is_template: false },
  shopping_items: { name: '', quantity: 1, unit: '', type: '', subtype: '', category: '', note: '', checked: false, sort_order: 0 },
  work_settings: { contract_hours_week: 40, contract_hours_month: 173.33, daily_overtime_threshold_hours: 8, currency: 'EUR' },
};

export function applyRestoreDefaults(table, values) {
  const defaults = RESTORE_DEFAULTS[table] || {};
  for (const [column, fallback] of Object.entries(defaults)) {
    if (values[column] === null || values[column] === undefined) {
      values[column] = fallback;
    }
  }
  return values;
}


// Live-schema columns per restore table (setup.sql). Restore values are
// pruned to these before insert so a stray key (e.g. transfers.notes,
// where the column is `note`) can never fail the whole restore with
// PostgREST PGRST204 "column not found in the schema cache".
export const RESTORE_TABLE_COLUMNS = {
  transaction_types: ['id','user_id','name','system_key','color','icon','archived','sort_order','is_system'],
  subtypes: ['id','user_id','type_id','name','system_key','color','icon','archived','sort_order','is_system','default_direction'],
  accounts: ['id','user_id','name','kind','currency','opening_balance','archived','color','icon','notes','sort_order','is_default'],
  goals: ['id','user_id','name','target_amount','current_amount','currency','deadline','status','notes','color','icon','archived'],
  debts: ['id','user_id','name','counterparty','direction','kind','amount','paid_amount','currency','due_date','notes','account_id','start_date','record_only','opening_transaction_id','status'],
  categories: ['id','user_id','name','type_key','subtype_id','parent_id','color','icon','archived','sort_order'],
  transactions: ['id','user_id','account_id','category_id','type_id','subtype_id','type_key','direction','goal_id','debt_id','debt_event','amount','currency','occurred_on','description','notes','note'],
  transfers: ['id','user_id','from_account_id','to_account_id','from_trading_account_id','to_trading_account_id','category_id','from_amount','to_amount','rate','fee','occurred_on','description','note'],
  budgets: ['id','user_id','category_id','month','amount','currency','kind','name','period_type','year','period_start','period_end','type_id','subtype_id','account_id','goal_id','debt_id','archived','notes','alert_threshold','capital_amount','max_risk_percent','daily_loss_limit','weekly_loss_limit'],
  plans: ['id','user_id','kind','name','period_type','month','year','period_start','period_end','planned_amount','currency','type_id','subtype_id','category_id','account_id','notes','archived'],
  plan_links: ['id','user_id','plan_id','transaction_id'],
  trading_accounts: ['id','user_id','broker_name','account_number','account_type','platform','server_name','currency','leverage','initial_balance','notes','is_default','archived','in_total_balance'],
  trading_cash_movements: ['id','user_id','trading_account_id','kind','amount','occurred_on','note'],
  trading_symbols: ['id','user_id','name','contract_size','pip_size','pip_value_per_lot','digits','currency','archived','sort_order'],
  trades: ['id','user_id','trading_account_id','instrument','symbol_id','risk_auto','session_auto','direction','order_type','entry_price','exit_price','stop_loss','take_profit','lot_size','risk_amount','risk_percent','pnl','open_pnl','status','result','close_reason','mae','mfe','currency','strategy','session','close_session','opened_at','closed_at','notes','emotions','source','commission','swap'],
  trade_attachments: ['id','user_id','trade_id','file_name','storage_path','content_type','size_bytes','caption','label'],
  exchange_rates: ['id','user_id','quote_currency','base_currency','rate','rate_date','note'],
  work_entries: ['id','user_id','work_date','start_time','end_time','break_minutes','kind','absence_type','shift_name','workplace','note','paid'],
  shopping_types: ['id','user_id','name','preset_key','sort_order'],
  shopping_categories: ['id','user_id','shopping_type_id','name','preset_key','sort_order'],
  shopping_lists: ['id','user_id','name','list_date','store','notes','is_template'],
  shopping_items: ['id','user_id','list_id','name','quantity','unit','type','subtype','category','shopping_type_id','shopping_category_id','note','checked','checked_at','sort_order'],
  work_settings: ['user_id','contract_hours_week','contract_hours_month','daily_overtime_threshold_hours','hourly_wage','currency'],
};

/** Drop keys that are not columns of the live table. Returns removed keys. */
export function pruneRestoreValues(table, values) {
  const allowed = RESTORE_TABLE_COLUMNS[table];
  if (!allowed || !values) return [];
  const keep = new Set(allowed);
  const removed = [];
  for (const key of Object.keys(values)) {
    if (!keep.has(key)) { removed.push(key); delete values[key]; }
  }
  return removed;
}

// ---------------------------------------------------------------------------
// PGRST204 self-healing (v13.3.3).
//
// pruneRestoreValues() above removes keys that are not columns in
// setup.sql, but the LIVE database can still drift from setup.sql (an
// upgrade step not run, a column renamed, PostgREST's schema cache
// stale): PostgREST then rejects the whole restore write with
// PGRST204 "Could not find the '<column>' column of '<table>' in the
// schema cache" even though every payload column is valid on paper.
// Instead of failing the restore, drop exactly the named column from
// the payload(s) and retry, preserving every other value. A
// PostgREST insert/upsert/update is atomic, so a rejected attempt
// wrote nothing and retrying cannot duplicate rows.
//
// Bounds and guards, so this can never loop or lose ownership:
//   * at most PGRST204_MAX_DROPS columns are dropped per write;
//   * each column is dropped at most once;
//   * the error's table must match the table being written;
//   * the named column must actually be present in the payload;
//   * id / user_id are never dropped -- a row without its owner is
//     worse than a failed restore, so that stays a hard failure
//     naming table.column (see sanitizedDbDetail / mapDbError).
// If dropping leaves an update payload empty (every column it was
// going to set is absent live), the write is a no-op success: there
// is literally nothing left to update.

export const PGRST204_MAX_DROPS = 40;
export const PGRST204_PROTECTED_COLUMNS = ['id', 'user_id'];

/**
 * Parse a PostgREST PGRST204 schema-cache error into {table, column},
 * or null when the error is not one. Accepts the standard message
 * (optionally schema-qualified table) with or without the code, but
 * never a different error code.
 */
export function parsePgrst204(error) {
  if (!error || typeof error !== 'object') return null;
  const code = String(error.code || '').trim();
  if (code && code !== 'PGRST204') return null;
  const message = String(error.message || '');
  const match = message.match(
    /could not find the '([a-z_][a-z0-9_]*)' column of '(?:[a-z_][a-z0-9_]*\.)?([a-z_][a-z0-9_]*)' in the schema cache/i,
  ) || message.match(
    /could not find the '([a-z_][a-z0-9_]*)' column/i,
  );
  if (!match) return null;
  return { column: match[1], table: match[2] || null };
}

/**
 * Copy of a payload (single row object, or array of row objects for a
 * bulk insert) with `column` removed from every row that has it.
 * The input is never mutated, so the caller's rows keep the value if
 * the retry ultimately fails. Returns {payload, dropped}.
 */
export function dropRestorePayloadColumn(payload, column) {
  if (Array.isArray(payload)) {
    let dropped = false;
    const next = payload.map((row) => {
      if (!row || typeof row !== 'object'
        || !Object.prototype.hasOwnProperty.call(row, column)) return row;
      dropped = true;
      const copy = { ...row };
      delete copy[column];
      return copy;
    });
    return { payload: dropped ? next : payload, dropped };
  }
  if (payload && typeof payload === 'object'
    && Object.prototype.hasOwnProperty.call(payload, column)) {
    const copy = { ...payload };
    delete copy[column];
    return { payload: copy, dropped: true };
  }
  return { payload, dropped: false };
}

/**
 * Run one restore write with adaptive PGRST204 retry.
 * `run(payload)` performs the write and returns (or resolves to) a
 * Supabase-style {data, error} result; it must build a FRESH query
 * on every call, as Supabase query builders are single-use. A thrown
 * PGRST204-shaped error is treated like a returned one; any other
 * throw propagates. Resolves to {data, error, payload,
 * droppedColumns, attempts}: on success error is null, on final
 * failure error is the last database error (the caller maps it with
 * mapDbError so the user sees the specific table.column).
 */
export async function runWithPgrst204Retry(table, payload, run, {
  maxDrops = PGRST204_MAX_DROPS,
  protectedColumns = PGRST204_PROTECTED_COLUMNS,
} = {}) {
  let current = payload;
  const droppedColumns = [];
  for (;;) {
    // An update whose every column was dropped has nothing to set.
    if (droppedColumns.length > 0 && current
      && typeof current === 'object' && !Array.isArray(current)
      && Object.keys(current).length === 0) {
      return {
        data: null, error: null, payload: current, droppedColumns,
        attempts: droppedColumns.length,
      };
    }
    let result;
    try {
      result = await run(current);
    } catch (thrown) {
      if (!parsePgrst204(thrown)) throw thrown;
      result = { data: null, error: thrown };
    }
    const error = result?.error || null;
    const attempts = droppedColumns.length + 1;
    if (!error) {
      return {
        data: result?.data ?? null, error: null, payload: current,
        droppedColumns, attempts,
      };
    }
    const parsed = parsePgrst204(error);
    if (!parsed
      || (parsed.table && parsed.table !== table)
      || protectedColumns.includes(parsed.column)
      || droppedColumns.includes(parsed.column)
      || droppedColumns.length >= maxDrops) {
      return {
        data: result?.data ?? null, error, payload: current,
        droppedColumns, attempts,
      };
    }
    const { payload: next, dropped } = dropRestorePayloadColumn(
      current, parsed.column);
    if (!dropped) {
      return {
        data: result?.data ?? null, error, payload: current,
        droppedColumns, attempts,
      };
    }
    droppedColumns.push(parsed.column);
    current = next;
  }
}

const normalizeSymbol = (name) => String(name || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Natural unique key for a restore row, or null when unconstrained. */
export function restoreNaturalKey(collectionKey, values) {
  switch (collectionKey) {
    case 'transaction_types':
      return values.system_key ? `system:${values.system_key}` : null;
    case 'subtypes':
      return values.system_key && values.type_id
        ? `system:${values.type_id}:${values.system_key}` : null;
    case 'trading_symbols': {
      const normalized = normalizeSymbol(values.name);
      return normalized ? `symbol:${normalized}` : null;
    }
    case 'exchange_rates':
      return values.base_currency && values.quote_currency && values.rate_date
        ? `fx:${values.base_currency}:${values.quote_currency}:${values.rate_date}` : null;
    case 'shopping_types':
    case 'shopping_categories':
      return values.preset_key ? `preset:${values.preset_key}` : null;
    case 'plan_transaction_links':
      return values.plan_id && values.transaction_id
        ? `link:${values.plan_id}:${values.transaction_id}` : null;
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// CHECK-constraint sanitising (v12.1.2).
//
// Ubuntu has almost no DB CHECK constraints, so a personal backup can
// legitimately contain values Supabase rejects with 23514: account type
// 'savings' (Ubuntu Finance UI) vs accounts_kind_v112_check, trading
// account_type 'Real'/'Cent'/'ECN' (Ubuntu tradingMeta) vs the
// lowercase check list, legacy session labels with a
// hyphen instead of an en dash, 'planned'/'long'/'short' trade aliases,
// negative/zero amounts and prices, out-of-range work/budget numbers,
// unsupported currencies, invalid months, period_end < period_start,
// closed_at < opened_at, absence_unpaid with paid=true, and so on.
// Map/clamp every such value to the Supabase vocabulary instead of
// failing the whole restore. Returns null for the two rows that cannot
// be represented at all (transfer to the same account, FX rate with
// base == quote or rate <= 0); the caller skips those rows.

export const RESTORE_CURRENCIES = ['EUR', 'USD', 'AFN', 'BTC', 'ETH', 'SOL', 'XRP'];
const SESSIONS = ['Sydney', 'Tokyo', 'London', 'New York',
  'Sydney–Tokyo overlap', 'Tokyo–London overlap', 'London–New York overlap',
  'Sydney–New York overlap', 'Off-hours', 'Overlap', 'Other'];

const numOr = (v, fallback = null) => {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const clamp = (v, min, max, fallback = null) => {
  const n = numOr(v, fallback);
  if (n === null) return null;
  return Math.min(max, Math.max(min, n));
};
const atLeast = (v, min, fallback = null) => clamp(v, min, Number.MAX_SAFE_INTEGER, fallback);
// Nullable columns: a negative legacy value means "not recorded", not 0.
const atLeastOrNull = (v) => { const n = numOr(v, null); return n === null || n < 0 ? null : n; };
const intIn = (v, min, max, fallback) => {
  const n = clamp(v, min, max, fallback);
  return n === null ? fallback : Math.round(n);
};
const boolOr = (v, fallback = false) => {
  if (typeof v === 'boolean') return v;
  if (v === 1 || v === '1' || v === 'true') return true;
  if (v === 0 || v === '0' || v === 'false') return false;
  return fallback;
};
const key = (v) => String(v ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
const pick = (v, allowed, aliases, fallback) => {
  const k = key(v);
  if (allowed.includes(k)) return k;
  if (aliases && Object.hasOwn(aliases, k)) return aliases[k];
  return fallback;
};
const currency = (v, fallback) => {
  const c = String(v ?? '').trim().toUpperCase();
  return RESTORE_CURRENCIES.includes(c) ? c : fallback;
};
const validDate = (v) => {
  if (!v) return null;
  const s = String(v).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : s;
};
const validMonth = (v, periodStart) => {
  const s = String(v ?? '').trim();
  if (/^(19|20|21|22)\d{2}-(0[1-9]|1[0-2])$/.test(s)) return s;
  const fromStart = validDate(periodStart);
  return fromStart ? fromStart.slice(0, 7) : null;
};
const validYear = (v, month) => {
  const y = intIn(v, 1900, 2200, null);
  if (y !== null && Number(v) >= 1900 && Number(v) <= 2200) return y;
  return month ? Number(month.slice(0, 4)) : null;
};
function fixPeriod(values) {
  values.period_start = validDate(values.period_start);
  values.period_end = validDate(values.period_end);
  if (values.period_start && values.period_end
    && values.period_end < values.period_start) {
    [values.period_start, values.period_end] = [values.period_end, values.period_start];
  }
}
function sessionLabel(v, fallback) {
  if (v === null || v === undefined || String(v).trim() === '') return fallback;
  const raw = String(v).trim().replace(/\s+/g, ' ');
  const canonical = SESSIONS.find((s) => s.toLowerCase() === raw.toLowerCase());
  if (canonical) return canonical;
  // Hyphen / slash / "and" variants of the overlap labels, legacy names.
  const squashed = raw.toLowerCase().replace(/[-–—/]/g, ' ').replace(/\s+/g, ' ');
  const bySquashed = {
    'sydney tokyo overlap': 'Sydney–Tokyo overlap',
    'tokyo london overlap': 'Tokyo–London overlap',
    'london new york overlap': 'London–New York overlap',
    'sydney new york overlap': 'Sydney–New York overlap',
    'new york': 'New York', ny: 'New York', asia: 'Tokyo', asian: 'Tokyo',
    europe: 'London', european: 'London', us: 'New York', american: 'New York',
    'off hours': 'Off-hours', off: 'Off-hours', closed: 'Off-hours',
    overlap: 'Overlap', other: 'Other',
  };
  return bySquashed[squashed] || fallback;
}

/** Sanitise one restore row (DB column names) for Supabase CHECKs. */
export function sanitizeRestoreRow(collectionKey, values) {
  if (!values || typeof values !== 'object') return values;
  switch (collectionKey) {
    case 'transaction_types':
    case 'subtypes':
      values.sort_order = intIn(values.sort_order, -100000, 100000, 0);
      values.archived = boolOr(values.archived);
      values.is_system = boolOr(values.is_system);
      if (collectionKey === 'subtypes') {
        values.default_direction = pick(values.default_direction,
          ['receive', 'payment'],
          { in: 'receive', credit: 'receive', '+': 'receive', out: 'payment', debit: 'payment', '-': 'payment' },
          'payment');
      }
      break;
    case 'accounts':
      // Ubuntu Finance UI also offers 'savings'; Supabase check does not.
      values.kind = pick(values.kind, ['bank', 'wallet', 'cash', 'crypto', 'other'],
        { savings: 'other', checking: 'bank', current: 'bank', credit: 'other',
          credit_card: 'other', loan: 'other', investment: 'other', trading: 'other',
          e_wallet: 'wallet', ewallet: 'wallet' }, 'bank');
      values.currency = currency(values.currency, 'EUR');
      values.opening_balance = numOr(values.opening_balance, 0);
      values.sort_order = intIn(values.sort_order, -100000, 100000, 0);
      values.archived = boolOr(values.archived);
      values.is_default = boolOr(values.is_default);
      break;
    case 'goals':
      values.target_amount = atLeast(values.target_amount, 0, 0);
      values.current_amount = atLeast(values.current_amount, 0, 0);
      values.currency = currency(values.currency, 'EUR');
      values.deadline = validDate(values.deadline);
      values.status = pick(values.status, ['active', 'completed', 'archived'],
        { complete: 'completed', done: 'completed', achieved: 'completed' }, 'active');
      values.archived = boolOr(values.archived);
      break;
    case 'debts':
      values.direction = pick(values.direction, ['owed_by_me', 'owed_to_me'],
        { owe: 'owed_by_me', i_owe: 'owed_by_me', debt_i_owe: 'owed_by_me',
          owed: 'owed_to_me', owed_me: 'owed_to_me', debt_owed_to_me: 'owed_to_me' },
        'owed_by_me');
      values.kind = values.direction === 'owed_to_me' ? 'owed' : 'owe';
      values.amount = atLeast(values.amount, 0, 0);
      values.paid_amount = atLeast(values.paid_amount, 0, 0);
      values.currency = currency(values.currency, 'EUR');
      values.due_date = validDate(values.due_date);
      values.start_date = validDate(values.start_date);
      values.record_only = boolOr(values.record_only);
      if (!values.status) values.status = 'open';
      break;
    case 'categories':
      values.sort_order = intIn(values.sort_order, -100000, 100000, 0);
      values.archived = boolOr(values.archived);
      break;
    case 'transactions': {
      const amount = numOr(values.amount, 0);
      values.amount = amount === 0 ? 0.01 : Math.abs(amount);
      values.direction = pick(values.direction, ['receive', 'payment'],
        { in: 'receive', credit: 'receive', income: 'receive', '+': 'receive',
          out: 'payment', debit: 'payment', expense: 'payment', '-': 'payment' },
        'payment');
      values.debt_event = pick(values.debt_event, ['', 'opening', 'settlement'],
        { open: 'opening', settle: 'settlement', repayment: 'settlement', none: '' }, '');
      values.currency = currency(values.currency, 'EUR');
      values.occurred_on = validDate(values.occurred_on)
        || new Date().toISOString().slice(0, 10);
      break;
    }
    case 'transfers': {
      if (values.from_account_id && values.from_account_id === values.to_account_id) return null;
      // Exactly one account per side: the money account wins.
      if (values.from_account_id) values.from_trading_account_id = null;
      if (values.to_account_id) values.to_trading_account_id = null;
      if (values.from_trading_account_id
        && values.from_trading_account_id === values.to_trading_account_id) return null;
      const from = numOr(values.from_amount, 0);
      values.from_amount = from === 0 ? 0.01 : Math.abs(from);
      const to = numOr(values.to_amount, null);
      values.to_amount = to !== null && to > 0 ? to : null;
      const rate = numOr(values.rate, null);
      values.rate = rate !== null && rate > 0 ? rate : null;
      values.fee = atLeast(values.fee, 0, 0);
      values.occurred_on = validDate(values.occurred_on)
        || new Date().toISOString().slice(0, 10);
      break;
    }
    case 'budgets':
      values.kind = pick(values.kind,
        ['expense', 'income', 'saving', 'investment', 'debt_repayment', 'trading', 'category', 'monthly', 'yearly'],
        { expenses: 'expense', savings: 'saving', investments: 'investment',
          debt: 'debt_repayment', categories: 'category', month: 'monthly', year: 'yearly' },
        'monthly');
      values.period_type = pick(values.period_type, ['month', 'year', 'custom'],
        { monthly: 'month', yearly: 'year' }, 'month');
      fixPeriod(values);
      values.month = validMonth(values.month, values.period_start);
      values.year = validYear(values.year, values.month);
      values.amount = atLeast(values.amount, 0, 0);
      values.capital_amount = atLeastOrNull(values.capital_amount);
      values.alert_threshold = atLeast(values.alert_threshold, 0, 80);
      values.max_risk_percent = clamp(values.max_risk_percent, 0, 100, null);
      values.daily_loss_limit = atLeastOrNull(values.daily_loss_limit);
      values.weekly_loss_limit = atLeastOrNull(values.weekly_loss_limit);
      values.currency = currency(values.currency, 'EUR');
      values.archived = boolOr(values.archived);
      break;
    case 'plans':
      values.kind = pick(values.kind,
        ['income', 'expense', 'saving', 'investment', 'debt', 'trading', 'monthly', 'yearly'],
        { expenses: 'expense', savings: 'saving', investments: 'investment',
          debt_repayment: 'debt', category: 'monthly', month: 'monthly', year: 'yearly' },
        'monthly');
      values.period_type = pick(values.period_type, ['month', 'year', 'custom'],
        { monthly: 'month', yearly: 'year' }, 'month');
      fixPeriod(values);
      values.month = validMonth(values.month, values.period_start);
      values.year = validYear(values.year, values.month);
      values.planned_amount = atLeast(values.planned_amount, 0, 0);
      values.currency = currency(values.currency, 'EUR');
      values.archived = boolOr(values.archived);
      break;
    case 'trading_accounts':
      // Ubuntu tradingMeta: Real/Demo/Cent/Standard/ECN/Pro/custom text.
      // pick() lowercases first, so 'Cent'/'ECN' keep their real type
      // instead of collapsing to 'other'.
      values.account_type = pick(values.account_type,
        ['real', 'demo', 'cent', 'standard', 'ecn', 'prop', 'other'],
        { pro: 'prop', custom: 'other' },
        'other');
      values.leverage = numOr(values.leverage, 0) > 0
        ? intIn(values.leverage, 1, 100000, 100) : 100;
      values.currency = String(values.currency || 'USD').trim().toUpperCase() || 'USD';
      values.initial_balance = numOr(values.initial_balance, 0);
      values.is_default = boolOr(values.is_default);
      values.archived = boolOr(values.archived);
      // null = automatic; anything but a real yes/no becomes automatic.
      if (typeof values.in_total_balance !== 'boolean') values.in_total_balance = null;
      break;
    case 'trading_cash_movements':
      values.kind = pick(values.kind, ['deposit', 'withdrawal', 'bonus', 'fee', 'adjustment'],
        { in: 'deposit', out: 'withdrawal', withdraw: 'withdrawal', charge: 'fee' },
        'deposit');
      values.amount = numOr(values.amount, 0);
      values.occurred_on = validDate(values.occurred_on)
        || new Date().toISOString().slice(0, 10);
      break;
    case 'trading_symbols': {
      values.name = String(values.name || '').trim() || 'UNKNOWN';
      const contract = numOr(values.contract_size, null);
      values.contract_size = contract !== null && contract > 0 ? contract : 100000;
      const pip = numOr(values.pip_size, null);
      values.pip_size = pip !== null && pip > 0 ? pip : 0.0001;
      values.pip_value_per_lot = atLeastOrNull(values.pip_value_per_lot);
      values.digits = intIn(values.digits, 0, 10, 5);
      const cur = String(values.currency || '').trim().toUpperCase().replace(/[^A-Z]/g, '');
      values.currency = /^[A-Z]{3,10}$/.test(cur) ? cur : 'USD';
      values.sort_order = intIn(values.sort_order, -100000, 100000, 0);
      values.archived = boolOr(values.archived);
      break;
    }
    case 'trades': {
      values.order_type = pick(values.order_type,
        ['buy', 'buy_limit', 'buy_stop', 'sell', 'sell_limit', 'sell_stop'], {},
        null);
      values.direction = pick(values.direction, ['buy', 'sell'],
        { long: 'buy', short: 'sell' },
        values.order_type ? (values.order_type.startsWith('sell') ? 'sell' : 'buy') : 'buy');
      if (!values.order_type) values.order_type = values.direction;
      values.status = pick(values.status, ['pending', 'open', 'closed', 'cancelled'],
        { planned: 'pending', canceled: 'cancelled', cancel: 'cancelled' },
        numOr(values.pnl, null) === null ? 'open' : 'closed');
      values.result = pick(values.result, ['win', 'loss', 'break_even', 'cancel'],
        { won: 'win', lost: 'loss', breakeven: 'break_even', break_even_: 'break_even',
          cancelled: 'cancel', canceled: 'cancel' },
        values.status === 'cancelled' ? 'cancel' : null);
      values.close_reason = pick(values.close_reason,
        ['take_profit', 'stop_loss', 'manual_close'],
        { tp: 'take_profit', sl: 'stop_loss', manual: 'manual_close',
          takeprofit: 'take_profit', stoploss: 'stop_loss' }, null);
      const entry = numOr(values.entry_price, null);
      values.entry_price = entry !== null && entry > 0 ? entry : null;
      for (const col of ['exit_price', 'stop_loss', 'take_profit']) {
        const n = numOr(values[col], null);
        values[col] = n === null ? null : Math.abs(n);
      }
      const lot = numOr(values.lot_size, null);
      values.lot_size = lot !== null && lot > 0 ? lot : 0.01;
      values.risk_amount = atLeastOrNull(values.risk_amount);
      values.risk_percent = atLeastOrNull(values.risk_percent);
      values.mae = atLeastOrNull(values.mae);
      values.mfe = atLeastOrNull(values.mfe);
      values.pnl = numOr(values.pnl, null);
      values.open_pnl = numOr(values.open_pnl, null);
      values.commission = numOr(values.commission, null);
      values.swap = numOr(values.swap, null);
      values.session = sessionLabel(values.session, 'Other');
      values.close_session = sessionLabel(values.close_session, null);
      values.currency = String(values.currency || 'USD').trim().toUpperCase() || 'USD';
      values.risk_auto = boolOr(values.risk_auto, true);
      values.session_auto = boolOr(values.session_auto, true);
      const opened = values.opened_at ? Date.parse(values.opened_at) : NaN;
      const closed = values.closed_at ? Date.parse(values.closed_at) : NaN;
      if (Number.isNaN(opened)) values.opened_at = null;
      if (Number.isNaN(closed)) values.closed_at = null;
      if (!Number.isNaN(opened) && !Number.isNaN(closed) && closed < opened) {
        [values.opened_at, values.closed_at] = [values.closed_at, values.opened_at];
      }
      break;
    }
    case 'trade_attachments':
      values.size_bytes = intIn(values.size_bytes, 0, 15728640, 0);
      break;
    case 'exchange_rates': {
      values.base_currency = currency(values.base_currency, null);
      values.quote_currency = currency(values.quote_currency, null);
      const rate = numOr(values.rate, null);
      if (!values.base_currency || !values.quote_currency
        || values.base_currency === values.quote_currency
        || rate === null || rate <= 0) return null;
      values.rate = rate;
      values.rate_date = validDate(values.rate_date)
        || new Date().toISOString().slice(0, 10);
      break;
    }
    case 'work_entries':
      values.kind = pick(values.kind,
        ['work', 'holiday_public', 'holiday_personal', 'absence_sick',
          'absence_vacation', 'absence_unpaid', 'absence_other'],
        { shift: 'work', holiday: 'holiday_public', absence: 'absence_other',
          sick: 'absence_sick', vacation: 'absence_vacation', unpaid: 'absence_unpaid' },
        'work');
      values.break_minutes = intIn(values.break_minutes, 0, 1440, 0);
      values.paid = values.kind === 'absence_unpaid' ? false : boolOr(values.paid, true);
      values.work_date = validDate(values.work_date)
        || new Date().toISOString().slice(0, 10);
      break;
    case 'shopping_types':
      values.name = String(values.name || '').trim() || 'Shopping type';
      values.preset_key = String(values.preset_key || '').trim() || null;
      values.sort_order = intIn(values.sort_order, -100000, 100000, 0);
      break;
    case 'shopping_categories':
      // A category whose type is not in the backup cannot be restored.
      if (!values.shopping_type_id) return null;
      values.name = String(values.name || '').trim() || 'Shopping category';
      values.preset_key = String(values.preset_key || '').trim() || null;
      values.sort_order = intIn(values.sort_order, -100000, 100000, 0);
      break;
    case 'shopping_lists':
      values.name = String(values.name || '').trim() || 'Shopping list';
      values.list_date = validDate(values.list_date);
      values.store = String(values.store || '');
      values.notes = String(values.notes || '');
      // Templates (v13.5.0); older backups have no flag -> regular list.
      values.is_template = boolOr(values.is_template) || boolOr(values.template);
      break;
    case 'shopping_items': {
      // An item whose list is not in the backup cannot be restored.
      if (!values.list_id) return null;
      values.name = String(values.name || '').trim() || 'Item';
      const qty = numOr(values.quantity, 1);
      values.quantity = qty > 0 ? Math.min(qty, 1000000) : 1;
      values.unit = String(values.unit || '');
      // Editable type/subtype (v13.5.0, free text incl. custom
      // values); older backups simply restore them empty.
      values.type = String(values.type || values.item_type || '').trim().slice(0, 100);
      values.subtype = String(values.subtype || '').trim().slice(0, 100);
      values.category = String(values.category || '');
      values.note = String(values.note || '');
      values.checked = boolOr(values.checked);
      // checked_at must be a real timestamp, and only when checked
      // (the table CHECK enforces the same rule).
      const checkedAt = values.checked_at ? Date.parse(values.checked_at) : NaN;
      values.checked_at = values.checked && !Number.isNaN(checkedAt)
        ? new Date(checkedAt).toISOString() : null;
      values.sort_order = intIn(values.sort_order, -100000, 100000, 0);
      break;
    }
    case 'work_settings':
      values.contract_hours_week = clamp(values.contract_hours_week, 0, 168, 40);
      values.contract_hours_month = clamp(values.contract_hours_month, 0, 744, 173.33);
      values.daily_overtime_threshold_hours = clamp(
        values.daily_overtime_threshold_hours, 0, 24, 8);
      values.hourly_wage = atLeastOrNull(values.hourly_wage);
      values.currency = currency(values.currency, 'EUR');
      break;
    default:
      break;
  }
  return values;
}

/**
 * Sanitised DB error detail safe to show the restoring user: SQLSTATE,
 * relation and constraint/column names only. PostgREST `details` (the
 * failing row, i.e. the user's own financial data) is never included.
 */
export function sanitizedDbDetail(error) {
  if (!error) return '';
  const code = String(error.code || '').trim();
  const message = String(error.message || '');
  const parts = [];
  if (/^\d{5}$/.test(code) || /^PGRST\d+$/.test(code)) parts.push(code);
  // A PGRST204 that survived adaptive retry names its table.column
  // exactly, so the final failure is specific, never generic.
  const pgrst204 = parsePgrst204(error);
  if (pgrst204?.table && pgrst204?.column) {
    parts.push(`${pgrst204.table}.${pgrst204.column}`);
    return parts.join(', ');
  }
  const relation = message.match(/relation "([a-z0-9_]+)"/i)?.[1]
    || message.match(/table "([a-z0-9_]+)"/i)?.[1]
    || message.match(/find the table '(?:[a-z0-9_]+\.)?([a-z0-9_]+)'/i)?.[1]
    || message.match(/'[a-z0-9_]+' column of '([a-z0-9_]+)'/i)?.[1];
  const constraint = message.match(/constraint "([a-z0-9_]+)"/i)?.[1];
  const column = message.match(/column "([a-z0-9_]+)"/i)?.[1]
    || message.match(/find the '([a-z0-9_]+)' column/i)?.[1];
  if (relation && column) parts.push(`${relation}.${column}`);
  else if (relation) parts.push(`table ${relation}`);
  else if (column) parts.push(`column ${column}`);
  if (constraint) parts.push(`constraint ${constraint}`);
  return parts.join(', ');
}
