# FinJournal OS — Supabase Edition

Your personal finance and manual Forex trading journal, hosted in the
cloud so you and your friends and family (about 20 people) can use it
from any phone, tablet, or computer — **with no home server to run**.

- Personal accounting: accounts, income, expenses, saving, debt,
  transfers, budgets, planning, goals, work hours, shopping lists
  and reusable templates (checklists where the editable
  Shopping Type -> Category define each item, grouped by type
  with -/+ quantity controls — no prices),
  multi-currency.
- Forex journal: manual trade records with screenshots, strategy,
  session, risk, emotions, and analytics (win rate, profit factor,
  drawdown, performance by strategy / instrument / session).
- Market clock for Sydney / Tokyo / London / New York sessions.
- Market page (v13.18.1, details only): fast read-only live IG
  details for exactly 10 symbols — XAUUSD, EURUSD, GBPUSD, USDJPY,
  USDCHF, XAGUSD, BTCUSD, US30, NAS100 and USOIL — price, bid, ask,
  spread, daily change %, high, low, updated time and status in one
  shared section box (optional; needs IG secrets in Supabase). No
  chart, no signals, nothing stored, nothing in the background.
  It cannot trade.
- Registration with email verification, then **admin approval** —
  nobody gets in unless you approve them.
- Full interface in **English, Deutsch or فارسی** (Persian/Dari,
  right-to-left), chosen on the sign-in screen or in Settings and
  remembered on the device and the account. English is the default;
  records, names, notes, amounts and calculations never change.
- Strict privacy: every user sees **only their own data**. Even the
  admin cannot read anyone's financial records.

This guide is written step by step, click by click. Take your time and
do the steps in order. You do not need to know programming.

---

## How it works (architecture)

```
   Phone / tablet / computer (browser)
                  |
                  v
   GitHub Pages  — hosts the app screens (free)
   (React website, no data stored here)
                  |
                  v
   Supabase (your cloud project)
   ├── Auth            logins, email codes, password reset
   ├── Postgres        the database, protected by Row Level Security
   │                   (each user can only touch their own rows)
   ├── Storage         private trade screenshots + personal backups
   └── Edge Functions  small server programs for admin actions,
                       account deletion, email, and the optional AI
```

Two keys matter. Learn the difference now, it keeps you safe:

| Key | Where it goes | Safe to share? |
|---|---|---|
| **anon / publishable key** | In the website settings (GitHub secret) | Yes — it only works together with a login, and the database rules protect the data |
| **service_role key** + **database password** | Nowhere. They stay inside Supabase | **NEVER share, never paste into the website, never send in a photo** |

---

## Step 1 — Create your Supabase project

