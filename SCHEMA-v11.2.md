# FinJournal OS Supabase Edition — schema contract v11.2.0

Backend matches Ubuntu FinJournal OS **v11.1.0** behaviour; site release
**v11.2.0** is the parity release (canonical vocabulary + Edge Function
contracts below). This is the contract for
the frontend agent: table/column names below are final. Existing Supabase
names were kept (no renames, so live data and current `src/lib` keep
working); Ubuntu names are shown where they differ.

- Fresh install: `setup.sql` · Existing live project: `upgrade-v11.2.sql`
  (same body as `upgrade.sql`; copy in
  `your_files/finjournal-os/upgrade-v11.2.sql`) · CLI:
  `supabase/migrations/` 0001–0006 in order (`0006_v11_2.sql` is the
  v11.2 delta and must run after `0005_v11_1.sql`).
- `setup.sql`/`upgrade.sql`/`upgrade-v11.2.sql` contain the **same
  idempotent additive SQL body** (0005 + 0006); safe to run twice, never
  deletes data. Regenerate with `scripts/build-sql.py`.
- Verify: `select value from public.app_meta where key='schema_version'`
  → `11.2.0` (`app_version` is also `11.2.0`). Frontend may read
  `app_meta` (authenticated, read-only).
- Test: `node tests/schema.test.mjs` (embedded Postgres via
  `@electric-sql/pglite`, `npm i --no-save @electric-sql/pglite`).

## Privacy / RLS (every table)

- RLS enabled on **all 24 tables**. User tables: `auth.uid() = user_id`
  **and** profile `status='approved'` for select/insert/update/delete.
  Pending/rejected/blocked/unverified users get nothing via the API.
- **Admins have no policy on financial tables** — an admin sees only
  `profiles` (all rows, read-only), `audit_log` (read), and aggregate
  RPCs `project_stats()` / `user_storage_stats()` (counts/sizes only).
- `profiles`: own row select/update; trigger blocks changing
  `role/status/modules/email/email_verified/approved_at/approved_by`
  except via Edge Functions
  (service role), SQL Editor, or an admin acting on *another* user.
- Cross-user FK guard trigger: referencing another user's
  account/type/subtype/category/goal/debt/plan/transaction/trade/
  trading account/symbol is rejected (`42501`), even though FK checks
  bypass RLS. **Backup restore must insert parents before children.**
- Storage buckets `trade-attachments` (15 MB/file) and `personal-backups`
  (50 MB/file), private, objects only under `<user_id>/...`, approved
  owner only. Admin sees no objects.
- `audit_log`: clients append own entries (or RPC `log_audit(action,
  details)`); profile role/status/modules changes are auto-audited.
  Never put financial record contents in `details`.

## Registration flow

`auth.users` insert → profile `unverified` + seeded types/subtypes/
symbols/settings → email confirmed (6-digit code) → `pending` → admin
approves via `admin-actions` → `approved` (+`approved_at/approved_by`).

## Tables (24)

All user tables have `id uuid`, `user_id`, `created_at`, `updated_at`
unless noted. Money is `numeric`, dates `date`, timestamps `timestamptz`.

