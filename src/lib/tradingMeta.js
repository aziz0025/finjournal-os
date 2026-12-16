/**
 * Shared trading vocabulary (v9.1): manual trading accounts, order
 * types and the pending/open/closed/cancelled lifecycle. Pure helpers
 * only — no API, no React — so they are unit-tested directly.
 * Everything here is a manual record: there is no broker/MetaTrader
 * connection, and no trading password is ever asked for or stored.
 */

export const ORDER_TYPES = [
  ['buy', 'Buy'],
  ['buy_limit', 'Buy Limit'],
  ['buy_stop', 'Buy Stop'],
  ['sell', 'Sell'],
  ['sell_limit', 'Sell Limit'],
  ['sell_stop', 'Sell Stop'],
];
export const ORDER_TYPE_VALUES = ORDER_TYPES.map(([v]) => v);
export const ORDER_TYPE_GROUPS = [
  ['Buy', ORDER_TYPES.filter(([v]) => v.startsWith('buy'))],
  ['Sell', ORDER_TYPES.filter(([v]) => v.startsWith('sell'))],
];
export const orderTypeLabel = (v) =>
  ORDER_TYPES.find(([value]) => value === v)?.[1]
  || (v ? String(v).replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : 'Buy');

/** Direction is derived from the order type, never chosen separately. */
export const directionOfOrderType = (orderType) =>
  (String(orderType || '').toLowerCase().startsWith('sell') ? 'sell' : 'buy');

/** A trade's order type; older trades only carry direction. */
export function orderTypeOf(trade) {
  const ot = String(trade?.order_type || '').toLowerCase();
  if (ORDER_TYPE_VALUES.includes(ot)) return ot;
  return String(trade?.direction || '').toLowerCase() === 'sell' ? 'sell' : 'buy';
}

export const TRADE_STATUSES = [
  ['pending', 'Pending'],
  ['open', 'Open'],
  ['closed', 'Closed'],
  ['cancelled', 'Cancelled'],
];
export const TRADE_STATUS_VALUES = TRADE_STATUSES.map(([v]) => v);
export const statusLabel = (v) =>
  TRADE_STATUSES.find(([value]) => value === v)?.[1]
  || (v ? String(v)[0].toUpperCase() + String(v).slice(1) : 'Open');

/**
 * Explicit status wins; the v9 'planned' status is today's 'pending';
 * older trades derive status from exit/PnL.
 */
export function tradeStatusOf(trade) {
  const status = String(trade?.status || '').toLowerCase();
  if (status === 'planned') return 'pending';
  if (TRADE_STATUS_VALUES.includes(status)) return status;
  return (trade?.closed_at || trade?.exit_price != null || (trade?.profit_loss ?? trade?.pnl) != null)
    ? 'closed' : 'open';
}

export const MOVEMENT_KINDS = [
  ['deposit', 'Deposit'],
  ['withdrawal', 'Withdrawal'],
  ['bonus', 'Bonus'],
  ['fee', 'Fee'],
  ['adjustment', 'Adjustment'],
];
export const movementKindLabel = (v) =>
  MOVEMENT_KINDS.find(([value]) => value === v)?.[1]
  || (v ? String(v)[0].toUpperCase() + String(v).slice(1) : 'Movement');
/**
 * Signed effect of a movement on the balance. Amounts are stored as
 * magnitudes for deposit/withdrawal/bonus/fee; an adjustment keeps
 * its own sign.
 */
export function movementSignedAmount(movement) {
  const amount = Number(movement?.amount) || 0;
  switch (String(movement?.kind || '').toLowerCase()) {
    case 'withdrawal':
    case 'fee':
      return -Math.abs(amount);
    case 'adjustment':
      return amount;
    default:
      return Math.abs(amount);
  }
}

export const ACCOUNT_TYPES = ['Real', 'Demo', 'Cent', 'Standard', 'ECN', 'Pro'];
export const ACCOUNT_PLATFORMS = ['MT5', 'MT4', 'Other'];
export const LEVERAGE_PRESETS = [1, 2, 5, 10, 20, 25, 30, 50, 100, 200, 300, 400, 500, 1000, 2000];
export const fmtLeverage = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? `1:${n}` : '—';
};

/** "Broker · 123456" (either part may be missing). */
export function accountLabel(account) {
  if (!account) return '';
  const parts = [account.broker_name, account.account_number]
    .map((p) => (p == null ? '' : String(p).trim())).filter(Boolean);
  return parts.join(' · ') || `Account ${account.id ?? ''}`.trim();
}

/** The explicit default account (else first active). Labelling/planner
 *  use only — the trade form never preselects a real account (v11.1). */
export function defaultAccount(accounts) {
  const list = accounts || [];
  return list.find((a) => a.is_default && !a.archived)
    || list.find((a) => !a.archived)
    || list.find((a) => a.is_default)
    || list[0]
    || null;
}

/**
 * Growth is a percent value from the API (12.5 means +12.50%), not a
 * 0–1 fraction, so it is formatted directly instead of via fmtPct.
 */