1. Go to [supabase.com](https://supabase.com) and click **Start your project**.
2. Sign up / sign in (you can use your GitHub account).
3. Click **New project**.
4. Fill in:
   - **Name:** `finjournal-os`
   - **Database password:** click **Generate a password**, then click the
     copy icon and save it somewhere safe (a password manager or a paper
     notebook at home). **Never share this password with anyone** —
     not in chat, not in a screenshot. You will rarely need it.
   - **Region:** choose the closest European region (for example
     **West EU (Ireland)** or **Central EU (Frankfurt)**).
   - **Pricing plan:** Free is fine to start.
5. Click **Create new project** and wait 1–2 minutes while it is built.

## Step 2 — Create the database tables

**Option A — SQL Editor (easiest, recommended):**

1. In your Supabase project, click **SQL Editor** in the left menu.
2. Click **New query**.
3. Open the file **`setup.sql`** from this project folder, copy **all**
   of it, and paste it into the editor.
4. Click **Run** (bottom right).
5. You should see a success message. If you see a red error, copy the
   error text (not a photo of any password) and ask for help before
   continuing.

This creates all tables, the security rules (Row Level Security), and
the two private file buckets (`trade-attachments` and
`personal-backups`).

**Option B — Supabase CLI (for technical users):**

```bash
supabase login
supabase link --project-ref YOUR_PROJECT_REF
supabase db push
```

This applies the files in `supabase/migrations/` instead. Use **one**
option, not both.

## Step 3 — Auth settings (logins and email codes)

1. In the left menu click **Authentication**, then **Providers**
   (in some layouts: **Authentication → Sign In / Providers**).
2. Make sure **Email** is enabled.
3. Turn **Confirm email** **ON**. New users must type the 6-digit code
   sent to their email before their request reaches you.
4. If you see options for the code: set **OTP length** to **6** and the
   expiry to **3600** seconds (1 hour) if asked.
5. Click **Authentication → URL Configuration**:
   - **Site URL:** your GitHub Pages address (you will get it in Step 6,
     for example `https://yourname.github.io/finjournal-os/`).
     You can come back and fill this in after Step 6 — but do not skip it.
   - **Redirect URLs:** click **Add URL** and add the same address, and
     also the same address with `/**` at the end, for example
     `https://yourname.github.io/finjournal-os/**`.
6. **Recommended:** set up custom SMTP later (see
   [Email setup](#email-setup-resend--custom-smtp)). Supabase's built-in
   email sender is heavily rate-limited on the free plan, so codes can
   be slow or blocked when several friends register.

## Step 4 — Get your Project URL and anon key

1. In the left menu click the gear icon **Project Settings**, then **API**
   (in some layouts: **Settings → API Keys**).
2. Copy these two values and keep them ready for Step 6:
   - **Project URL** — looks like `https://abcdefgh.supabase.co`
   - **anon / publishable key** — the long key labelled `anon` `public`
     (newer projects call it the **publishable key**).
3. On the same page you will also see the **service_role** key.
   **Do not copy it anywhere. Do not share it.** It is the master key
   and it never belongs in the website or in GitHub.


## Step 5 — Create a private GitHub repository and upload the files

1. Go to [github.com](https://github.com), sign in, and click the **+**
   at the top right → **New repository**.
2. **Repository name:** `finjournal-os`
3. Choose **Private**. (Private keeps your code yours. Note: GitHub
   Pages on a private repository requires a paid GitHub plan. If you
   are on the free plan, the repository must be **Public** for Pages to
   work — that is acceptable because the code contains **no secrets**
   and no financial data; your data lives in Supabase. Decide based on
   your plan.)
4. Do **not** tick "Add a README file". Click **Create repository**.

**Upload option A — web upload (no terminal):**

1. On the new empty repository page, click
   **uploading an existing file**.
2. Drag **all the files and folders** of this project into the page.
   Important: include the hidden folders **`.github`** (publishing
   automation) and the **`supabase`** folder. If drag-and-drop misses
   hidden folders, upload them in a second round: use
   **Add file → Upload files** again.
3. At the bottom, write a short message like `First upload` and click
   **Commit changes**.

**Upload option B — git (terminal):**

```bash
cd finjournal-os-supabase
git init
git add .
git commit -m "FinJournal OS - Supabase edition"
git branch -M main
git remote add origin https://github.com/YOURNAME/finjournal-os.git
git push -u origin main
```

Check on GitHub that you can see `setup.sql`, `src/`,
`.github/workflows/`, and `supabase/` in the repository. The
`.env` file must **never** be in GitHub (`.gitignore` already blocks it).

## Step 6 — GitHub secrets and switching on GitHub Pages

1. In your GitHub repository click **Settings** (top menu of the repo).
2. In the left menu click **Secrets and variables → Actions**.
3. Click **New repository secret** and add these two, one at a time.
   The names must be typed **exactly**:

   | Name | Value |
   |---|---|
   | `VITE_SUPABASE_URL` | Your Project URL from Step 4 |
   | `VITE_SUPABASE_ANON_KEY` | Your anon / publishable key from Step 4 |

4. Still in **Settings**, click **Pages** in the left menu.
5. Under **Build and deployment → Source**, choose **GitHub Actions**.
6. Go to the **Actions** tab of the repository. The workflow
   **Deploy to GitHub Pages** should run by itself after your upload.
   If it already ran and failed (because the secrets were not set yet),
   open it and click **Re-run all jobs**. You can also start it any
   time: **Actions → Deploy to GitHub Pages → Run workflow**.
7. When it shows a green tick, your site is live at
   `https://yourname.github.io/finjournal-os/`.
8. **Go back to Supabase** (Step 3, point 5) and put this exact address
   as the **Site URL** and in the **Redirect URLs**. Without this,
   email links and codes will not bring people back to the app.

## Step 7 — Register yourself and become the first admin

1. Open your site address and click **Register**.
2. Register with **your own email** and a strong password.
3. Type the **6-digit code** from your email to verify. (Check spam.)
4. You will see a "waiting for approval" message. That is correct —
   nobody is admin yet, so you promote yourself once, by hand:
5. In Supabase, open **SQL Editor → New query**, paste this, replace
   the email with yours, and click **Run**:

   ```sql
   update public.profiles
   set role = 'admin', status = 'approved'
   where email = 'you@example.com';
   ```

6. Refresh the app and sign in. You are now the admin and can approve
   everyone else from the **Admin** panel inside the app.

## Step 8 — Deploy the Edge Functions (admin actions, email, AI)

These four small server programs live in `supabase/functions/`.
Full details are in
[`supabase/functions/README.md`](supabase/functions/README.md).
Short version:

**With the Supabase CLI (recommended):**

```bash
supabase functions deploy admin-actions
supabase functions deploy delete-account
supabase functions deploy send-email
supabase functions deploy ai-assistant
```

**Or in the Dashboard:** **Edge Functions → Deploy a new function →
Via Editor**, name it exactly (for example `admin-actions`), paste the
code from `supabase/functions/admin-actions/index.ts`, and also add the
two shared files `_shared/cors.ts` and `_shared/supabase.ts` in the
editor's file panel. Repeat for the other three. If the editor does
not allow the `_shared` folder, use the CLI method.

Then set the function **secrets** in
**Supabase Dashboard → Edge Functions → Secrets**
(or `supabase secrets set NAME=value`):

| Secret | Needed for | Example |
|---|---|---|
| `ALLOWED_ORIGIN` | Recommended | `https://yourname.github.io` |
| `RESEND_API_KEY` | Notification + report email | `re_...` from resend.com |
| `EMAIL_FROM` | Notification + report email | `FinJournal OS <noreply@yourdomain.com>` |
| `AI_API_KEY` | Optional AI assistant | Claude API key (platform.claude.com) |
| `AI_MODEL` | Optional | `claude-haiku-5-5` (default) |

Keep **Verify JWT** ON for all four functions (the default).
`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided to the
functions automatically — never set or copy them yourself.

Without `RESEND_API_KEY` the app still works; email buttons will show
a friendly "email is not set up" message. Without `AI_API_KEY` the AI
assistant simply reports that it is not configured.

## Step 9 — Invite your friends and family

1. Send each person your site address
   (`https://yourname.github.io/finjournal-os/`).
2. They click **Register**, enter their email and password, and type
   the 6-digit code from their email.
3. You (the admin) get an email notification if email is set up, and
   the request appears in the app under **Admin**.
4. Click **Approve** (or Reject). They receive an approval email if
   email is set up, and can then sign in and use the app.
5. In the Admin panel you can also switch modules on/off per person,
   block an account, or delete an account completely. You can see who
   is online and basic account information — but **never** their
   financial data.


## Email setup (Resend + custom SMTP)

Two different email paths exist. Set up both for reliable delivery:

**A. Login codes and password resets (Supabase Auth email).**
Supabase's built-in sender is fine for testing but is rate-limited
(only a few emails per hour on the free plan). For real use:
**Authentication → Emails → SMTP Settings** (in some layouts
**Project Settings → Auth → SMTP**), enable custom SMTP and enter the
details from your email provider (for example Resend's SMTP, or a
dedicated Gmail account with an app password).

**B. App emails (new-request alerts, approval, reports).**
These are sent by the `send-email` Edge Function through
[Resend](https://resend.com):

1. Create a free Resend account.
2. **Domains → Add domain**: add a domain you own. Resend shows DNS
   records (**SPF** and **DKIM**) to add at your domain provider.
   Add them exactly as shown and wait for the domain to show
   **Verified**. (Without your own domain you can only send test email
   to yourself from `onboarding@resend.dev`.)
3. **API Keys → Create API key**, copy it once.
4. In Supabase **Edge Functions → Secrets** set:
   - `RESEND_API_KEY` = the key you copied
   - `EMAIL_FROM` = `FinJournal OS <noreply@yourdomain.com>`
     (an address on your verified domain)

Report emails always go to the signed-in person's **own** registered
email. The app can never email an arbitrary address.

## Updating the app later

- **Website changes:** upload/commit the changed files to the `main`
  branch on GitHub. The **Deploy to GitHub Pages** workflow rebuilds
  and publishes automatically (watch the **Actions** tab).
- **Database changes:** when an update includes a new file in
  `supabase/migrations/` (or SQL instructions), run that SQL once in
  the Supabase **SQL Editor**, or `supabase db push` with the CLI.
- **Edge Function changes:** redeploy the changed function (Step 8).
- **Never** reset or delete the production database to "fix" an update.
  If something fails, stop and ask for help with the exact error text.

## Backups

- **In the app:** every user has **Settings → My backup** to create,
  download, and restore a backup of **their own** data. Encourage
  everyone to download one regularly and keep it somewhere safe.
- **Supabase platform backups:** depend on your plan. The free plan
  does **not** include automatic daily backups you can restore from;
  paid plans include daily backups (and point-in-time recovery as an
  add-on). Check **Project Settings → Database → Backups**.
- **Manual export:** in the Supabase Dashboard, **Table Editor** can
  export tables to CSV, and the CLI can dump the database
  (`supabase db dump`). Do this before any big change.

## Security checklist

- [ ] Repository is private, or public with **no secrets** in it
      (only the anon key is used by the website, via GitHub secrets).
- [ ] `service_role` key and database password have never been shared,
      photographed, or pasted into GitHub/the website.
- [ ] Confirm email is ON; OTP length 6.
- [ ] Site URL + Redirect URLs in Supabase match your Pages address.
- [ ] `ALLOWED_ORIGIN` secret is set to your Pages origin.
- [ ] Verify JWT is ON for all four Edge Functions.
- [ ] Only people you know are approved; review the Admin list now
      and then; block or delete accounts that should no longer exist.
- [ ] Your own admin password is strong and unique; your Supabase and
      GitHub accounts use two-factor authentication.
- [ ] Everyone downloads a personal backup from time to time.

## Free-tier limits and pausing — please read

- Supabase free projects **pause after about a week of inactivity**.
  If the app suddenly cannot connect, open the Supabase Dashboard and
  click **Restore / Unpause** on the project. Regular use by you and
  your friends normally prevents pausing. A paid plan removes pausing.
- Free plan limits (check current numbers on supabase.com/pricing):
  limited database size (about 500 MB), file storage (about 1 GB),
  and monthly active users — all comfortably enough for ~20 people,
  but trade screenshots add up; keep an eye on storage.
- GitHub Pages is free and has generous bandwidth limits for a small
  private group.
- Resend's free tier allows a limited number of emails per day/month,
  which is enough for account notifications and occasional reports.

## Troubleshooting

**Blank page / white screen**
- Wait 2–3 minutes after a deploy, then hard-refresh
  (Ctrl+Shift+R, or close and reopen the tab on a phone).
- Check the **Actions** tab on GitHub: did **Deploy to GitHub Pages**
  finish with a green tick? If it failed, open the failed step and
  read the last red lines.
- Confirm the two GitHub secrets exist with the exact names
  `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`, then re-run the
  workflow (**Actions → Deploy to GitHub Pages → Run workflow**).
  Secrets are baked in at build time, so changing them needs a rebuild.

**Email code never arrives / link goes to the wrong place**
- Check spam/junk. Wait a few minutes — the built-in sender is slow.
- Supabase **Authentication → URL Configuration**: Site URL and
  Redirect URLs must exactly match your Pages address (Step 3/6).
- Set up custom SMTP (Email setup, part A) if codes are often missing.

**"Permission denied" / RLS errors in the app**
- This usually means `setup.sql` did not run completely, or the user
  is not approved yet. Check **Table Editor → profiles**: the person's
  `status` should be `approved`.
- Re-run `setup.sql` only if advised — first check the SQL Editor
  history for the error from the original run.

**Admin buttons fail / "function not deployed"**
- Deploy all four Edge Functions (Step 8) with the exact names
  `admin-actions`, `delete-account`, `send-email`, `ai-assistant`.
- Check **Edge Functions → Logs** in Supabase for the real error.
- If email buttons say "email is not set up", add `RESEND_API_KEY`
  and `EMAIL_FROM` secrets (Step 8) — this is expected until then.

**App cannot connect at all**
- The Supabase project may be paused (free tier). Open the Dashboard
  and unpause it.
- Confirm the Project URL in the GitHub secret has no trailing spaces
  and matches **Project Settings → API**.

## Honest limitations

- **PDF reports** are produced through the browser's print dialog
  (Save as PDF) and/or emailed as a summary; layout depends on the
  browser. There is no server-side PDF engine.
- **AI assistant is optional** and off until you add an `AI_API_KEY`.
  It only analyses a summary of your own data; it is not financial
  advice and never trades for you. There is no MT5 or broker
  connection — all trades are entered manually.
- **Moving data from the Ubuntu (self-hosted) edition:** each user can
  download their personal backup JSON there and try importing it here
  via **Settings → My backup → Restore/Upload**. The formats are
  designed to be compatible, but treat the first import as a test:
  import into a fresh account, check accounts, transactions, and
  trades carefully, and keep the original backup file untouched.
  Passwords and logins do **not** move — everyone registers fresh here.
- **No home server means no local Ollama AI** and no offline use;
  the app needs internet, and your data lives in your Supabase cloud
  project (protected by Row Level Security and your admin approval).
- Email delivery depends on your Resend/SMTP setup and domain DNS;
  without a verified domain, app email is limited to testing.

---

*FinJournal OS — Supabase Edition. English-only interface.
Your data is yours: export a personal backup any time.*

---

## Upgrade to v11.2.0 (existing GitHub + Supabase project)

v11.2.0 is the parity release: the site now matches the Ubuntu app
item by item (same numbers, same labels, same account rules). Your
existing site, accounts, SMTP settings, 6-digit email templates and
admin account stay as they are. Do the steps in this exact order, one
at a time:

1. **Back up first.** In the app: Settings → Personal backup →
   export/download. Keep the file off the site (for example in your
   Downloads folder). Do not skip this.
2. **Database:** Supabase Dashboard → **SQL Editor** → **New query** →
   paste all of `upgrade-v11.2.sql` → **Run**. Expect
   "Success. No rows returned". It is safe to run twice and does not
   delete data. Check: run
   `select value from public.app_meta where key = 'schema_version';`
   — it must show `11.2.0`.
3. **Edge Functions (all four, one at a time):** Supabase Dashboard →
   **Edge Functions** → open `admin-actions` → click in the code
   editor → **Ctrl+A** (select all) → **Ctrl+V** (paste the whole
   `edge-functions/admin-actions.ts` file) → keep **Verify JWT ON** →
   **Deploy**. Repeat exactly the same way for `delete-account`,
   `send-email` and `ai-assistant`, each with its matching file from
   `edge-functions/`. Check secrets are present (Edge Functions →
   Secrets): `ALLOWED_ORIGIN` (your GitHub Pages origin), and for
   email either SMTP (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`,
   `SMTP_PASS`, `SMTP_FROM`) or Resend (`RESEND_API_KEY`,
   `EMAIL_FROM`). Never share the service_role key or database
   password, and never paste them into GitHub.
4. **GitHub code:** upload/replace the changed files in your
   repository (in practice: replace the whole package contents,
   including the hidden `.github/workflows/` folder). Keep your
   Actions secrets `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`
   — do not delete them. Commit/push to `main`.
5. **Deploy:** GitHub → **Actions** → wait for "Deploy to GitHub
   Pages" to finish green.
6. **Check:** open your site, hard-refresh (Ctrl+Shift+R), sign in as
   admin, confirm version **11.2.0** is shown. Send yourself a test
   email from the Admin panel (Email settings → Send test email) and
   confirm it arrives. Open Trading → Accounts and Settings →
   Trading symbols. If a banner says to run the latest upgrade SQL,
   step 2 did not finish — run `upgrade-v11.2.sql` again.

Notes: deleting your own account now asks for your password plus
typing DELETE (same as the Ubuntu app). Approving, rejecting,
blocking or activating a user emails them automatically. Data from
the Ubuntu-server edition does **not** move automatically; use
personal backup export/import per user if you want to copy data, and
do not enter the same data in both editions.


---

## Upgrade to v13.4.0 (Shopping lists)

v13.4.0 adds the **Shopping** module: multiple shopping lists
(name, date, store), each a checklist of items with quantity, unit,
category and note that you check off as you shop — no prices. It is
on by default for everyone and can be switched off per person in
Admin → Users. Lists are private per user (even the admin cannot
see them), and they are included in Combined reports and in
personal backup/restore.

1. **Back up first.** Settings → My backup → create/download, and
   keep the file off the site.
2. **Database:** Supabase Dashboard → **SQL Editor** → **New query**
   → paste all of `upgrade-v13.4.sql` → **Run**. Expect
   "Success. No rows returned". Safe to run twice, deletes nothing.
   Check `select value from public.app_meta where key =
   'schema_version';` — it must show `13.4.0`.
3. **Edge Function:** redeploy `admin-actions` from
   `edge-functions/admin-actions.ts` (Verify JWT ON), so the Admin
   module toggle knows the Shopping flag.
4. **GitHub code:** upload the changed files, wait for the Pages
   deploy to go green, hard-refresh, and confirm version
   **13.4.0**. Open **Shopping**, create a list, quick-add an item
   with quantity and unit, and check it off.


## Upgrade to v13.5.0 (Shopping types, subtypes and templates)

v13.5.0 extends **Shopping**: every item now has an editable
**Type** (Food, Drink, Household, Personal care, …), **Subtype**
and **Category**. The item form suggests sensible defaults, and
any custom value you type is saved on the item and offered again
next time. Lists can be reused: **Save as template** keeps a
reusable copy, **Create list from template** starts a fresh
unchecked list for the next shop, **Duplicate** copies any list,
and **Reset (uncheck all)** readies the same list again. Existing
lists and items are preserved exactly as they are, templates are
not counted in Shopping progress or reports, and there are still
no prices anywhere. Reports (preview, PDF/print, email, Shopping
CSV) and personal backup/restore include type, subtype, category
and templates.

1. **Back up first.** Settings → My backup → create/download, and
   keep the file off the site.
2. **Database:** Supabase Dashboard → **SQL Editor** → **New query**
   → paste all of `upgrade-v13.5.sql` → **Run**. Expect
   "Success. No rows returned". Safe to run twice, deletes nothing,
   and keeps every existing list and item. Check
   `select value from public.app_meta where key =
   'schema_version';` — it must show `13.5.0`.
3. **Edge Functions:** no change needed (only the version header
   comment changed), so redeploying them is not required.
4. **GitHub code:** upload the changed files, wait for the Pages
   deploy to go green, hard-refresh, and confirm version
   **13.5.0**. Open **Shopping**, edit an item's type/subtype/
   category, save a list as a template, and create a list from it.


## Upgrade to v13.6.0 (bank statement import)

v13.6.0 adds **Import statement** to Finance → Transactions:
VR Bank (Volksbank/Raiffeisen), N26 and Revolut statements as
**PDF or CSV**, plus a generic CSV fallback. Choose the account
explicitly (there is no default), leave the bank on auto-detect or
override it, and pick the file. You then get a preview — date,
description, signed amount, Receive/Payment, editable
Type/Subtype/Category per row (sensible guesses such as
Gehalt → Income/Salary and REWE/EDEKA/Aldi/Lidl → Groceries) and an
include checkbox per row. Duplicates (same account, date, amount
and description as an existing transaction, or repeated in the
file) are flagged and excluded by default. When the statement
prints opening/closing balances, a reconciliation line shows
opening + bookings versus the printed closing balance and
highlights any difference; importing despite a mismatch, a
currency mismatch, or a failed duplicate check needs an explicit
"I want to import anyway" tick. German amounts (`1.234,56`,
`45,67-`, `45,67 S`/`H`, Soll/Haben and Money out/in columns) are
read exactly in cents; ambiguous rows are listed as errors and
never guessed or imported. Pending bookings (Revolut CSV rows
without a completed date and the PDF Pending section) are listed
as excluded and never imported. Imported transactions keep the chosen
account and its currency and carry a note naming the bank and
file. Partial failures are reported per row. PDF reading uses
pdf.js, loaded lazily only when a PDF is imported, so the main
bundle stays light. Scanned/image PDFs have no text layer and
cannot be imported — use the bank's text PDF or CSV export.

1. **Back up first.** Settings → My backup → create/download, and
   keep the file off the site.
2. **Database:** no SQL needed — v13.6.0 adds no tables or
   columns; imported bookings are ordinary transactions.
3. **Edge Functions:** no change needed (only the version header
   comment changed), so redeploying them is not required.
4. **GitHub code:** upload the changed files (including
   `package.json`/`package-lock.json` for the new `pdfjs-dist`
   dependency), wait for the Pages deploy to go green,
   hard-refresh, and confirm version **13.6.0**. Open
   **Finance → Transactions → Import statement**, choose the
   account, and try a statement PDF or CSV; check the preview,
   duplicates and reconciliation before confirming the import.


## Upgrade to v13.6.1 (delete all transactions)

v13.6.1 adds **Delete all transactions** to **Finance →
Transactions** and to **Settings → Danger zone**. Choose all
accounts or one selected account and review the exact preview
first: transaction count, date range, and per-currency
Receive/Payment/Net plus Income/Expenses totals (never converted
or mixed). Transfers are counted separately and are **kept unless
you tick "Also delete transfers"** (off by default); with one
account selected, a transfer counts when that account is either
side, so deleting it also changes the other account's balance —
the dialog names those accounts. The dialog offers **Create backup
now** (creates a My backup and starts its download) and a link to
**My backup**. Deleting requires your account password again and
typing `DELETE` exactly, and the counts are rechecked at delete
time: if they changed since the preview, nothing is deleted and
you review the updated preview. Only your own transactions are
removed; accounts, categories, types, budgets, plans, goals and
debts stay (Planning links to deleted transactions are removed,
linked goal/debt amounts are adjusted back, and a debt whose
opening transaction is deleted becomes record-only). Each table is
removed with one atomic database statement, partial failures are
reported with the exact deleted counts, and the deletion is
written to the audit log.

1. **Back up first.** Settings → My backup → create/download, and
   keep the file off the site.
2. **Database:** no SQL needed — v13.6.1 adds no tables, columns or
   functions (schema_version stays 13.5.0).
3. **Edge Functions:** no change needed (only the version header
   comment changed), so redeploying them is not required.
4. **GitHub code:** upload the changed files, wait for the Pages
   deploy to go green, hard-refresh, and confirm version
   **13.6.1**. Open **Finance → Transactions → Delete all
   transactions**, check the preview for all accounts and for one
   account, and cancel — nothing is deleted until you enter your
   password, type DELETE and confirm.

## Upgrade to v13.7.1 (single-file statement import restored)

v13.7.1 removes the v13.7.0 multi-file statement import and its
internal-transfer detection and restores the v13.6.1 behaviour:
**Finance → Transactions → Import statement** takes **one
statement file at a time** (VR Bank, N26 or Revolut, PDF or CSV),
you choose the account yourself, review the preview (bookings,
duplicates, row errors and reconciliation against the printed
opening/closing balances), edit Type/Subtype/Category per row, and
confirm — nothing is saved until you confirm. Imported bookings
are recorded as income/expense transactions only; no transfer
pairing is detected or created by the import. **Delete all
transactions** (v13.6.1) is unchanged and stays available in
Finance → Transactions and Settings → Danger zone. No
existing data is changed by this upgrade: transactions and
transfers already recorded stay exactly as they are.

1. **Back up first.** Settings → My backup → create/download, and
   keep the file off the site.
2. **Database:** no SQL needed — v13.7.1 adds or removes no
   tables, columns or functions (schema_version stays 13.5.0).
3. **Edge Functions:** no change needed (only the version header
   comment changed), so redeploying them is not required.
4. **GitHub code:** upload the changed files listed in
   `UPLOAD-LIST-v13.7.1.txt` and delete
   `src/lib/statement-match.js` and
   `tests/v137-multi-statement-transfer.test.js` from the
   repository, wait for the Pages deploy to go green, hard-refresh,
   and confirm version **13.7.1**. Open **Finance → Transactions
   → Import statement** and check that one file can be chosen,
   then cancel — nothing is imported until you confirm.

## Upgrade to v13.7.2 (FinJournal Bank Tool robot CSV import)

v13.7.2 teaches **Finance → Transactions → Import statement** to read
the FinJournal Bank Tool robot's own output files. Statement dates in
`dd/mmm/yyyy` form (e.g. `23/Jul/2025`, also `23-Jul-2025`) are now
read exactly, in robot files and in generic CSVs alike.

- **transactions.csv** (semicolon-delimited, UTF-8 BOM) is detected
  by its exact header signature before any bank detection, so its
  rows are never misread as a single-bank statement. `date_iso` is
  preferred and cross-checked against `date`; `signed_amount` is
  authoritative and cross-checked against the unsigned `amount` and
  the `direction` (Receive/Payment) — a row that disagrees is a row
  error, never guessed. Rows are split by bank (VR Bank / Revolut /
  N26) with an account selector per bank, pre-selected when an
  account name clearly matches that bank (including the robot
  account hint's last 4 digits in the account name/notes). Import
  stays disabled until every included bank is mapped, and is
  **blocked** with a clear warning if a bank is mapped to an account
  that clearly belongs to a different bank (e.g. Revolut rows mapped
  to an account named "N26"). The single Account/Bank selectors are
  hidden for robot files so they cannot mislead. Duplicates are
  checked per mapped account, Type/Subtype/Category come from the
  file (description guess only for unknown names), and the preview
  shows a Bank column.
- **transfers.csv** is detected the same way. From-bank and to-bank
  are each mapped to an account (auto-matched, wrong-bank accounts
  blocked, From and To must be different accounts), duplicates are
  checked against existing transfers, and confirming creates real
  internal transfers — never income/expense — reporting created and
  failed rows.
- Single-file VR Bank / N26 / Revolut PDF + CSV statement import is
  unchanged otherwise, as is Delete all transactions. No existing
  data is changed by this upgrade.

1. **Back up first.** Settings → My backup → create/download, and
   keep the file off the site.
2. **Database:** no SQL needed — v13.7.2 adds or removes no tables,
   columns or functions (schema_version stays 13.5.0).
3. **Edge Functions:** no change needed (only the version header
   comment changed), so redeploying them is not required.
4. **GitHub code:** upload the changed files listed in
   `UPLOAD-LIST-v13.7.2.txt`, wait for the Pages deploy to go green,
   hard-refresh, and confirm version **13.7.2**. Open **Finance →
   Transactions → Import statement**, choose the robot
   `transactions.csv`, check that each bank is mapped to its own
   account in the preview, then confirm — or cancel; nothing is
   imported until you confirm. Repeat with `transfers.csv` for the
   internal transfers.

## Upgrade to v13.7.3 (edit transaction <-> Transfer conversion fix)

v13.7.3 fixes editing an entry and changing its Type across the
transaction/transfer boundary, which previously failed with
"Not found. (not_found)": the edit form sent the original record's id
to the other table's endpoint (for example `PUT /transfers/<id>` for a
transaction edited into a Transfer), where no such record exists.

- **Transaction -> Transfer:** edit a transaction, change Type to
  Transfer, choose From/To accounts (From starts as the transaction's
  account) and save. A real internal transfer is created with the
  edited amount, date, description, notes and transfer category, and
  the original transaction is deleted — no duplicate, balances
  correct (for example a 500 payment from VR Bank becomes Transfer
  VR Bank -> Cash 500: VR Bank stays -500, Cash gains +500, and the
  expense disappears). A category from the old type is never carried
  onto the transfer; pick a transfer category or none. Switching the
  Type back before saving restores the original category. Linked
  goal/debt effects are reversed exactly as when the transaction is
  deleted, planning links to it are removed, and a debt whose opening
  transaction is converted becomes record-only.
- **Transfer -> transaction:** edit a transfer from the Transactions
  list, change Type to Income/Expenses/Saving/Debt and save. A real
  transaction is created (account and amount start as the transfer's
  From account and sent amount, in that account's currency; date,
  description and notes are preserved) and the transfer is deleted.
  The transfer fee and received (cross-currency) amount have no
  transaction equivalent, so check the amount/account before saving.
- If creating the new record fails, nothing is changed. If deleting
  the original fails after the new record was created, the new record
  is removed again and goal/debt/planning effects are restored, so no
  duplicate is left; only if that rollback itself fails does the error
  name both records so the duplicate can be deleted manually.
  Conversions are written to the audit log. No existing data is
  changed by this upgrade itself.

1. **Back up first.** Settings -> My backup -> create/download, and
   keep the file off the site.
2. **Database:** no SQL needed — v13.7.3 adds or removes no tables,
   columns or functions (schema_version stays 13.5.0).
3. **Edge Functions:** no change needed (only the version header
   comment changed), so redeploying them is not required.
4. **GitHub code:** upload the changed files listed in
   `UPLOAD-LIST-v13.7.3.txt`, wait for the Pages deploy to go green,
   hard-refresh, and confirm version **13.7.3**. Then edit a
   transaction, change its Type to Transfer, choose the To account
   and save — it should become a real transfer with the original
   transaction gone. Edit that transfer from the Transactions list
   and change its Type back to check the reverse direction.

## Upgrade to v13.7.4 (one Finance filter for every tab)

The Finance top filter now has five dimensions — **Period, Type,
Subtype, Category and Account** — each multi-select (Category and
Account are new, with the same picker, chips and Clear-all as
Type/Subtype). Nothing selected still means **no filtering at all**
(All time, all types/subtypes/categories/accounts). Once anything is
selected, **every Finance tab and the KPI cards follow exactly the
same filter**: Accounts, Transactions, Transfers, Types, Budgets,
Goals, Debts, Calendar, Analytics and the KPI cards. The exact
semantics (also documented in `src/lib/finance-filter.js`):

- **Transactions** must match every selected dimension. A selected
  category also matches its sub-categories; an uncategorized entry
  never matches a category filter.
- **Transfers** match the period, the category, and — with an Account
  filter — when **either** the From or the To account is selected.
  They belong to Transfer → Internal Transfer, so a Type/Subtype
  filter includes them only when Transfer / Internal Transfer is
  selected (or nothing is selected); selecting only other types hides
  every transfer. Transfers are **never** income or expenses and never
  enter the Income/Expenses/Net/Saving/Debt totals. Where a transfer
  total is shown it is side-aware: with an Account filter only the
  selected side(s) count (To = received, From = paid including fee);
  with no Account filter both sides count, so the net is just the
  fee/FX difference.
- **Accounts / Total balance:** with an Account filter only the
  selected accounts are listed. Each balance stays the **true overall
  balance, labelled "not period-filtered"** — period/type/subtype/
  category filters never change it. Under it, each account shows its
  **filtered movement** (received / paid / net / entry count) from the
  filtered transactions plus its side of the filtered transfers.
  Total balance is the sum of the selected accounts' true balances
  (all accounts when none are selected) and is labelled as such.
- **Types:** counts and totals per type/subtype come from the filtered
  transactions, plus filtered transfers under Transfer → Internal
  Transfer. The type manager below still lists every type because it
  edits the structure itself.
- **Budgets (Finance tab):** budgets whose period overlaps the
  selected period (all budgets when All time) and whose
  account/category/type/subtype scope matches — an **unscoped** budget
  (no account/category/…) shows under any selection, a scoped one must
  match (category scope also matches parent/sub-categories). The kind
  implies a type (expense/category/monthly/yearly → Expenses, income →
  Income, saving → Saving, debt repayment → Debt), so a Type filter
  excluding it hides the budget. **Actual/progress are computed from
  the filtered transactions only**; planned stays as set. (Trading
  budgets keep their trade-PnL actual, as trades have no
  type/category/account.)
- **Goals:** target and saved-so-far stay the true overall figures.
  A Type filter excluding Saving (or a Subtype filter with no Saving
  subtype) hides goals; period/category/account selections narrow the
  **filtered contribution** (linked Saving transactions matching the
  filter) shown under each goal. Goals have no account of their own,
  so an Account filter narrows the contribution, not the goal list.
- **Debts:** amount/paid/remaining stay true overall. A debt on an
  unselected account, or a Type/Subtype filter excluding Debt / its
  subtype (Debt I Owe / Debt Owed To Me), hides it (record-only debts
  with no account always show). Period/category narrow the **filtered
  movement** (received / paid / net from linked Debt transactions).
- **Calendar:** displays the selected period month (the current month
  when All time, labelled as the navigation month); inside it only
  filtered transactions/transfers appear in day cells, category
  totals and the cash-flow chart. The cash-flow chart follows the
  period exactly: the selected month alone, or every month containing
  filtered entries when All time.
- **Analytics:** every chart and total follows the filter. The
  6/12/24-month range selector applies only when no period is
  selected; a selected period overrides it. Budget-vs-actual follows
  the Budgets rules above. Current balance and the balance trend are
  true balances of the selected accounts — type/subtype/category
  filters never rewrite balance history.
- **KPI cards:** Income/Expenses/Net/Saving/Debt/Received/Paid come
  from the filtered transactions; a Transfers card shows the filtered
  transfer count/received/paid/net; Total balance follows the
  Accounts rule above.
- Forms and pickers still list every account/goal/debt (so you can
  always record into any account); only the tab views and totals are
  filtered. No existing data is changed by this upgrade.

1. **Back up first.** Settings -> My backup -> create/download, and
   keep the file off the site.
2. **Database:** no SQL needed — v13.7.4 adds or removes no tables,
   columns or functions (schema_version stays 13.5.0).
3. **Edge Functions:** no change needed (only the version header
   comment changed), so redeploying them is not required.
4. **GitHub code:** upload the changed files listed in
   `UPLOAD-LIST-v13.7.4.txt`, wait for the Pages deploy to go green,
   hard-refresh, and confirm version **13.7.4**. Then in Finance pick
   e.g. one month + one category + one account and check that every
   tab (Accounts movement, Transactions, Transfers, Types, Budgets,
   Goals, Debts, Calendar, Analytics) and the KPI cards narrow to the
   same entries, that account balances still show the true overall
   balance, and that Clear all filters brings everything back.

## Upgrade to v13.7.5 (Finance calculations are filtered-only)

v13.7.5 fixes the calculation scope of the Finance top filter. In
v13.7.4 the KPI income/expenses followed the filter, but account
cards and Total balance still showed the overall balance, so e.g.
Dec 2024 with VR Bank + Cash selected showed income 1062.16,
expenses 20.99, net 1041.17 and one 500 transfer VR Bank -> Cash,
yet account cards -4.50 / 925.50 and Total balance 921.00.

The rule now (exact semantics in `src/lib/finance-filter.js`):

- **Any filter active** (Period, Type, Subtype, Category or Account):
  every amount displayed in Finance — KPI cards, account cards, Total
  balance, and the Accounts, Transactions, Transfers, Types, Budgets,
  Goals, Debts, Calendar and Analytics tabs — is calculated **only**
  from the transactions + transfers remaining after the top filter.
  Opening balances, overall balances, true goal progress, true debt
  remaining and unfiltered history are never mixed in, and filtered
  figures are labelled filtered.
- **Account cards / Total balance (filtered):** each card's main
  amount is its filtered net movement (filtered transactions plus its
  side of filtered transfers, opening excluded); Total balance is the
  sum of the listed cards. The example above now shows VR Bank
  **541.17** (1062.16 - 20.99 - 500), Cash **500.00**, total
  **1041.17**. With only VR Bank selected the total is 541.17 (only
  the selected transfer side counts).
- **No filter active:** amounts are the overall amounts. Each
  account's opening balance is included as an entry and labelled
  "opening balance included"; the example accounts show -4.50 /
  925.50 and total 921.00 again.
- **KPI cards:** Income/Expenses/Net/Saving/Debt from filtered
  transactions (transfers are never income or expenses);
  Received/Paid and Total balance also include filtered transfer
  sides, so Received - Paid reconciles with the filtered total.
- **Budgets:** filtered actual, filtered progress and filtered
  remaining-vs-planned from filtered transactions only; planned is
  the budget setting. Trading-budget PnL is excluded while filters
  are active (filtered actual 0, labelled), because it is not a
  transaction/transfer.
- **Goals:** filtered contribution with filtered progress/remaining
  against the target; overall saved-so-far is not shown while
  filtered. **Debts:** only filtered received/paid/net while
  filtered — no overall amount/paid/remaining/progress.
- **Types/Calendar:** type, subtype, direction and category totals
  and calendar day net movement from filtered entries only
  (transfer sides included in movement, never in income/expenses).
- **Analytics:** while filtered, every chart/total derives from the
  filtered set alone, the 6/12/24-month selector is paused, the
  trend is cumulative filtered net movement starting at 0, and the
  balance card is the filtered total. Unfiltered, the range selector
  windows the charts and balance figures are overall.
- Edit forms, pay/apply actions, pickers and non-Finance views
  (Dashboard, Reports, AI summary) keep the true overall fields they
  need, under explicit `overall_*` names; Finance displays never read
  them while a filter is active. No existing data is changed.

1. **Back up first.** Settings -> My backup -> create/download, and
   keep the file off the site.
2. **Database:** no SQL needed — v13.7.5 adds or removes no tables,
   columns or functions (schema_version stays 13.5.0).
3. **Edge Functions:** no change needed (only the version header
   comment changed), so redeploying them is not required.
4. **GitHub code:** upload the changed files listed in
   `UPLOAD-LIST-v13.7.5.txt`, wait for the Pages deploy to go green,
   hard-refresh, and confirm version **13.7.5**. Then in Finance pick
   Dec 2024 + VR Bank + Cash (or any month + accounts) and check the
   account cards and Total balance equal the filtered net movements,
   then Clear all filters and check overall balances return with
   opening balances labelled included.

## Upgrade to v13.7.6 (responsive fit on phone, tablet and desktop)

v13.7.6 fixes tables being clipped off-screen (Finance Transactions
lost its right-hand columns on a phone, and Date / Direction /
Amount / Edit / Delete on a tablet, and Amount wrapped on desktop)
and audits the whole app the same way. Layout only — no data,
calculation or feature changes, and print/PDF output is unchanged.

- **Phone:** Finance Transactions and Transfers — and every other
  wide table (Types breakdown, month-by-month analytics, work
  shifts and work report, audit log, storage per user, trading
  account movements, exchange rates, statement-import preview,
  delete-all totals) — render as stacked cards. Every field is
  shown with its label and Edit/Delete are full-width buttons.
  Nothing scrolls sideways and nothing is hidden (the movements
  Note column, previously hidden on phones, is shown again).
- **Tablet:** the sidebar becomes the icon rail (same navigation,
  labels as tooltips) so tables get the full content width;
  Transactions/Transfers keep **all** columns in a compact table,
  the trade journal uses its stacked cards, and the statement
  preview / month-by-month tables use cards inside the wider modal.
- **Desktop:** fixed-layout tables with proportional column shares;
  amounts and dates never wrap.
- **Proportional scaling:** type size, card padding, gaps, button
  and control heights and chart heights scale per breakpoint
  (phone / tablet / desktop). Phone touch targets stay at least
  40px and text stays readable — nothing is shrunk to fit.
- Verified with a seeded demo screenshot audit of every page and
  tab (Dashboard, Finance all tabs, Budgets, Planning, Work,
  Shopping, Trading all tabs, Market Clock, AI, Reports, Settings,
  Admin, sign-in/register/forgot) at 393×852, 1032×1376 and
  1440×900: zero horizontal overflow or clipped controls after
  the fix. See `RESPONSIVE-AUDIT-v13.7.6.md`.

1. **Back up first.** Settings -> My backup -> create/download, and
   keep the file off the site.
2. **Database:** no SQL needed — v13.7.6 adds or removes no tables,
   columns or functions (schema_version stays 13.5.0).
3. **Edge Functions:** no change needed (only the version header
   comment changed), so redeploying them is not required.
4. **GitHub code:** upload the changed files listed in
   `UPLOAD-LIST-v13.7.6.txt`, wait for the Pages deploy to go green,
   hard-refresh, and confirm version **13.7.6**. Then open Finance
   -> Transactions on your phone (cards with every field and
   Edit/Delete), on your tablet (all columns visible), and on the
   computer (amounts on one line).

## Upgrade to v13.9.0 (professional redesign)

v13.9.0 redesigns the whole app as one formal ledger system:
solid navy surfaces lifted one step from the page, hairline
borders that clearly separate cards, one lively blue, semantic
colour only where sign or status is the meaning, tabular
numbers, sentence-case labels and compact controls. English
only, dark theme only, no gradients, glow, gold or glass, and
the same navigation (desktop sidebar, tablet icon rail, phone
bottom navigation). No feature, calculation, filter or data
changes; print/PDF report output is unchanged (the redesign
layer is screen-only).

- Clearer hierarchy: page titles with a rule, quiet section
  heads, the total-balance figure as the one memorable element,
  compact quick-action rows instead of empty tiles.
- Accessibility: primary-button white-on-blue contrast raised
  from 3.64:1 to 5.14:1 (WCAG AA), muted/faint text at AA on
  card surfaces, selected tabs/navigation marked by a bar as
  well as colour, 44px touch targets, 16px phone inputs (no
  iOS focus zoom), visible focus rings, reduced-motion support
  and a skip-to-content link.
- Responsive fit kept and re-verified with the seeded-demo
  screenshot audit of every page/tab at 393x852, 1032x1376 and
  1440x900: zero horizontal overflow before and after. See
  `REDESIGN-v13.9.0-AUDIT.md`.

Design guidance consulted (guidance only, no code copied):
UI/UX Pro Max by Next Level Builder (MIT), Anthropic
frontend-design skill (Apache-2.0), Vercel agent-skills
react-best-practices (MIT) and web-design-guidelines, and
PyModel react-frontend-skills ui-design/react (MIT). Where a
suggestion conflicted with the formal blue identity (for
example glassmorphism for fintech dashboards), the identity
won; the audit file maps each source to what was applied.

1. **Back up first.** Settings -> My backup -> create/download;
   keep the file off the site.
2. **Database:** no SQL needed — v13.9.0 adds or removes no
   tables, columns or functions (schema_version stays 13.5.0).
3. **Edge Functions:** no redeploy needed (only the version
   header comment changed).
4. **GitHub code:** upload the changed files listed in
   `UPLOAD-LIST-v13.9.0.txt`, wait for the Pages deploy to go
   green, hard-refresh, and confirm version **13.9.0**. Then
   check Dashboard, Finance and Trading on phone, tablet and
   computer.

## v13.9.0 — frontend excellence pass

Second design pass from additional GitHub frontend skills (guidance only, no code copied): addyosmani/agent-skills (MIT), GoogleChrome/modern-web-guidance (Apache-2.0), pbakaus/impeccable (Apache-2.0), imsaif/design-with-claude (MIT), oh-da/dataink (MIT), danielteles/awesome-agent-skills (CC BY 4.0), emilkowalski/skills (MIT), Kaivian/ui-ux-agent-skills (MIT), wshobson/agents kpi-dashboard-design (MIT). Focus-not-obscured, forced-colors and contrast preferences, form invalid states, chart accessible names, data-ink tables/KPIs, container-aware cards, disciplined motion. English-only, dark-only, formal blue, same navigation; no feature/calculation/filter/data change; print/PDF unchanged. No SQL, no Edge Function redeploy (version header only).

## Upgrade to v13.13.0 (Market page — read-only IG prices)

New **Market** page (Trading group, `#/market`): live IG snapshot
cards for **XAUUSD, BTCUSD, EURUSD, GBPUSD, US30 and NAS100** with
bid, ask, spread, day change, high/low and market status, plus a
selectable symbol/timeframe (1m, 5m, 15m, 1h, 4h, 1d)
candlestick/line chart with crosshair OHLC. Prices refresh every
15 seconds and candles every minute while the page is visible
(Live on/off and Refresh buttons included); your symbol, timeframe
and chart type are remembered on the device.

Prices come from a new Edge Function, **`market-prices`**, so IG
credentials never reach the browser. It verifies the signed-in
approved user like the other functions, logs in to IG REST
(`POST /session`), and only reads `GET /markets` snapshots and
`GET /prices` historical candles — **there are no order, position
or account endpoints in it, so it cannot trade**. Responses are
cached in memory (snapshot 10s, candles 30s-15m) with
stale-on-error, so all users share one IG quota safely.

Until IG is configured, the Market page shows setup instructions
instead of prices. To connect IG (secret **names** only here —
values go only into Supabase, never GitHub, website settings or
chat):

1. **Back up first.** Settings -> My backup -> create/download;
   keep the file off the site.
2. **Database:** no SQL needed — v13.13.0 adds or removes no
   tables or columns.
3. **Edge Function (new):** Supabase Dashboard -> Edge Functions ->
   Deploy a new function, name it exactly `market-prices`, paste
   the whole `edge-functions/market-prices.ts` file, keep
   **Verify JWT** on, deploy. (The other four functions only had
   their version header comment changed; no redeploy needed.)
4. **Secrets:** Edge Functions -> Secrets, add `IG_USERNAME`,
   `IG_PASSWORD`, `IG_API_KEY` (from My IG -> Settings -> API
   keys) and `IG_ENV` set to `demo` or `live`, matching the IG
   account. Demo and live credentials cannot be mixed.
5. **GitHub code:** upload the changed files listed in
   `UPLOAD-LIST-v13.13.0.txt`, wait for the Pages deploy to go
   green, hard-refresh, and confirm version **13.13.0**. Then open
   Market on phone, tablet and computer and check the six prices
   and the chart. Design is unchanged: black `#000000` page,
   `#0A0A0A` boxes, thin 0.5px `#35A2F5` borders, English-only,
   dark theme; print/PDF output is untouched.

## Upgrade to v13.11.3 (Jet Black boxes, even thinner borders)

Colour-only change, exactly as specified: the page background stays
pure black `#000000`, the inside of every box, card, grouped panel,
input, modal and popover is now Jet Black `#0A0A0A` (was `#0F172A`
in v13.11.2), and borders stay `#35A2F5` but are even thinner —
a 0.5px hairline (browsers that cannot paint a sub-pixel border
render the thinnest hairline they support) at lower opacity:
50% on outer box borders, 60% on inputs/stronger borders, 35% on
quiet borders and 20% on table row rules, so the line stays visible
but subtle. Focus and active states keep the full-strength
`#35A2F5`, and Windows forced colours keep a 1px border. The
sidebar and bottom navigation sit on the black background with one
hairline blue edge. The v13.10.1 rule is preserved: no inner
divider lines inside grouped panels and no coloured side lines —
outer borders only. Sizes, layout, navigation, features,
calculations and data are unchanged, and print/PDF/report output
is untouched (the colour layer is screen-only, at the end of
`src/styles.css`). English-only, dark theme, formal blue identity.

1. **Back up first.** Settings -> My backup -> create/download;
   keep the file off the site.
2. **Database:** no SQL needed — v13.11.3 adds or removes no
   tables, columns or functions.
3. **Edge Functions:** no redeploy needed (only the version
   header comment changed).
4. **GitHub code:** upload the changed files listed in
   `UPLOAD-LIST-v13.11.3.txt`, wait for the Pages deploy to go
   green, hard-refresh, and confirm version **13.11.3**. Then
   check Dashboard, Finance and Finance -> Debts on phone, tablet
   and computer: black page, Jet Black boxes, thinner blue borders.

## Upgrade to v13.11.2 (exact colours: black page, #0F172A boxes, #35A2F5 hairline borders)

Colour-only change, exactly as specified: the page background is
pure black `#000000`, the inside of every box, card, grouped panel,
input, modal and popover is `#0F172A`, and borders are `#35A2F5`
as a very thin 1px hairline (the colour is exact; only its opacity
varies — 65% on outer box borders, 75% on inputs/stronger borders,
28% on quiet table row rules — so the line stays subtle). The
sidebar and bottom navigation sit on the black background with one
hairline blue edge. The v13.10.1 rule is preserved: no inner
divider lines inside grouped panels and no coloured side lines —
outer borders only. Sizes, layout, navigation, features,
calculations and data are unchanged, and print/PDF/report output
is untouched (the new layer is screen-only, appended at the end of
`src/styles.css`). English-only, dark theme, formal blue identity.

1. **Back up first.** Settings -> My backup -> create/download;
   keep the file off the site.
2. **Database:** no SQL needed — v13.11.2 adds or removes no
   tables, columns or functions.
3. **Edge Functions:** no redeploy needed (only the version
   header comment changed).
4. **GitHub code:** upload the changed files listed in
   `UPLOAD-LIST-v13.11.2.txt`, wait for the Pages deploy to go
   green, hard-refresh, and confirm version **13.11.2**. Then
   check Dashboard, Finance and Finance -> Debts on phone, tablet
   and computer: black page, dark-blue boxes, thin blue borders.

## Upgrade to v13.11.1 (Debts: Add more — borrowed more / lent more)

Every debt card now has a clear **Add more** action — **Add more —
borrowed more** on a Debt I Owe card and **Add more — lent more** on
a Debt Owed To Me card (also on a settled debt, which it reopens).
The form asks for the increase amount, date, notes, account, and an
explicit **Apply to account** / **Record only** choice, with an exact
preview before saving: the total and the remaining amount rise by
exactly the increase (100 + 200 = 300) and the paid/received amount
is preserved. Applied to an account, borrowed more adds the money to
that account and lent more takes it out, as one linked Debt movement
that never counts as a repayment; record only changes no balance.

Each increase is a **History** entry on the card (initial amount
first, then every borrowed-more / lent-more entry with date, amount,
account or record-only, and notes), and every entry can be **edited**
(amount, date, notes, account, apply/record-only — the total adjusts
by the exact difference) or **deleted** (the total and remaining fall
by exactly the entry amount, and an applied entry's account movement
is removed). Paid/received is preserved through all of it; an edit or
delete that would make the total smaller than the paid/received
amount is refused with a clear message. Deleting an applied increase
movement from the Transactions list instead keeps the debt total and
turns the entry record-only. **Apply to account** on a partly
record-only debt applies only the not-yet-applied initial portion,
never an increase a second time.

Adding a new debt for the **same person** (person/title or
counterparty, exact match ignoring case/spacing) in the **same
direction and currency** as an existing debt now offers **Merge into
existing** — the amount becomes an Add more history entry on that
debt, with the new total/remaining shown — or **Create separate
debt**, exactly as before. Nothing merges without your choice.

No SQL and no schema change (schema_version stays 13.5.0): applied
increases reuse the existing linked Debt movement, record-only
increases are stored as structured history lines in the debt's
existing notes (hidden from displayed notes, carried by
backup/restore). Finance filters, calculations, edit-keeps-place,
English-only dark formal-blue design and navigation are unchanged;
while a Finance top filter is active the history stays hidden so
overall amounts never leak into the filtered scope.

1. **Back up first.** Settings -> My backup -> create/download;
   keep the file off the site.
2. **Database:** no SQL needed — v13.11.1 adds or removes no
   tables, columns or functions.
3. **Edge Functions:** no redeploy needed (only the version
   header comment changed).
4. **GitHub code:** upload the changed files listed in
   `UPLOAD-LIST-v13.11.1.txt`, wait for the Pages deploy to go
   green, hard-refresh, and confirm version **13.11.1**. Then open
   Finance -> Debts: use **Add more** on one debt you owe and one
   owed to you, check the total/remaining preview, and try adding a
   new debt for the same person to see the merge choice.

## Upgrade to v13.11.0 (Debts: two add actions, grouped cards, totals)

Finance -> Debts now opens with two prominent actions —
**Add debt I owe** (I received money, I must repay it) and
**Add debt owed to me** (I lent money, they must repay me) — and
each opens the form with that direction already selected (it can
still be changed in the form). The form covers person / title,
owed-to / owed-by counterparty, amount, currency, date
borrowed/lent, due date, notes, account, and an explicit
**Apply to account** / **Record only** choice with the same
balance preview as before. Debts are grouped into two modern
panels (Debt I Owe, Debt Owed To Me) with a totals summary —
remaining for both directions and the net debt position in your
base currency, per-currency detail when a currency has no
exchange rate yet (excluded from base totals, never converted
1:1) — plus search and direction/status filters (open, partially
paid, overdue, settled). Cards show amount, paid/received,
remaining, progress, status, account, dates and notes; Record
payment / Record received, Apply to account, Edit and Delete work
as before, and editing keeps your place with the saved card
highlighted. While a Finance top filter is active the summary
shows filtered received/paid/net only — overall remaining stays
excluded, exactly as in v13.7.5. No data, schema or calculation
change: remaining is still amount minus paid/received, maintained
from the linked debt transactions. English-only, dark theme,
formal blue, same navigation.

1. **Back up first.** Settings -> My backup -> create/download;
   keep the file off the site.
2. **Database:** no SQL needed — v13.11.0 adds or removes no
   tables, columns or functions (schema_version stays 13.5.0).
3. **Edge Functions:** no redeploy needed (only the version
   header comment changed).
4. **GitHub code:** upload the changed files listed in
   `UPLOAD-LIST-v13.11.0.txt`, wait for the Pages deploy to go
   green, hard-refresh, and confirm version **13.11.0**. Then open
   Finance -> Debts on phone, tablet and computer: check both add
   actions preselect the right direction, the remaining totals
   for both directions, and search/status filtering.

## Upgrade to v13.10.2 (edit keeps your place)

Bug fix; no data, schema, feature or calculation change. Editing,
adding or deleting a transaction or transfer no longer refreshes
the Finance page back to the top: after the first load, refreshes
are silent, so the same tab, filters, Show-more count and scroll
position stay, and the saved row (or the row taking a deleted
row's place) is highlighted briefly in view. No SQL, no Edge
Function redeploy (version header only). Back up first, upload the
changed files, wait for Pages, hard-refresh and confirm **13.10.2**.

## Upgrade to v13.10.1 (modern borderless grouped panels)

Design-only pass; no data, schema, feature or calculation change.
The grouped stat panels keep **one large panel** around the small
boxes, but the internal divider lines inside the panel are removed
and the coloured side accent lines (green/red/other) on stat and
hero boxes are removed everywhere. Separation is by spacing,
typography and a subtle hover surface only. Inner mini-boxes
(debt figures, account minis, tool results, backup meta, card
fields, hero chips, risk figures) likewise lose their borders and
sit on a quiet inset surface; alerts keep a uniform border with
no thick side line. English-only, dark-only, formal blue, same
navigation; screen-only CSS, print/PDF unchanged. No SQL, no Edge
Function redeploy (version header only). Back up first, upload the
changed files, wait for Pages, hard-refresh and confirm **13.10.1**.

## Upgrade to v13.10.0 (analytics range + grouped panels)

v13.10.0 adds two things; no data, schema or calculation-rule
changes beyond the analytics window described first.

- **Finance Analytics range.** Beside 6/12/24 months there are now
  **All time** (earliest entry month through the current month)
  and **Custom** (exact inclusive From/To dates in dd/mmm/yyyy,
  partial first/last months honoured). The range **always
  applies and intersects the Finance top filters** — it is no
  longer paused while filters are active. Every KPI, chart,
  monthly row, spending category, budget and breakdown comes
  from entries inside the selected range AND the filters (a
  selected filter month narrows the window further). Filtered
  figures stay filtered-only: cumulative trend from 0, opening
  and overall balances excluded. Unfiltered, totals are inside
  the range while Current balance stays overall (opening
  included) and the balance-trend cutoff is capped at the range
  end. Budget overlap uses the exact window, so a budget ending
  before a Custom From date is not shown. The API accepts
  `range=6|12|24|all|custom` with `from`/`to` for Custom
  (`months=` still works) and echoes `range`, `range_from` and
  `range_to`; an invalid range or date, or From after To, is a
  validation error in both the UI and the API.
- **Grouped stat panels.** Wherever many small stat boxes sat
  side by side (KPI grids, analytics KPIs, mini-stat rows,
  shopping stats, dashboard trading stats, report KPIs and the
  market-clock session strip) they now form **one larger panel**
  with hairline internal dividers: one border and radius around
  the group, solid cells inside, accent ticks and equal heights
  kept, responsive columns unchanged, and a subtle background
  shift on hover. Large content cards (system, budget/plan and
  trading-account cards) and chart pairs keep their own cards.
  Screen-only — print/PDF report output is unchanged.

English only, dark theme only, formal blue identity, same
navigation (desktop sidebar, tablet icon rail, phone bottom
navigation), Finance filters exactly as v13.7.5.

1. **Back up first.** Settings -> My backup -> create/download;
   keep the file off the site.
2. **Database:** no SQL needed — v13.10.0 adds or removes no
   tables, columns or functions.
3. **Edge Functions:** no redeploy needed (only the version
   header comment changed).
4. **GitHub code:** upload the changed files, wait for the Pages
   deploy to go green, hard-refresh, and confirm version
   **13.10.0**. Then open Finance -> Analytics, try All time and
   a Custom range with and without top filters, and check the
   grouped panels on phone, tablet and computer.

## Upgrade to v13.13.1 (SMC display fixes)

SMC signal reasons and the invalidation line now round every price
to the symbol's decimals (XAUUSD 2, BTCUSD/US30/NAS100 1,
EURUSD/GBPUSD 5) with thousands separators, and the chart
Entry/SL/TP labels are de-overlapped so they never print on top of
each other when levels are close. Display only — analysis,
calculations and data are unchanged. No SQL, no secret changes, no
trading endpoints; Edge Functions changed only in version header,
redeploy optional.

1. **Back up first.** Settings -> My backup -> create/download;
   keep the file off the site.
2. **GitHub code:** upload the files in
   `UPLOAD-LIST-v13.13.1.txt`, wait for the Pages deploy to go
   green, hard-refresh, and confirm version **13.13.1**. Then open
   Market and check the SMC reasons, invalidation line and
   Entry/SL/TP labels.

## Upgrade to v13.13.2 (TradingView-like chart navigation)

The Market chart now navigates like TradingView: mouse-wheel zoom
anchored at the cursor, drag to pan left/right/up/down, touch pinch
zoom with one-finger pan, double-click / double-tap to reset, plus
Zoom in / Zoom out / Reset buttons and keyboard arrows/+/-/0 when
the chart is focused. Price and time axes follow the viewport and
SMC overlays/labels stay aligned with the candles. The page does not
scroll while interacting with the chart. Read-only as before — no
SQL, no secret changes, no trading endpoints; Edge Functions changed
only in version header, redeploy optional.

1. **Back up first.** Settings -> My backup -> create/download;
   keep the file off the site.
2. **GitHub code:** upload the files in
   `UPLOAD-LIST-v13.13.2.txt`, wait for the Pages deploy to go
   green, hard-refresh, and confirm version **13.13.2**. Then open
   Market and try wheel zoom, drag pan, pinch and Reset on phone,
   tablet and computer.

## Upgrade to v13.14.2 (own Market candles, no IG historical quota)

Market no longer calls IG historical prices in the normal path.
The Edge Function polls IG live snapshots (5s shared cache) and
merges bid/ask/mid into FinJournal's own `market_candles` table for
M1/M5/M15/H1/H4/D1; charts and SMC read those stored candles.
Optional labelled seed history is OFF by default
(MARKET_SEED_ENABLED=true) because no single free no-key source was
legally clean for all symbols; seeds never overwrite own candles. Collection happens while Market is open (or an
approved `collect` action is scheduled); gaps remain gaps.

Upgrade order: back up, run `upgrade-v13.14.sql` in Supabase SQL
Editor (verify schema_version 13.14.0), redeploy `market-prices`
paste bundle with Verify JWT ON, upload `UPLOAD-LIST-v13.14.2.txt`,
hard-refresh and confirm 13.14.2. No secret changes, no trading.
v13.14.1: zero IG snapshots probe alternative epics + IG market
search, sanitized diagnostic log, labelled public-quote fallback
(Stooq/Binance, MARKET_PUBLIC_FALLBACK=false disables). No SQL.
v13.14.2: FX public/search prices are already real (EURUSD 1.068xx)
and are never divided by the IG points scale again; mis-scaled own
candles (0.00011) are ignored and deleted by upgrade-v13.14.2.sql,
which also version-stamps candle source. BTC fallback uses
Binance's public market-data host (data-api.binance.vision, no 451
geo-block), then Kraken, then Coinbase. Upgrade order: back up, run
upgrade-v13.14.2.sql (verify schema_version 13.14.2), redeploy
market-prices paste bundle Verify JWT ON, upload
UPLOAD-LIST-v13.14.2.txt, hard-refresh, confirm 13.14.2.

## Upgrade to v13.14.4 (BTC tiny-quote fix + Market Import history)

v13.14.4: a tiny positive IG BTC bid/offer that rounds to 0.0 is no
longer accepted as a live snapshot; alternative epics/search and the
labelled public fallback (Binance vision, Kraken, Coinbase exchange/
spot, Bitstamp, Stooq) are actually invoked, diagnostics are logged
sanitized, and zero/implausible prices display as —.

Market gains **Import history**: upload a MetaTrader 4 or 5 history
export (CSV/TSV/TXT, with or without a header — `<DATE> <TIME>
<OPEN> <HIGH> <LOW> <CLOSE> <TICKVOL>` and the MT4
`2026.12.18,10:00,open,high,low,close,volume` shape both work,
comma/semicolon/tab). Symbol and timeframe are auto-detected from
the filename (for example `XAUUSD_M15_....csv` or `EURUSD60.csv`)
and can be changed in the selects. Choose your MetaTrader server
time offset (many servers are UTC+2 or UTC+3); candles are stored
in UTC. The preview shows the valid candle count, UTC range,
first/last candle, duplicate times and row errors — nothing is
imported until you press Confirm. An M1 file can also build
M5/M15/H1/H4/D1 candles in the same import. Imported candles are
shared Market data (source `metatrader_import`), replace older
imported/snapshot-built history for the same time, never overwrite
the current live candle, and re-importing the same file updates
instead of duplicating. Only signed-in approved users can import;
the Edge Function re-validates every candle and writes through a
service-role-only RPC. No IG call is made and nothing can trade.

Upgrade order: back up, run `upgrade-v13.14.4.sql` in the Supabase
SQL Editor (verify schema_version 13.14.4), redeploy the
`market-prices` Edge Function from the paste bundle
(`edge-functions/market-prices.ts`, Verify JWT ON), upload the
files in `UPLOAD-LIST-v13.14.4.txt`, hard-refresh and confirm
13.14.4. No secret changes.

## Upgrade to v13.14.5 (Market: XAUUSD + EURUSD only, history prune)

Market now shows **XAUUSD and EURUSD only** — cards, chart, SMC,
snapshot collection, public fallback and MetaTrader history import.
The other four symbols (BTCUSD, GBPUSD, US30, NAS100) are removed
from Market; the trading journal's own symbol list is unchanged.
This follows a heavy history import that grew the shared
`market_candles` table past 100 MB until Market stopped opening
with `edge_function_error`: public-fallback and seed fetches had no
timeout and were probed sequentially for six symbols, so one slow
source could run the Edge Function into its runtime limit.

v13.14.5 bounds everything: candle reads return only the latest
candles (hard maximum 500, indexed `bucket_start desc` query, abort
timeout), every public/seed fetch times out in 3 seconds, snapshot
probing has an overall 20-second budget, the chart never waits on a
slow snapshot collect, and the browser aborts a hung market request
instead of spinning. Import is capped at 50,000 rows / 10 MB per
file in 2,000-candle batches (server maximum 5,000). Retention:
M1 keeps the last 30 days, M5/M15 the last 180 days, H1/H4/D1 keep
everything; imported candles older than the window are skipped and
reported as pruned.

Upgrade order: back up, run `upgrade-v13.14.5.sql` in the Supabase
SQL Editor (it deletes Market candles for the four removed symbols
and prunes M1 older than 30 days / M5+M15 older than 180 days —
shared Market data only, never user financial records; verify
schema_version 13.14.5), then run
`VACUUM ANALYZE public.market_candles;` as a **separate** query to
reclaim the freed space (VACUUM cannot run inside a transaction;
use `VACUUM FULL` only at a quiet moment if the file must shrink
immediately, as it locks the table). Redeploy the `market-prices`
Edge Function from the paste bundle (`edge-functions/market-prices.ts`,
Verify JWT ON), upload the files in `UPLOAD-LIST-v13.14.5.txt`,
hard-refresh and confirm 13.14.5. No secret changes.

## Upgrade to v13.14.6 (Market chart gaps)

Candles render by sequential index, so missing minutes/weekends are
compressed like TradingView (subtle dashed gap marker only). Default
view is the latest ~120 candles; each timeframe loads the latest 300.
SMC labels are de-overlapped and clamped. Market stays XAUUSD +
EURUSD only. No SQL and no secret changes: redeploy market-prices
(Verify JWT ON), upload UPLOAD-LIST-v13.14.6.txt files, hard-refresh
and confirm 13.14.6.

## Upgrade to v13.15.0 (rolling 300 candles + SMC signal history)

Market stays XAUUSD + EURUSD only, and stored candles are now a
rolling latest 300 per environment/symbol/timeframe (M1, M5, M15,
H1, H4, D1 alike): the upgrade SQL deletes other symbols and
everything beyond the newest 300, and both the live snapshot
collector and the MetaTrader history import prune back to 300
after every write (imports are also trimmed to their latest 300
per timeframe before storing, reported as pruned). Charts still
load 300 candles and show about the latest 120.

The SMC robot now records every ready / waiting-retrace setup
once in a shared signal history (`market_signals`): order type
(Market Buy/Sell, Buy/Sell Limit/Stop, from entry vs current
price), entry zone, stop loss, take profit, RR, confidence,
reasons, invalidation, received/triggered/result times and
result R. Open signals are followed on each refresh to
Pending → Active → TP / SL / Expired / Invalidated (SL first
inside one candle; expiry after 100 bars of the timeframe).
Signal history has symbol/status/order-type filters. A
notification center (bell in the Market signal panel) lists
new/triggered/TP/SL/expired/invalidated events with unread
count and mark-all-read; per-user preferences (in-app on/off,
browser on/off, symbols, minimum confidence) are stored in
`market_notification_prefs`. "Enable notifications" requests
browser permission and shows notifications on phone, tablet and
computer while the app is open or installed (service worker
`public/sw.js` + `public/manifest.webmanifest` for
installability). Closed-app push needs Web Push (VAPID) server
keys: the subscription code and `market_push_subscriptions`
table are wired, but stay inactive until `VITE_VAPID_PUBLIC_KEY`
is set at build time and a push sender with the private key
exists — the UI says so plainly. Analysis only throughout:
nothing can place, change or close a trade.

Upgrade order: back up first, run `upgrade-v13.15.0.sql` in the
Supabase SQL Editor (deletes Market candles beyond the rolling
latest 300 and creates the signal/prefs/push tables — shared
Market data only, never user financial records; verify
schema_version 13.15.0), then run
`VACUUM ANALYZE public.market_candles;` as a separate query.
Redeploy the `market-prices` Edge Function from the paste bundle
(`edge-functions/market-prices.ts`, Verify JWT ON), upload the
files in `UPLOAD-LIST-v13.15.0.txt`, hard-refresh and confirm
13.15.0. No secret changes.

## Upgrade to v13.15.1 (strict M15 signals + Telegram alerts)

SMC signals are now **M15 XAUUSD/EURUSD only**. Other timeframes
still show SMC analysis, but nothing there is recorded or
notified. A setup is recorded/notified only when every strict
quality rule passes: at least **1:4 RR** to the nearest realistic
opposing liquidity/structure level (a nearer opposing level under
4R rejects the setup — no projected target), **confidence at
least 70/100**, inside a **kill zone**, **HTF bias aligned**
(real HTF candles), a **liquidity sweep** before the shift,
**displacement** on the break leg, and an **FVG/OB entry zone**
(OTE alone is not enough). Entry is the precise proximal zone
edge; stop loss sits beyond the sweep extreme / distal zone edge
plus buffer. A **4-hour cooldown** per symbol/direction (and one
open Pending/Active signal per symbol/direction) suppresses
repeats. The same gate is re-validated in the `market-prices`
Edge Function and by database constraints/RPC. Open M15 signals
are followed on M15 candles even while another timeframe is on
screen.

Telegram alerts (optional): when a strict signal is created,
triggered, hits TP or hits SL, the `market-prices` Edge Function
sends a Telegram Bot API message with symbol, order type, entry,
SL, TP, RR, confidence, status and times. The bot token and chat
id are read only from Edge Function secrets
(`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`) — never from the
frontend or repo. Create a bot with Telegram's @BotFather, send
the bot a message from the target chat, get the chat id (for
example via the Bot API `getUpdates` in your own browser), then
add the two secrets in Supabase → Edge Functions → Secrets and
redeploy `market-prices`. The Market signal panel shows
Telegram configured/not configured (secret names only) and an
owner/admin-only **Send Telegram test** button. If Telegram is
not configured or sending fails, signals still save normally and
the response reports the Telegram status. Expired/Invalidated
stay in-app only. Analysis only throughout: nothing can place,
change or close a trade.

Upgrade order: back up first, run `upgrade-v13.15.1.sql` in the
Supabase SQL Editor (**it deletes shared signal history that is
not M15, has RR under 4, or confidence under 70, plus older
duplicate open signals per symbol/direction** — never user
financial records; verify schema_version 13.15.1). Redeploy the
`market-prices` Edge Function from the paste bundle
(`edge-functions/market-prices.ts`, Verify JWT ON), optionally
add the two Telegram secrets above, upload the files in
`UPLOAD-LIST-v13.15.1.txt`, hard-refresh and confirm 13.15.1.

## Upgrade to v13.15.2 (background evaluator — alerts with the app closed)

Strict M15 signals no longer depend on somebody keeping Market
open. Supabase **pg_cron** ticks every minute (`* * * * *`) and
**pg_net** calls the `market-prices` Edge Function's
`background_evaluate` action, which collects fresh XAUUSD/EURUSD
snapshots into the rolling latest-300 candles, follows every open
M15 signal to triggered / TP / SL / Expired / Invalidated,
analyses M15 with H4 HTF bias using exactly the browser's SMC
logic (generated into the function from `src/lib/smc.js` +
`src/lib/signals.js`, parity-tested), records a new setup only
when the full strict gate passes (1:4+ RR, confidence 70+, kill
zone, HTF alignment, sweep, displacement, FVG/OB; 4-hour
cooldown, one open per symbol/direction), and sends Telegram
created/triggered/TP/SL alerts. Telegram alerts are claimed
atomically per signal/event before sending, so browser +
background + retries cannot duplicate them; failed alerts are
retried by later runs. Overlapping ticks are skipped by a
database-enforced single-running-run claim, and every run is
logged in `market_background_runs` — the Market signal panel
shows the **last background check**, its status/error and the
next expected tick, plus an owner/admin **Run background check
now** button.

Security: the cron job command contains no secret. pg_net reads
`market_cron_secret`, `market_edge_function_url` and
`market_supabase_anon_key` from **Supabase Vault by name** at call
time and sends the internal secret as an `x-market-cron-secret`
header; the function constant-time-compares it with the
`MARKET_CRON_SECRET` Edge Function secret and only then bypasses
the signed-in approved-user gate, for that one action only.
**Verify JWT stays ON** (the publishable anon key from Vault
passes the platform check; the service-role key is never sent
over HTTP). No secret value belongs in SQL, GitHub, the website
or chat.

Upgrade order: back up first, then follow
`BACKGROUND-EVALUATOR-SETUP-v13.15.2.md` step by step — generate
the internal secret, add Edge Function secret
`MARKET_CRON_SECRET`, add the three Vault secrets by name, enable
`pg_cron` + `pg_net` (Database → Extensions), run
`upgrade-v13.15.2.sql` in the SQL Editor (idempotent; creates the
run log, notification claims and the every-minute job; deletes
nothing except run logs older than the newest 10,080; verify
schema_version 13.15.2 and the `cron.job` row), redeploy
`market-prices` from the paste bundle (Verify JWT ON), upload the
files in `UPLOAD-LIST-v13.15.2.txt`, hard-refresh, confirm
13.15.2 and watch the Background evaluator status in Market for
the first successful check. Until the secrets exist the minute
tick is a harmless no-op and Market says so. If the project is
paused (free tier), cron does not run until it is restored.
Analysis only throughout: nothing can place, change or close a
trade.

## Upgrade to v13.15.3 (strict M5 signals, minimum 1:3 RR)

Strict SMC signals move from **M15 / minimum 1:4 RR** to
**M5 XAUUSD/EURUSD only / minimum 1:3 RR**. Every other strict
rule is unchanged: **confidence at least 70/100**, inside a
**kill zone**, **HTF bias aligned** (H4 HTF candles), a
**liquidity sweep** before the shift, **displacement** on the
break leg, and a fresh **FVG/OB entry zone** (OTE alone is not
enough). The take profit is still the **nearest realistic
opposing liquidity/structure level** and only when that nearest
level is at least 1:3 away — a nearer opposing level under 3R
rejects the setup; no projected/fabricated target is ever used.
Other timeframes (M1, M15, H1, H4, D1) still show SMC analysis,
but nothing there is recorded or notified. The cooldown is now
**2 hours** per symbol/direction (24 M5 bars, chosen for the
faster M5 cadence; the previous 4 hours was 16 M15 bars), and
one open Pending/Active signal per symbol/direction still
suppresses repeats, with dedupe on the same setup. The same
gate is enforced in the browser, the generated shared SMC logic
inside the `market-prices` background evaluator, the Edge
Function record/validation path, the database constraints and
the `upsert_market_signal` RPC. Telegram created/triggered/TP/SL
messages now say **M5** with the actual RR (minimum 1:3).
Open M5 signals are followed on M5 candles even while another
timeframe is on screen, and expiry stays 100 bars (about
8 hours 20 minutes on M5).

Upgrade order: back up first, run `upgrade-v13.15.3.sql` in the
Supabase SQL Editor (**it deletes shared signal history that is
not M5, has RR under 3, or confidence under 70, plus older
duplicate open signals per symbol/direction** — never user
financial records, candles or trades; verify schema_version
13.15.3). The every-minute pg_cron job, `market_background_runs`
/ `market_signal_notifications` tables and all secret setup
(Edge Function secrets and Vault secrets by name) are preserved
unchanged — do not recreate or rotate them for this upgrade.
Redeploy the `market-prices` Edge Function from the paste bundle
with **Verify JWT OFF for `market-prices` only**: the project
publishable key (`sb_publishable_...`) is not a JWT, so the
platform Verify JWT check would reject the pg_net background
call before the function runs; the function still enforces a
verified signed-in approved user for normal actions and the
exact internal `MARKET_CRON_SECRET` header (or owner/admin
login) for `background_evaluate`. Every other Edge Function
keeps Verify JWT ON. Then upload the files in
`UPLOAD-LIST-v13.15.3.txt`, hard-refresh, confirm 13.15.3 and
watch Market → Background evaluator for the next successful
check. See `BACKGROUND-EVALUATOR-SETUP-v13.15.3.md`. Analysis
only throughout: nothing can place, change or close a trade.

## Upgrade to v13.16.0 (Home analytics, Guide, instant navigation, auto-recovery)

**Dashboard crash fixed.** After a deploy, a phone/tablet could hold
the previous cached document/app chunk, which then requested a lazy
page chunk (for example `assets/Dashboard-<old-hash>.js`) that no
longer exists; the section error boundary appeared and its
“Try again” could never succeed, because React.lazy caches the
rejected import. Now **Home is bundled eagerly and renders first and
immediately**, every other page loads through a retryable loader
(retries with backoff, never caches a rejection), a surviving
chunk-load failure or a `version.json` mismatch **recovers
automatically** — service-worker caches cleared, worker updated, one
guarded cache-busting reload preserving the page you were on, no
manual refresh — and an inline boot watchdog covers a stale document
whose app chunk is gone entirely. A new version is never applied
while you are typing in a form or a dialog is open; it waits until
you navigate. The error boundary also retries by itself twice before
showing its friendly card.

**Instant navigation.** After sign-in, Home paints first; then, when
the browser is idle, the other main pages' code and first-load data
(Finance, Trading, Reports, Budgets, Planning, Work, Shopping,
Guide, Market, Clock, Settings) are preloaded/prefetched in the
background, and hovering/focusing/touching a nav item prefetches that
page at once. One shared, **user-isolated, memory-only** query cache
serves repeat visits instantly (skeletons only on a genuine first
load), revalidates stale entries in the background, is **invalidated
by every data-changing request** (then quietly re-warmed), and is
cleared on sign-out/user switch — nothing financial is stored in the
browser. Exactness-critical reads (statement-import duplicate
checks, delete previews, backups, admin, auth, live Market) are never
cached. The service worker now caches only same-origin hashed code
assets (content-addressed, so never stale; Guide included), serves
the document and `version.json` network-first, purges old caches on
activation, and never touches Supabase/API data.

**Home analytics.** Home now includes selected analytics from both
**Finance** (last 12 months, unfiltered: income, expenses, net,
saving and positive debt movement, transfers, current balance, top
spending categories, balance trend — the same
`/finance/analytics?range=12` calculation as Finance → Analytics) and
the **Trading Journal** (net PnL, win rate, profit factor, maximum
drawdown, average risk-to-reward, expectancy, average win/loss,
best/worst trade, streaks, latest month, and strongest
strategy/instrument/session — the same `/trades/analytics`
calculation as Trading → Analytics). No figure is re-derived or
invented; missing values show as —, debt stays positive, and
FX-missing amounts stay excluded with a warning, never converted 1:1.

**Guide.** A complete in-app **Guide — how to use FinJournal OS**
(sidebar / More on the phone, `#/guide`, plus a Home quick action)
covers every section precisely — getting started, Home, Finance,
Budgets, Planning, Work Hours, Shopping, Trading Journal, Market &
SMC signals, Market Clock, AI Assistant, Reports, Settings, Admin &
roles, money/currency rules, backup/privacy, and
updates/troubleshooting — with search, contents, exact steps, rules
and a jump link into each section, in the existing formal design on
phone, tablet and computer. The Guide chunk is preloaded and cached
like every other page.

Design, navigation, features and calculations are otherwise
unchanged: English only, dark theme, background `#000000`, boxes Jet
Black `#0A0A0A`, thin `#35A2F5` borders, desktop sidebar + phone
bottom navigation, strict per-user isolation, and strict **M5
XAUUSD/EURUSD signals at minimum 1:3 RR** with the every-minute
background evaluator and Telegram alerts exactly as v13.15.3.

Upgrade order: back up first (Settings → My backup, keep off the
site), run `upgrade-v13.16.0.sql` in the Supabase SQL Editor
(idempotent **version stamp only** — no table, policy, cron or data
change; verify schema_version 13.16.0), then upload the files in
`UPLOAD-LIST-v13.16.0.txt` and wait for Pages. **No Edge Function
redeploy and no secret changes are needed** (the paste bundles only
carry the new version header; market-prices keeps Verify JWT OFF for
market-prices only, every other function ON, exactly as before).
Open the app: it updates itself safely and shows 13.16.0 — Home
first, Guide in the navigation, and no hard-refresh needed.

## Upgrade to v13.16.1 (every launch starts on Home)

**Every fresh app launch, reopen or refresh now starts on Home
(Dashboard)** — whatever page the browser restored. If you closed
the app on Reports, Finance or any other section, reopening it (or
refreshing the tab) lands on Home, with no flash of the restored
page: the initial address is normalized to `#/dashboard` before
anything renders. This also applies to an **explicit deep link
opened as a fresh launch** — a link straight to `#/reports` (or any
other section) opens Home instead; that is the requested launch
behaviour, not a broken link. Once the app is open, everything
works as before for the rest of the session: sidebar / bottom-nav
navigation, Guide jump links, sub-tabs, and browser Back/Forward
all follow the address normally until you close or refresh the app.

Everything else from v13.16.0 is preserved: Home bundled eagerly
and rendering first, background preload/prefetch of the other pages
and their data after sign-in, the shared user-isolated in-memory
query cache, stale-build auto-recovery (its one recovery reload is
a fresh launch, so it lands on Home too), selected Home
Finance/Trading analytics, the complete in-app Guide (updated with
this launch rule), the formal dark design (`#000000` background,
Jet Black `#0A0A0A` boxes, thin `#35A2F5` borders, desktop sidebar
+ phone bottom navigation), strict per-user isolation, and strict
**M5 XAUUSD/EURUSD signals at minimum 1:3 RR** with the
every-minute background evaluator and Telegram alerts exactly as
v13.15.3/v13.16.0.

Upgrade order: back up first (Settings → My backup, keep off the
site), run `upgrade-v13.16.1.sql` in the Supabase SQL Editor
(idempotent **version stamp only** — no table, policy, cron or data
change; verify schema_version 13.16.1), then upload the files in
`UPLOAD-LIST-v13.16.1.txt` and wait for Pages. **No Edge Function
redeploy and no secret changes are needed** (the paste bundles only
carry the new version header; market-prices keeps Verify JWT OFF for
market-prices only, every other function ON, exactly as before).
Open the app: it updates itself safely, starts on Home and shows
13.16.1. Close it on any page and reopen — Home again.


## Upgrade to v13.17.0 (trilingual English / Deutsch / فارسی)

The whole interface can now be used in **English (default),
Deutsch, or فارسی**. Choose the language on the sign-in screen or in
**Settings → Profile → Language**. The choice applies immediately,
is remembered on this device, and **Save settings** also stores it on
your account (`profiles.language`), so account emails and Telegram
signal alerts follow the saved account language. Persian mirrors the
layout right-to-left on phone, tablet and computer; German labels
wrap instead of overflowing. Dates and numbers use the chosen
locale, while Persian dates stay on the Gregorian calendar (Persian
digits and month names) so a record date never changes meaning.
Date entry stays `dd/mmm/yyyy` in every language, and the typed
confirmation words stay `DELETE` / `RESTORE`. Your records, account
names, notes, amounts, currencies and calculations are never
translated or changed.

Reports follow the language in the app, print view, CSV and report
email. The generated PDF is German or English: its built-in font
cannot draw Persian script, so in فارسی the PDF labels stay English
rather than printing unreadable characters. Supabase Auth's own
verification/recovery email templates live in the Supabase Dashboard
(Authentication → Email Templates), outside this app, and are not
changed by this upgrade.

Design, navigation, features and calculations are otherwise
preserved: dark theme, background `#000000`, boxes Jet Black
`#0A0A0A`, thin `#35A2F5` borders, desktop sidebar + phone bottom
navigation, strict per-user isolation, and strict **M5 XAUUSD/EURUSD
signals at minimum 1:3 RR** with the every-minute background
evaluator and Telegram alerts exactly as before. Market remains
read-only analysis/signals and cannot place, change or close trades.

Upgrade order: back up first (Settings → My backup, keep off the
site), run `upgrade-v13.17.0.sql` in the Supabase SQL Editor
(idempotent; adds `profiles.language` with default `en` and a check
for `en`/`de`/`fa`, stores the registration language for new users,
and stamps schema/app version 13.17.0 — no financial record,
calculation, signal, candle, cron or policy change; verify
schema_version 13.17.0). Then upload the changed site files through
your normal GitHub/Pages process and redeploy the changed Edge
Functions `admin-actions`, `send-email` and `market-prices` from the
paste bundles in `edge-functions/` so account emails and Telegram
alerts use the saved language. Keep **Verify JWT OFF for
`market-prices` only** and ON for every other function, exactly as
before. **No secret changes are needed** — do not recreate or rotate
SMTP, IG, Telegram, Vault or cron secrets for this upgrade.

## Upgrade to v13.17.2 (chosen logo)

The chosen FinJournal OS logo — blue **F**, teal candlesticks,
green **J** and the white open book — now appears in the
sidebar/header, on the sign-in and registration screens, on Home
(Dashboard), as the browser favicon, in the installed-app (PWA)
icons and manifest (192/384/512 plus maskable 192/512 and the
180px Apple touch icon, all on the black app background), in
signal notifications, and in the formal report header: the
printed report, the generated PDF and the report email all carry
the logo badge in the existing header band. Report layout,
colours, type sizes, pagination and the
“FinJournal OS | Confidential Financial Report | Page X of Y”
footer are otherwise unchanged. The source artwork is kept in
`assets/` and every derived size is generated by
`scripts/build-logo-assets.py`.

Everything else is preserved exactly: trilingual
English/Deutsch/فارسی with Persian right-to-left, dark theme with
background `#000000`, boxes Jet Black `#0A0A0A`, thin `#35A2F5`
borders, desktop sidebar + phone bottom navigation, all features
and calculations, strict per-user isolation, and strict
**M5 XAUUSD/EURUSD signals at minimum 1:3 RR** with the
every-minute background evaluator. **No Telegram change** and no
secret changes.

Upgrade order: back up first (Settings → My backup, keep off the
site), run `upgrade-v13.17.2.sql` in the Supabase SQL Editor
(idempotent version stamp only — no table, policy, cron, signal
or data change; verify schema_version 13.17.2). Then upload the
files in `UPLOAD-LIST-v13.17.2.txt` and wait for Pages. **No Edge
Function redeploy is needed** (the paste bundles only carry the
new version header; Verify JWT stays OFF for `market-prices`
only and ON for every other function, exactly as before). Open
the app: it updates itself, starts on Home, shows 13.17.2 and
the new logo. If the installed app icon on a phone still shows
the old mark, remove and re-add it to the home screen once.

## Upgrade to v15.2.0 (calm phone, black page)

- The page, the menu and the bottom bar are pure black. A box catches a little light at its top edge in the colour of its area. Set by `--box`, `--card` and `--rim` in `src/plumage.css`; this replaces `--box-opacity`.
- Phone, Dashboard: cash flow comes first, each section shows its main figures and "Show more" opens the rest.
- Phone, Finance: total balance, income, expenses and net on top. Accounts are one list; a touch shows the details, Edit and Delete.
- Phone sizes: 34 balance, 22 page title, 17 section and figure, 15 entry and button, 13 note and label. Every button and field is at least 44 high.
- iPad and desk keep their layout. No SQL, no Edge Function.

## Upgrade to v15.1.0 (Files: a link to your own file server)

- FIRST run `supabase/migrations/0044_v15_1_0_files_link.sql` once in the SQL editor, then upload the files. No Edge Function change.
- The Owner enters the address (setting `CUBBY_URL`) in Admin > Files. "Files" then is in the menu and opens it in a new tab. Without an address nobody sees it.
- Nobody else sees it until the Owner switches it on for that person in Admin > Files. Admins do not see it by themselves and cannot switch it on.
- The database decides: the address is in a table no app user can read, and only the Owner and the people switched on get it from `files_link()`. It is not kept on the device, in the backup or in the audit log.
- No password is stored or sent; an address with a user name or password is refused.

## Upgrade to v15.0.3 (half transparent boxes)

The boxes on every page are 50% transparent. One number sets it:
`--box-opacity` in `src/plumage.css`. No SQL, no Edge Function.

## Upgrade to v15.0.2 (standard text sizes on the phone)

Text on the phone follows the iPhone scale: 22 page title, 17 section
title and figure, 15 entry, 13 note, 12 label. Fields stay at 16, so
an iPhone does not zoom. No SQL, no Edge Function.

## Upgrade to v15.0.1 (phone sizes)

Only the phone layout changed: no SQL, no Edge Function.

- Transactions, transfers, shifts, prices and shopping items are one
  short line each. Touch a line to see its details and buttons.
- Trade journal: the less used filters are behind "More filters".
- Shopping opens with your list; statistics stand at the end.
- Fields are large enough that an iPhone no longer zooms into them.

## Upgrade to v15.0.0 (new look)

Only the look changed: no SQL, no Edge Function, no calculation.

- Every part of the app has its own colour, taken from the bird:
  money turquoise, trading violet, insights orange, system blue.
- Home shows the last twelve months as feathers. Touch a feather to
  open its month.
- Phone, iPad and large screens (from 1800 pixels) each have their own
  layout. On a 32-inch screen Home and Finance use the full width.
- The look lives in `src/plumage.css`, the feathers in
  `src/lib/plumage.js`.

## Upgrade to v14.26.0 (commission and swap count everywhere)

- FIRST run `supabase/migrations/0043_v14_26_0_trade_sessions.sql` once in the SQL editor, then upload the files. No Edge Function change.
- Fixed: a trade opened or closed while Sydney and New York are both open (late evening in Europe, in winter) could not be saved or imported (`trades_close_session_v112_check`).
- The trade form and the "Close trade" form have two fields, Commission (typed as a cost, e.g. 2.10) and Swap (as the broker shows it, minus or plus), and show the net profit / loss while you type. They are hidden for trades from cTrader, whose result is already net.
- Every trading number is now net of both: the journal list, win or loss, win rate, profit factor, equity curve, risk-to-reward, budgets, home page, report, PDF and the balance. Before, only the balance was. Trades without commission and swap keep their numbers.
- Analytics, the report and the PDF show "Broker costs", the total of commission and swap, once there are any.
- The trades CSV has the gross result, commission, swap and the net result; its total is the net one. It can still be imported again.

## Upgrade to v14.25.0 (trading account in your money, trades from a file)

- FIRST run `supabase/migrations/0042_v14_25_0_trading_money.sql` once in the SQL editor, then upload the files. No Edge Function change.
- A transfer can go from or to a trading account (Trading > Accounts > Transfer money, or the transfer form in Finance). It stays one entry: the trading side is read from it as a deposit or withdrawal, so both balances always agree. It is never income or expense.
- Trading accounts count in the total balance, the balance chart and the report, with their closed balance (no floating result). Demo and prop accounts do not, unless the box in the account form is ticked. While a Finance filter is active they are left out.
- Deleting a trading account deletes its transfers too; the question before says so.
- Trading > Import trades reads a cTrader history (CSV), a MetaTrader 4/5 report (HTML or CSV), most broker CSV files and the trades CSV of this app. Every trade is shown first, trades already in the journal are not ticked, unreadable rows are listed with their line, and an import can be undone.
- The trades CSV now also has the time of day, commission, swap, status and order type.
- Fixed: creating or restoring a personal backup failed since v13.21.1 (work settings have no id column).

## Upgrade to v14.24.0 (Trading follows cTrader every 10 seconds)

- FIRST deploy the Edge Function `ctrader-link` again (Verify JWT stays OFF) and run `supabase/migrations/0041_v14_24_0_ctrader_live.sql` once in the SQL editor, then upload the files.
- While the Trading page is open and visible, one run of `ctrader-link` looks at cTrader every 10 seconds for about 100 seconds over a single connection, then the page starts the next one (about 36 runs an hour, not 360). With the page closed, the 3-minute schedule goes on as before.
- The page itself asks the database every 10 seconds: a new, moved or closed trade loads the page data again, a floating result is changed in place, and while results float everything is refreshed once a minute. Open forms are not touched.

## Upgrade to v14.23.0 (pending cTrader orders)

- FIRST run `supabase/migrations/0040_v14_23_0_ctrader_orders.sql` once in the SQL editor and deploy the Edge Function `ctrader-link` again (Verify JWT stays OFF), then upload the files.
- Direct connection: waiting Limit and Stop orders appear in the Trade journal as Pending. Moved or resized in cTrader, they follow.
- A filled order becomes the open or closed trade in the same entry, with the notes the user wrote. A cancelled or expired order becomes Cancelled.
- An order deleted in the app does not come back; if it fills, the real trade does. The robot still sends positions only.
- Netting accounts: an order that only adds to an existing position is shown as Cancelled, because the position already has its own entry.

## Upgrade to v14.22.0 (direct cTrader connection)

- FIRST run `supabase/migrations/0039_v14_22_0_ctrader_link.sql` once in the SQL editor and deploy the Edge Function `ctrader-link` (Verify JWT OFF), then upload the files.
- Settings > cTrader > Connect cTrader opens cTrader's own page; after the permission, trades arrive every few minutes without a computer. The robot stays as a second way.
- The permission is view only (scope `accounts`), and the code contains no message that can trade. The app never sees the cTrader password.
- One-time set-up by the owner: an app at openapi.ctrader.com and the secrets `CTRADER_CLIENT_ID` and `CTRADER_CLIENT_SECRET`. Until then the page shows these steps.
- The robot and the direct connection share one list, so a trade is never added twice.

## Upgrade to v14.21.0 (cTrader robot)

- FIRST run `supabase/migrations/0038_v14_21_0_ctrader_sync.sql` once in the SQL editor, then upload the files. No Edge Function change.
- Settings > cTrader: download the robot, create a connection code, start the robot in cTrader. Open and closed trades then appear in the Trade journal by themselves.
- The robot only reads and sends. The code can only add or update trades of its own user; the server keeps only its hash.
- Profit is the net profit (commission and swap included). Pending orders, deposits and withdrawals are not sent.
- A trade deleted in the app is not sent again; notes, strategy and emotions are never overwritten.

## Upgrade to v14.20.0 (budget and plan tags)

- Budgets and plans keep their category, type, subtype, account, goal and debt. The forms used to turn these ids into empty values when saving, so a Food budget counted all spending.
- Budgets and plans saved before this version have lost their tags: edit them once and choose the category again.
- Planning > Show archived lists archived plans, so they can be restored or deleted. They count in no total.
- No SQL and no Edge Function change.

## Upgrade to v14.19.0 (app lock)

- After the start screen the app can ask for Face ID, a fingerprint or a 4-digit code. It is offered once after signing in and lives in Settings > App lock.
- It asks at every start and after 5 minutes away. After 5 wrong codes only the account password opens the app.
- The lock is set per device; the code is kept there only as a salted hash.
- No SQL and no Edge Function change.

## Upgrade to v14.18.0 (savings rate on Home)

- Home: the chart "Money composition" repeated the one beside it. "Savings rate" takes its place: the share of each month's income left after expenses, with the average.
- "Money composition" stays in Finance > Analytics.
- No SQL and no Edge Function change.

## Upgrade to v14.17.0 (one card per kind of plan)

- Planning, Budgets, Home and the reports (page, PDF and email) show spending, income, saving, debt and trading each with its own plan. They are no longer added up into one total.
- A card is red only when spending passes its limit, green when a target is reached.
- No SQL and no Edge Function change.

## Upgrade to v14.16.0 (charts: new look and corrected figures)

- New look: lines from teal to violet with a fading area, bars with depth and rounded ends, thicker rings.
- Above-plan income and saving are green; only spending above plan is red (charts, cards and tables).
- The plan and budget trends follow one kind at a time instead of adding income and spending together.
- Lines run straight from value to value; Drawdown and R distribution have round axes and readable tooltips.
- Phone: thicker income and expense bars, smaller tooltips.
- No SQL and no Edge Function change.

## Upgrade to v14.15.0 (exact Market Clock, EURUSD no longer stuck on "Closed")

- **Market Clock:** sessions follow the real forex week (Sunday 17:00 to
  Friday 17:00 New York time) and are closed on 25 December and 1 January.
  Before, Sydney showed "Open" one or two hours too early on Sundays.
  A new card shows whether the market is open and when that changes.
- **Market:** EURUSD could stay connected to IG's separate weekend market
  and then showed "Closed" from Monday to Friday. The function now never
  uses weekend markets, and repairs itself on the first refresh.

1. Redeploy the `market-prices` Edge Function from
   `edge-functions/market-prices.ts` (keep the Verify JWT switch as it is; the function
   checks the signed-in user itself).
2. Upload the files in `UPLOAD-LIST-v14.15.0.txt`. No SQL.

## Upgrade to v14.14.0 (files in the Trade planner)

The Trade planner takes chart screenshots and PDF files, like the trade
form: choose, drop or paste them (Ctrl+V). They are uploaded when the
order is saved and shown with it in the journal.

Upload the files in `UPLOAD-LIST-v14.14.0.txt`. No SQL and no Edge
Function change.

## Upgrade to v14.13.0 (order status in the Trade planner)

Trading → Tools → Trade planner has an "Order status" list under the
order type: Pending, Open or Closed. Open asks for the opening time;
Closed also asks for the closing time, how it closed, the exit price and
the profit or loss, which are filled in from the plan.

Upload the files in `UPLOAD-LIST-v14.13.0.txt`. No SQL and no Edge
Function change.

## Upgrade to v14.12.0 (live rate in transfers)

A transfer between two currencies (EUR, USD, GBP, JPY, CHF, BTC) fills the
received amount with the live Market rate when Settings has no rate and
the transfer is from the last 7 days. The amount can still be edited.

The same rate now fills the gap everywhere: balances, goals, debts,
budgets, planning, reports and trading totals in EUR, USD or BTC are no
longer left out when Settings has no rate. Own rates come first; older
entries still need a dated rate in Settings.

Upload the files in `UPLOAD-LIST-v14.12.0.txt`. No SQL and no Edge
Function change.

## Upgrade to v14.11.0 (live rate in the trade form)

Logging, editing and closing a trade uses the live Market rate when
Settings has no exchange rate for a trade of the last 7 days. The form
shows where the rate comes from. An edited trade keeps its recorded rate.

Finance: a long exchange-rate warning stays inside its card, and an empty
account no longer asks for a rate.

Upload the files in `UPLOAD-LIST-v14.11.0.txt`. No SQL and no Edge
Function change.

## Upgrade to v14.10.0 (tools in the account's currency)

Trading → Tools shows every amount in the trading account's currency, for
every symbol. The exchange rate comes live from Market, then from Settings
→ Exchange rates. Without a rate the amounts show a dash. Prices (entry,
stop, target) stay in the symbol's currency.

Upload the files in `UPLOAD-LIST-v14.10.0.txt`. No SQL and no Edge
Function change.

## Upgrade to v14.9.0 (short trade cards)

On phones and iPads a trade card shows symbol, result, day, prices and
profit. One touch opens the details and the buttons.

Upload the files in `UPLOAD-LIST-v14.9.0.txt`. No SQL and no Edge
Function change.

## Upgrade to v14.8.0 (Trading: right currency, period, journal table)

- Automatic profit/loss and risk are converted from the symbol's
  currency (set in Settings, e.g. XAUUSD: USD) into the trade's currency, with
  the pair's own price or the dated exchange rate. Without a rate the
  field stays empty with a hint. The position size calculator and the
  trade planner convert the account balance the same way.
- Trades already saved are not changed. Check automatic amounts of
  accounts in another currency than the symbol, and correct them with
  Edit → "Use auto PnL".
- Journal and Analytics have a period: all time, a month or a year.
- The journal buttons have their own column; screens up to 1300 px show
  trade cards. Symbol names stay on one line on phones.

Upload the files in `UPLOAD-LIST-v14.8.0.txt`. No SQL. The Edge Function
change is the one described next.

## After v14.7.0: Persian emails (Edge Functions only)

A report emailed in Persian arrived as raw text ("=d8=b2...") without
its PDF, because the mail library broke the long subject. Deploy
`edge-functions/send-email.ts` and `edge-functions/admin-actions.ts`.
No SQL and no app upload.

## Upgrade to v14.7.0 (report buttons in three languages)

- The PDF (download, email, print on iPad/iPhone) is fully German or
  Persian; Persian is right-to-left with its own typeface
  (`src/lib/pdf-font-fa.js`, Vazirmatn, SIL OFL 1.1, made by
  `scripts/build-pdf-font.py`), loaded only when needed.
- Desktop print shows every chart, once.
- CSV files hold category and account names instead of ids, in the
  app's language. Trades CSV follows the chosen period.

Upload the files in `UPLOAD-LIST-v14.7.0.txt`. No SQL and no Edge
Function change.

## Upgrade to v14.6.0 (reports: days of the month, real all time)

The Cash flow chart of a one-month report (page, print and PDF) shows
every day of that month. All time runs from the first to the last
record instead of the last ten years.

Upload the files in `UPLOAD-LIST-v14.6.0.txt`. No SQL and no Edge
Function change.

## Upgrade to v14.5.0 (real size per user)

Admin -> Project & system divided the whole database, mostly its own
system files, among the users by their number of records. It now shows
the measured size of each user's data and files, and the system files
on their own line.

1. Run `upgrade-v14.5.0.sql` in the Supabase SQL Editor (after
   `upgrade-v14.3.0.sql`). Additive: one read-only function for staff.
2. Upload the files in `UPLOAD-LIST-v14.5.0.txt`. No Edge Function change.

## Upgrade to v14.4.0 (the bird)

The new logo everywhere (menu, sign-in, Home, reports, browser tab and
home-screen icon), and the bird flies in the middle of the start screen
while the app loads. No SQL and no Edge Function change: only upload the
files in `UPLOAD-LIST-v14.4.0.txt`. An app already on an iPhone/iPad
home screen keeps its old icon until it is removed and added again.

Also fixed: the app took its own stylesheet for outdated and loaded
itself again, up to twice, at the start of every session.

The pictures are generated from `assets/finjournal-os-bird-logo.png`
with `scripts/build-logo-assets.py` and `scripts/build-bird-flight.py`.

## Upgrade to v14.3.0 (steady Market prices)

IG allows only a few requests a minute. One shared price for all
users replaces the separate caches that used the allowance up.

1. Run `upgrade-v14.3.0.sql` in the Supabase SQL Editor (after
   `upgrade-v13.21.0.sql`). Additive: one small table for the last
   market prices, out of reach of the app itself.
2. Then redeploy the `market-prices` Edge Function from
   `edge-functions/market-prices.ts` (Verify JWT stays OFF for it).
3. Upload the files in `UPLOAD-LIST-v14.3.0.txt`.

Prices update every 5 seconds while a market is open. A closed market
keeps its last price until it opens again. When IG refuses, the last
prices stay visible, labelled Delayed, and IG is asked again after 1,
2, then 5 minutes.

## Upgrade to v14.2.0 (start of the app)

No SQL and no Edge Function change; upload the files only.

1. The start screen stays 3 to 5 seconds while the light rises.
2. In that time Home, then Finance, Trading and Reports are really
   loaded, so Home opens complete.
3. A thin line shows the progress. On a slow connection the app opens
   after 5 seconds once the session is confirmed; the rest follows in
   the background.
4. Only a fresh start shows it, never a change of page.

## Upgrade to v14.1.0 (out of the depths)

No SQL and no Edge Function change; upload the files only.

1. Start and sign-in: a light rises from behind a black horizon.
2. Home: the light lives behind the total balance.
3. Every card catches a little of that light on its lower edge, and
   sections surface softly when a page opens.
4. Devices set to reduced motion get the look without the movement.

## Upgrade to v14.0.3 (reports fit a phone and a tablet)

No SQL and no Edge Function change; upload the files only.

1. Reports: on a phone or tablet every table row is a small card, so
   numbers and words no longer sit on top of each other.
2. Reports, By direction: payments are red, as everywhere else.

## Upgrade to v14.0.2 (crypto balances are shown)

No SQL and no Edge Function change; upload the files only.

1. A crypto account shows its real balance (0.00216816 BTC, not 0.00),
   and so do the totals by currency, goals, debts, CSV and PDF.
2. Transfers table: Amount and Fee headings stand above their numbers
   and the exchange rate has its own line.

## Upgrade to v14.0.1 (crypto amounts are exact)

No SQL and no Edge Function change; upload the files only.

1. A transfer into BTC, ETH, SOL or XRP suggests the exact amount.
   Before, 200 EUR to BTC was rounded to 0 and could not be saved.
2. Very small exchange rates are shown (0.00002168, not 0.0000).
3. Debts, goals, budgets, plans and account movements held in crypto
   keep 8 decimals. EUR, USD and AFN stay at two.

## Upgrade to v14.0.0 (new look for phone, tablet and computer)

No SQL and no Edge Function change. The fonts are new packages, so
upload `package.json` and `package-lock.json` too.

1. One design layer (`src/design.css`) sets text sizes, spacing,
   lines, buttons, cards and tables for three widths: phone up to
   640, tablet up to 1100, computer above.
2. Text uses Inter and Vazirmatn, served with the app itself.
3. Charts: bars stand on the axis, round axis steps, currency shown
   once, colours that stay apart for colour-blind readers. Saving is
   now blue, so it no longer looks like income.
4. Phone: filters and totals swipe sideways, shorter pages, compact
   calendars. Tablet: slim menu with labels under the icons.
5. Persian and German: many labels that stayed English are now
   translated, and Persian pages show Persian digits.

## Upgrade to v13.21.1 (names stay yours, faster, complete lists)

No SQL and no Edge Function change; upload the files only.

1. Names you typed (accounts, goals, debts, people, budgets, plans,
   lists, notes, own categories) are never translated, also inside
   longer sentences. Built-in types and categories still are.
2. One page load reads each table once instead of once per figure,
   and a change re-reads only the large tables it can touch.
3. Long tables are read in a fixed order, so no row is skipped or
   counted twice.
4. Transactions, transfers and trades are listed completely, not
   only the newest 2,000 (still 100 rows at a time on screen).
5. Paying a debt in another currency is compared in the debt's
   currency. Without an exchange rate the payment is refused with
   a clear message instead of being saved without effect.

## Upgrade to v13.21.0 (AI usage for the Owner, Claude only)

1. The offline summary is gone. The AI Assistant answers with
   Claude or shows a clear reason (key, credit, busy). It answers
   in the language of the question.
2. New section Admin -> AI usage, visible to the Owner only:
   tokens and estimated cost per user, this month and in total,
   and an estimate of the credit and tokens left. Claude has no
   API for the balance, so the Owner enters it once and after
   every top-up. Questions and answers are never stored.
3. `ai-assistant` talks to `api.anthropic.com` only. `AI_BASE_URL`
   and per-request user keys are no longer used.

Usage is counted from the moment steps 1 and 2 below are done.

Deploy:
1. Run `upgrade-v13.21.0.sql` in the Supabase SQL Editor (after
   v13.20.3; additive, safe to run again).
2. Redeploy ONLY the `ai-assistant` Edge Function from
   `edge-functions/ai-assistant.ts` (Verify JWT ON).
3. Upload the files in `UPLOAD-LIST-v13.21.0.txt` and reopen the
   app until it shows 13.21.0.

## Upgrade to v13.20.3 (Urgent fixes: AI key, exact totals, safe restore)

1. AI key: the `ai-assistant` Edge Function sends the server's
   `AI_API_KEY` only to the server-configured provider address. A
   custom address works only together with the caller's own key.
2. Goal and debt totals: every linked transaction records exactly
   how much it moved its goal/debt (`goal_effect` / `debt_effect`)
   and a database trigger applies it in the same transaction.
   Failed saves, simultaneous saves and later exchange-rate edits
   can no longer leave a wrong total; two simultaneous repayments
   can no longer overpay a debt.
3. Backup restore runs in one database transaction: everything or
   nothing. If the outcome is ever uncertain the message says so
   and names the automatic safety backup.
4. Phones show only the bottom menu (no second side menu).
5. Finance filter buttons use the full column width again.

Totals that were already wrong before this version are not
changed automatically; correct them once in Goals / Debts.

Deploy, in this order:
1. Upload the files in `UPLOAD-LIST-v13.20.3.txt`, wait for
   GitHub Pages, then close and reopen the app on every device
   until it shows 13.20.3.
2. Create a backup (Settings -> My backup), then run
   `upgrade-v13.20.3.sql` in the Supabase SQL Editor (after
   v13.18.1; safe to run again). Until it runs, the app keeps
   working the old way and fixes 2 and 3 are not active.
3. Redeploy ONLY the `ai-assistant` Edge Function from
   `edge-functions/ai-assistant.ts` (Verify JWT ON).
4. Create a new key at the AI provider, save it as `AI_API_KEY` in
   Edge Function Secrets and revoke the old one.

## Upgrade to v13.20.2 (iPad screenshot fixes, frontend only)

Frontend only; schema stays 13.18.1; the `market-prices` bundle
stays v13.19.2, redeploy still pending. Fixes the user's iPad
screenshots: Market quote cards are visible inner boxes again
(single 5% layer + hairline border) in five equal columns with
a compact Updated date that cannot overflow into the next card;
Work Hours absence/contract stats are padded visible boxes,
Estimated earnings spans the row instead of sitting alone, and
the Weekly/Daily toggle never wraps; Finance tabs never clip
their text; both calendars use compact rows with visible day
cells, transparent blanks and a highlighted today. Colours,
calculations, data and print/PDF unchanged.

Deploy: upload the files in `UPLOAD-LIST-v13.20.2.txt`, wait
~1 minute for GitHub Pages, hard-refresh once, confirm the app
shows 13.20.2.

## Upgrade to v13.20.1 (Dialog footer padding, frontend only)

Frontend only; schema stays 13.18.1; the `market-prices` bundle
stays v13.19.2, redeploy still pending. Live check of v13.20.0
found the dialog footer button flush with the dialog edge; the
sticky footer now keeps the same side padding as the dialog body
on desktop and phone. Everything else from v13.20.0 unchanged.

Deploy: upload the files in `UPLOAD-LIST-v13.20.1.txt`, wait
~1 minute for GitHub Pages, hard-refresh once, confirm the app
shows 13.20.1.

## Upgrade to v13.20.0 (Full-app visual polish, frontend only)

Frontend only; schema stays 13.18.1; the `market-prices` bundle
stays v13.19.2, redeploy still pending. One spacing, typography
and control rhythm across every page (Auth, Dashboard, Finance
and Analytics, Budgets, Planning, Work Hours, Shopping, Trading,
Market, Market Clock, AI Assistant, Reports, Guide, Settings,
Admin), dialogs, tables, charts and empty/loading states:
inner boxes get real padding, side-by-side boxes stay equal
width/top/bottom, controls share one height, tables and lists
share one density, tablet/phone breakpoints and fa/de/RTL
wrapping are tightened, and chart areas keep fixed heights.
Approved identity unchanged: page and big shared box pure black
#000000, inner boxes #00CDC6 at 5% in one layer, hairline
borders at 40%, framed mother candles. No data, calculation,
feature, SQL, Edge Function or secret change; print/PDF
unchanged.

Deploy: upload the files in `UPLOAD-LIST-v13.20.0.txt`, wait
~1 minute for GitHub Pages, hard-refresh once, confirm the app
shows 13.20.0.

## Upgrade to v13.19.12 (Charts never grow by themselves, frontend only)

Frontend only; schema stays 13.18.1; the `market-prices` bundle
stays v13.19.2, redeploy still pending. Fixes Reports breakdown
charts (By instrument / By strategy / By session) stretching
taller and taller on iPad: chart areas have a fixed height again
(dynamic breakdown charts keep their exact row-based height),
side-by-side cards stay equal height through grid stretch, and
extra space pins legends/breakdown rows to the card bottom
instead of entering the chart. Colours, calculations, data and
print/PDF unchanged.

Deploy: upload the files in `UPLOAD-LIST-v13.19.12.txt`, wait
~1 minute for GitHub Pages, hard-refresh once, confirm the app
shows 13.19.12.

## Upgrade to v13.19.11 (Pure black big box, inner boxes 5%, frontend only)

Frontend only; schema stays 13.18.1; the `market-prices` bundle
stays v13.19.2, redeploy still pending. All background and the
big shared section box are pure black #000000; only boxes inside
the big box fill #00CDC6 at 5% transparency, never stacking.
Hairline borders at 40%, borderless mother candle at 15%,
three-letter months and type-coloured amounts kept; print/PDF
unchanged.

Deploy: upload the files in `UPLOAD-LIST-v13.19.11.txt`, wait
~1 minute for GitHub Pages, hard-refresh once, confirm the app
shows 13.19.11.

## Upgrade to v13.19.9 (Three-letter months, amount type colours, 10% box fill, frontend only)

Frontend only; schema stays 13.18.1; the `market-prices` bundle
stays v13.19.2, redeploy still pending. Month names show as
their first three letters everywhere (Jan, Feb, Dec; locale-aware
in English/Deutsch/فارسی) — chart axes, tooltips, month pickers,
heatmap, captions and on-screen reports. Transaction amounts
are coloured by their type colour (sign kept). Inside every box
(shared section boxes, cards, dialogs, empty-state boxes) the
fill is #00CDC6 at 10% transparency instead of Jet Black;
nested boxes stay transparent so it never stacks. Page stays
#000000; mother candle stays borderless at 15%; print/PDF
unchanged.

Deploy: upload the files in `UPLOAD-LIST-v13.19.9.txt`, wait
~1 minute for GitHub Pages, hard-refresh once, confirm the app
shows 13.19.9.

## Upgrade to v13.19.8 (Teal identity #00CDC6 everywhere, mother candle borderless, frontend only)

Frontend only; schema stays 13.18.1; the `market-prices` bundle
stays v13.19.2, redeploy still pending. Every blue (borders,
buttons, links, selected/focus states, chevrons, chart/heatmap/
saving blues, report main accent) is now #00CDC6 or a tint/shade
derived from it; the mother-candle box has no border, sharp
corners, #00CDC6 fill at 15% transparency. Logo artwork unchanged.

Deploy: upload the files in `UPLOAD-LIST-v13.19.8.txt`, wait
~1 minute for GitHub Pages, hard-refresh once, confirm the app
shows 13.19.8.

## Upgrade to v13.19.6 (Sharp mother box, 15% fill, frontend only)

Mother-candle box is now a sharp-cornered rectangle with its
colour at 15% transparency (user request) — no data, SQL, Edge
Function or secret change (schema_version stays 13.18.1; the
`market-prices` bundle stays v13.19.2, redeploy still pending):

- Cash flow, Money composition, Planned vs actual and Work hours:
  the mother frame is a rectangle with sharp corners
  (border-radius 0), fill bright blue `#35A2F5` at 15% opacity
  (`rgba(53,162,245,0.15)`), blue border kept. Inner bars,
  tooltips, Net line and alignment unchanged.

Deploy: upload the files in `UPLOAD-LIST-v13.19.6.txt`, wait
for Pages, open the app: it updates itself, starts on Home,
shows 13.19.6.

## Upgrade to v13.19.5 (Framed mother candles, frontend only)

User chose the first mother-candle sample («بنظرم این بهتر است») —
no data, SQL, Edge Function or secret change (schema_version
stays 13.18.1; the `market-prices` bundle stays v13.19.2,
redeploy still pending), 1px box border unchanged:

- Cash flow, Money composition, Planned vs actual and Work hours
  now draw ONE framed mother candle per category: a tall rounded
  outline (bright blue border, Jet Black inside) whose height is
  the largest series value, with the series bars side by side
  inside it, bottom-aligned, rounded tops, heights proportional.
  Wide candles kept (maxBarSize 120); Net line, exact tooltips,
  Work hours total footer and alignment rule unchanged. Zero
  values draw no inner bar; debt never negative.

Deploy: upload the files in `UPLOAD-LIST-v13.19.5.txt`, wait
for Pages, open the app: it updates itself, starts on Home,
shows 13.19.5.

## Upgrade to v13.19.4 (Blank paired charts fix + wider mother candles, frontend only)

Regression fix — no data, SQL, Edge Function or secret change
(schema_version stays 13.18.1; the `market-prices` bundle stays
v13.19.2, redeploy still pending), 1px box border unchanged:

- Root cause: the v13.19.3 alignment layer made paired chart
  cards flex columns with chart boxes `flex:1;height:auto`, and
  gave min-heights to empty/sm/lg/dynamic boxes but not to the
  default-size chart box. Its ResponsiveContainer collapsed to
  zero height, so Net cash flow / Balance trend (and TrendArea,
  MonthlyBars, Planned vs actual, Work hours) rendered blank.
  Default boxes now reserve 280px (240px on phones), keeping
  equal top/bottom alignment.
- Mother candles are wider: maxBarSize 64 -> 120 and category
  gap 30/34% -> 16/18% on Cash flow, Money composition,
  Planned vs actual and Work hours; nested width ratios kept.

Deploy: upload the files in `UPLOAD-LIST-v13.19.4.txt`, wait
for Pages, open the app: it updates itself, starts on Home,
shows 13.19.4.

## Upgrade to v13.19.3 (Screenshot fixes, frontend only)

The user's five screenshot fixes — no data, SQL, Edge Function
or secret change (schema_version stays 13.18.1; the
`market-prices` bundle stays v13.19.2 and its redeploy is still
pending), approved 1px box-border look unchanged:

- Alignment rule: wherever two or more boxes sit side by side
  they are هم‌تراز — equal width, same top, same bottom/height
  (chart pairs, dashboard grids, KPI rows, heatmap cells,
  Market cards). Chart-card subtitles reserve equal space so
  empty boxes start level (Budget vs actual / Budget trend).
- Mother candles: multi-series vertical bar charts (Cash flow,
  Money composition, Planned vs actual, Work hours) nest —
  largest value widest at the back, smaller candles in front,
  narrower, same left edge and baseline. Net line and exact
  tooltips kept; zero values stay in tooltip/legend.
- Top spending categories split by expense subtype: Needed
  pale, Wanted bold, with legend; category labels no longer clip.
- Spending heatmap: monthly total = expenses + saving set
  aside + debt paid; percent of income precise to 2 decimals.

Deploy: upload the files in `UPLOAD-LIST-v13.19.3.txt`, wait
for Pages, open the app: it updates itself, starts on Home,
shows 13.19.3.

## Upgrade to v13.19.2 (Market public fallback on IG outage)

Market fix only — no calculation, data, SQL or secret change
(schema_version stays 13.18.1). This release DOES change the
`market-prices` Edge Function, so that one function must be
redeployed (see below); no other function changes.

- Root cause: the labelled public fallback only filled a
  symbol IG was not quoting after a successful bulk snapshot.
  When IG itself rejected the login/bulk call (for example
  HTTP 403 `error.public-api.exceeded-api-key-allowance` when
  the API-key allowance is exhausted), the function returned
  502 with no quotes and Market showed only an error, no cards.
- Now an IG upstream failure serves the same labelled public
  fallback for all 10 symbols: real public price, bid/ask/
  spread stay empty — never fabricated. The snapshot is
  marked fallback with the sanitized IG error, cached 60s and
  browsers poll after 60s, so an exhausted allowance is not
  retried on 2s polling. If every public source also fails,
  the original IG error + Retry is shown instead of empty
  cards. Auth is unchanged: signed-in approved users only.
- Frontend: Market shows a "Public" badge and an
  "IG is unavailable right now" banner for a fallback
  snapshot instead of claiming Live IG (fa/de translated).

Deploy: upload the files in `UPLOAD-LIST-v13.19.2.txt`, wait
for Pages, then redeploy ONLY `market-prices`: Supabase
Dashboard → Edge Functions → market-prices → paste the whole
`edge-functions/market-prices.ts` file → Deploy (Verify JWT
stays OFF for market-prices only, ON for every other
function; no secret changes). Open the app: it updates
itself, starts on Home, shows 13.19.2.

## Upgrade to v13.19.1 (Live-verification fixes, frontend only)

Visual/session-fix release only — no calculation, data, SQL,
Edge Function or secret change (schema_version stays
13.18.1), and the approved 1px box-border look is unchanged:

- Trading journal desktop table: the Actions column now
  contains Reopen/Edit/Delete (and the four pending-state
  buttons) on one line with nothing clipped at the table's
  right edge, and the Strategy / Session heading and text
  stay inside their column. Column shares sum to 100% at a
  1500px table minimum; narrower widths scroll inside the box.
- Budgets, Planning and Work Hours month picker shows the
  full month label (for example "December 2026") without
  ellipsis truncation.
- Market no longer shows "Please sign in again." to a
  signed-in user with a valid session: it sends an explicit
  fresh access token (refreshing first when the cached one is
  stale) and retries once after a forced refresh on 401.
  Only a truly expired session reports the app's usual
  session-expired message. Market stays light and read-only
  with exactly 10 symbols; no IG secret or endpoint change.
- Desktop layout: the phone bottom navigation no longer
  appears beside the sidebar at desktop widths (a stage-2
  rule had overridden its hiding), and content uses up to
  1680px instead of stopping at 1440px with a wide empty band.

Deploy: upload the files in `UPLOAD-LIST-v13.19.1.txt` and wait
for Pages. No SQL to run, no Edge Function redeploy. Open the
app: it updates itself, starts on Home, shows 13.19.1.

## Upgrade to v13.19.0 (Stage 2 consistency unification, frontend only)

Visual-consistency release only — no calculation, data, SQL,
Edge Function or secret change (schema_version stays
13.18.1). The approved 1px box-border look is unchanged:

- No 2px coloured accent lines on navigation, tabs or chips
  (active state is tint + border); primary buttons are the
  lively bright blue with dark text, selected dates/ticks
  meet contrast, and badge/alert semantic colours are back
  (Buy/Sell symmetric).
- Inner boxes and dividers inside the shared section box are
  unified away (mobile table rows, module toggles, filter
  options, planning links, work chips, bank mapping, AI
  bubbles, SMC checklist, attachments, Types/Shopping rows,
  Trading Tools in one box, Reports appendix/footer in the
  shared-box system); grids are equal (chart pairs, Market
  5 columns, Reports trading KPIs, Home widgets/cards).
- Settings/Admin open one section at a time (accordion),
  Guide contents follow search, Admin audit details read as
  label/value lines, Home donut shows its %, net-debt
  figures never display negative, date picker anchors to its
  field, Market cards no longer repeat status/change, black
  first paint with a single loading panel.
- Charts: negative values no longer clip under the axis,
  tick labels do not crowd, series colours are distinct,
  budget percentages are honest. Mobile table labels and
  remaining fragments translate in Deutsch and فارسی;
  section search matches Persian/German terms; Persian
  numerals are consistent; user names are never translated.
- apple-touch-icon no longer 404s (points at the deployed
  favicon.svg; the PNG cannot be pushed by the GitHub App).

Deploy: upload the files in `UPLOAD-LIST-v13.19.0.txt` and wait
for Pages. No SQL to run, no Edge Function redeploy. Open the
app: it updates itself, starts on Home, shows 13.19.0.

## Upgrade to v13.18.4 (Trading journal table overflow fix, frontend only)

Visual-fix release only — no calculation, data, SQL, Edge
Function or secret change (schema_version stays 13.18.1), and
the approved box-border look is unchanged:

- Trading journal desktop table: the Opened/closed line no
  longer runs under the Instrument badge, Entry and Exit stack
  on two right-aligned lines instead of overflowing into Lot,
  and Strategy is bounded to two lines (full text on hover)
  with the session on one line. Column shares were
  redistributed (Opened and Strategy wider); below the
  table's 1280px minimum it scrolls horizontally inside its
  box rather than squeezing or overlapping columns. Numeric
  right alignment and one-line Edit/Delete actions are kept;
  phone trade cards are unchanged.

Deploy: upload the files in `UPLOAD-LIST-v13.18.4.txt` and wait
for Pages. No SQL to run, no Edge Function redeploy. Open the
app: it updates itself, starts on Home, shows 13.18.4.

## Upgrade to v13.18.3 (Stage 1 visual fixes, frontend only)

Visual-fix release only — no calculation, data, SQL, Edge
Function or secret change (schema_version stays 13.18.1), and
the approved box-border look is unchanged:

- Fixed: a budget/plan that reached its goal no longer breaks
  the Budgets/Planning section (progress-ring colour), and the
  statement-import preview no longer prints raw code text or
  shifts the Bank column.
- Dialogs are Jet Black with a blue border and their sticky
  footer no longer clips the last field; every select shows a
  chevron again (right side, left side in Persian RTL).
- Delete/create/select wording is now translated in Deutsch
  and فارسی (the coverage extractor no longer mistakes it
  for SQL).
- Market shows no empty "Unknown" cards before data or after
  an error, Paused/Stale labels agree, and card heights in a
  row are equal. Trading journal rows are compact with
  right-aligned numbers and one-line actions.
- Desktop report print keeps content blocks whole on one page
  and the footer reads "FinJournal OS | Confidential
  Financial Report | Page X of Y" (PDF too); report colours
  and calculations are untouched.
- Phone: trading-account movement notes stay visible, the
  Shopping quantity stepper fits its column, and Finance
  calendar day amounts are readable instead of cut off.

Deploy: upload the files in `UPLOAD-LIST-v13.18.3.txt` and wait
for Pages. No SQL to run, no Edge Function redeploy. Open the
app: it updates itself, starts on Home, shows 13.18.3.

## Upgrade to v13.18.2 (load speed, frontend only)

Speed release only — no calculation, data, design, SQL, Edge
Function or secret change (schema_version stays 13.18.1):

- Recharts/charts load lazily on Home: numbers and text paint
  first, charts swap in over same-size placeholders.
- The Deutsch and فارسی dictionaries ship separately; a device
  downloads only its chosen language.
- Home data is staged: finance summary + exchange rates first,
  analytics/overviews on idle; background page prefetch waits
  8 seconds plus idle so it never competes with first paint.
- Measured local build: main bundle 1,202 kB -> 728 kB raw
  (361 kB -> 235 kB gzip); فارسی dictionary 590 kB -> 373 kB raw
  (215 kB -> 137 kB gzip). Preserved exactly: all calculations,
  Home-first launch, shared-section-box design, colours
  #000000 / #0A0A0A / thin #35A2F5, trilingual EN/DE/FA RTL,
  light 10-symbol Market, cache self-update
  (--fj-css-version 13.18.2).

Deploy: upload the files in `UPLOAD-LIST-v13.18.2.txt` and wait
for Pages. No SQL to run, no Edge Function redeploy. Open the
app: it updates itself, starts on Home, shows 13.18.2.

## Upgrade to v13.18.1 (Market USOIL + updated-time fix)

Fix release for the v13.18.0 light Market (exactly 10 symbols,
details only — no chart, no signals, nothing stored, nothing in
the background, read-only IG, one shared section box, trilingual
EN/DE/FA preserved):

- **USOIL no longer blank.** IG quotes US crude in **cents**
  (bid 8623.5 = $86.24/barrel, one pip = 1 cent/barrel), but
  v13.18.0 treated it as dollars, so the sanity range rejected
  every live IG oil quote and the card showed Tradeable with
  blank prices. USOIL now uses scale 100 with magnitude
  detection (a real-price row such as 86.24 is never divided
  again), the epic candidates add `EN.D.CL.Month1.IP` beside
  `CC.D.CL.USS.IP` / `CC.D.CL.BMU.IP` / `CC.D.CL.CFD.IP`, IG
  market search also tries "US Crude" and "Crude Oil" (Brent
  and Weekend Oil are hard-rejected — USOIL is WTI), and the
  labelled public fallback adds Yahoo Finance WTI (`CL=F`)
  after Stooq `cl.f`. Public-fallback bid/ask/spread stay
  empty — never fabricated.
- **Updated times agree.** IG's naive local `updateTime` was
  parsed as the user's local time, so card times showed
  exactly 1 hour behind the header in Berlin (CET). The Edge
  Function now normalises every quote time to ISO-8601 UTC
  (preferring `updateTimeUTC`; a naive time is read as
  Europe/London wall time), and the frontend formats the
  header and every card in the user's Settings timezone.

Upgrade order: back up first (Settings → My backup, keep off
the site), then run `upgrade-v13.18.1.sql` in the Supabase SQL
Editor (idempotent version stamp only — no table, policy,
function, cron or data change; verify schema_version 13.18.1;
coming from before v13.18.0, run `upgrade-v13.18.0.sql`
first). Then **redeploy only the `market-prices` Edge
Function** from `edge-functions/market-prices.ts` (also
supplied as `market-prices-v13.18.1-paste-bundle.ts`), with
**Verify JWT OFF for `market-prices` only** and ON for every
other function, exactly as before; no IG secret changes. Then
upload the files in `UPLOAD-LIST-v13.18.1.txt` (including
`src/styles.css`, which carries the `--fj-css-version`
13.18.1 stamp) and wait for Pages. Open the app: it updates
itself, starts on Home, shows 13.18.1, USOIL shows its live
price/bid/ask/spread, and every card Updated time matches the
header time in your timezone.

## Upgrade to v13.18.0 (Market details only — chart and signals removed)

At the user's explicit request, Market is now **details only**
because the chart slowed the app. The Market chart, SMC robot,
signals and signal history, candle collection/import, the
every-minute background evaluator and Telegram notifications are
**removed**. Market shows exactly **10 symbols** — XAUUSD,
EURUSD, GBPUSD, USDJPY, USDCHF, XAGUSD, BTCUSD, US30, NAS100
and USOIL — in one shared large section box (Jet Black
`#0A0A0A`, thin `#35A2F5` border, borderless panels inside, no
inner divider or coloured side lines), responsive on phone
(one column), tablet and computer. Each symbol shows live
price, bid, ask, spread, daily change and change %, high, low,
status and updated time, ticking green up / red down every
2 seconds while Market is open, Live is on and the tab is
visible (paused while hidden, Stale after 10 seconds without a
fresh price). Prices are read-only from IG through the
`market-prices` Edge Function using the existing `IG_USERNAME`
/ `IG_PASSWORD` / `IG_API_KEY` / `IG_ENV` secrets (names only,
never in GitHub, the website or chat), with correct per-symbol
scaling/sanity (FX points, USDJPY, silver, Bitcoin, indices,
oil), one shared 1.5-second cache for every user (at most ~30
IG bulk snapshot calls per minute in total, and nothing while
Market is closed), failure/429 backoff, once-a-minute epic
probing, and a labelled Public quote fallback whose bid/ask/
spread stay empty — never fabricated. There are no trading
endpoints; Market cannot place, change or close a trade.
Everything else is preserved: all finance/trading-journal
features and calculations, trilingual English/Deutsch/فارسی
with Persian right-to-left, the chosen logo, navigation, and
the stylesheet version stamp (`--fj-css-version` 13.18.0) with
JS/CSS mismatch self-recovery.

Upgrade order: back up first (Settings -> My backup, keep off
the site), then run `upgrade-v13.18.0.sql` in the Supabase SQL
Editor (idempotent; it unschedules the
`finjournal-market-background-every-minute` cron job if it
exists and drops the market-only candle/signal/notification/
background tables and RPCs — stored candles, signal history,
notification preferences/subscriptions and background logs are
permanently deleted, shared Market data only; **no user
financial or trading-journal data is touched**; verify
schema_version 13.18.0). Then **redeploy only the
`market-prices` Edge Function** from
`edge-functions/market-prices.ts` (also supplied as
`market-prices-v13.18.0-paste-bundle.ts`), with **Verify JWT
OFF for `market-prices` only** and ON for every other function,
exactly as before; no IG secret changes
(`TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` /
`MARKET_CRON_SECRET` are no longer read and may be deleted by
the owner). Then upload the files in
`UPLOAD-LIST-v13.18.0.txt` and wait for Pages. Open the app: it
updates itself, starts on Home, shows 13.18.0, and Market is
the fast 10-symbol details list on phone, iPad/tablet and
computer. Do the three steps in one sitting: after the SQL
step the old chart/signals stop working until the new frontend
lands.

## Upgrade to v13.17.9 (Market live price movement)

Market prices now **move like MT5/TradingView**. While the
Market page is open, **Live** is on and the tab is visible,
prices tick **every 2 seconds**: the bid/ask/spread cards, the
chart price line and its axis price label, and the current
candle all move with each real received quote — a green flash
when the price ticks up, red when it ticks down. Your zoom,
pan and SMC overlays stay exactly where they are; there is no
reload and no page jump. Only real received prices ever move
the candle (the line animates smoothly toward the latest real
price; no interpolated price is ever shown as real).

It stays gentle on IG and on your battery/data: every signed-in
user shares one **1.5-second snapshot cache** in the
`market-prices` Edge Function, so IG sees at most about
**30 bulk snapshot calls per minute in total** however many
people or tabs are watching (plus the unchanged every-minute
background evaluator), no IG historical allowance is used,
polling **pauses while the tab is hidden** and resumes the
moment you return, errors back off instead of retrying every
tick (longer after a rate-limit answer), and a price with no
fresh snapshot for over 10 seconds is labelled **Stale**,
never presented as live. A labelled public fallback quote is
still shown as **Public quote** with no fabricated bid/ask.

Everything else is preserved exactly: XAUUSD and EURUSD only,
rolling exactly the latest 300 candles per symbol/timeframe,
strict **M5 signals at minimum 1:3 RR** with confidence at
least 70, the every-minute background evaluator, Telegram,
all features and calculations, the one-shared-large-box-per-
section design in Jet Black `#0A0A0A` with thin `#35A2F5`
borders and no inner divider or coloured lines, trilingual
English/Deutsch/فارسی with Persian right-to-left, the chosen
logo, desktop sidebar + phone bottom navigation, and strict
per-user isolation. The stylesheet version stamp
(`--fj-css-version` 13.17.9) and the JS/CSS mismatch
self-recovery are preserved, so a device still holding older
CSS updates itself once, with sign-in and data untouched.

Upgrade order: back up first (Settings -> My backup, keep the
file off the site), then run `upgrade-v13.17.9.sql` in the
Supabase SQL Editor (idempotent version stamp only — no table,
column, policy, cron, signal, Telegram or data change; verify
schema_version 13.17.9). Then **redeploy only the
`market-prices` Edge Function** from
`edge-functions/market-prices.ts` (paste the whole file,
**Verify JWT OFF for `market-prices` only**, ON for every
other function, exactly as before; no secret changes — IG and
Telegram secrets stay in Edge Function Secrets). Then upload
the files in `UPLOAD-LIST-v13.17.9.txt` and wait for Pages.
Open the app: it updates itself, starts on Home, shows
13.17.9, and Market prices tick every 2 seconds on phone,
iPad/tablet and computer.

## Upgrade to v13.17.8 (Shopping: Type + Category define the item)

Shopping items are now defined by their **Type + Category** —
for example **Fruits**, then **Apple**. The add form is only
Type, Category (filtered by the chosen Type), Quantity with a
**−/+ stepper**, Unit and **Add / Add with details**; the
free-text "Quick add item" name field is gone, and a new item
is shown under its Category name. Items you created earlier
with a name of their own keep that custom name exactly.

Every list **and template** row has touch-friendly
**− quantity +** controls to decrease/increase packs. They
save immediately and silently — the row updates in place, no
reload, no page jump, and the checked state is preserved.
Whole quantities never go below 1; a fractional quantity
(such as 0.5) steps by 0.5 and never goes below 0.5.

Rows are **grouped under their Type heading** — Fruits, then
Apple/Orange rows — in lists and templates alike, with the
checked/remaining filter working as before. Unclassified
items sit at the end under **Unclassified**. There is still
**no price anywhere in Shopping**.

Everything else is preserved exactly: all features and
calculations, the one-shared-large-box-per-section design in
Jet Black `#0A0A0A` with thin `#35A2F5` borders and no inner
divider or coloured lines, trilingual English/Deutsch/فارسی
with Persian right-to-left, the chosen logo, desktop sidebar
+ phone bottom navigation, strict per-user isolation, and
strict **M5 XAUUSD/EURUSD signals at minimum 1:3 RR** with
the every-minute background evaluator. **No Telegram change**
and no secret changes. The stylesheet version stamp
(`--fj-css-version` 13.17.8) and the JS/CSS mismatch
self-recovery are preserved, so a device still holding older
CSS updates itself once, with sign-in and data untouched.

Upgrade order: back up first (Settings -> My backup, keep
the file off the site), then run `upgrade-v13.17.8.sql` in
the Supabase SQL Editor (idempotent version stamp only — no
table, column, policy, cron, signal, Telegram or data
change; verify schema_version 13.17.8). Then upload the
files in `UPLOAD-LIST-v13.17.8.txt` and wait for Pages.
**No Edge Function redeploy is needed** (the paste bundles
only carry the new version header; Verify JWT stays OFF for
`market-prices` only, ON for every other function, exactly
as before). Open the app: it updates itself, starts on
Home, shows 13.17.8, and Shopping adds items by Type and
Category, grouped under their type, with −/+ quantity
controls on every row, on phone, iPad/tablet and computer.

## Upgrade to v13.17.7 (Shopping Types -> Categories)

Shopping now has an editable two-level hierarchy, like Finance:
every item is filed as a **Shopping Type**, then a **Category
inside that type** — for example **Fruits**, then **Apple**.
Each user is seeded once with sensible presets: Fruits (Apple,
Orange, Pomegranate, Banana and more), Vegetables, Liquids /
Drinks, Meat & Fish, Dairy & Eggs, Bakery, Pantry, Frozen,
Snacks & Sweets, Household, Cleaning, Personal Care, Health &
Pharmacy, Baby & Children, Pet and Other, each with its own
categories. In **Shopping -> Shopping types & categories** (one
shared large box at the bottom of Shopping) you can add, rename,
reorder and delete types and the categories inside them, and
move a category to another type. The category picker in the
item and template forms only shows the categories inside the
chosen type. Preset names are translated in English, Deutsch
and فارسی while they keep their preset name; anything you type
or rename is shown exactly as entered. **There is still no
price anywhere in Shopping.**

Existing lists, templates and items are preserved: the upgrade
files each item into the hierarchy from its old Type / Subtype /
Category (for example Food / Fruit & vegetables / Apple becomes
Fruits / Apple, and Drink / Water becomes Liquids / Drinks /
Water; your own custom types and categories are kept as your
own types and categories, and unclassified items stay
unclassified). Deleting a type or category never deletes items
— they keep their type and category names. The hierarchy is
strictly per-user (owner-only Row Level Security, like every
other table) and travels in your personal backup/restore.
Reports and the PDF now show Shopping Type and Category (the
old free-text Subtype column is gone from Shopping only;
Finance is unchanged).

Everything else is preserved exactly: all features and
calculations, the one-shared-large-box-per-section design in
Jet Black `#0A0A0A` with thin `#35A2F5` borders, trilingual
English/Deutsch/فارسی with Persian right-to-left, the chosen
logo, desktop sidebar + phone bottom navigation, strict
per-user isolation, and strict **M5 XAUUSD/EURUSD signals at
minimum 1:3 RR** with the every-minute background evaluator.
**No Telegram change** and no secret changes. The stylesheet
version stamp (`--fj-css-version` 13.17.7) and the JS/CSS
mismatch self-recovery are preserved, so a device still holding
older CSS updates itself once, with sign-in and data untouched.

Upgrade order: back up first (Settings -> My backup, keep off
the site), then run `upgrade-v13.17.7.sql` in the Supabase SQL
Editor **before uploading the new files** (idempotent; it adds
the hierarchy tables, seeds the presets for every existing
user and files existing items once — running it again never
brings back a preset you deleted; verify schema_version
13.17.7). Then upload the files in `UPLOAD-LIST-v13.17.7.txt`
and wait for Pages. **No Edge Function redeploy is needed**
(the paste bundles only carry the new version header; Verify
JWT stays OFF for `market-prices` only and ON for every other
function, exactly as before). Open the app: it updates itself,
starts on Home, shows 13.17.7, and Shopping has the Types ->
Categories hierarchy with the category picker filtered by the
chosen type, on phone, iPad/tablet and computer.

## Upgrade to v13.17.6 (one shared large box per section)

The approved Reports design from v13.17.5, now applied to
**every page**: each major section is **one shared large
box containing everything** — heading, figures, charts and
tables — in Jet Black `#0A0A0A` with a thin `#35A2F5`
border on the black `#000000` page. Inside there are no
separate KPI boxes, no inner divider lines and no coloured
side lines; charts, tables, lists and figures sit as subtle
borderless inner panels separated by clean spacing. This
covers Home/Dashboard (hero and quick actions, Balances,
Cash flow, Finance, budgets/planning/work/shopping and
Trading panels), Finance in every tab (Accounts,
Transactions, Transfers, Types, Budgets, Goals, Debts,
Calendar and Analytics), Budgets, Planning, Work Hours,
Shopping, Trading in every tab (Accounts, Analytics, Trade
journal and Tools), Market (quotes, chart, SMC, signals,
history import and setup), Market Clock, AI Assistant,
Guide, Settings and Admin (each collapsible section is one
box), Reports (unchanged, already approved) and the
sign-in/register/verify/recovery pages. It works on phone,
tablet/iPad and computer, in English, Deutsch and فارسی
(RTL), without overflowing; print/PDF is unchanged. The
stylesheet version stamp (`--fj-css-version` 13.17.6) and
the JS/CSS mismatch self-recovery are preserved, so a
device still holding older CSS updates itself once, with
sign-in and data untouched.

Everything else is preserved exactly: all features and
calculations, trilingual English/Deutsch/فارسی with Persian
right-to-left, the chosen logo, desktop sidebar + phone
bottom navigation, strict per-user isolation, and strict
**M5 XAUUSD/EURUSD signals at minimum 1:3 RR** with the
every-minute background evaluator. **No Telegram change** and
no secret changes.

Upgrade order: back up first (Settings → My backup, keep off
the site), run `upgrade-v13.17.6.sql` in the Supabase SQL
Editor (idempotent version stamp only — no table, policy,
cron, signal, Telegram or data change; verify
schema_version 13.17.6). Then upload the files in
`UPLOAD-LIST-v13.17.6.txt` and wait for Pages. **No Edge
Function redeploy is needed** (the paste bundles only carry
the new version header; Verify JWT stays OFF for
`market-prices` only and ON for every other function,
exactly as before). Open the app: it updates itself, starts
on Home, shows 13.17.6, and every major section on every
page is one shared large box with borderless figures,
charts and tables inside — on phone, iPad/tablet and
computer, with no manual cache clearing.

## Upgrade to v13.17.5 (one shared large box per section)

Correct interpretation of the section design, replacing the
v13.17.3/v13.17.4 individual-KPI-card styling: each major
section is **one shared large box containing everything**,
not separate KPI boxes. In Reports, the whole Finance
section is one box, the whole Trading section is one box,
and Budgets, Planning, Work hours and Shopping are one box
each. Finance Analytics is one box, Trading Analytics is
one box, and on Home the Finance panel and the Trading
panel are one shared box each (as are the Balances, Cash
flow and budgets/planning/work/shopping panels). Every
shared box is Jet Black `#0A0A0A` with a thin `#35A2F5`
border on the black `#000000` page. Inside, the KPI/stat
figures are borderless stats separated by clean spacing —
no separate KPI card borders, no inner divider lines and
no coloured side lines — and charts, tables and lists sit
as quiet borderless inner panels so the section clearly
reads as one box, on phone, tablet/iPad and computer, in
English, Deutsch and فارسی (RTL), without overflowing. A
KPI/stat grid that stands alone (Finance overview, Budgets,
Planning, WorkHours, Shopping, Admin, debt totals, Market
SMC/signal figures, trading-tool results and the other
grids) is itself the one shared box, its stats borderless
inside. Print/PDF is unchanged. The stylesheet version
stamp (`--fj-css-version`) and the JS/CSS mismatch
self-recovery from v13.17.4 are preserved, so a device
still holding the individual-card CSS updates itself once,
with sign-in and data untouched.

Everything else is preserved exactly: all features and
calculations, trilingual English/Deutsch/فارسی with Persian
right-to-left, the chosen logo, desktop sidebar + phone
bottom navigation, strict per-user isolation, and strict
**M5 XAUUSD/EURUSD signals at minimum 1:3 RR** with the
every-minute background evaluator. **No Telegram change** and
no secret changes.

Upgrade order: back up first (Settings → My backup, keep off
the site), run `upgrade-v13.17.5.sql` in the Supabase SQL
Editor (idempotent version stamp only — no table, policy,
cron, signal, Telegram or data change; verify
schema_version 13.17.5). Then upload the files in
`UPLOAD-LIST-v13.17.5.txt` and wait for Pages. **No Edge
Function redeploy is needed** (the paste bundles only carry
the new version header; Verify JWT stays OFF for
`market-prices` only and ON for every other function,
exactly as before). Open the app: it updates itself, starts
on Home, shows 13.17.5, and each major section is one shared
large box with borderless figures inside — on the iPad too,
with no manual cache clearing.

## Upgrade to v13.17.4 (individual KPI/stat cards, enforced)

Fixes the iPad report where the footer already showed 13.17.3
but Finance/Trading Reports and Analytics still rendered as one
consolidated panel: that was fresh JS running on stale
consolidated-panel CSS. The stylesheet now stamps its version
(`--fj-css-version`) and the app compares it with the running
build on every launch/focus — on a mismatch it clears the app
caches and reloads once with a cache-busting address (guarded,
deferred while typing; sign-in and all data are untouched, they
never live in the cache). A new service worker taking control
likewise reloads once instead of leaving a mixed-version page.

Every KPI/stat is its **own equal box** — Home, Finance
overview and Analytics, Trading Journal analytics, Reports
finance and trading, Shopping, Admin, WorkHours, Budgets/
Planning, debt totals, Market SMC/signal figures, trading-tool
results and the other KPI/stat grids. Each card is Jet Black
`#0A0A0A` with its own thin 1px `#35A2F5` border on the black
`#000000` page, equal widths and equal heights per row on
phone (two columns), tablet/iPad (three columns) and computer,
labels and subtext wrapping cleanly without overflowing in
English, Deutsch and فارسی (RTL). Charts and tables keep their
own boxes; print/PDF is unchanged. No coloured side lines.

Everything else is preserved exactly: all features and
calculations, trilingual English/Deutsch/فارسی with Persian
right-to-left, the chosen logo, desktop sidebar + phone bottom
navigation, strict per-user isolation, and strict
**M5 XAUUSD/EURUSD signals at minimum 1:3 RR** with the
every-minute background evaluator. **No Telegram change** and no
secret changes.

Upgrade order: back up first (Settings → My backup, keep off the
site), run `upgrade-v13.17.4.sql` in the Supabase SQL Editor
(idempotent version stamp only — no table, policy, cron, signal
or data change; verify schema_version 13.17.4). Then upload the
files in `UPLOAD-LIST-v13.17.4.txt` and wait for Pages. **No Edge
Function redeploy is needed** (the paste bundles only carry the
new version header; Verify JWT stays OFF for `market-prices`
only and ON for every other function, exactly as before). Open
the app: it updates itself, starts on Home, shows 13.17.4, and
each KPI/stat is in its own box — on the iPad too, with no
manual cache clearing.

## Upgrade to v13.17.3 (individual KPI/stat cards)

Every KPI/stat now sits in **its own equal box** instead of one
consolidated panel: Finance Analytics (Income, Expenses, Net,
Saving movement, Debt movement and the rest), Trading Journal
analytics (Net PnL, Win rate, Profit factor, Average RR, Max
drawdown, Total/Closed/Open/Pending/Cancelled trades and the
rest), the Reports finance and trading figures, Home, the
Finance overview and the other KPI/stat grids. Each card is
Jet Black `#0A0A0A` with its own thin `#35A2F5` border on the
black `#000000` page; cards in a row have equal widths and
equal heights on phone (two columns), tablet and computer,
labels and subtext wrap cleanly without overflowing, and
charts and tables keep their own boxes exactly as before.
No coloured side lines.

Everything else is preserved exactly: all features and
calculations, trilingual English/Deutsch/فارسی with Persian
right-to-left, the chosen logo, desktop sidebar + phone bottom
navigation, strict per-user isolation, and strict
**M5 XAUUSD/EURUSD signals at minimum 1:3 RR** with the
every-minute background evaluator. **No Telegram change** and no
secret changes.

Upgrade order: back up first (Settings → My backup, keep off the
site), run `upgrade-v13.17.3.sql` in the Supabase SQL Editor
(idempotent version stamp only — no table, policy, cron, signal
or data change; verify schema_version 13.17.3). Then upload the
files in `UPLOAD-LIST-v13.17.3.txt` and wait for Pages. **No Edge
Function redeploy is needed** (the paste bundles only carry the
new version header; Verify JWT stays OFF for `market-prices`
only and ON for every other function, exactly as before). Open
the app: it updates itself, starts on Home, shows 13.17.3, and
each KPI/stat is in its own box.