| Table | Key columns (Ubuntu name if different) |
|---|---|
| `profiles` | `id`=auth uid, `email`, `name`, `role` user/admin, `status` unverified/pending/approved/rejected/blocked, `modules` jsonb (keys finance/trading/ai/reports/**budget+budgets synced**/planning/work, missing=true), `base_currency`, `timezone`, `email_verified`, `last_seen_at`, `current_page` (=Ubuntu last_page; update via RPC `heartbeat(p_page)`), `approved_at`, `approved_by` |
| `accounts` | `name`, `kind` (=type: bank/wallet/cash/crypto/other for new writes), `currency`, `opening_balance`, `archived`, `color`, `icon`, `notes`, `sort_order`, `is_default` |
| `transaction_types` | `name`, `system_key` income/expenses/saving/debt/transfer/null, `color`, `icon`, `archived`, `sort_order`, `is_system`; unique `(user_id,system_key)` |
| `subtypes` | `type_id`, `name`, `system_key` fixed/variable/needed/wanted/debt_i_owe/debt_owed_to_me/internal_transfer/null, `default_direction`, `color`, `icon`, `archived`, `sort_order`, `is_system`; unique `(type_id,system_key)` |
| `categories` | `subtype_id` nullable, `parent_id`, `name`, `type_key` legacy slug income/expense/saving/debt/transfer, `color`, `icon`, `archived`, `sort_order` |
| `transactions` | `account_id`, `type_id`/`subtype_id`/`category_id`/`goal_id`/`debt_id` nullable, `amount>0`, `currency`, `direction` receive/payment, `occurred_on` (=date), `description`, `note`, `notes`, `type_key`, `debt_event` ''/opening/settlement |
| `transfers` | `from_account_id`, `to_account_id`, `from_amount` (=amount), `to_amount` nullable, `rate` (=exchange_rate), `fee`, `category_id`, `occurred_on`, `description`, `note` |
| `budgets` | `name`, `kind` expense/income/saving/investment/**debt_repayment**/trading/category/monthly/yearly, `period_type` **month/year/custom**, `period_start/end` (=start/end_date), `month` YYYY-MM, `year`, `amount` (=planned_amount), `currency`, type/subtype/category/account/goal/debt links, `alert_threshold`, `capital_amount`, `max_risk_percent`, `daily_loss_limit`, `weekly_loss_limit`, `notes`, `archived` |
| `plans` | `name` (=title), `kind` income/expense/saving/investment/**debt**/trading/monthly/yearly, `period_type` **month/year/custom**, `period_start/end`, `month`, `year`, `planned_amount`, `currency`, links as budgets, `notes`, `archived` |
| `plan_links` | `plan_id`, `transaction_id`, unique pair (=Ubuntu plan_transaction_links). Linked transactions determine plan actual (v11.1) |
| `goals` | `name`, `target_amount`, `current_amount`, `currency`, `deadline` (=target_date), `status`, `notes`, `color`, `icon`, `archived` |
| `debts` | `name`, `counterparty`, `direction` owed_by_me/owed_to_me not null (legacy `kind` owe/owed kept), `amount`, `paid_amount`, `currency`, `due_date`, `status`, `notes`, `account_id`, `start_date`, `record_only`, `opening_transaction_id`, `applied_to_account` (trigger-derived: opening tx set and not record_only; read-only in practice) |
| `work_settings` | PK `user_id`; `contract_hours_week` (≤168), `contract_hours_month` (≤744), `daily_overtime_threshold_hours` (≤24), `hourly_wage`, `currency` (=wage_currency) |
| `work_entries` | `work_date` (=date), `start_time`, `end_time`, `break_minutes`, `kind` (=entry_type, canonical only: work/holiday_public/holiday_personal/absence_sick/absence_vacation/absence_unpaid/absence_other; legacy shift/holiday/absence backfilled), `absence_type` (legacy), `shift_name`, `workplace`, `note` (=notes), `paid` (absence_unpaid ⇒ paid=false, enforced) |
| `trading_accounts` | `broker_name`, `account_number` text, `account_type` real/demo/prop/other, `platform`, `server_name`, `currency`, `leverage`, `initial_balance`, `notes`, `is_default`, `archived` |
| `trading_cash_movements` | `trading_account_id`, `kind` deposit/withdrawal/bonus/fee/adjustment (adjustment signed, others positive), `amount`, `occurred_on`, `note` |
| `trading_symbols` | `name`, `name_normalized` generated (unique per user), `contract_size`, `pip_size`, `pip_value_per_lot` nullable, `digits`, `currency`, `archived`, `sort_order` |
| `trades` | see below |
| `trade_attachments` | `trade_id`, `storage_path` `<user_id>/<trade_id>/<file>`, `file_name`, `content_type`, `size_bytes` (≤15 MB), `caption`, `label`, `sort_order` (gallery order; backfilled by created_at) |
| `exchange_rates` | `base_currency`, `quote_currency` (=Ubuntu currency), `rate`, `rate_date`, `note`; unique `(user_id,base,quote,rate_date)`; 1 base = rate quote |
| `personal_backups` | `file_name`, `storage_path`, `label`, `size_bytes`, `counts` jsonb, `source`, `app_version`, `checksum`, `is_safety_snapshot`, `restored_at`, `schema_version` |
| `user_settings` | PK `user_id`; `settings` jsonb (prefs only — never API keys/passwords) |
| `audit_log` | `actor_id`, `actor_email`, `target_user_id`, `action`, `details` jsonb, `created_at` |
| `app_meta` | `key`, `value` (schema_version) |

### trades (manual journal only — no MetaTrader/broker connection)

`trading_account_id` nullable (SET NULL on account delete), `symbol_id`
nullable, `instrument`, `direction` buy/sell, `order_type`
buy/buy_limit/buy_stop/sell/sell_limit/sell_stop, `status`
pending/open/closed/cancelled, `result` win/loss/break_even/cancel/null,
`close_reason` take_profit/stop_loss/manual_close/null, `entry_price`,
`exit_price`, `stop_loss`, `take_profit`, `lot_size`, `risk_amount`,
`risk_percent`, `pnl` (=profit_loss), `open_pnl` (=open_profit_loss),
`mae`, `mfe`, `commission`, `swap`, `currency`, `strategy`, `session`,
`close_session`, `risk_auto`, `session_auto`, `opened_at`, `closed_at`,
`notes`, `emotions`, `emotion_before/during/after`, `mistakes`,
`lessons`, `screenshot_filename` (legacy), `source` default 'manual'.
Session/close_session vocabulary is the Ubuntu set (Sydney, Tokyo,
London, New York, the three overlaps, Off-hours, Overlap, Other).
Exactly one default trading account (and finance account) per user:
a trigger clears the others when `is_default` is set true.

