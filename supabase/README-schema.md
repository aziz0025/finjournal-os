# FinJournal OS — Database Schema Notes

> **v11.2.0:** see `../SCHEMA-v11.2.md` for the current contract. Migrations `0005_v11_1.sql` + `0006_v11_2.sql` (same body as `setup.sql`/`upgrade-v11.2.sql`) supersede the table list below.


Schema for the GitHub + Supabase edition. English only. This file documents
the database contract that the frontend and Edge Functions are built against.

## How to apply

Two equivalent paths — use **one** of them:

1. **Supabase CLI / GitHub Actions:** `supabase db push` applies
   `supabase/migrations/` in filename order
   (`0001_schema.sql`, `0002_rls.sql`, `0003_storage_rpc.sql`).
2. **SQL Editor:** paste the whole `setup.sql` from the repository root into
   the Supabase dashboard SQL Editor and run it once. It is the three
   migrations concatenated, and it is idempotent, so running it again is
   safe (it will not delete or change existing data).

After the first deploy, schema changes must be **new additive migrations**.
Never edit an applied migration and never reset the production database.
Note: `create table if not exists` does not add columns to a table that
already exists with an older shape.

## Tables

All tables are in the `public` schema, have RLS enabled, and (except
`profiles`, `audit_log`, `personal_backups`) carry `created_at` /
`updated_at`; `updated_at` is maintained by a trigger.

| Table | Purpose / key columns |
|---|---|
| `profiles` | One row per auth user: `id` (FK `auth.users`, cascade), `email`, `name`, `role` (`admin`/`user`), `status` (`unverified`/`pending`/`approved`/`rejected`/`blocked`, default `pending`), `modules` jsonb (all true by default), `base_currency` (default `EUR`), `timezone` (default `Europe/Berlin`), `last_seen_at`, `current_page` |
| `accounts` | `user_id`, `name`, `kind`, `currency`, `opening_balance`, `archived` |
| `transaction_types` | `user_id`, `name`, `system_key`, `archived`, `sort_order`; unique `(user_id, system_key)` where `system_key` is not null |
| `subtypes` | `user_id`, `type_id` (cascade), `name`, `default_direction` (`receive`/`payment`), `archived`, `sort_order` |
| `categories` | `user_id`, `subtype_id` (cascade), `name`, `archived` |
| `goals` | `user_id`, `name`, `target_amount`, `currency`, `deadline`, `status` (default `active`) |
| `debts` | `user_id`, `name`, `counterparty`, `kind` (`owe`/`owed`), `amount`, `currency`, `due_date`, `status` (default `open`) |
| `transactions` | `user_id`, `account_id`, `type_id`, `subtype_id`, nullable `category_id`/`goal_id`/`debt_id` (set null on delete), `amount > 0`, `currency`, `direction` (`receive`/`payment`), `occurred_on`, `note` |
| `transfers` | `user_id`, `from_account_id`, `to_account_id` (must differ), `from_amount > 0`, `to_amount > 0`, `rate`, `occurred_on`, `note` |
| `budgets` | `user_id`, `name`, `kind`, `period_type`, `period_start`/`period_end`, `amount`, `currency`, nullable type/subtype/category/account/goal/debt links (set null), `alert_threshold` (default 80), `max_risk_percent`, `daily_loss_limit`, `weekly_loss_limit`, `archived` |
| `plans` | Like budgets, with `planned_amount` |
| `plan_links` | `user_id`, `plan_id` + `transaction_id` (both cascade), unique pair |
| `work_settings` | Primary key `user_id`, `contract_hours_week` (default 40), `hourly_wage`, `currency` |
| `work_entries` | `user_id`, `work_date`, `start_time`, `end_time`, `break_minutes`, `kind` (`shift`/`holiday`/`absence`), `absence_type`, `shift_name`, `workplace`, `note` |
| `trades` | `user_id`, `instrument`, `direction` (`long`/`short`), `status` (`open`/`closed`), `opened_at`/`closed_at`, entry/exit/stop-loss/take-profit prices, `lot_size`, `risk_amount`, `risk_percent`, `pnl`, `currency` (default `USD`), `strategy`, `session`, `notes`, `emotion_before`/`during`/`after`, `mistakes`, `lessons` |
| `trade_attachments` | `user_id`, `trade_id` (cascade), `storage_path`, `file_name`, `content_type`, `size_bytes`, `caption`, `label` |
| `exchange_rates` | `user_id`, `base_currency`, `quote_currency`, `rate > 0`, `rate_date`; unique per user/pair/date. **Convention: 1 base = rate quote** (e.g. base `EUR`, quote `USD`, rate `1.0867` means 1 EUR = 1.0867 USD) |
| `audit_log` | `actor_id` (set null if the profile is deleted), `action`, `details` jsonb, `created_at`. Append-only for clients |
| `personal_backups` | `user_id`, `file_name`, `storage_path`, `label`, `size_bytes`, `counts` jsonb, `source`, `created_at` |

