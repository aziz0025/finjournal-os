# FinJournal OS — Edge Functions

These small server-side functions run on Supabase. They do the things the
browser is not allowed to do directly (approve accounts, delete users,
send email, call the AI provider) and they hold the secret keys, so no
secret ever reaches the browser.

| Function | What it does | Who can call it |
|---|---|---|
| `admin-actions` | Approve / reject / block / activate a user (Ubuntu state machine), set module access or role, delete a user (files + profile + login). Emails the account decision itself and returns `email_sent` | Approved admins only |
| `delete-account` | Delete your own account completely; requires `{password, confirm:"DELETE"}` (password re-verified; blocked for the sole admin) | Any signed-in user, for themselves only |
| `send-email` | New-request alert to admins, account-notice resends, admin test email, report email with PDF attachment to your own address (SMTP or Resend) | Signed-in users; notices + test admins only |
| `ai-assistant` | Claude answers about a summary of your own data; records token counts for the Owner | Approved users |
| `market-prices` | Read-only IG market DETAILS only (v13.18.1) for exactly 10 symbols (XAUUSD, EURUSD, GBPUSD, USDJPY, USDCHF, XAGUSD, BTCUSD, US30, NAS100, USOIL): price/bid/ask/spread/daily change %/high/low/status/updated, shared 1.5s cache, labelled public fallback with no fabricated bid/ask. No chart, signals, candle storage, background evaluator, Telegram, or order/position endpoints | Approved users (`{action:"snapshot"}` only) |
| `ctrader-link` | Direct cTrader connection (v14.22.0), view only: reads the user's own accounts through the official Open API and adds the trades to the journal. Tokens are stored encrypted. The database schedule wakes it every 3 minutes when a link is due |

Shared code lives in `_shared/` (`cors.ts`, `supabase.ts`, `email.ts`).

## Secrets

Set these in **Supabase Dashboard → Edge Functions → Secrets**
(or with the CLI, see below). `SUPABASE_URL` and
`SUPABASE_SERVICE_ROLE_KEY` are added by Supabase automatically — you do
not set them, and you must never copy the service-role key anywhere else.

| Secret | Required? | Example |
|---|---|---|
| `ALLOWED_ORIGIN` | Recommended | `https://yourname.github.io` (your GitHub Pages origin, no path) |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM` | For email (preferred) | `smtp.gmail.com` / `587` / sender email / app password / `FinJournal OS <sender>` |
| `RESEND_API_KEY` + `EMAIL_FROM` | Email alternative | `re_...` from resend.com |
| `AI_API_KEY` | Optional (AI) | Claude API key |
| `AI_MODEL` | Optional | `claude-haiku-5-5` (default) |
| `IG_USERNAME` / `IG_PASSWORD` / `IG_API_KEY` | For Market page | Your IG login + API key (My IG → Settings → API keys) |
| `IG_ENV` | For Market page | `demo` or `live` — must match the IG account above |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` / `MARKET_CRON_SECRET` | No longer used (v13.18.1) | Market alerts/background evaluator were removed; these may be deleted |

Without SMTP/Resend secrets, `send-email` replies
`{ ok: false, error: "email_not_configured", message: "..." }` naming the
secrets to set, and the app keeps working. Without `AI_API_KEY` (and no
per-request user key), `ai-assistant` returns an offline summary of the
provided numbers: `{ ok: true, mode: "offline", answer: "..." }`.
Without the IG secrets, `market-prices` replies HTTP 200
`{ ok: true, configured: false, missing: [...] }` (secret names only)
and the Market page shows setup instructions. The IG login is only
used to read prices (`POST /session`, `GET /markets` snapshots/search only);
the function contains no trading endpoints, and IG credentials must
only ever be entered as Edge Function secrets — never in GitHub,
the website settings or chat.

## Deploy — Option A: Supabase Dashboard (no terminal)

1. Open your project at [supabase.com/dashboard](https://supabase.com/dashboard).
2. In the left menu click **Edge Functions**.
3. Click **Deploy a new function** → **Via Editor**.
4. Name it exactly `admin-actions`.
5. Delete the sample code, then paste the single-file bundle
   `edge-functions/admin-actions.ts` (shared helpers already inlined;
   regenerate with `python3 scripts/build-edge-bundles.py edge-functions`).
6. Click **Deploy function**.
7. Repeat for `delete-account`, `send-email`, `ai-assistant`, and
   `market-prices` (new in v13.13.0).
8. Open **Edge Functions → Secrets** and add the secrets from the table
   above. Redeploy (or wait a minute) after changing secrets.

Keep **Verify JWT** switched **ON** for `admin-actions`,
`delete-account`, `send-email` and `ai-assistant` (it is on by
default). Turn **Verify JWT OFF for `market-prices` only**:
the project publishable key (`sb_publishable_...`) is not a
JWT, and `market-prices` enforces its own gate itself — a
verified signed-in approved user for its only action
(`snapshot`).

## Deploy — Option B: Supabase CLI (recommended)

From the project folder, with the
[Supabase CLI](https://supabase.com/docs/guides/cli) installed:

```bash
supabase login
supabase link --project-ref YOUR_PROJECT_REF
supabase functions deploy admin-actions
supabase functions deploy delete-account
supabase functions deploy send-email
supabase functions deploy ai-assistant
supabase functions deploy market-prices
supabase secrets set ALLOWED_ORIGIN=https://yourname.github.io
supabase secrets set SMTP_HOST=smtp.gmail.com SMTP_PORT=587 SMTP_USER=sender@example.com SMTP_PASS=app-password SMTP_FROM="FinJournal OS <sender@example.com>"
# Optional AI:
supabase secrets set AI_API_KEY=your_key AI_MODEL=claude-haiku-5-5
```

Your project ref is the short code in your Supabase project URL:
`https://supabase.com/dashboard/project/<PROJECT_REF>`.

## How the frontend calls them

```ts
const { data, error } = await supabase.functions.invoke("admin-actions", {
  body: { action: "approve", user_id: someUserId },
});
```

Every function returns JSON: `{ ok: true, ... }` on success, or
`{ ok: false, error: "...", message: "..." }` with a friendly message.
Internal errors and secret values are never included in responses.

## ctrader-link (v14.22.0)

- Verify JWT OFF (the database schedule has no login). Every action except `tick` checks the signed-in user itself; `tick` returns nothing and only runs links that are due.
- Secrets: `CTRADER_CLIENT_ID` and `CTRADER_CLIENT_SECRET` of an app registered at openapi.ctrader.com (status Active). Register the site address, with the last slash, as its redirect address.
- Without these secrets the app shows the set-up steps to the owner and nothing else changes.
- A new client secret makes the stored tokens unreadable: every user then connects once again.
