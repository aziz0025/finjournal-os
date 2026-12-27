// Schema/RLS test on embedded Postgres (PGlite, real PostgreSQL WASM).
//
// Run:  npm install --no-save @electric-sql/pglite
//       node tests/schema.test.mjs
// (or set PGLITE_PATH to an existing @electric-sql/pglite install)
//
// Covers: fresh setup.sql run twice, legacy migrations 0001-0004 upgraded
// with upgrade.sql twice (data preserved + legacy values backfilled),
// v11.1 (0005) upgraded with the 0006 v11.2 delta twice (canonical
// budget/plan/work vocabulary, email_verified, attachment order,
// single-default trigger, heartbeat RPC, canonical CHECK constraints),
// strict per-user RLS isolation, admin cannot read financial data,
// pending users cannot write, cross-user FK references rejected,
// profile privilege protection, audit trigger, storage folder policies,
// project_stats admin-only.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let PGlite;
try {
  ({ PGlite } = await import('@electric-sql/pglite'));
} catch {
  if (!process.env.PGLITE_PATH) {
    console.log('SKIP: @electric-sql/pglite not installed (npm i --no-save @electric-sql/pglite)');
    process.exit(0);
  }
  const require = createRequire(import.meta.url);
  ({ PGlite } = require(process.env.PGLITE_PATH));
}

// PGlite ships without pgcrypto; gen_random_uuid() is core PostgreSQL 13+,
// and Supabase provides pgcrypto, so strip only that line for the test.
const read = (p) => readFileSync(join(ROOT, p), 'utf8')
  .replace('create extension if not exists pgcrypto;', '-- pgcrypto (Supabase)');
const SETUP = read('setup.sql');
const UPGRADE = read('upgrade.sql');
const UPGRADE_V112 = read('upgrade-v11.2.sql');
const MIG_0005 = read('supabase/migrations/0005_v11_1.sql');
const MIG_0006 = read('supabase/migrations/0006_v11_2.sql');
const LEGACY = ['0001_schema.sql', '0002_rls.sql', '0003_storage_rpc.sql',
  '0004_status_flow_approved_rls.sql']
  .map((f) => read(`supabase/migrations/${f}`)).join('\n');

// Minimal Supabase surface: roles, auth.users + auth.uid(), storage.
const STUB = `
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth; create schema storage;
create table auth.users (
  id uuid primary key, email text,
  raw_user_meta_data jsonb not null default '{}'::jsonb,
  email_confirmed_at timestamptz);
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create table storage.buckets (
  id text primary key, name text, public boolean, file_size_limit bigint);
create table storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text, name text, metadata jsonb);
create function storage.foldername(name text) returns text[]
  language sql immutable as $$ select string_to_array(name, '/') $$;
alter table storage.objects enable row level security;
grant usage on schema public, auth, storage to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
grant all on storage.buckets, storage.objects to authenticated, service_role;
`;

let passed = 0, failed = 0;
function check(name, cond, extra = '') {
  if (cond) { passed++; console.log(`  ok  ${name}`); }
  else { failed++; console.log(`FAIL  ${name} ${extra}`); }
}
async function expectFail(db, name, sql) {
  try { await db.exec(sql); check(name, false, '(statement succeeded)'); }
  catch { check(name, true); }
}
const one = async (db, sql) => (await db.query(sql)).rows[0];
const asUser = (db, uid) => db.exec(
  `reset role; select set_config('test.uid', '${uid}', false); set role authenticated;`);
const asPostgres = (db) => db.exec(`reset role; select set_config('test.uid', '', false);`);

const ADMIN = '11111111-1111-1111-1111-111111111111';
const USER = '22222222-2222-2222-2222-222222222222';
const OTHER = '33333333-3333-3333-3333-333333333333';
const PENDING = '44444444-4444-4444-4444-444444444444';

