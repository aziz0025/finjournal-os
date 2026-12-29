import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const sql = read('supabase/migrations/0039_v14_22_0_ctrader_link.sql');
const edge = read('supabase/functions/ctrader-link/index.ts');
const shared = read('supabase/functions/_shared/ctrader.ts');
const js = transformSync(shared, { loader: 'ts', format: 'esm' }).code;
const { syncAccount, T } = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);

const DAY = 864e5;
const NOW = Date.UTC(2026, 11, 20);
const cp = (entryPrice, grossProfit, closedVolume, balance) => ({
  entryPrice, grossProfit, swap: -10, commission: -40, balance, closedVolume, moneyDigits: 2, quoteToDepositConversionRate: 0.92,
});
const deals = [
  { dealId: 1, orderId: 1, positionId: 101, symbolId: 41, tradeSide: 'BUY', dealStatus: 'FILLED', filledVolume: 4000, executionTimestamp: NOW - 26 * DAY },
  { dealId: 2, orderId: 2, positionId: 101, symbolId: 41, tradeSide: 2, dealStatus: 2, filledVolume: 1000, executionPrice: 2610, executionTimestamp: NOW - 18 * DAY, closePositionDetail: cp(2600, 9200, 1000, 1009150) },
  { dealId: 3, orderId: 3, positionId: 101, symbolId: 41, tradeSide: 2, dealStatus: 2, filledVolume: 3000, executionPrice: 2620, executionTimestamp: NOW - 3 * DAY, closePositionDetail: cp(2600, 55200, 3000, 1064300) },
];
const orders = [
  { orderId: 1, orderType: 'LIMIT', executedVolume: 4000, stopLoss: 2590, takeProfit: 2620, tradeData: { openTimestamp: 1 } },
  { orderId: 3, orderType: 4, closingOrder: true, stopPrice: 2590, limitPrice: 2620, tradeData: {} },
];
function broker(asked = []) {
  return async (type, p) => {
    asked.push(type);
    switch (type) {
      case T.trader: return { trader: { balance: 1064300, moneyDigits: 2, depositAssetId: 1, traderLogin: 5, leverageInCents: 10000, brokerName: 'B' } };
      case T.assets: return { asset: [{ assetId: 1, name: 'EUR' }, { assetId: 2, name: 'USD' }] };
      case T.symbols: return { symbol: [{ symbolId: 41, symbolName: 'XAUUSD', quoteAssetId: 2 }] };
      case T.symbolById: return { symbol: [{ symbolId: 41, digits: 2, pipPosition: 1, lotSize: 10000 }] };
      case T.deals:
        assert.ok(p.toTimestamp - p.fromTimestamp <= 7 * DAY, 'at most one week a request');
        return { deal: deals.filter((d) => d.executionTimestamp >= p.fromTimestamp && d.executionTimestamp <= p.toTimestamp) };
      case T.dealsByPosition: return { deal: deals };
      case T.ordersByPosition: return { order: orders };
      default: return {};
    }
  };
}
const base = (over) => ({
  call: broker(), account: { ctidTraderAccountId: 11, isLive: false, traderLogin: 5 }, known: { done: [], open: [] },
  from: NOW - 20 * DAY, cursor: 0, now: NOW, timeLeft: () => true, ...over,
});

test('a position closed in two parts becomes one trade with the net result', async () => {
  const sent = [];
  const r = await syncAccount(base({ ingest: async (d) => { sent.push(d); return { ok: true, saved: d.trades.length }; } }));
  const rows = sent.flatMap((d) => d.trades);
  assert.equal(rows.length, 1);
  const { id, order_type, entry, exit, sl, tp, lots, pnl, risk, reason } = rows[0];
  assert.deepEqual({ id, order_type, entry, exit, sl, tp, lots, pnl, risk, reason }, {
    id: 101, order_type: 'buy_limit', entry: 2600, exit: 2617.5, sl: 2590, tp: 2620, lots: 0.4, pnl: 643, risk: 368, reason: 'take_profit',
  });
  assert.equal(sent[0].account.start_balance, 10000);
  assert.deepEqual([r.cursor, r.more, r.saved], [NOW, false, 1]);
});

test('out of time: the next run goes on at the same place', async () => {
  const sent = [];
  const ingest = async (d) => { sent.push(...d.trades); return { ok: true, saved: d.trades.length }; };
  const r = await syncAccount(base({ ingest, timeLeft: () => false }));
  assert.equal(r.more, true);
  assert.equal(sent.length, 0);
  await syncAccount(base({ ingest, cursor: r.cursor }));
  assert.equal(sent.length, 1);
});

test('known trades are not asked for again, one odd trade does not stop the run', async () => {
  const asked = [];
  await syncAccount(base({ call: broker(asked), known: { done: [101], open: [] }, ingest: async () => ({ ok: true, saved: 0 }) }));
  assert.ok(!asked.includes(T.dealsByPosition));
  const r = await syncAccount(base({ ingest: async (d) => (d.trades.length ? { ok: false, error: 'invalid_data' } : { ok: true }) }));
  assert.equal(r.failed, 1);
});

test('view only: no message can trade and only view permission is asked', () => {
  // 2106 new order, 2108 cancel, 2109/2110 amend, 2111 close position
  for (const type of Object.values(T)) assert.ok(![2106, 2108, 2109, 2110, 2111].includes(type));
  assert.match(read('src/lib/ctraderLink.js'), /'scope', 'accounts'/);
});

test('tokens and tables are closed', () => {
  assert.match(edge, /AES-GCM/);
  assert.doesNotMatch(edge, /console\.\w+\([^)]*(access|refresh|secret)/i);
  assert.match(sql, /revoke all on public\.ctrader_links from public, anon, authenticated/);
  const open = [...sql.matchAll(/grant execute on function public\.(\w+)[^;]*to (anon|authenticated)/g)].map((m) => m[1]);
  assert.deepEqual(open, ['ctrader_unlink']);
  const status = sql.slice(sql.indexOf('function public.ctrader_status'), sql.indexOf('function public.ctrader_tick'));
  assert.doesNotMatch(status, /tokens/);
});

test('the robot and the direct connection share the same code', () => {
  assert.match(sql, /answer := public\.ctrader_ingest\(k\.user_id, p_data, k\.sync_from\)/);
  assert.match(sql, /pg_advisory_xact_lock/);
});

test('ctrader-link is listed with Verify JWT off', () => {
  assert.match(read('supabase/config.toml'), /\[functions\.ctrader-link\]\s+verify_jwt = false/);
});
