import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const sql = read('supabase/migrations/0040_v14_23_0_ctrader_orders.sql');
const js = transformSync(read('supabase/functions/_shared/ctrader.ts'), { loader: 'ts', format: 'esm' }).code;
const { syncAccount, T } = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);

const order = (orderId, orderType, tradeSide, more) => ({
  orderId, orderType, tradeData: { symbolId: 41, volume: 1000, tradeSide, openTimestamp: 1000 }, ...more,
});
const waiting = [
  order(1, 'LIMIT', 'BUY', { limitPrice: 2600, stopLoss: 2590, takeProfit: 2650 }),
  order(2, 3, 2, { stopPrice: 2550, relativeStopLoss: 1000000 }),
  order(3, 'STOP_LIMIT', 1, { stopPrice: 2700 }),
  order(4, 'LIMIT', 'BUY', { limitPrice: 2600, closingOrder: true }),
  order(5, 'STOP_LOSS_TAKE_PROFIT', 'BUY', { stopPrice: 2500 }),
];
const call = async (type) => ({
  [T.trader]: { trader: { balance: 100000, depositAssetId: 2, traderLogin: 5, leverageInCents: 10000 } },
  [T.assets]: { asset: [{ assetId: 2, name: 'USD' }] },
  [T.symbols]: { symbol: [{ symbolId: 41, symbolName: 'XAUUSD', quoteAssetId: 2 }] },
  [T.symbolById]: { symbol: [{ symbolId: 41, digits: 2, pipPosition: 1, lotSize: 10000 }] },
  [T.positions]: { order: waiting },
}[type] ?? {});
const sync = async (timeLeft) => {
  const sent = [];
  await syncAccount({
    call, account: { ctidTraderAccountId: 1 }, known: { done: [], open: [] }, from: 0, cursor: 0, now: 864e5, timeLeft,
    ingest: async (d) => { sent.push(d); return { ok: true, saved: 0 }; },
  });
  return sent;
};

test('waiting Limit and Stop orders are sent with price, stop loss and risk', async () => {
  const { orders } = (await sync(() => true)).at(-1);
  assert.deepEqual(orders.map((o) => [o.id, o.order_type, o.entry, o.sl, o.tp, o.lots, o.risk]), [
    [1, 'buy_limit', 2600, 2590, 2650, 0.1, 100],
    [2, 'sell_stop', 2550, 2560, null, 0.1, 100],
    [3, 'buy_stop', 2700, null, null, 0.1, null],
  ]);
});

test('an unfinished run sends no order list, so nothing is cancelled by mistake', async () => {
  assert.ok((await sync(() => false)).every((d) => !('orders' in d)));
});

test('a filled order keeps its entry, a missing one becomes cancelled', () => {
  assert.match(sql, /returning trade_id into tid/);
  assert.match(sql, /set status = 'cancelled', result = 'cancel'/);
  assert.match(sql, /and status = 'pending' and id in/);
  const fill = sql.slice(sql.indexOf('It was a pending order here'), sql.indexOf('insert into public.ctrader_trades'));
  assert.doesNotMatch(fill, /\n\s+(notes|strategy|emotions) =/);
});

test('the new table and helpers are closed', () => {
  assert.match(sql, /revoke all on public\.ctrader_orders from public, anon, authenticated/);
  assert.deepEqual([...sql.matchAll(/grant execute[^;]*to (\w+)/g)].map((m) => m[1]), ['service_role']);
});