async function seedUsers(db) {
  await db.exec(`
    insert into auth.users (id, email, email_confirmed_at) values
      ('${ADMIN}', 'admin@example.com', now()),
      ('${USER}', 'user@example.com', now()),
      ('${OTHER}', 'other@example.com', now()),
      ('${PENDING}', 'pending@example.com', null);
    update public.profiles set role='admin', status='approved' where id='${ADMIN}';
    update public.profiles set status='approved' where id in ('${USER}', '${OTHER}');
  `);
}

async function behaviourChecks(db, label) {
  console.log(`-- behaviour (${label})`);
  let r = await one(db, `select value from public.app_meta where key='schema_version'`);
  check('schema_version is 11.2.0', r.value === '11.2.0');
  r = await one(db, `select status from public.profiles where id='${PENDING}'`);
  check('unconfirmed user starts unverified', r.status === 'unverified');
  r = await one(db, `select count(*)::int c from public.transaction_types where user_id='${USER}' and is_system`);
  check('5 system types seeded', r.c === 5, `got ${r.c}`);
  r = await one(db, `select count(*)::int c from public.subtypes where user_id='${USER}' and is_system`);
  check('9 system subtypes seeded', r.c === 9, `got ${r.c}`);
  r = await one(db, `select count(*)::int c from public.trading_symbols where user_id='${USER}'`);
  check('14 default symbols seeded', r.c === 14, `got ${r.c}`);

  // USER creates finance + trading data.
  await asUser(db, USER);
  await db.exec(`
    insert into public.accounts (id, user_id, name, kind, currency)
      values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '${USER}', 'Bank', 'bank', 'EUR')
      on conflict (id) do nothing;
    insert into public.transactions (user_id, account_id, amount, currency, direction, occurred_on, description)
      values ('${USER}', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 50, 'EUR', 'receive', '2026-03-12', 'test');
    insert into public.trading_accounts (id, user_id, broker_name, currency, initial_balance)
      values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '${USER}', 'Broker', 'USD', 1000)
      on conflict (id) do nothing;
    insert into public.trading_cash_movements (user_id, trading_account_id, kind, amount)
      values ('${USER}', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'deposit', 500);
    insert into public.trades (user_id, trading_account_id, instrument, direction,
        order_type, status, result, close_reason, entry_price, lot_size, pnl,
        mae, mfe, commission, swap, opened_at, closed_at)
      values ('${USER}', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'XAUUSD', 'buy',
        'buy_limit', 'closed', 'win', 'take_profit', 2300, 0.01, 25, 3, 40, -0.5, -0.1,
        now() - interval '2 hours', now() - interval '1 hour');
  `);
  r = await one(db, `select count(*)::int c from public.transactions`);
  check('owner sees own transaction', r.c === 1);

  // OTHER approved user: sees nothing, cannot link to USER's account.
  await asUser(db, OTHER);
  r = await one(db, `select count(*)::int c from public.transactions`);
  check('other user sees no transactions', r.c === 0);
  r = await one(db, `select count(*)::int c from public.trades`);
  check('other user sees no trades', r.c === 0);
  await expectFail(db, 'cross-user FK reference rejected', `
    insert into public.transactions (user_id, account_id, amount, direction)
    values ('${OTHER}', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 10, 'receive')`);
  await expectFail(db, 'insert for another user rejected by RLS', `
    insert into public.accounts (user_id, name) values ('${USER}', 'evil')`);

  // ADMIN: profiles yes, financial data no.
  await asUser(db, ADMIN);
  r = await one(db, `select count(*)::int c from public.profiles`);
  check('admin sees all profiles', r.c === 4, `got ${r.c}`);
  r = await one(db, `select count(*)::int c from public.transactions`);
  check('admin sees NO transactions', r.c === 0);
  r = await one(db, `select count(*)::int c from public.trades`);
  check('admin sees NO trades', r.c === 0);
  r = await one(db, `select count(*)::int c from public.accounts`);
  check('admin sees NO accounts', r.c === 0);
  r = await one(db, `select public.project_stats() as s`);
  check('project_stats works for admin', r.s.schema_version === '11.2.0' && r.s.users.total === 4);

  await asUser(db, USER);
  await expectFail(db, 'project_stats denied for non-admin',
    `select public.project_stats()`);
  await expectFail(db, 'user cannot promote self to admin',
    `update public.profiles set role='admin' where id='${USER}'`);
  await expectFail(db, 'user cannot approve self',
    `update public.profiles set status='approved', approved_at=now() where id='${USER}'`);

  // PENDING/unverified: no data access at all.
  await asUser(db, PENDING);
  await expectFail(db, 'unverified user cannot insert account',
    `insert into public.accounts (user_id, name) values ('${PENDING}', 'x')`);
  r = await one(db, `select count(*)::int c from public.accounts`);
  check('unverified user sees no accounts', r.c === 0);

  // Storage: own folder only.
  await asUser(db, USER);
  await db.exec(`insert into storage.objects (bucket_id, name, metadata)
    values ('trade-attachments', '${USER}/t1/shot.png', '{"size": 123}')`);
  await expectFail(db, 'storage write into other folder rejected', `
    insert into storage.objects (bucket_id, name)
    values ('trade-attachments', '${OTHER}/t1/shot.png')`);
  await asUser(db, ADMIN);
  r = await one(db, `select count(*)::int c from storage.objects`);
  check('admin sees NO storage objects', r.c === 0);

  // Email confirmation flips unverified -> pending; audit trigger records it.
  await asPostgres(db);
  await db.exec(`update auth.users set email_confirmed_at = now() where id='${PENDING}'`);
  r = await one(db, `select status from public.profiles where id='${PENDING}'`);
  check('email confirm moves unverified -> pending', r.status === 'pending');
  r = await one(db, `select count(*)::int c from public.audit_log
                     where action='profile_updated' and target_user_id='${PENDING}'`);
  check('audit trigger recorded status change', r.c >= 1, `got ${r.c}`);

  // v11.2 columns + heartbeat + single default (as USER, own data).
  await asUser(db, USER);
  r = await one(db, `select email_verified, modules from public.profiles where id='${USER}'`);
  check('email_verified true for approved user', r.email_verified === true);
  check('modules has budget+budgets synced',
    r.modules.budget === r.modules.budgets && 'finance' in r.modules);
  await db.exec(`select public.heartbeat('#/dashboard')`);
  r = await one(db, `select current_page, last_seen_at is not null as seen
                     from public.profiles where id='${USER}'`);
  check('heartbeat records page + last_seen', r.current_page === '#/dashboard' && r.seen);
  await expectFail(db, 'user cannot fake email_verified / change email',
    `update public.profiles set email='evil@example.com' where id='${USER}'`);
  await db.exec(`
    insert into public.trading_accounts (id, user_id, broker_name, is_default)
      values ('cccccccc-cccc-cccc-cccc-cccccccccccc', '${USER}', 'Second', true)
      on conflict (id) do update set is_default = true;`);
  r = await one(db, `select count(*)::int c from public.trading_accounts
                     where user_id='${USER}' and is_default`);
  check('exactly one default trading account', r.c === 1, `got ${r.c}`);
  await expectFail(db, 'non-canonical budget kind rejected', `
    insert into public.budgets (user_id, kind, period_type, month)
    values ('${USER}', 'debt repayment', 'monthly', '2026-03')`);
  await expectFail(db, 'non-canonical work kind rejected', `
    insert into public.work_entries (user_id, kind) values ('${USER}', 'shift')`);
  await expectFail(db, 'unpaid leave cannot be paid', `
    insert into public.work_entries (user_id, kind, paid)
    values ('${USER}', 'absence_unpaid', true)`);
  await db.exec(`
    insert into public.budgets (user_id, kind, period_type, month, amount)
      values ('${USER}', 'debt_repayment', 'month', '2026-03', 100);
    insert into public.work_entries (user_id, kind, paid)
      values ('${USER}', 'absence_unpaid', false);`);
  check('canonical budget/work rows accepted', true);

  // RLS enabled everywhere.
  r = await one(db, `select count(*)::int c from pg_class
    where relnamespace='public'::regnamespace and relkind='r' and not relrowsecurity`);
  check('RLS enabled on every public table', r.c === 0, `${r.c} without RLS`);
}

