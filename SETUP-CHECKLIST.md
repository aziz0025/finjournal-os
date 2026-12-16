# FinJournal OS — Setup Checklist

Tick each box as you finish it. Full click-by-click details are in
[README.md](README.md).

## Supabase

- [ ] Created a Supabase project named `finjournal-os` (European region)
- [ ] Database password generated and saved somewhere safe — never shared
- [ ] Ran `setup.sql` in **SQL Editor** (success message, no red error)
      — or applied `supabase/migrations/` with the CLI (not both)
- [ ] **Authentication → Providers:** Email enabled, **Confirm email ON**
- [ ] OTP length 6 (expiry 3600 seconds if asked)
- [ ] Copied **Project URL** and **anon/publishable key**
      (Project Settings → API) — service_role key left untouched

## GitHub

- [ ] Created repository `finjournal-os`
      (Private if your plan allows Pages on private repos; otherwise
      Public — the code contains no secrets)
- [ ] Uploaded **all** files, including `.github/` and `supabase/`
- [ ] Added Actions secrets with exact names:
  - [ ] `VITE_SUPABASE_URL`
  - [ ] `VITE_SUPABASE_ANON_KEY`
- [ ] **Settings → Pages → Source: GitHub Actions**
- [ ] **Actions** tab: "Deploy to GitHub Pages" finished green
- [ ] Site opens at `https://yourname.github.io/finjournal-os/`
- [ ] Back in Supabase: **Site URL** and **Redirect URLs** set to that
      exact address (plus the same address with `/**`)

## First admin

- [ ] Registered my own account on the site
- [ ] Verified the 6-digit email code
- [ ] Ran the promote-to-admin SQL in the SQL Editor with my email
- [ ] Signed in and can see the **Admin** panel

## Edge Functions

- [ ] Deployed `admin-actions`
- [ ] Deployed `delete-account`
- [ ] Deployed `send-email`
- [ ] Deployed `ai-assistant`
- [ ] **Verify JWT** is ON for all four
- [ ] Set secret `ALLOWED_ORIGIN=https://yourname.github.io`

## Email (recommended)

- [ ] Resend account created; domain added and **Verified**
      (SPF + DKIM DNS records added)
- [ ] Set secrets `RESEND_API_KEY` and `EMAIL_FROM`
- [ ] Custom SMTP set in Supabase Auth (for login codes)
- [ ] Tested: new registration produced an admin notification email

## Optional AI

- [ ] Set secret `AI_API_KEY` (and `AI_MODEL` / `AI_BASE_URL` if needed)
- [ ] Tested the AI assistant with my own data

## Invite people

- [ ] Sent the site address to the first friend/family member
- [ ] They registered and verified their email code
- [ ] I approved them in the Admin panel
- [ ] They signed in successfully and see only their own (empty) data
- [ ] Told everyone: **Settings → My backup** — download one regularly

## Safety

- [ ] service_role key + database password never shared or photographed
- [ ] Two-factor authentication on GitHub and Supabase accounts
- [ ] I know free Supabase projects pause after ~1 week idle —
      unpause in the Dashboard if the app cannot connect

## Upgrade to v11.2.0 (existing project)

- [ ] Personal backup exported in the app and kept off the site
- [ ] Ran `upgrade-v11.2.sql` in SQL Editor (Success); `app_meta.schema_version` = 11.2.0
- [ ] Redeployed all 4 Edge Functions from `edge-functions/` single files (Ctrl+A, Ctrl+V, Verify JWT ON, Deploy): `admin-actions`, `delete-account`, `send-email`, `ai-assistant`
- [ ] Secrets present: `ALLOWED_ORIGIN`, SMTP or Resend email secrets
- [ ] Replaced changed GitHub repo files (incl. `.github/workflows/`), kept Actions secrets `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`
- [ ] Actions deploy green; site hard-refreshed, shows version 11.2.0; admin sign-in works
- [ ] Admin test email received; Trading → Accounts and Settings → Trading symbols open