export function fmtGrowthPct(value) {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  const v = Math.round(n * 100) === 0 ? 0 : n;
  return `${v > 0 ? '+' : ''}${v.toFixed(2)}%`;
}

export const TRADE_RESULTS = [
  ['win', 'Win'],
  ['loss', 'Loss'],
  ['break_even', 'Break-even'],
  ['cancel', 'Cancel'],
];
export const resultLabel = (v) =>
  TRADE_RESULTS.find(([value]) => value === v)?.[1] || '';
/** Result implied by status/PnL: cancelled -> cancel, closed by PnL sign. */
export function derivedResult(trade) {
  const status = tradeStatusOf(trade);
  if (status === 'cancelled') return 'cancel';
  if (status !== 'closed') return null;
  const pnl = Number((trade?.profit_loss ?? trade?.pnl));
  if ((trade?.profit_loss ?? trade?.pnl) == null || !Number.isFinite(pnl)) return null;
  return pnl > 0 ? 'win' : pnl < 0 ? 'loss' : 'break_even';
}
/** Server result wins; otherwise derive (legacy trades have no result). */
export function resultOf(trade) {
  const r = String(trade?.result || '').toLowerCase();
  if (TRADE_RESULTS.some(([v]) => v === r)) return r;
  return derivedResult(trade);
}

/**
 * How a closed trade closed — separate from its result. A Manual
 * Close can still be a Win, Loss or Break-even; Take Profit / Stop
 * Loss describe the exit trigger, not the PnL sign. Only closed
 * trades carry a close reason (null otherwise).
 */
export const CLOSE_REASONS = [
  ['take_profit', 'Take Profit'],
  ['stop_loss', 'Stop Loss'],
  ['manual_close', 'Manual Close'],
];
export const CLOSE_REASON_VALUES = CLOSE_REASONS.map(([v]) => v);
export const closeReasonLabel = (v) =>
  CLOSE_REASONS.find(([value]) => value === v)?.[1] || '';
export const isCloseReason = (v) => CLOSE_REASON_VALUES.includes(v);

/**
 * Journal result-filter options. Manual Close is not a result, but
 * filtering by it is natural, so it rides the same select and is
 * sent as result=manual_close (the backend maps it to close_reason).
 */
export const RESULT_FILTERS = [...TRADE_RESULTS, ['manual_close', 'Manual Close']];

/**
 * Close reason implied by the exit price for legacy trades recorded
 * before close_reason existed: an exit exactly at the take-profit /
 * stop-loss level. Anything else is unknown (null) — never guess
 * Manual Close for a trade nobody labelled.
 */
export function derivedCloseReason(trade) {
  if (tradeStatusOf(trade) !== 'closed') return null;
  const exit = Number(trade?.exit_price);
  if (trade?.exit_price == null || !Number.isFinite(exit)) return null;
  const atLevel = (level) => {
    const n = Number(level);
    return level != null && Number.isFinite(n)
      && Math.abs(exit - n) <= Math.max(1e-9, Math.abs(n) * 1e-9);
  };
  if (atLevel(trade?.take_profit)) return 'take_profit';
  if (atLevel(trade?.stop_loss)) return 'stop_loss';
  return null;
}

/** Stored close_reason wins (closed trades only); otherwise derive. */
export function closeReasonOf(trade) {
  if (tradeStatusOf(trade) !== 'closed') return null;
  const r = String(trade?.close_reason || '').toLowerCase();
  if (isCloseReason(r)) return r;
  return derivedCloseReason(trade);
}

/** "Manual Close · Win" — close reason and result together. */
export function closeResultLabel(trade) {
  const parts = [closeReasonLabel(closeReasonOf(trade)), resultLabel(resultOf(trade))]
    .filter(Boolean);
  return parts.join(' · ');
}

/**
 * Does a trade match the journal result filter? Manual Close matches
 * on close_reason; every other value matches on result.
 */
export function matchesResultFilter(trade, filter) {
  if (!filter) return true;
  if (filter === 'manual_close') return closeReasonOf(trade) === 'manual_close';
  return resultOf(trade) === filter;
}

/** Close-reason counts derived from a trades list (closed trades). */
export function closeReasonCountsFromTrades(trades) {
  const counts = { take_profit: 0, stop_loss: 0, manual_close: 0 };
  for (const t of trades || []) {
    const reason = closeReasonOf(t);
    if (reason) counts[reason] += 1;
  }
  return counts;
}

/**
 * Analytics close-reason counts: the backend's close_reason_counts
 * when present, otherwise derived from the trades already loaded.
 */
export function closeReasonCountsOf(analytics, trades) {
  const raw = analytics?.close_reason_counts;
  if (raw && typeof raw === 'object'
    && CLOSE_REASON_VALUES.some((v) => raw[v] !== undefined && raw[v] !== null)) {
    return {
      take_profit: Number(raw.take_profit) || 0,
      stop_loss: Number(raw.stop_loss) || 0,
      manual_close: Number(raw.manual_close) || 0,
    };
  }
  return closeReasonCountsFromTrades(trades);
}