// --- Scenario A: fresh install, setup.sql twice ---------------------------
console.log('== fresh install (setup.sql x2)');
{
  const db = new PGlite();
  await db.exec(STUB);
  await db.exec(SETUP);
  await db.exec(SETUP); // idempotent
  check('setup.sql runs twice', true);
  await seedUsers(db);
  await behaviourChecks(db, 'fresh');
  await db.close();
}

// --- Scenario B: legacy project upgraded, upgrade.sql twice ---------------
console.log('== legacy upgrade (0001-0004, data, upgrade.sql x2)');
{
  const db = new PGlite();
  await db.exec(STUB);
  await db.exec(LEGACY);
  await seedUsers(db);
  // Legacy-shaped data: long/open trade, owe debt.
  await db.exec(`
    insert into public.accounts (id, user_id, name, kind, currency)
      values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '${USER}', 'Bank', 'bank', 'EUR');
    insert into public.debts (user_id, name, kind, amount, currency)
      values ('${USER}', 'Old debt', 'owe', 50, 'EUR');
    insert into public.trades (user_id, instrument, direction, status, entry_price, lot_size, opened_at)
      values ('${USER}', 'EURUSD', 'long', 'open', 1.08, 0.01, now());
  `);
  await db.exec(UPGRADE);
  await db.exec(UPGRADE); // idempotent
  check('upgrade.sql runs twice', true);
  let r = await one(db, `select direction, order_type, status from public.trades where user_id='${USER}'`);
  check('legacy long -> buy + order_type backfilled',
    r.direction === 'buy' && r.order_type === 'buy' && r.status === 'open', JSON.stringify(r));
  r = await one(db, `select direction, paid_amount from public.debts where user_id='${USER}'`);
  check('legacy debt kind owe -> owed_by_me', r.direction === 'owed_by_me' && Number(r.paid_amount) === 0);
  r = await one(db, `select count(*)::int c from public.accounts where user_id='${USER}'`);
  check('existing data preserved', r.c === 1);
  await behaviourChecks(db, 'upgraded');
  await db.close();
}

