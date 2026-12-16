# FinJournal OS — Supabase Edition

Your personal finance and manual Forex trading journal, hosted in the
cloud so you and your friends and family (about 20 people) can use it
from any phone, tablet, or computer — **with no home server to run**.

- Personal accounting: accounts, income, expenses, saving, debt,
  transfers, budgets, planning, goals, work hours, multi-currency.
- Forex journal: manual trade records with screenshots, strategy,
  session, risk, emotions, and analytics (win rate, profit factor,
  drawdown, performance by strategy / instrument / session).
- Market clock for Sydney / Tokyo / London / New York sessions.
- Registration with email verification, then **admin approval** —
  nobody gets in unless you approve them.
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
| `AI_API_KEY` | Optional AI assistant | key from your AI provider |
| `AI_BASE_URL` | Optional | `https://api.openai.com/v1` (default) |
| `AI_MODEL` | Optional | `gpt-4o-mini` (default) |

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