Every `user_id` references `profiles(id)` with `on delete cascade`, so
deleting an auth user removes the profile and all of that user's rows.
Deleting an account/type/subtype that transactions still reference is
blocked by the foreign key (history is preserved); archive instead.

## Seeded transaction structure

`handle_new_user()` runs after insert on `auth.users`: it creates the
profile (name from `raw_user_meta_data ->> 'name'`, falling back to the
email) and calls `seed_user_types(user_id)`, which creates exactly:

```text
Income    (income)    Fixed (receive), Variable (receive)
Expenses  (expenses)  Needed (payment), Wanted (payment)
Saving    (saving)    Fixed (payment), Variable (payment)
Debt      (debt)      Debt I Owe (payment), Debt Owed To Me (receive)
Transfer  (transfer)  Internal Transfer (payment)
```

`seed_user_types(uuid)` is idempotent (system types matched by
`system_key`, subtypes by name under their type) and may be called by a
signed-in user only for themselves. Running `setup.sql` also backfills
profiles for auth users who registered before the setup was applied;
existing profiles and their data are untouched. Caveat: if a user renames
a seeded subtype and `seed_user_types` is re-run manually, the original
subtype name is created again — normally it runs once, at registration.

## Row Level Security

- RLS is enabled on **every** table; the `anon` role has no table
  privileges at all.
- Every user-owned table has one owner-only policy for `authenticated`:
  `using (auth.uid() = user_id) with check (auth.uid() = user_id)` for
  select/insert/update/delete.
- `profiles`: users select/update only their own row; admins may select
  all profiles (account management). No client insert/delete. A
  before-update trigger rejects changes to `role`, `status` or `modules`
  by any signed-in caller except an admin acting on **another** user
  (self-lockout protection); service-role Edge Functions and the SQL
  Editor (running as `postgres`) are trusted callers and can still make
  those changes.
- `audit_log`: signed-in users may insert rows with
  `actor_id = auth.uid()`; only admins may select; no update/delete.
- Admins have **no** policies on financial tables and cannot read other
  users' records or files. The service role bypasses RLS and must exist
  only inside Edge Functions.

Status/module gating (pending/blocked users, disabled modules) is not
part of these owner-only policies; it is enforced by the app and Edge
Functions. If database-level gating is wanted later, add it as a new
migration (for example `and exists (select 1 from profiles where id =
auth.uid() and status = 'approved')` on the user-table policies).

## Storage

Private buckets (created by migration, forced `public = false` on re-run):

- `trade-attachments` — paths `<user_id>/<trade_id>/<file>`
- `personal-backups` — paths `<user_id>/<file>`

Policies on `storage.objects` allow select/insert/update/delete only when
the bucket matches and `(storage.foldername(name))[1] = auth.uid()::text`.
Use short-lived signed URLs from the client. No bucket file-size or MIME
limits are set in SQL; upload validation lives in the frontend/Edge
Functions.

## Admin RPCs

Both are `security definer`, raise `42501 Admin access required.` for
non-admins (checked with `is_admin()`: role `admin` **and** status
`approved`), and are executable by `authenticated` only (plus service role).

- `project_stats()` → `jsonb`:
  `{ generated_at, database_size_bytes, users: { total, by_status,
  by_role }, tables: { <table>: row_count, ... }, storage:
  { total_objects, total_bytes, buckets: { <bucket>: { objects, bytes } } } }`
- `user_storage_stats()` → table of
  `(user_id, email, name, attachment_count, attachment_bytes,
  backup_count, backup_bytes, total_bytes)`, one row per profile
  (zeros included), largest total first. Bytes are exact, from Storage
  object metadata.

`is_admin()` is also used by the RLS policies above.

## First admin

Register normally in the app, verify the email code, then run once in the
Supabase SQL Editor (replace the email):

```sql
update public.profiles
set role = 'admin', status = 'approved'
where email = 'owner@example.com';
```
