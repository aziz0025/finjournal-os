/* Demo / mock mode (v11.1): ?demo=1 in the URL (or localStorage fj-demo=1)
   loads sample data locally — no Supabase account, nothing is sent anywhere.
   Used for screenshots and trying the interface. Writes are kept in memory
   only by the caller (reload() is a no-op in demo mode). */
export const isDemo = () => {
  try {
    return new URLSearchParams(window.location.search).has('demo')
      || window.localStorage.getItem('fj-demo') === '1';
  } catch { return false; }
};

const uid = (n) => `demo-${n}`;
const now = new Date();
const ym = (offset) => {
  const d = new Date(now.getFullYear(), now.getMonth() + offset, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
const day = (offset, d) => `${ym(offset)}-${String(d).padStart(2, '0')}`;

export function demoProfile() {
  return {
    id: uid('user'), email: 'demo@example.com', name: 'Demo User', role: 'admin',
    status: 'approved', base_currency: 'EUR', timezone: 'Europe/Berlin',
    modules: { finance: true, budgets: true, planning: true, work: true, trading: true, ai: true, reports: true },
  };
}

export function demoData() {
  const types = [
    ['income', 'Income'], ['expenses', 'Expenses'], ['saving', 'Saving'],
    ['debt', 'Debt'], ['transfer', 'Transfer'],
  ].map(([system_key, name], i) => ({ id: uid(`type-${system_key}`), system_key, name, sort_order: i, archived: false }));
  const subs = [
    ['income', 'Fixed', 'receive'], ['income', 'Variable', 'receive'],
    ['expenses', 'Needed', 'payment'], ['expenses', 'Wanted', 'payment'],
    ['saving', 'Fixed', 'payment'], ['saving', 'Variable', 'payment'],
    ['debt', 'Debt I Owe', 'receive'], ['debt', 'Debt Owed To Me', 'payment'],
    ['transfer', 'Internal Transfer', 'payment'],
  ].map(([key, name, default_direction], i) => ({
    id: uid(`sub-${i}`), type_id: uid(`type-${key}`), name, default_direction, sort_order: i, archived: false,
  }));
  const sub = (name) => subs.find((s) => s.name === name);
  const categories = ['Salary', 'Rent', 'Groceries', 'Transport', 'Eating out'].map((name, i) => ({
    id: uid(`cat-${i}`), name, archived: false,
    subtype_id: sub(name === 'Salary' ? 'Fixed' : name === 'Eating out' ? 'Wanted' : 'Needed').id,
  }));
  const accounts = [
    { id: uid('acc-1'), name: 'Main bank', kind: 'bank', currency: 'EUR', opening_balance: 4200, archived: false },
    { id: uid('acc-2'), name: 'Cash', kind: 'cash', currency: 'EUR', opening_balance: 180, archived: false },
    { id: uid('acc-3'), name: 'USD wallet', kind: 'wallet', currency: 'USD', opening_balance: 650, archived: false },
  ];
  const tx = (i, offset, d, typeKey, subName, amount, direction, note, account = accounts[0], currency = 'EUR') => ({
    id: uid(`tx-${i}`), account_id: account.id, type_id: uid(`type-${typeKey}`),
    subtype_id: sub(subName).id, category_id: null, goal_id: null, debt_id: null,
    amount, currency, direction, occurred_on: day(offset, d), note,
  });
  const transactions = [];
  let n = 0;
  for (const off of [-5, -4, -3, -2, -1, 0]) {
    transactions.push(tx(n++, off, 1, 'income', 'Fixed', 2850, 'receive', 'Salary'));
    transactions.push(tx(n++, off, 3, 'expenses', 'Needed', 820, 'payment', 'Rent'));
    transactions.push(tx(n++, off, 6, 'expenses', 'Needed', 310 + (off + 5) * 18, 'payment', 'Groceries'));
    transactions.push(tx(n++, off, 9, 'expenses', 'Wanted', 95 + (off + 5) * 7, 'payment', 'Eating out'));
    transactions.push(tx(n++, off, 12, 'saving', 'Fixed', 400, 'payment', 'Monthly saving'));
    transactions.push(tx(n++, off, 15, 'expenses', 'Needed', 74, 'payment', 'Transport'));
  }
  transactions.push(tx(n++, 0, 4, 'debt', 'Debt I Owe', 50, 'receive', 'Received — to repay'));
  transactions.push(tx(n++, 0, 18, 'debt', 'Debt I Owe', 20, 'payment', 'Part repayment'));
  transactions.sort((a, b) => b.occurred_on.localeCompare(a.occurred_on));

  const trading_accounts = [{
    id: uid('ta-1'), broker_name: 'Demo Broker', account_number: '100245',
    account_type: 'real', platform: 'MT5', server_name: '', currency: 'USD', leverage: 100,
    initial_balance: 0, notes: '',
    is_default: true, archived: false,
  }];
  const trading_cash_movements = [
    { id: uid('mv-1'), trading_account_id: uid('ta-1'), kind: 'deposit', amount: 2000, currency: 'USD', occurred_on: day(-2, 2), note: 'Initial deposit' },
    { id: uid('mv-2'), trading_account_id: uid('ta-1'), kind: 'withdrawal', amount: 150, currency: 'USD', occurred_on: day(0, 10), note: 'Withdrawal' },
  ];
  const trade = (i, order_type, status, instrument, entry, sl, tp, exit, pnl, opened, closed, result, close_reason, session, strategy) => ({
    id: uid(`trade-${i}`), trading_account_id: uid('ta-1'), instrument, order_type,
    direction: order_type.startsWith('sell') ? 'sell' : 'buy', status,
    entry_price: entry, stop_loss: sl, take_profit: tp, exit_price: exit,
    lot_size: 0.05, risk_amount: 25, risk_percent: 1, pnl, currency: 'USD',
    opened_at: opened, closed_at: closed, result, close_reason, session, strategy,
    notes: '', emotion_before: 'Calm', emotion_during: '', emotion_after: '', mistakes: '', lessons: '',
  });
  const trades = [
    trade(1, 'buy', 'closed', 'XAUUSD', 2380.5, 2375.5, 2390.5, 2390.5, 50, `${day(-1, 8)}T10:15:00`, `${day(-1, 8)}T14:40:00`, 'win', 'take_profit', 'London', 'Trend pullback'),
    trade(2, 'sell_limit', 'closed', 'EURUSD', 1.086, 1.089, 1.08, 1.089, -15, `${day(-1, 12)}T15:05:00`, `${day(-1, 12)}T17:20:00`, 'loss', 'stop_loss', 'London–New York overlap', 'Range fade'),
    trade(3, 'buy_stop', 'closed', 'XAUUSD', 2412, 2407, 2422, 2417, 25, `${day(0, 5)}T09:30:00`, `${day(0, 5)}T12:10:00`, 'win', 'manual_close', 'London', 'Breakout'),
    trade(4, 'sell', 'open', 'GBPUSD', 1.272, 1.276, 1.264, null, null, `${day(0, 14)}T16:00:00`, null, null, null, 'New York', 'Trend pullback'),
    trade(5, 'buy_limit', 'pending', 'XAUUSD', 2395, 2390, 2405, null, null, `${day(0, 16)}T10:00:00`, null, null, null, 'London', 'Support bounce'),
    trade(6, 'sell_stop', 'cancelled', 'EURUSD', 1.078, 1.081, 1.072, null, null, `${day(0, 7)}T11:00:00`, null, 'cancel', null, 'London', 'Breakout'),
  ];
  return {
    accounts, transaction_types: types, subtypes: subs, categories,
    goals: [{ id: uid('goal-1'), name: 'Emergency fund', target_amount: 6000, currency: 'EUR', deadline: day(8, 1), status: 'active' }],
    debts: [{ id: uid('debt-1'), name: 'Personal loan', counterparty: 'Friend', kind: 'owe', amount: 50, currency: 'EUR', due_date: day(1, 1), status: 'open' }],
    transactions,
    transfers: [{ id: uid('tr-1'), from_account_id: accounts[0].id, to_account_id: accounts[1].id, from_amount: 100, to_amount: 100, rate: 1, occurred_on: day(0, 2), note: 'Cash top-up' }],
    budgets: [
      { id: uid('bud-1'), name: 'Groceries', kind: 'expenses', period_type: 'monthly', period_start: day(0, 1), period_end: day(0, 28), amount: 450, currency: 'EUR', type_id: uid('type-expenses'), subtype_id: sub('Needed').id, category_id: null, account_id: null, goal_id: null, debt_id: null, alert_threshold: 80, archived: false },
      { id: uid('bud-2'), name: 'Eating out', kind: 'expenses', period_type: 'monthly', period_start: day(0, 1), period_end: day(0, 28), amount: 150, currency: 'EUR', type_id: uid('type-expenses'), subtype_id: sub('Wanted').id, category_id: null, account_id: null, goal_id: null, debt_id: null, alert_threshold: 80, archived: false },
    ],
    plans: [{ id: uid('plan-1'), name: 'Saving plan', kind: 'saving', period_type: 'monthly', period_start: day(0, 1), period_end: day(0, 28), planned_amount: 400, currency: 'EUR', type_id: uid('type-saving'), subtype_id: null, category_id: null, account_id: null, goal_id: null, debt_id: null, archived: false }],
    plan_links: [],
    work_settings: { contract_hours_week: 40, hourly_wage: 18, currency: 'EUR' },
    work_entries: [2, 3, 4, 5, 6, 9, 10, 11].map((d, i) => ({
      id: uid(`work-${i}`), work_date: day(0, d), start_time: '08:00', end_time: '16:30',
      break_minutes: 30, kind: 'shift', absence_type: null, shift_name: 'Day', workplace: 'Office', note: '',
    })),
    trading_accounts, trading_cash_movements,
    trading_symbols: [
      { id: uid('sym-1'), name: 'XAUUSD', contract_size: 100, pip_size: 0.1, pip_value_per_lot: 10, digits: 2, currency: 'USD', archived: false, sort_order: 0 },
      { id: uid('sym-2'), name: 'EURUSD', contract_size: 100000, pip_size: 0.0001, pip_value_per_lot: 10, digits: 5, currency: 'USD', archived: false, sort_order: 1 },
      { id: uid('sym-3'), name: 'GBPUSD', contract_size: 100000, pip_size: 0.0001, pip_value_per_lot: 10, digits: 5, currency: 'USD', archived: false, sort_order: 2 },
    ],
    trades, trade_attachments: [],
    exchange_rates: [{ id: uid('fx-1'), base_currency: 'EUR', quote_currency: 'USD', rate: 1.0867, rate_date: day(0, 1) }],
    missing_tables: [],
  };
}
