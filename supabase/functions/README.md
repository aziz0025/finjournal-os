# FinJournal OS — Edge Functions

These small server-side functions run on Supabase. They do the things the
browser is not allowed to do directly (approve accounts, delete users,
send email, call the AI provider) and they hold the secret keys, so no
secret ever reaches the browser.

| Function | What it does | Who can call it |
|---|---|---|
| `admin-actions` | Approve / reject / block / unblock a user, set module access, delete a user (files + profile + login) | Approved admins only |
| `delete-account` | Delete your own account completely (blocked for the sole admin) | Any signed-in user, for themselves only |
| `send-email` | New-request alert to admins, approval/rejection emails, report email to your own address | Signed-in users; approval/rejection admins only |
| `ai-assistant` | Optional AI analysis of a summary of your own data | Approved users |

Shared code lives in `_shared/` (`cors.ts`, `supabase.ts`).

## Secrets

Set these in **Supabase Dashboard → Edge Functions → Secrets**
(or with the CLI, see below). `SUPABASE_URL` and
`SUPABASE_SERVICE_ROLE_KEY` are added by Supabase automatically — you do
not set them, and you must never copy the service-role key anywhere else.

| Secret | Required? | Example |
|---|---|---|
| `ALLOWED_ORIGIN` | Recommended | `https://yourname.github.io` (your GitHub Pages origin, no path) |
| `RESEND_API_KEY` | For email | `re_...` from resend.com |
| `EMAIL_FROM` | For email | `FinJournal OS <noreply@yourdomain.com>` |
| `AI_API_KEY` | Optional (AI) | API key of an OpenAI-compatible provider |
| `AI_BASE_URL` | Optional | `https://api.openai.com/v1` (default) |
| `AI_MODEL` | Optional | `gpt-4o-mini` (default) |

Without `RESEND_API_KEY`, `send-email` replies
`{ ok: false, error: "email_not_configured" }` and the app keeps working.
Without `AI_API_KEY`, `ai-assistant` replies
`{ ok: false, error: "ai_not_configured" }`.

## Deploy — Option A: Supabase Dashboard (no terminal)

1. Open your project at [supabase.com/dashboard](https://supabase.com/dashboard).
2. In the left menu click **Edge Functions**.
3. Click **Deploy a new function** → **Via Editor**.
4. Name it exactly `admin-actions`.
5. Delete the sample code, then paste the contents of
   `supabase/functions/admin-actions/index.ts`.
   - **Important:** the file imports from `../_shared/...`. In the
     dashboard editor, add the two shared files as well: use the file
     panel to create `_shared/cors.ts` and `_shared/supabase.ts` and
     paste their contents. If the editor will not let you create files
     outside the function folder, use Option B (CLI) instead — it is
     one command per function and always works.
6. Click **Deploy function**.
7. Repeat for `delete-account`, `send-email`, and `ai-assistant`.
8. Open **Edge Functions → Secrets** and add the secrets from the table
   above. Redeploy (or wait a minute) after changing secrets.

Keep **Verify JWT** switched **ON** for all four functions (it is on by
default). The functions also check the caller themselves, so this is a
second lock on the door.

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
supabase secrets set ALLOWED_ORIGIN=https://yourname.github.io
supabase secrets set RESEND_API_KEY=re_your_key EMAIL_FROM="FinJournal OS <noreply@yourdomain.com>"
# Optional AI:
supabase secrets set AI_API_KEY=your_key AI_MODEL=gpt-4o-mini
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
