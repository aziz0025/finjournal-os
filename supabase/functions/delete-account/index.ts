// delete-account — a signed-in user deletes their OWN account (v12.4.0).
//
// Ubuntu parity: deletion requires re-entering the account password AND
// typing DELETE (schemas.DeleteAccountIn). The password is verified
// against Supabase Auth with the anon key and never stored or logged.
// This function only ever deletes the caller (identity comes from the
// verified JWT, never from the request body). The OWNER can never
// delete themselves: ownership must be transferred first (the SQL
// owner-protection trigger is the backstop). The sole remaining admin
// is also refused while no owner exists, so the app is never left
// without anyone in charge.
//
// Request body (JSON):
//   { "password": "<current password>", "confirm": "DELETE" }
// Aliases: "current_password" for password, "confirmation" for confirm.

import { errorJson, handleOptions, json } from "../_shared/cors.ts";
import {
  anonClient,
  countApprovedAdmins,
  countApprovedOwners,
  deleteUserStorage,
  getCaller,
  loadProfile,
  rateLimitOk,
  readJson,
  serviceClient,
  writeAudit,
} from "../_shared/supabase.ts";

Deno.serve(async (req: Request) => {
  const preflight = handleOptions(req);
  if (preflight) return preflight;
  if (req.method !== "POST") {
    return errorJson(req, 405, "method_not_allowed");
  }

  try {
    const svc = serviceClient();

    const caller = await getCaller(svc, req);
    if (!caller) return errorJson(req, 401, "unauthorized", "Please sign in again.");

    const body = await readJson(req);
    if (!body) return errorJson(req, 400, "invalid_json");

    // Typed confirmation (exact word, as on Ubuntu).
    const confirm = body.confirm ?? body.confirmation;
    if (confirm !== "DELETE") {
      return errorJson(req, 400, "confirmation_required",
        "Type DELETE exactly to confirm account deletion.");
    }

    // Password reauthentication: a stolen session alone must not be
    // enough to destroy the account.
    const password = typeof body.password === "string"
      ? body.password
      : typeof body.current_password === "string"
      ? body.current_password
      : "";
    if (!password) {
      return errorJson(req, 400, "password_required",
        "Enter your current password to confirm account deletion.");
    }
    if (!rateLimitOk(`delete-account:${caller.id}`, 5, 15 * 60_000)) {
      return errorJson(req, 429, "rate_limited",
        "Too many attempts. Please wait a few minutes and try again.");
    }
    const profile = await loadProfile(svc, caller.id);
    // The owner must transfer ownership before deleting themselves.
    if (profile?.role === "owner") {
      return errorJson(req, 400, "owner_cannot_delete",
        "You are the owner of this FinJournal OS. Transfer ownership to another approved user first, then you can delete your account.");
    }
    const email = profile?.email ?? caller.email ?? "";
    if (!email) {
      return errorJson(req, 403, "no_profile", "Profile not found.");
    }
    const anon = anonClient();
    if (!anon) {
      return errorJson(req, 500, "reauth_unavailable",
        "Password verification is not available right now. Please try again later.");
    }
    const { data: reauth, error: reauthError } =
      await anon.auth.signInWithPassword({ email, password });
    if (reauthError || !reauth.user || reauth.user.id !== caller.id) {
      return errorJson(req, 403, "invalid_password",
        "The password you entered is not correct.");
    }
    // Discard the throwaway reauth session; its tokens are never returned.
    await anon.auth.signOut().catch(() => {});

    // Protect the last admin while no owner exists.
    if (profile?.role === "admin" && profile?.status === "approved") {
      const [admins, owners] = await Promise.all([
        countApprovedAdmins(svc), countApprovedOwners(svc),
      ]);
      if (admins <= 1 && owners === 0) {
        return errorJson(req, 400, "last_admin",
          "You are the only admin. Make another user an admin before deleting your account.");
      }
    }

    // Audit BEFORE deletion, keeping the email in details because the
    // actor's profile row is about to disappear.
    await writeAudit(svc, caller.id, "delete_own_account", { email });

    // 1) Own files in both private buckets.
    const warnings = await deleteUserStorage(svc, caller.id);

    // 2) Profile row — financial tables cascade from profiles.
    const { error: profileError } = await svc
      .from("profiles")
      .delete()
      .eq("id", caller.id);
    if (profileError) {
      return errorJson(req, 500, "delete_failed",
        "Could not delete your account. Please try again.");
    }

    // 3) The auth login itself.
    const { error: authError } = await svc.auth.admin.deleteUser(caller.id);
    if (authError) {
      warnings.push(
        "Your data was deleted, but the login could not be removed. Ask the admin to delete it in Supabase Dashboard -> Authentication -> Users.",
      );
    }

    return json(req, { ok: true, warnings });
  } catch {
    return errorJson(req, 500, "internal_error", "Something went wrong. Please try again.");
  }
});