Frontend derives (as Ubuntu): direction from order_type; result from
status/pnl unless manual override on closed; risk from symbol spec when
`risk_auto`; session/close_session from opened/closed_at in profile
timezone when `session_auto`; trading-account balance = initial_balance
+ movements (deposit/bonus/adjustment add, withdrawal/fee subtract) +
closed pnl; equity = balance + open_pnl. Debt movement: received, paid
and net separate, never negative in charts. FX: amounts without a dated
rate are excluded from base totals with a warning, never 1:1.

Seeded per user: 5 types + 9 subtypes (exact Ubuntu structure), 14
symbols (XAUUSD, EURUSD, GBPUSD, USDJPY, GBPJPY, AUDUSD, NZDUSD, USDCAD,
USDCHF, BTCUSD, ETHUSD, US30, NAS100, SPX500 with Ubuntu specs).
RPCs `seed_user_types(uid)` / `seed_user_symbols(uid)` are idempotent
(self or admin only). Note: re-running upgrade re-seeds symbols/types a
user deleted entirely — by design, matching Ubuntu lazy seeding.

`USER_TABLES` for backup should add: `trading_accounts`,
`trading_cash_movements`, `trading_symbols`, `user_settings` (parents
before children: trading_accounts/symbols before trades/movements).

## Edge Functions (verify_jwt = true for all)

Paste bundles: `edge-functions/*.ts` in this repo (copy:
`your_files/finjournal-os/edge-functions/*.ts`; regenerate:
`scripts/build-edge-bundles.py [output-dir]`). No secrets in code.
Shared mailer: `supabase/functions/_shared/email.ts` (inlined into the
admin-actions and send-email bundles only).

- `admin-actions` (approved admin): `{action, user_id}` with
  `approve|reject|block|activate|unblock` under the Ubuntu state machine
  (approve: pending/rejected→approved, verified only; reject:
  pending/unverified→rejected; block: approved→blocked, never self/last
  admin; activate: blocked/rejected→approved, verified only — anything
  else returns 422 `invalid_transition`), `{action:"set_modules",
  user_id, modules, notify?}` (whitelisted keys, merged over defaults,
  budget↔budgets synced; emails only when `notify:true` and something
  changed), `{action:"set_role", user_id, role}` (not self; admin needs
  approved+verified; last-admin protected), `{action:"delete_user",
  user_id, confirm:"DELETE"}`. Status/role/delete **send the account
  notice email themselves** and return `email_sent` true/false (+
  `email_error`); the frontend must not fire a second send-email call.
  Aliases: `delete`, `modules`, `role`.
- `delete-account`: caller only; **requires**
  `{password, confirm:"DELETE"}` (aliases `current_password`,
  `confirmation`). Password is re-verified against Supabase Auth
  (wrong → 403 `invalid_password`, missing → 400 `password_required`);
  last admin protected.
- `send-email`: `{kind:"admin_new_request"}` (pending/unverified self →
  admins), `{kind:"approval|rejection|blocked|activated|role_changed|
  modules_changed", user_id}` (admin; manual resend — admin-actions
  already emails), `{kind:"test"}` (**approved admin only** → own
  email), `{kind:"report", subject, html, text, attachment_base64?,
  attachment_filename?}` (→ own email only; aliases `pdf_base64`/
  `pdf_filename` or nested `attachment{filename,content_base64,
  content_type}`; PDF magic + ~5 MB cap validated). Recipients always
  from `profiles`. Sender: SMTP secrets
  `SMTP_HOST/PORT/USER/PASS/FROM/TLS` preferred, else
  `RESEND_API_KEY`+`EMAIL_FROM`. Unconfigured →
  `{ok:false,error:"email_not_configured",message:"…secrets to set…"}`.
  (Auth 6-digit codes use Supabase Auth SMTP/templates, not this.)
- `ai-assistant`: `{summary, question|message, user_api_key?,
  ai_base_url?, ai_model?|model?}`. Approved + `modules.ai !== false`.
  Server `AI_API_KEY`/`AI_BASE_URL`/`AI_MODEL` or per-request user key
  (never stored; https public URLs only, 30 s provider timeout).
  No key / provider failure → `{ok:true, mode:"offline", answer}` from
  the summary numbers only; bullet **and numbered** list formats
  honoured. Success → `{ok:true, mode:"ai", answer}`. Best-effort
  per-user rate limits return 429 `rate_limited` (also on send-email
  and delete-account password attempts).

## Limitations

- No whole-server backup/restore, no server system metrics, no Ollama:
  Supabase project backups + personal backups + optional AI key instead.
- Password-reset/email codes are Supabase Auth (6-digit templates), so
  Ubuntu `password_reset_codes` has no table here.
- Recurring transactions / file import do not exist (same as Ubuntu).
- Edge Functions were syntax-checked (esbuild) but not deployed/live
  tested from here; SMTP via denomailer needs one live test email.
