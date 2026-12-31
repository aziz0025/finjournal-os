/* v14.25.0: money between bank accounts and trading accounts.
 *
 * A transfer is one row. Each side is a money account or a trading
 * account; the trading side is read here as a deposit / withdrawal, so
 * both balances can never drift apart. */
import { countsInTotal, sameId } from './compute.js';

const num = (v) => Number(v) || 0;

/** Account choices of a form use one value: 'trading:<id>' = trading. */
export const TRADING_KEY = `${'trading'}:`;
export const tradingKey = (id) => `${TRADING_KEY}${id}`;
export const tradingIdOf = (key) => (String(key ?? '').startsWith(TRADING_KEY)
  ? String(key).slice(TRADING_KEY.length) : null);
/** The form value of one side ('from' / 'to') of a transfer. */
export const sideKey = (transfer, side) => {
  const from = side === 'from';
  const id = from ? transfer?.from_trading_account_id : transfer?.to_trading_account_id;
  return id ? tradingKey(id) : (from ? transfer?.from_account_id : transfer?.to_account_id) || '';
};

const nameOf = (account) => [account?.broker_name, account?.account_number]
  .map((p) => String(p ?? '').trim()).filter(Boolean).join(' · ') || 'Trading account';

/** Adds currency, name and "in the total?" of the trading sides. */
export function withTradingSides(transfers, tradingAccounts, visible = true) {
  const byId = new Map(tradingAccounts.map((a) => [String(a.id), a]));
  return transfers.map((transfer) => {
    const out = { ...transfer };
    for (const side of ['from', 'to']) {
      const id = side === 'from' ? transfer.from_trading_account_id : transfer.to_trading_account_id;
      if (!id) continue;
      const account = byId.get(String(id));
      out[`${side}_currency`] = account?.currency || null;
      out[`${side}_account_name`] = nameOf(account);
      out[`${side}_in_total`] = Boolean(visible && account && countsInTotal(account));
    }
    return out;
  });
}

/** Deposits / withdrawals (and fees) that transfers mean for trading accounts. */
export function transferMovements(transfers) {
  const out = [];
  for (const t of transfers) {
    const base = {
      transfer_id: t.id, date: t.date, note: t.description || '', created_at: t.created_at,
    };
    if (t.to_trading_account_id) {
      out.push({
        ...base, id: `transfer-in-${t.id}`, trading_account_id: t.to_trading_account_id,
        kind: 'deposit', amount: num(t.to_amount ?? t.amount),
        other_key: sideKey(t, 'from'), other_amount: num(t.amount),
      });
    }
    if (t.from_trading_account_id) {
      out.push({
        ...base, id: `transfer-out-${t.id}`, trading_account_id: t.from_trading_account_id,
        kind: 'withdrawal', amount: num(t.amount),
        other_key: sideKey(t, 'to'), other_amount: num(t.to_amount ?? t.amount),
      });
      if (num(t.fee) > 0) {
        out.push({
          ...base, id: `transfer-fee-${t.id}`, trading_account_id: t.from_trading_account_id,
          kind: 'fee', amount: num(t.fee), other_key: sideKey(t, 'to'), transfer_fee: true,
        });
      }
    }
  }
  return out;
}

/** Dated balance changes of one trading account, for the balance history. */
export function tradingBalanceEvents(account, movements, trades, { statusOf, dateOf }) {
  const events = [];
  for (const m of movements) {
    if (!sameId(m.trading_account_id, account.id)) continue;
    const sign = ['withdrawal', 'fee'].includes(m.kind) ? -1 : 1;
    events.push({ date: m.date, amount: sign * num(m.amount) });
  }
  for (const t of trades) {
    if (!sameId(t.trading_account_id, account.id) || statusOf(t) !== 'closed') continue;
    if (t.profit_loss === null || t.profit_loss === undefined) continue;
    events.push({ date: dateOf(t), amount: num(t.profit_loss) + num(t.commission) + num(t.swap) });
  }
  return events.filter((e) => e.amount);
}
