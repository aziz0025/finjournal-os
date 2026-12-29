// cTrader Open API: reads one user's own accounts and turns positions
// into journal trades. No network code here, so it can be tested.
//
// READ-ONLY BY DESIGN. The list T below is everything this app can ask
// for. There is no message that opens, changes or closes a position,
// and the user's permission itself is "accounts" (view only).
// Messages: https://github.com/spotware/openapi-proto-messages

export const T = {
  appAuth: 2100, accountAuth: 2102, accounts: 2149,
  assets: 2112, symbols: 2114, symbolById: 2116, conversion: 2118,
  trader: 2121, positions: 2124, deals: 2133, bars: 2137,
  dealsByPosition: 2179, ordersByPosition: 2183, openPnl: 2187,
} as const;
/** At most 5 a second are allowed for these. */
export const HISTORICAL = new Set<number>([T.deals, T.bars, T.dealsByPosition, T.ordersByPosition]);

// deno-lint-ignore no-explicit-any
type Msg = Record<string, any>;
export type Call = (type: number, payload: Msg) => Promise<Msg>;

/** For a run that looks again and again: what never changes meanwhile is
 *  asked once, and the history of a position only after a change. */
export function remember(call: Call): Call {
  const fixed = new Set<number>([T.trader, T.assets, T.symbols, T.symbolById, T.conversion, T.bars]);
  const history = new Set<number>([T.dealsByPosition, T.ordersByPosition]);
  const kept = new Map<string, Msg>();
  let before = "";
  return async (type, payload) => {
    if (!fixed.has(type) && !history.has(type)) {
      const answer = await call(type, payload);
      if (type === T.positions && JSON.stringify(answer) !== before) {
        before = JSON.stringify(answer);
        for (const k of kept.keys()) if (history.has(Number(k.split(" ")[0]))) kept.delete(k);
      }
      return answer;
    }
    const { fromTimestamp: _f, toTimestamp: _t, ...what } = payload;
    const key = `${type} ${JSON.stringify(what)}`;
    if (!kept.has(key)) kept.set(key, await call(type, payload));
    return kept.get(key)!;
  };
}
/** Sends an account's trades and orders on only when something is new. */
export function onlyNew(ingest: (data: Msg) => Promise<Answer>): (data: Msg) => Promise<Answer> {
  const sent: Record<string, string> = {};
  return async (data) => {
    const kind = data.orders ? "orders" : "trades";
    const text = JSON.stringify([data.trades, data.orders]);
    if (sent[kind] === text) return { ok: true, saved: 0 };
    const answer = await ingest(data);
    if (answer.ok) sent[kind] = text;
    return answer;
  };
}
export interface Answer { ok: boolean; saved?: number; error?: string }

const WEEK = 7 * 864e5 - 1000;
const OVERLAP = 120_000;
const BATCH = 25;

const n = (v: unknown): number => Number(v ?? 0);
const is = (v: unknown, id: number, name: string) => v === name || Number(v) === id;
const filled = (d: Msg) => is(d.dealStatus, 2, "FILLED") || is(d.dealStatus, 3, "PARTIALLY_FILLED");
const buys = (side: unknown) => is(side, 1, "BUY");
const iso = (ms: unknown) => new Date(n(ms)).toISOString();
const sum = (list: Msg[], f: (d: Msg) => number) => list.reduce((s, d) => s + f(d), 0);
const round = (v: number, digits: number) => Number(v.toFixed(Math.min(12, Math.max(0, digits))));

/** Net result of one closing deal, in the account currency. */
export function netOf(deal: Msg): number {
  const c = deal.closePositionDetail;
  const digits = n(c.moneyDigits ?? deal.moneyDigits ?? 2);
  return (n(c.grossProfit) + n(c.swap) + n(c.commission) - Math.abs(n(c.pnlConversionFee))) / 10 ** digits;
}

export interface SyncInput {
  call: Call;
  ingest: (data: Msg) => Promise<Answer>;
  account: Msg; // from the accounts list
  known: { done: number[]; open: number[] };
  from: number; // ms: trades closed since
  cursor: number; // ms: everything closed before this is saved; 0 = new
  now: number;
  /** false = out of time, continue at the next run */
  timeLeft: () => boolean;
}
export interface SyncResult { cursor: number; more: boolean; saved: number; failed: number; number: string }