// --- Scenario C: v11.1 project upgraded with the 0006 delta twice --------
console.log('== v11.1 -> v11.2 delta (0005, legacy vocab, 0006 x2, upgrade-v11.2.sql)');
{
  const db = new PGlite();
  await db.exec(STUB);
  await db.exec(MIG_0005);
  await seedUsers(db);
  // v11.1-shaped rows using legacy vocabulary the old frontend wrote.
  await db.exec(`
    insert into public.budgets (user_id, name, kind, period_type, period_start, amount)
      values ('${USER}', 'Debt', 'debt repayment', 'monthly', '2026-03-01', 50),
             ('${USER}', 'Food', 'expenses', 'yearly', '2026-01-01', 900);
    insert into public.plans (user_id, name, kind, period_type, period_start, planned_amount)
      values ('${USER}', 'Save', 'debt_repayment', 'monthly', '2026-03-01', 10);
    insert into public.work_entries (user_id, kind, absence_type, paid)
      values ('${USER}', 'shift', null, true),
             ('${USER}', 'holiday', null, true),
             ('${USER}', 'absence', 'unpaid', true);
    insert into public.debts (user_id, name, direction, amount, record_only)
      values ('${USER}', 'Record only', 'owed_by_me', 50, true);
    update public.profiles set modules = '{"finance": false, "budgets": false}'::jsonb
      where id = '${USER}';
  `);
  await db.exec(MIG_0006);
  await db.exec(MIG_0006); // idempotent
  check('0006 delta runs twice', true);
  let r = await one(db, `select value from public.app_meta where key='schema_version'`);
  check('delta sets schema_version 11.2.0', r.value === '11.2.0');
  r = await one(db, `select string_agg(kind || '/' || period_type || '/' || month, ',' order by name) v
                     from public.budgets where user_id='${USER}'`);
  check('budget vocab canonicalised', r.v === 'debt_repayment/month/2026-03,expense/year/2026-01', r.v);
  r = await one(db, `select kind, period_type from public.plans where user_id='${USER}'`);
  check('plan vocab canonicalised', r.kind === 'debt' && r.period_type === 'month', JSON.stringify(r));
  r = await one(db, `select string_agg(kind, ',' order by created_at, kind) v,
                            bool_and(not paid or kind <> 'absence_unpaid') unpaid_ok
                     from public.work_entries where user_id='${USER}'`);
  check('work vocab canonicalised + unpaid forced', r.unpaid_ok &&
    r.v.includes('work') && r.v.includes('holiday_public') &&
    r.v.includes('absence_unpaid'), r.v);
  r = await one(db, `select modules from public.profiles where id='${USER}'`);
  check('modules backfilled, explicit false kept',
    r.modules.finance === false && r.modules.budget === false &&
    r.modules.budgets === false && r.modules.trading === true,
    JSON.stringify(r.modules));
  r = await one(db, `select applied_to_account from public.debts where user_id='${USER}'`);
  check('record-only debt not applied', r.applied_to_account === false);
  // The full paste file must also be a no-op on the upgraded project.
  await db.exec(UPGRADE_V112);
  check('upgrade-v11.2.sql runs on upgraded project', true);
  await behaviourChecks(db, 'v11.2 delta');
  await db.close();
}

