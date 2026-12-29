import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const sql = read('supabase/migrations/0038_v14_21_0_ctrader_sync.sql');
const bot = read('ctrader/FinJournalSync/FinJournalSync.cs');

test('the robot only reads and sends', () => {
  assert.match(bot, /AccessRights = AccessRights\.None/);
  for (const call of ['ExecuteMarketOrder', 'PlaceLimitOrder', 'PlaceStopOrder', 'ClosePosition', 'ModifyPosition', 'CancelPendingOrder']) {
    assert.ok(!bot.includes(call), call);
  }
  assert.ok(statSync(new URL('../public/ctrader/FinJournalSync.algo', import.meta.url)).size > 5000);
});

test('only the hash of the key is stored and the tables are closed', () => {
  assert.match(sql, /key_hash text not null unique/);
  assert.match(sql, /enable row level security/);
  assert.match(sql, /revoke all on public\.ctrader_keys, public\.ctrader_trades from public, anon, authenticated/);
  assert.match(sql, /p\.status = 'approved'/);
  const anon = [...sql.matchAll(/grant execute on function public\.(\w+)[^;]*to anon/g)].map((m) => m[1]);
  assert.deepEqual(anon, ['ctrader_sync']);
});

test('deleted and finished trades are left alone, what the user wrote stays', () => {
  assert.match(sql, /link\.trade_id is null or link\.closed/);
  const update = sql.slice(sql.indexOf('update public.trades set'), sql.indexOf('update public.ctrader_trades set closed'));
  for (const field of ['notes', 'strategy', 'emotions']) assert.ok(!update.includes(field), field);
  assert.match(update, /and status = 'open'/);
});

test('the Settings section has a route in both copies', () => {
  for (const p of ['src/routing.js', 'src/lib/routing.js']) assert.match(read(p), /settings: \[[^\]]*'ctrader'/);
});