export async function syncAccount(o: SyncInput): Promise<SyncResult> {
  const id = o.account.ctidTraderAccountId;
  const call = (type: number, payload: Msg = {}) => o.call(type, { ctidTraderAccountId: id, ...payload });

  const { trader } = await call(T.trader);
  const money = 10 ** n(trader.moneyDigits ?? 2);
  const assets = new Map<number, string>(
    ((await call(T.assets)).asset ?? []).map((a: Msg) => [n(a.assetId), String(a.name).toUpperCase()]));
  const light = new Map<number, Msg>();
  const list = await call(T.symbols, { includeArchivedSymbols: true });
  for (const s of list.archivedSymbol ?? []) light.set(n(s.symbolId), { ...s, symbolName: s.name });
  for (const s of list.symbol ?? []) light.set(n(s.symbolId), s);
  const deposit = n(trader.depositAssetId);
  const number = String(trader.traderLogin ?? o.account.traderLogin);

  const symbols = new Map<number, Msg>();
  async function symbolOf(symbolId: number): Promise<Msg> {
    let s = symbols.get(symbolId);
    if (!s) {
      const l = light.get(symbolId) ?? {};
      const full = ((await call(T.symbolById, { symbolId: [symbolId] })).symbol ?? [])[0] ?? {};
      s = {
        name: String(l.symbolName ?? `#${symbolId}`).replace(/^([A-Za-z]{3})\/([A-Za-z]{3})$/, "$1$2"),
        quoteId: n(l.quoteAssetId), quote: assets.get(n(l.quoteAssetId)) ?? null,
        digits: n(full.digits ?? 5),
        pip: full.pipPosition === undefined ? null : 10 ** -n(full.pipPosition),
        lotCents: n(full.lotSize) || null,
      };
      symbols.set(symbolId, s);
    }
    return s;
  }

  // What one unit of a quote currency is worth in the account currency.
  const rates = new Map<number, number | null>();
  async function rateOf(assetId: number): Promise<number | null> {
    if (assetId === deposit) return 1;
    if (!rates.has(assetId)) {
      let rate: number | null = 1;
      try {
        let at = assetId;
        for (const s of (await call(T.conversion, { firstAssetId: assetId, lastAssetId: deposit })).symbol ?? []) {
          const bar = ((await call(T.bars, {
            symbolId: s.symbolId, period: 12, count: 1, fromTimestamp: o.now - 14 * 864e5, toTimestamp: o.now,
          })).trendbar ?? []).at(-1);
          const price = (n(bar?.low) + n(bar?.deltaClose)) / 1e5;
          const forward = n(s.baseAssetId) === at;
          rate = price > 0 ? rate! * (forward ? price : 1 / price) : NaN;
          at = n(forward ? s.quoteAssetId : s.baseAssetId);
        }
        if (at !== deposit || !Number.isFinite(rate)) rate = null;
      } catch { rate = null; } // the risk stays empty, the trade is still saved
      rates.set(assetId, rate);
    }
    return rates.get(assetId) ?? null;
  }

  async function row(p: {
    id: number; symbolId: number; buy: boolean; order: Msg | null; cents: number; entry: number;
    sl: number; tp: number; rate?: number; opened: unknown; closed?: unknown; exit?: number; pnl: number; reason?: string;
  }) {
    const s = await symbolOf(p.symbolId);
    const units = p.cents / 100;
    const rate = p.sl > 0 ? p.rate || await rateOf(s.quoteId) : null;
    const type = p.order?.orderType;
    return {
      id: p.id, order_id: p.order ? n(p.order.orderId) : null, symbol: s.name,
      order_type: [p.buy ? "buy" : "sell",
        is(type, 2, "LIMIT") ? "limit" : is(type, 3, "STOP") || is(type, 6, "STOP_LIMIT") ? "stop" : "",
      ].filter(Boolean).join("_"),
      opened_at: iso(p.opened), closed_at: p.closed ? iso(p.closed) : null,
      entry: round(p.entry, s.digits + 1), exit: p.exit === undefined ? null : round(p.exit, s.digits + 1),
      sl: p.sl > 0 ? round(p.sl, s.digits) : null, tp: p.tp > 0 ? round(p.tp, s.digits) : null,
      lots: s.lotCents ? round(p.cents / s.lotCents, 4) : null,
      pnl: round(p.pnl, 2), risk: rate ? round(Math.abs(p.entry - p.sl) * units * rate, 2) : null,
      reason: p.reason ?? null, digits: s.digits, pip_size: s.pip,
      lot_units: s.lotCents ? s.lotCents / 100 : null, quote: s.quote,
    };
  }

  const dealsOf = async (positionId: number): Promise<Msg[]> =>
    ((await call(T.dealsByPosition, { positionId })).deal ?? []).filter(filled);
  const ordersOf = async (positionId: number): Promise<Msg[]> =>
    ((await call(T.ordersByPosition, { positionId })).order ?? []);
  const openedBy = (orders: Msg[]) => orders
    .filter((x) => !x.closingOrder && !is(x.orderType, 4, "STOP_LOSS_TAKE_PROFIT") && n(x.executedVolume) > 0)
    .sort((x, y) => n(x.tradeData?.openTimestamp) - n(y.tradeData?.openTimestamp))[0] ?? null;

  /** The stop loss and target the trade was planned with. */
  function plan(orders: Msg[], order: Msg | null, entry: number, buy: boolean) {
    const way = buy ? 1 : -1;
    // Set later, after the entry: the protection order knows it. A
    // trailing stop has moved, so it is not the plan.
    const guard = orders.find((x) => is(x.orderType, 4, "STOP_LOSS_TAKE_PROFIT")) ?? {};
    const sl = n(order?.stopLoss) || (n(order?.relativeStopLoss) ? entry - way * n(order!.relativeStopLoss) / 1e5 : 0)
      || (guard.trailingStopLoss ? 0 : n(guard.stopPrice));
    const tp = n(order?.takeProfit) || (n(order?.relativeTakeProfit) ? entry + way * n(order!.relativeTakeProfit) / 1e5 : 0)
      || n(guard.limitPrice);
    return { sl, tp };
  }

  async function closedRow(positionId: number) {
    const deals = await dealsOf(positionId);
    const closing = deals.filter((d) => d.closePositionDetail)
      .sort((x, y) => n(x.executionTimestamp) - n(y.executionTimestamp));
    if (!closing.length) return null;
    const opening = deals.filter((d) => !d.closePositionDetail);
    const cents = (d: Msg) => n(d.closePositionDetail.closedVolume ?? d.filledVolume);
    const total = sum(closing, cents);
    const last = closing.at(-1)!;
    const buy = opening.length ? buys(opening[0].tradeSide) : !buys(last.tradeSide);
    const entry = sum(closing, (d) => n(d.closePositionDetail.entryPrice) * cents(d)) / total;
    const exit = sum(closing, (d) => n(d.executionPrice) * cents(d)) / total;
    const orders = await ordersOf(positionId);
    const order = openedBy(orders);
    const { sl, tp } = plan(orders, order, entry, buy);
    const end = orders.find((x) => String(x.orderId) === String(last.orderId));
    let reason = "manual_close";
    if (end?.isStopOut) reason = "stop_loss";
    else if (end && is(end.orderType, 4, "STOP_LOSS_TAKE_PROFIT")) {
      const at = n(last.executionPrice);
      const near = (v: unknown) => n(v) > 0 ? Math.abs(at - n(v)) : Infinity;
      reason = near(end.limitPrice) < near(end.stopPrice) ? "take_profit" : "stop_loss";
    }
    return row({
      id: positionId, symbolId: n(last.symbolId), buy, order, cents: total, entry, exit, sl, tp, reason,
      rate: n(last.closePositionDetail.quoteToDepositConversionRate),
      opened: opening.length ? Math.min(...opening.map((d) => n(d.executionTimestamp))) : last.createTimestamp,
      closed: last.executionTimestamp, pnl: sum(closing, netOf),
    });
  }

  let startBalance = n(trader.balance) / money;
  let saved = 0;
  let failed = 0;
  const send = async (trades: Msg[], orders?: Msg[]) => {
    const data = {
      account: {
        number, broker: trader.brokerName ?? o.account.brokerTitleShort ?? "", live: Boolean(o.account.isLive),
        currency: assets.get(deposit), leverage: n(trader.leverageInCents) / 100 || 1,
        start_balance: round(startBalance, 2),
      }, trades, ...(orders ? { orders } : {}),
    };
    const answer = await o.ingest(data);
    if (answer.ok) { saved += answer.saved ?? 0; return; }
    if (answer.error !== "invalid_data") throw new Error(answer.error ?? "not_saved");
    // One odd trade must not hold up the others.
    if (trades.length < 2) { failed += trades.length; return; }
    for (const t of trades) await send([t]);
  };

  // 1. Closed positions, week by week, oldest first.
  const state = await call(T.positions);
  const open: Msg[] = state.position ?? [];
  const isOpen = new Set(open.map((p) => n(p.positionId)));
  const done = new Set(o.known.done.map(Number));
  let at = Math.max(o.from, n(trader.registrationTimestamp), o.cursor ? o.cursor - OVERLAP : 0);
  let span = WEEK;
  let first = !o.cursor;
  let more = false;
  while (at < o.now) {
    if (!o.timeLeft()) { at = Math.min(at + OVERLAP, o.now); more = true; break; }
    const to = Math.min(at + span, o.now);
    const answer = await call(T.deals, { fromTimestamp: at, toTimestamp: to, maxRows: 1000 });
    if (answer.hasMore && span > 60_000) { span = Math.max(60_000, Math.floor((to - at) / 2)); continue; }
    const closing: Msg[] = (answer.deal ?? []).filter((d: Msg) => d.closePositionDetail && filled(d))
      .sort((x: Msg, y: Msg) => n(x.executionTimestamp) - n(y.executionTimestamp));
    if (first && closing.length) {
      // What the account held before the first trade that is sent.
      const d = closing[0];
      startBalance = n(d.closePositionDetail.balance) / 10 ** n(d.closePositionDetail.moneyDigits ?? 2) - netOf(d);
      first = false;
    }
    let batch: Msg[] = [];
    let stop = 0;
    for (const d of closing) {
      const pid = n(d.positionId);
      if (done.has(pid) || isOpen.has(pid)) continue;
      if (!o.timeLeft()) { stop = n(d.executionTimestamp); break; }
      done.add(pid);
      const r = await closedRow(pid);
      if (r) batch.push(r);
      if (batch.length >= BATCH) { await send(batch); batch = []; }
    }
    if (batch.length) await send(batch);
    // + OVERLAP, because the next run starts that much earlier.
    if (stop) { at = Math.min(stop + OVERLAP, o.now); more = true; break; }
    at = to;
    if (to < o.now) span = WEEK;
  }

  // 2. Open positions with their floating result.
  const pnl = open.length ? await call(T.openPnl) : {};
  const pnlDigits = 10 ** n(pnl.moneyDigits ?? 2);
  const floating = new Map<number, number>(
    (pnl.positionUnrealizedPnL ?? []).map((x: Msg) => [n(x.positionId), n(x.netUnrealizedPnL) / pnlDigits]));
  const knownOpen = new Set(o.known.open.map(Number));
  const rows: Msg[] = [];
  for (const p of open) {
    const pid = n(p.positionId);
    if (done.has(pid)) continue; // deleted in the app
    const isNew = !knownOpen.has(pid);
    if (isNew && !o.timeLeft()) { more = true; continue; }
    const t = p.tradeData;
    const buy = buys(t.tradeSide);
    const entry = n(p.price);
    const orders = isNew ? await ordersOf(pid) : [];
    const order = openedBy(orders);
    const planned = isNew ? plan(orders, order, entry, buy) : { sl: 0, tp: 0 };
    // Part of it already closed: that result counts too.
    const realised = o.timeLeft()
      ? sum((await dealsOf(pid)).filter((d) => d.closePositionDetail), netOf) : 0;
    rows.push(await row({
      id: pid, symbolId: n(t.symbolId), buy, order, cents: n(t.volume), entry,
      sl: planned.sl || n(p.stopLoss), tp: planned.tp || n(p.takeProfit),
      opened: t.openTimestamp, pnl: (floating.get(pid) ?? 0) + realised,
    }));
  }
  // Sent even when empty: it creates the account in the app.
  await send(rows);

  // 3. Waiting orders, always the complete list: one that is missing in
  // it was cancelled. So only when everything filled is saved already.
  if (!more) {
    const waiting: Msg[] = [];
    for (const x of (state.order ?? []) as Msg[]) {
      const limit = is(x.orderType, 2, "LIMIT");
      if (x.closingOrder || !(limit || is(x.orderType, 3, "STOP") || is(x.orderType, 6, "STOP_LIMIT"))) continue;
      const buy = buys(x.tradeData.tradeSide);
      const entry = n(limit ? x.limitPrice : x.stopPrice);
      waiting.push(await row({
        id: n(x.orderId), symbolId: n(x.tradeData.symbolId), buy, order: x, cents: n(x.tradeData.volume), entry,
        ...plan([], x, entry, buy), opened: x.tradeData.openTimestamp ?? x.utcLastUpdateTimestamp ?? o.now, pnl: 0,
      }));
    }
    await send([], waiting);
  }
  return { cursor: at, more, saved, failed, number };
}
