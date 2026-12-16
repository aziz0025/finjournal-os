// Schema/RLS test on embedded Postgres (PGlite, real PostgreSQL WASM).
//
// Run:  npm install --no-save @electric-sql/pglite
//       node tests/schema.test.mjs
// (or set PGLITE_PATH to an existing @electric-sql/pglite install)
//
// Covers: fresh setup.sql run twice, legacy migrations 0001-0004 upgraded
// with upgrade.sql twice (data preserved + legacy values backfilled),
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
  check('schema_version is 11.1.0', r.value === '11.1.0');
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
  check('project_stats works for admin', r.s.schema_version === '11.1.0' && r.s.users.total === 4);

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

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
