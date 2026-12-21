# Background Market evaluator setup — v13.15.3

This turns on the every-minute server-side evaluator: Supabase
**pg_cron** ticks every minute, **pg_net** calls the
`market-prices` Edge Function, and the function collects
XAUUSD/EURUSD prices (rolling latest 300 candles), records strict
M5 SMC signals (minimum 1:3 RR, confidence >= 70, kill zone + HTF alignment + sweep + displacement + FVG/OB, 2-hour cooldown, one open per symbol/direction; other timeframes are analysis only and are never recorded or notified), follows open signals to
triggered / TP / SL / Expired / Invalidated, and sends Telegram
alerts — **with the app closed**.

You create one internal secret and store it in two places (Edge
Function secrets + Supabase Vault). The value never goes in SQL,
GitHub, the website, a screenshot or chat. This guide uses names
only.

**Already set up on v13.15.2?** Your cron job, background
tables and every secret stay exactly as they are — do not
recreate or rotate anything for v13.15.3. You only need:
Step 0 (back up), Step 5 with `upgrade-v13.15.3.sql` (deletes
the old M15 / under-1:3 signal history, keeps the cron job and
tables), Step 6 (redeploy `market-prices`, Verify JWT OFF for
that function only), and Step 7 (upload + verify).

## How the security works (read once)

- The cron job command stored in the database contains **no
  secret**: it only calls
  `select public.invoke_market_background_evaluator();`
- That function reads three values from **Vault by name** at call
  time and sends them as HTTP headers to your own Edge Function.
- The Edge Function compares the `x-market-cron-secret` header
  with its `MARKET_CRON_SECRET` secret using a constant-time
  comparison. Only an exact match may run the background action
  without a signed-in user. Every other action still requires a
  signed-in approved user; an owner/admin can also run one check
  manually from the Market page.
- **Verify JWT is OFF for `market-prices` only.** The project
  publishable key (`sb_publishable_...`) is not a JWT, so the
  platform Verify JWT check rejects pg_net's call before the
  function runs. The function enforces its own gate itself: a
  verified signed-in approved user for every normal action, and
  the exact internal secret (or an owner/admin login) for the
  background action. Every other Edge Function keeps
  **Verify JWT ON**. The **service-role key is never sent over
  HTTP** and must not be put in Vault for this.
- Overlapping ticks cannot double-run: the database allows
  exactly one `running` background run, and Telegram alerts are
  claimed once per signal/event before sending.

## Step 0 — Back up

In the app: **Settings → Personal backup → export/download**, and
keep the file off the site.

## Step 1 — Generate the internal secret (on your own computer)

Generate a long random value, for example with a password manager
(32+ characters) or, in a terminal on your own computer:

```text
openssl rand -hex 32
```

Keep it in your password manager for the next two steps. Do not
send it to anyone or paste it into chat/GitHub/SQL. Minimum
accepted length is 16 characters; 32+ is strongly advised.

## Step 2 — Edge Function secret

Supabase Dashboard → **Edge Functions → Secrets** → add:

```text
Name:  MARKET_CRON_SECRET
Value: <the value from Step 1>
```

(The existing `IG_*` and `TELEGRAM_BOT_TOKEN` /
`TELEGRAM_CHAT_ID` secrets stay as they are.)

## Step 3 — Vault secrets

Supabase Dashboard → **Project Settings / Database → Vault**
(the Vault page under Database in the Dashboard) → **New secret**,
three times. Names must match exactly:

```text
Name:  market_cron_secret
Value: <the same value from Step 1>

Name:  market_edge_function_url
Value: https://YOUR-PROJECT-REF.supabase.co/functions/v1/market-prices

Name:  market_supabase_anon_key
Value: <your publishable anon key, the same public key the website uses>
```

Replace `YOUR-PROJECT-REF` with your project ref (the short code
in your Supabase project URL). No trailing spaces. The anon key
is the public/publishable one from **Settings → API** — never the
service-role key.

## Step 4 — Enable the extensions

Dashboard → **Database → Extensions**: enable **`pg_cron`** and
**`pg_net`** if they are not already on. (Vault /
`supabase_vault` is normally preinstalled.) The upgrade SQL also
tries to enable them and only prints a notice if it cannot, so
this step first makes the SQL schedule the job in one pass.

## Step 5 — Run the upgrade SQL

Dashboard → **SQL Editor → New query**: paste the whole
`upgrade-v13.15.3.sql` file, click **Run**. Expect
“Success. No rows returned”. A notice like
“…scheduled every minute (pg_cron job …)” confirms the job.
If instead it says the evaluator was **not** scheduled, finish
Step 4 and run the same file again — it is idempotent and
replaces the job instead of duplicating it.

Verify (SQL Editor):

