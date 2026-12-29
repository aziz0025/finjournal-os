import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const load = (code) => import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
const live = await load(read('src/lib/useCtraderLive.js').replace(/^import .*$/gm, ''));
const { remember, onlyNew, T } = await load(
  transformSync(read('supabase/functions/_shared/ctrader.ts'), { loader: 'ts', format: 'esm' }).code);

test('a new trade loads the page, a floating result only changes the rows', () => {
  const s = (sig, pnl) => ({ sig, open: { a: pnl } });
  const first = live.nextStep({ sig: null, open: '', full: 0 }, s('1', 5), 1000);
  assert.equal(first.step, '');
  first.full = 1000;
  assert.equal(live.nextStep(first, s('1', 5), 11_000).step, '');
  assert.equal(live.nextStep(first, s('1', 6), 11_000).step, 'float');
  assert.equal(live.nextStep(first, s('1', 6), 61_000).step, 'load');
  assert.equal(live.nextStep(first, s('2', 5), 11_000).step, 'load');
  assert.equal(live.nextStep({ ...first, sig: 'x' }, { last_sync_at: 'y' }, 2000).step, 'load'); // older server
});

test('the server is asked to look once a minute at most, and not while it looks or access is gone', () => {
  const ok = { watching: false, last_error: '' };
  assert.equal(live.wantsWatch(ok, 0, 60_000), true);
  assert.equal(live.wantsWatch(ok, 1, 60_000), false);
  assert.equal(live.wantsWatch({ ...ok, watching: true }, 0, 60_000), false);
  assert.equal(live.wantsWatch({ ...ok, last_error: 'reconnect' }, 0, 60_000), false);
  assert.equal(live.wantsWatch(null, 0, 60_000), false);
});

test('floating results reach the row, its base amount and the account', () => {
  const rows = [
    { id: 'a', status: 'open', trading_account_id: 1, open_profit_loss: 10, open_profit_loss_base: 9 },
    { id: 'b', status: 'closed', trading_account_id: 1, open_profit_loss: null },
  ];
  const next = live.floatTrades(rows, { a: 20 });
  assert.equal(next[0].open_profit_loss, 20);
  assert.equal(next[0].open_profit_loss_base, 18);
  assert.equal(next[1], rows[1]);
  assert.equal(live.floatTrades(rows, { a: 10 }), rows);
  const [acc] = live.floatAccounts([{ id: 1, open_pnl: 10, equity: 110 }], rows, { a: 20 });
  assert.deepEqual([acc.open_pnl, acc.equity], [20, 120]);
});

test('a run that looks again asks fixed data once and history only after a change', async () => {
  const log = [];
  let positions = [1];
  const call = remember(async (type) => { log.push(type); return type === T.positions ? { position: positions } : {}; });
  const look = async (now) => {
    await call(T.symbols, {}); await call(T.positions, {});
    await call(T.dealsByPosition, { positionId: 1 });
    await call(T.bars, { symbolId: 1, fromTimestamp: now - 5, toTimestamp: now });
    await call(T.deals, { fromTimestamp: now });
  };
  await look(1); assert.equal(log.splice(0).length, 5);
  await look(2); assert.deepEqual(log.splice(0), [T.positions, T.deals]);
  positions = [];
  await look(3); assert.deepEqual(log.splice(0), [T.positions, T.dealsByPosition, T.deals]);
});

test('unchanged trades are not written again', async () => {
  let writes = 0;
  const send = onlyNew(async () => { writes += 1; return { ok: writes > 1 }; });
  await send({ trades: [1] }); await send({ trades: [1] }); await send({ trades: [1] });
  await send({ trades: [], orders: [] }); await send({ trades: [2] });
  assert.equal(writes, 4);
});

test('only the signed-in user can read the status', () => {
  const sql = read('supabase/migrations/0041_v14_24_0_ctrader_live.sql');
  assert.match(sql, /select auth\.uid\(\) as id/);
  assert.match(sql, /revoke all on function public\.ctrader_status\(\) from public, anon/);
});
