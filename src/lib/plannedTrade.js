/* Trade planner: an order saved as open or closed (v14.13.0). */
import { parseNumber } from '../numeric.js';

/** Exit price that goes with how the trade closed; '' = the user types it. */
export function plannedExit(reason, { takeProfit, stopLoss }) {
  const price = reason === 'take_profit' ? takeProfit : reason === 'stop_loss' ? stopLoss : '';
  return parseNumber(price) > 0 ? String(price) : '';
}

/** Profit (+) or loss (-) in the symbol's currency; null when incomplete. */
export function plannedPnl({ entry, exit, lots, contractSize, direction }) {
  const from = parseNumber(entry);
  const to = parseNumber(exit);
  if (!(from > 0) || !(to > 0) || !(lots > 0) || !(contractSize > 0)) return null;
  return (direction === 'sell' ? from - to : to - from) * lots * contractSize;
}

/** What is missing before an open or closed order can be saved, or ''. */
export function plannedTradeError({ status, openedAt, closedAt, exit, pnl }) {
  if (status === 'pending') return '';
  if (!openedAt) return 'Enter when the trade was opened.';
  if (status === 'open') return '';
  if (!closedAt) return 'Enter when the trade was closed.';
  if (closedAt < openedAt) return 'The close time cannot be before the open time.';
  if (!(parseNumber(exit) > 0)) return 'Enter the exit price of the closed trade.';
  if (!Number.isFinite(parseNumber(pnl))) return 'Enter the profit or loss of the closed trade.';
  return '';
}
