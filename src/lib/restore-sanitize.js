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
  transaction_types: { archived: false, sort_order: 0, color: '#35a2f5', icon: '', is_system: false },
  subtypes: { archived: false, sort_order: 0, color: '#35a2f5', icon: '', is_system: false },
  accounts: { currency: 'EUR', opening_balance: 0, archived: false, color: '#35a2f5', icon: '', notes: '', sort_order: 0, is_default: false },
  goals: { currency: 'EUR', status: 'active', current_amount: 0, notes: '', color: '#35a2f5', icon: '', archived: false },
  debts: { currency: 'EUR', status: 'open', paid_amount: 0, notes: '', record_only: false },
  categories: { archived: false, color: '#35a2f5', icon: '', sort_order: 0 },
  transactions: { currency: 'EUR', direction: 'payment', description: '', notes: '', note: '', debt_event: '' },
  transfers: { fee: 0, description: '' },
  budgets: { currency: 'EUR', alert_threshold: 80, archived: false, notes: '' },
  plans: { currency: 'EUR', archived: false, notes: '' },
  trading_accounts: { broker_name: '', account_number: '', account_type: 'real', platform: '', server_name: '', currency: 'USD', leverage: 100, initial_balance: 0, notes: '', is_default: false, archived: false },
  trading_cash_movements: { kind: 'deposit', note: '' },
  trading_symbols: { contract_size: 100000, pip_size: 0.0001, digits: 5, currency: 'USD', archived: false, sort_order: 0 },
  trades: { status: 'closed', currency: 'USD', risk_auto: true, session_auto: true, emotions: '', source: 'manual' },
  exchange_rates: { note: '' },
  work_entries: { break_minutes: 0, kind: 'work', paid: true },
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
    case 'plan_transaction_links':
      return values.plan_id && values.transaction_id
        ? `link:${values.plan_id}:${values.transaction_id}` : null;
    default:
      return null;
  }
}