```sql
select value from public.app_meta where key = 'schema_version';
-- expect: 13.15.3

select jobname, schedule, active from cron.job
where jobname = 'finjournal-market-background-every-minute';
-- expect: * * * * *  and  active = true
```

## Step 6 — Redeploy the Edge Function

Dashboard → **Edge Functions → `market-prices`**: paste the whole
`edge-functions/market-prices.ts` file from this release, turn
**Verify JWT OFF for `market-prices` only** (publishable
`sb_publishable_` key is not a JWT — see “How the security
works” above; all other functions keep Verify JWT ON), deploy.
(Do this after Step 2 so the new secret is picked up; if you
change secrets later, redeploy or wait a minute.)

## Step 7 — Upload the site files and verify in Market

Upload the files in `UPLOAD-LIST-v13.15.3.txt`, wait for the
Pages deploy, hard-refresh, confirm version **13.15.3**, then
open **Market**. In the signal panel, **Background evaluator**
should show, within about 1–2 minutes:

- “Background evaluator active (every minute)” (or “finished with
  warnings” with the reason),
- the **last background check** time and status,
- the **next expected** check (the next whole minute).

Owner/admin also gets **Run background check now** for an
immediate manual check. Then close the app: new strict M5
signals (1:3+ RR) and triggered/TP/SL events still arrive on
Telegram.

Useful checks in the SQL Editor (no secret values shown):

```sql
-- Latest background runs
select started_at, finished_at, trigger, status, error_code
from public.market_background_runs
order by started_at desc
limit 10;

-- Recent cron executions
select jobid, status, return_message, start_time, end_time
from cron.job_run_details
order by start_time desc
limit 10;

-- Recent pg_net HTTP responses (status code only matters here)
select id, status_code, created
from net._http_response
order by created desc
limit 10;
```

## Troubleshooting

| Symptom | Likely cause / fix |
|---|---|
| Market says “Waiting for the first background check” | Vault secrets missing/wrong name, cron job not scheduled (re-run Step 5 after Step 4), or the project was paused (free tier) — open the Dashboard to wake it. Check `cron.job` above. |
| `net._http_response` shows **401** | First check **Verify JWT is OFF for `market-prices` only** (the `sb_publishable_` publishable key is not a JWT, so Verify JWT ON rejects the call before the function runs; all other functions keep Verify JWT ON). Then check `market_cron_secret` (Vault) and `MARKET_CRON_SECRET` (Edge secrets) match and the Edge secret is at least 16 characters. Re-enter both secret values carefully, redeploy `market-prices`. |
| Run status **error**, `ig_not_configured` | IG secrets missing/changed. The run log names the missing secret names. |
| Run status **partial**, `no_live_quote` for one symbol | IG returned no live quote for that symbol that minute (market closed / IG hiccup); the other symbol still evaluated. Repeated every minute = check IG account/API key. |
| Signals save but no Telegram | Telegram secrets missing or wrong; failed alerts are retried automatically (failed after ~1 minute, not-configured after ~15 minutes). Use **Send Telegram test** in Market (owner/admin). |
| “Background checks look stopped (stale)” | No run for over 3 minutes: project paused, cron job disabled/deleted, or extensions disabled. Check `cron.job.active`, re-run `upgrade-v13.15.2.sql` then `upgrade-v13.15.3.sql`. |
| A run stays `running` | It is marked `error` (`stale_run_timeout`) automatically after 10 minutes and the next tick proceeds. |

## Pause / disable

SQL Editor (stops the minute tick; data and history stay):

```sql
select cron.unschedule('finjournal-market-background-every-minute');
```

Re-enable by running `upgrade-v13.15.2.sql` then
`upgrade-v13.15.3.sql` again.

## Rotate the internal secret

1. Generate a new value (Step 1).
2. Update the Edge Function secret `MARKET_CRON_SECRET`.
3. Update the Vault secret `market_cron_secret` to the same new
   value.
4. Redeploy `market-prices`, then watch Market for the next
   successful background check (or use **Run background check
   now** — note the manual button uses your login, so also wait
   for one cron tick to prove the new secret pair works).

## Honest limits

- One IG snapshot per minute is collected server-side (plus
  whatever the open app polls). Candles are still built from
  snapshots, so a closed market / paused project leaves gaps;
  the rolling latest-300 retention is unchanged.
- If the Supabase project is paused (free tier inactivity),
  pg_cron does not run until the project is restored.
- Telegram has no idempotency key: alerts are claimed before
  sending and never resent after a recorded success, but a
  function death in the instant between Telegram accepting a
  message and recording it could duplicate that one alert after
  the 10-minute claim timeout.
- Analysis only throughout: nothing here can place, change or
  close a trade, and signals are not financial advice.
