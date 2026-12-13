// admin-actions — privileged account management for FinJournal OS.
//
// The browser can never do these things directly (RLS blocks them).
// This function runs on Supabase servers with the service-role key and
// only acts after verifying that the CALLER is an approved admin.
//
// Request body (JSON):
//   { "action": "approve" | "reject" | "block" | "unblock", "user_id": "<uuid>" }
//   { "action": "set_modules", "user_id": "<uuid>", "modules": { ... } }
//   { "action": "delete_user", "user_id": "<uuid>" }

import { errorJson, handleOptions, json } from "../_shared/cors.ts";
import {
  countApprovedAdmins,
  deleteUserStorage,
  getCaller,
  isUuid,
  loadProfile,
  readJson,
  serviceClient,
  writeAudit,
} from "../_shared/supabase.ts";

const STATUS_ACTIONS: Record<string, string> = {
  approve: "approved",
  reject: "rejected",
  block: "blocked",
  unblock: "approved",
};

Deno.serve(async (req: Request) => {
  const preflight = handleOptions(req);
  if (preflight) return preflight;
  if (req.method !== "POST") {
    return errorJson(req, 405, "method_not_allowed");
  }

  try {
    const svc = serviceClient();

    // 1. Verify caller identity from the JWT — never from the body.
    const caller = await getCaller(svc, req);
    if (!caller) return errorJson(req, 401, "unauthorized", "Please sign in again.");

    // 2. Caller must be an approved admin.
    const callerProfile = await loadProfile(svc, caller.id);
    if (!callerProfile || callerProfile.role !== "admin" || callerProfile.status !== "approved") {
      return errorJson(req, 403, "forbidden", "Admin access required.");
    }

    // 3. Validate input.
    const body = await readJson(req);
    if (!body) return errorJson(req, 400, "invalid_json");
    const action = typeof body.action === "string" ? body.action : "";
    const userId = body.user_id;
    if (!isUuid(userId)) {
      return errorJson(req, 400, "invalid_user_id", "A valid user_id is required.");
    }

    const target = await loadProfile(svc, userId);
    if (!target) return errorJson(req, 404, "user_not_found");

    // --- Status changes: approve / reject / block / unblock -------------
    if (action in STATUS_ACTIONS) {
      if (userId === caller.id && action !== "approve") {
        return errorJson(req, 400, "cannot_modify_self",
          "You cannot reject or block your own account.");
      }
      const newStatus = STATUS_ACTIONS[action];
      const { error } = await svc
        .from("profiles")
        .update({ status: newStatus })
        .eq("id", userId);
      if (error) return errorJson(req, 500, "update_failed", "Could not update the account.");
      await writeAudit(svc, caller.id, `admin_${action}`, {
        target_user_id: userId,
        target_email: target.email,
        new_status: newStatus,
      });
      return json(req, { ok: true, action, user_id: userId, status: newStatus });
    }

    // --- Module access ---------------------------------------------------
    if (action === "set_modules") {
      const modules = body.modules;
      if (!modules || typeof modules !== "object" || Array.isArray(modules)) {
        return errorJson(req, 400, "invalid_modules", "modules must be an object.");
      }
      // Only keep boolean flags with simple keys — nothing else is stored.
      const clean: Record<string, boolean> = {};
      for (const [key, value] of Object.entries(modules as Record<string, unknown>)) {
        if (/^[a-z0-9_]{1,40}$/.test(key) && typeof value === "boolean") {
          clean[key] = value;
        }
      }
      const { error } = await svc
        .from("profiles")
        .update({ modules: clean })
        .eq("id", userId);
      if (error) return errorJson(req, 500, "update_failed", "Could not update modules.");
      await writeAudit(svc, caller.id, "admin_set_modules", {
        target_user_id: userId,
        target_email: target.email,
        modules: clean,
      });
      return json(req, { ok: true, action, user_id: userId, modules: clean });
    }

    // --- Delete a user completely ---------------------------------------
    if (action === "delete_user") {
      if (userId === caller.id) {
        return errorJson(req, 400, "cannot_delete_self",
          "Use Delete account in your own settings to delete yourself.");
      }
      if (target.role === "admin" && target.status === "approved") {
        const admins = await countApprovedAdmins(svc);
        if (admins <= 1) {
          return errorJson(req, 400, "last_admin",
            "This is the last admin account and cannot be deleted.");
        }
      }

      // Audit first: after deletion the target row is gone.
      await writeAudit(svc, caller.id, "admin_delete_user", {
        target_user_id: userId,
        target_email: target.email,
      });

      // 1) Files in both private buckets, under {user_id}/...
      const warnings = await deleteUserStorage(svc, userId);

      // 2) Profile row — financial tables cascade from profiles.
      const { error: profileError } = await svc
        .from("profiles")
        .delete()
        .eq("id", userId);
      if (profileError) {
        return errorJson(req, 500, "delete_failed",
          "Could not delete the profile. Nothing else was removed.");
      }

      // 3) The auth login itself.
      const { error: authError } = await svc.auth.admin.deleteUser(userId);
      if (authError) {
        return json(req, {
          ok: true,
          action,
          user_id: userId,
          warnings: [...warnings, "Profile deleted, but the login could not be removed. Delete it in Supabase Dashboard -> Authentication -> Users."],
        });
      }
      return json(req, { ok: true, action, user_id: userId, warnings });
    }

    return errorJson(req, 400, "unknown_action",
      "action must be approve, reject, block, unblock, set_modules or delete_user.");
  } catch {
    // Never leak internal error details or secrets to the client.
    return errorJson(req, 500, "internal_error", "Something went wrong. Please try again.");
  }
});
