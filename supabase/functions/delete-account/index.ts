// delete-account — a signed-in user deletes their OWN account.
//
// The frontend asks the user to type DELETE before calling this.
// This function only ever deletes the caller (identity comes from the
// verified JWT, never from the request body), and refuses to delete
// the sole remaining admin so the app is never left without an owner.

import { errorJson, handleOptions, json } from "../_shared/cors.ts";
import {
  countApprovedAdmins,
  deleteUserStorage,
  getCaller,
  loadProfile,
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

    const profile = await loadProfile(svc, caller.id);
    const email = profile?.email ?? caller.email ?? "unknown";

    // Protect the last admin.
    if (profile?.role === "admin" && profile?.status === "approved") {
      const admins = await countApprovedAdmins(svc);
      if (admins <= 1) {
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