// --- Scenario D: atomic goal/debt totals + restore (0034) ----------------
{
  const db = new PGlite();
  await db.exec(STUB);
  await db.exec(SETUP);
  await seedUsers(db);
  await asUser(db, USER);
  const id = (n) => `00000000-0000-4000-8000-00000000000${n}`;
  await db.exec(`
    insert into public.accounts (id,user_id,name,currency) values ('${id(1)}','${USER}','D','EUR');
    insert into public.goals (id,user_id,name,target_amount,currency) values ('${id(2)}','${USER}','G',100,'EUR');
    insert into public.debts (id,user_id,name,amount,currency) values ('${id(3)}','${USER}','L',100,'EUR');`);
  const tx = (n, extraCols, extraVals) => `insert into public.transactions
    (id,user_id,account_id,type_key,direction,amount,currency,occurred_on,${extraCols})
    values ('${id(n)}','${USER}','${id(1)}','debt','payment',60,'EUR','2026-01-01',${extraVals})`;
  const goal = async () => Number((await one(db, `select current_amount v from public.goals where id='${id(2)}'`)).v);
  const paid = async () => Number((await one(db, `select paid_amount v from public.debts where id='${id(3)}'`)).v);
  await db.exec(tx(4, 'goal_id,goal_effect', `'${id(2)}',60`));
  check('insert moves goal', await goal() === 60);
  await db.exec(`update public.transactions set goal_effect=25 where id='${id(4)}'`);
  check('edit moves goal by the difference', await goal() === 25);
  await db.exec(`delete from public.transactions where id='${id(4)}'`);
  check('delete reverses goal exactly', await goal() === 0);
  await db.exec(tx(5, 'debt_id,debt_event,debt_effect', `'${id(3)}','settlement',60`));
  await expectFail(db, 'second repayment above the total refused',
    tx(6, 'debt_id,debt_event,debt_effect', `'${id(3)}','settlement',60`));
  check('refused repayment leaves paid amount', await paid() === 60);
  await expectFail(db, 'broken restore fails', `select public.restore_user_data(
    '{"accounts":[{"id":"${id(7)}","name":"N","currency":"EUR"}],"trades":[{"id":"${id(8)}","status":"nonsense"}]}')`);
  check('broken restore changes nothing', await paid() === 60
    && (await one(db, `select count(*)::int c from public.accounts where id='${id(1)}'`)).c === 1);
  await db.exec(`select public.restore_user_data('{"accounts":[{"id":"${id(7)}","name":"N","currency":"EUR"}]}')`);
  check('restore replaces everything', (await one(db,
    `select string_agg(name, ',') v from public.accounts where user_id='${USER}'`)).v === 'N'
    && (await one(db, 'select count(*)::int c from public.debts')).c === 0);
  await db.close();
}

// --- Scenario F: shared Market snapshot (0036) ---------------------------
{
  const db = new PGlite();
  await db.exec(STUB);
  await db.exec(SETUP);
  await seedUsers(db);
  await asUser(db, USER);
  await expectFail(db, 'user cannot read market_snapshots', 'select * from public.market_snapshots');
  await expectFail(db, 'user cannot write market_snapshots', "update public.market_snapshots set body = '{}'");
  await db.exec('reset role');
  const claim = `update public.market_snapshots set lease_until = now() + interval '30 seconds'
    where id = 'demo' and next_at <= now() and lease_until <= now() returning id`;
  await db.exec('set role service_role');
  check('one refresh gets the lease', (await db.query(claim)).rows.length === 1);
  check('the second does not', (await db.query(claim)).rows.length === 0);
  await db.close();
}

// --- Scenario G: real size per user (0037) -------------------------------
{
  const db = new PGlite();
  await db.exec(STUB);
  await db.exec(SETUP);
  await seedUsers(db);
  await asUser(db, ADMIN);
  const read = async () => Object.fromEntries((await db.query('select * from public.user_data_sizes()')).rows
    .map((r) => [r.user_id, Number(r.data_bytes)]));
  const before = await read();
  check('every account is listed', Object.keys(before).length === 4);
  await db.exec('reset role');
  await db.exec(`insert into public.goals (user_id, name, target_amount, notes)
    values ('${USER}', 'Car', 100, repeat('abcdefghij', 20))`);
  await asUser(db, ADMIN);
  const after = await read();
  check('only the owner of a new row grows, by its size',
    after[USER] - before[USER] > 200 && after[USER] - before[USER] < 600 && after[OTHER] === before[OTHER]);
  await asUser(db, USER);
  await expectFail(db, 'a normal user cannot read the sizes', 'select * from public.user_data_sizes()');
  await db.close();
}

// --- Scenario E: AI usage is Owner-only (0035) ----------------------------
{
  const db = new PGlite();
  await db.exec(STUB);
  await db.exec(SETUP);
  await seedUsers(db);
  await db.exec('reset role');
  await db.exec(`insert into public.ai_usage (user_id, model, input_tokens, output_tokens, cost_usd)
    values ('${USER}', 'claude-haiku-5-5', 1000, 500, 0.00035)`);
  await asUser(db, USER);
  await expectFail(db, 'user cannot read ai_usage', 'select * from public.ai_usage');
  await expectFail(db, 'user cannot read the AI report', 'select public.ai_usage_report()');
  await expectFail(db, 'user cannot set the AI credit', 'select public.set_ai_credit(5)');
  await asUser(db, ADMIN);
  await expectFail(db, 'admin cannot read the AI report', 'select public.ai_usage_report()');
  await db.exec('reset role');
  await db.exec(`alter table public.profiles disable trigger user;
    update public.profiles set role = 'owner' where id = '${ADMIN}';
    alter table public.profiles enable trigger user;`);
  await asUser(db, ADMIN);
  await db.exec('select public.set_ai_credit(5)');
  let rep = (await one(db, 'select public.ai_usage_report() v')).v;
  check('owner sees usage per user', rep.totals.input_tokens === 1000
    && rep.users[0].user_id === USER && rep.users[0].total_tokens === 1500
    && rep.users.length > 1 && rep.credit.amount_usd === 5 && rep.credit.spent_usd === 0, JSON.stringify(rep));
  await db.exec('reset role');
  await db.exec(`delete from auth.users where id = '${USER}'`);
  await asUser(db, ADMIN);
  rep = (await one(db, 'select public.ai_usage_report() v')).v;
  check('deleted user keeps the totals', rep.totals.output_tokens === 500
    && rep.users[0].user_id === null, JSON.stringify(rep));
  await db.close();
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
