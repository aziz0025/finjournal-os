// admin-actions — privileged account management for FinJournal OS (v12.4.0).
//
// The browser can never do these things directly (RLS + triggers block
// them). This function runs on Supabase servers with the service-role
// key and only acts after verifying the CALLER's role/status and the
// role matrix below. It never reads or returns another user's
// financial data.
//
// Roles: owner (exactly one, the creator), admin, manager, support
// (Support / Moderator, read-only staff), user. Matrix (mirrors
// src/roles.js; the SQL owner-protection trigger is the backstop):
//   status (approve/reject/block/activate): owner -> admin/manager/
//     support/user; admin -> manager/support/user; manager ->
//     support/user; support/user -> nobody. Nobody acts on the owner,
//     and nobody changes their own status.
//   set_modules: owner/admin only (admin only on manager/support/user
//     targets; never on the owner).
//   set_role: owner assigns admin/manager/support/user; admin assigns
//     only manager/support/user to manager/support/user targets.
//     'owner' is never assignable here. Staff roles need an approved,
//     email-verified target. Nobody changes their own role.
//   delete_user: owner/admin only; admin cannot delete owner/admin;
//     no self-delete.
//   transfer_ownership: owner only, password re-verified, target
//     approved + email-verified; atomic via the transfer_ownership
//     SQL RPC (old owner -> admin, target -> owner).
//
// Request body (JSON):
//   { "action": "approve" | "reject" | "block" | "activate" | "unblock",
//     "user_id": "<uuid>" }
//   { "action": "set_modules", "user_id": "<uuid>", "modules": { ... },
//     "notify": true? }            (email only when notify is true)
//   { "action": "set_role", "user_id": "<uuid>",
//     "role": "admin" | "manager" | "support" | "user" }
//   { "action": "delete_user", "user_id": "<uuid>", "confirm": "DELETE" }
//   { "action": "transfer_ownership", "user_id": "<uuid>",
//     "password": "<owner's current password>" }
// Aliases: "delete" = delete_user, "modules" = set_modules, "role" = set_role.
//
// State machine (Ubuntu admin router, adapted to the site's explicit
// 'rejected' status; Ubuntu folds rejection into 'blocked'):
//   approve : pending|rejected -> approved   (email must be verified)
//   reject  : pending|unverified -> rejected
//   block   : approved -> blocked            (never self / last admin)
//   activate: blocked|rejected -> approved   (email must be verified)
// Anything else is refused with guidance instead of silently succeeding.
//
// Notification emails are sent by THIS function after a status/role
// change (and before a delete), exactly as Ubuntu emails the account
// decision; the response reports email_sent true/false/null so the admin
// UI can say whether the user was notified. Mail failure never undoes
// the action. Module toggles email only with "notify": true (Ubuntu sends
// no module email; toggling several switches must not spam the user).

import { errorJson, handleOptions, json } from "../_shared/cors.ts";
import { accountNotice, sendEmail } from "../_shared/email.ts";
import {
  anonClient,
  countApprovedAdmins,
  countApprovedOwners,
  deleteUserStorage,
  getCaller,
  isUuid,
  loadProfile,
  rateLimitOk,
  readJson,
  serviceClient,
  writeAudit,
} from "../_shared/supabase.ts";

// Role matrix helpers — mirror src/roles.js exactly.
const ROLES = ["owner", "admin", "manager", "support", "user"];
const STAFF_ROLES = ["owner", "admin", "manager", "support"];
const ROLE_LABELS: Record<string, string> = {
  owner: "Owner", admin: "Admin", manager: "Manager",
  support: "Support / Moderator", user: "User",
};
function canManageTarget(actor: string, target: string): boolean {
  if (actor === "owner") return ["admin", "manager", "support", "user"].includes(target);
  if (actor === "admin") return ["manager", "support", "user"].includes(target);
  if (actor === "manager") return ["support", "user"].includes(target);
  return false;
}
function canDeleteTarget(actor: string, target: string): boolean {
  if (actor === "owner") return ["admin", "manager", "support", "user"].includes(target);
  if (actor === "admin") return ["manager", "support", "user"].includes(target);
  return false;
}
function canSetModules(actor: string, target: string): boolean {
  if (actor === "owner") return ["admin", "manager", "support", "user"].includes(target);
  if (actor === "admin") return ["manager", "support", "user"].includes(target);
  return false;
}
function assignableRoles(actor: string): string[] {
  if (actor === "owner") return ["admin", "manager", "support", "user"];
  if (actor === "admin") return ["manager", "support", "user"];
  return [];
}
function canSetRole(actor: string, target: string, next: string): boolean {
  if (target === "owner" || next === "owner") return false;
  if (!assignableRoles(actor).includes(next)) return false;
  if (actor === "owner") return ["admin", "manager", "support", "user"].includes(target);
  if (actor === "admin") return ["manager", "support", "user"].includes(target);
  return false;
}

// action -> { from: allowed current statuses, to: new status, notice }
const STATUS_ACTIONS: Record<
  string,
  { from: string[]; to: string; notice: "approval" | "rejection" | "blocked" | "activated" }
> = {
  approve: { from: ["pending", "rejected"], to: "approved", notice: "approval" },
  reject: { from: ["pending", "unverified"], to: "rejected", notice: "rejection" },
  block: { from: ["approved"], to: "blocked", notice: "blocked" },
  activate: { from: ["blocked", "rejected"], to: "approved", notice: "activated" },
  unblock: { from: ["blocked", "rejected"], to: "approved", notice: "activated" },
};

const ACTION_ALIASES: Record<string, string> = {
  delete: "delete_user",
  modules: "set_modules",
  role: "set_role",
};

// Module keys the app understands. "budget" (Ubuntu name) and "budgets"
// (site profile default) are kept in sync so either frontend works.
const MODULE_KEYS = [
  "finance", "budgets", "budget", "planning", "work", "shopping",
  "trading", "ai", "reports",
];
const MODULE_DEFAULTS: Record<string, boolean> = {
  finance: true, budgets: true, budget: true, planning: true,
  work: true, shopping: true, trading: true, ai: true, reports: true,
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

    // 2. Caller must be approved staff; each action then applies its
    //    own row of the matrix (support is read-only: no action here).
    const callerProfile = await loadProfile(svc, caller.id);
    if (!callerProfile || callerProfile.status !== "approved" ||
        !STAFF_ROLES.includes(callerProfile.role)) {
      return errorJson(req, 403, "forbidden", "Staff access required.");
    }
    const actorRole = callerProfile.role;

    // 3. Validate input.
    const body = await readJson(req);
    if (!body) return errorJson(req, 400, "invalid_json");
    const rawAction = typeof body.action === "string" ? body.action : "";
    const action = ACTION_ALIASES[rawAction] ?? rawAction;
    const userId = body.user_id;
    if (!isUuid(userId)) {
      return errorJson(req, 400, "invalid_user_id", "A valid user_id is required.");
    }

    const target = await loadProfile(svc, userId);
    if (!target) return errorJson(req, 404, "user_not_found");
    // Pre-v11.2 profiles may lack email_verified; derive it from status.
    const targetVerified = target.email_verified ??
      (target.status !== "unverified");

    // --- Status changes: approve / reject / block / activate ------------
    if (action in STATUS_ACTIONS) {
      const spec = STATUS_ACTIONS[action];
      if (userId === caller.id) {
        return errorJson(req, 400, "cannot_modify_self",
          "You cannot change your own account status here.");
      }
      if (!canManageTarget(actorRole, target.role)) {
        return errorJson(req, 403, "forbidden",
          target.role === "owner"
            ? "The owner account cannot be blocked or changed by anyone."
            : `A ${ROLE_LABELS[actorRole]} cannot change the status of a ${ROLE_LABELS[target.role] ?? target.role} account.`);
      }
      if (!spec.from.includes(target.status)) {
        return errorJson(req, 422, "invalid_transition",
          `An account that is '${target.status}' cannot be moved to '${spec.to}' with '${action}'.`);
      }
      if (spec.to === "approved" && !targetVerified) {
        return errorJson(req, 422, "email_not_verified",
          "This user has not verified their email address yet, so the " +
          "account cannot be approved. They must enter the verification " +
          "code emailed to them first.");
      }
      if (action === "block" && target.role === "admin") {
        // Only a problem when no owner remains in charge.
        const [admins, owners] = await Promise.all([
          countApprovedAdmins(svc), countApprovedOwners(svc),
        ]);
        if (admins <= 1 && owners === 0) {
          return errorJson(req, 400, "last_admin",
            "This is the only approved administrator, so the account cannot be blocked.");
        }
      }
      const patch: Record<string, unknown> = { status: spec.to };
      if (spec.to === "approved") {
        patch.approved_at = new Date().toISOString();
        patch.approved_by = caller.id;
      }
      const { error } = await svc
        .from("profiles")
        .update(patch)
        .eq("id", userId);
      if (error) return errorJson(req, 500, "update_failed", "Could not update the account.");
      await writeAudit(svc, caller.id, `admin_${action}`, {
        target_email: target.email,
        old_status: target.status,
        new_status: spec.to,
      }, userId);
      const mail = await sendEmail(accountNotice(spec.notice, target));
      return json(req, {
        ok: true, action, user_id: userId, status: spec.to,
        email_sent: mail.sent,
        ...(mail.sent ? {} : { email_error: mail.error }),
      });
    }

    // --- Module access ---------------------------------------------------
    if (action === "set_modules") {
      if (!canSetModules(actorRole, target.role)) {
        return errorJson(req, 403, "forbidden",
          target.role === "owner"
            ? "The owner's module access cannot be restricted."
            : "Module access can only be changed by the owner or an admin, and an admin cannot change another admin's modules.");
      }
      const modules = body.modules;
      if (!modules || typeof modules !== "object" || Array.isArray(modules)) {
        return errorJson(req, 400, "invalid_modules", "modules must be an object.");
      }
      // Whitelist known module keys with boolean values; merge over the
      // target's current modules (defaults filled) so a partial update
      // cannot drop flags, and budget/budgets always agree.
      const clean: Record<string, boolean> = {
        ...MODULE_DEFAULTS,
        ...((target.modules ?? {}) as Record<string, boolean>),
      };
      let changed = false;
      for (const [key, value] of Object.entries(modules as Record<string, unknown>)) {
        if (MODULE_KEYS.includes(key) && typeof value === "boolean") {
          if (clean[key] !== value) changed = true;
          clean[key] = value;
        }
      }
      // The spelling the caller sent wins for the budget pair.
      const sent = modules as Record<string, unknown>;
      if (typeof sent.budget === "boolean") clean.budgets = sent.budget;
      else if (typeof sent.budgets === "boolean") clean.budget = sent.budgets;
      else clean.budgets = clean.budget;
      const { error } = await svc
        .from("profiles")
        .update({ modules: clean })
        .eq("id", userId);
      if (error) return errorJson(req, 500, "update_failed", "Could not update modules.");
      await writeAudit(svc, caller.id, "admin_set_modules", {
        target_email: target.email,
        modules: clean,
      }, userId);
      let emailSent: boolean | null = null;
      let emailError: string | undefined;
      if (body.notify === true && changed) {
        const mail = await sendEmail(accountNotice("modules_changed", target));
        emailSent = mail.sent;
        if (!mail.sent) emailError = mail.error;
      }
      return json(req, {
        ok: true, action, user_id: userId, modules: clean,
        email_sent: emailSent,
        ...(emailError ? { email_error: emailError } : {}),
      });
    }

    // --- Role ------------------------------------------------------------
    if (action === "set_role") {
      const role = body.role;
      if (typeof role !== "string" || !ROLES.includes(role)) {
        return errorJson(req, 400, "invalid_role",
          "role must be admin, manager, support or user.");
      }
      if (role === "owner") {
        return errorJson(req, 400, "invalid_role",
          "Ownership cannot be assigned as a role. Use Transfer ownership instead.");
      }
      if (userId === caller.id) {
        return errorJson(req, 400, "cannot_modify_self",
          "You cannot change your own role.");
      }
      if (!canSetRole(actorRole, target.role, role)) {
        return errorJson(req, 403, "forbidden",
          target.role === "owner"
            ? "The owner's role cannot be changed. Ownership moves only through Transfer ownership."
            : `A ${ROLE_LABELS[actorRole]} cannot assign the ${ROLE_LABELS[role]} role to a ${ROLE_LABELS[target.role] ?? target.role} account.`);
      }
      if (STAFF_ROLES.includes(role) &&
          (target.status !== "approved" || !targetVerified)) {
        return errorJson(req, 422, "not_approved",
          "Only an approved, email-verified user can be given a staff role (admin, manager or support).");
      }
      if (target.role === "admin" && target.status === "approved" && role !== "admin") {
        const [admins, owners] = await Promise.all([
          countApprovedAdmins(svc), countApprovedOwners(svc),
        ]);
        if (admins <= 1 && owners === 0) {
          return errorJson(req, 400, "last_admin",
            "This is the only approved administrator, so the role cannot be removed.");
        }
      }
      if (target.role === role) {
        return json(req, {
          ok: true, action, user_id: userId, role, email_sent: null,
        });
      }
      const { error } = await svc
        .from("profiles")
        .update({ role })
        .eq("id", userId);
      if (error) return errorJson(req, 500, "update_failed", "Could not update the role.");
      await writeAudit(svc, caller.id, "admin_set_role", {
        target_email: target.email,
        old_role: target.role,
        role,
      }, userId);
      const mail = await sendEmail(
        accountNotice("role_changed", target, { role }),
      );
      return json(req, {
        ok: true, action, user_id: userId, role,
        email_sent: mail.sent,
        ...(mail.sent ? {} : { email_error: mail.error }),
      });
    }

    // --- Delete a user completely ---------------------------------------
    if (action === "delete_user") {
      // Typed confirmation, as on Ubuntu: if the client sends confirm /
      // confirmation it must be exactly DELETE.
      const confirm = body.confirm ?? body.confirmation;
      if (confirm !== undefined && confirm !== "DELETE") {
        return errorJson(req, 400, "confirmation_required",
          "Please type DELETE exactly to confirm permanent deletion of this user.");
      }
      if (userId === caller.id) {
        return errorJson(req, 400, "cannot_delete_self",
          "Use Delete account in your own settings to delete yourself.");
      }
      if (!canDeleteTarget(actorRole, target.role)) {
        return errorJson(req, 403, "forbidden",
          target.role === "owner"
            ? "The owner account cannot be deleted."
            : `A ${ROLE_LABELS[actorRole]} cannot delete a ${ROLE_LABELS[target.role] ?? target.role} account.`);
      }
      if (target.role === "admin" && target.status === "approved") {
        const [admins, owners] = await Promise.all([
          countApprovedAdmins(svc), countApprovedOwners(svc),
        ]);
        if (admins <= 1 && owners === 0) {
          return errorJson(req, 400, "last_admin",
            "This is the last admin account and cannot be deleted.");
        }
      }

      // Audit + notify first: after deletion the target row is gone.
      await writeAudit(svc, caller.id, "admin_delete_user", {
        target_email: target.email,
      });
      const mail = await sendEmail(accountNotice("account_deleted", target));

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
        warnings.push(
          "Profile deleted, but the login could not be removed. Delete it in Supabase Dashboard -> Authentication -> Users.",
        );
      }
      return json(req, {
        ok: true, action, user_id: userId, warnings,
        email_sent: mail.sent,
        ...(mail.sent ? {} : { email_error: mail.error }),
      });
    }

    // --- Transfer ownership (owner only, password re-verified) --------
    if (action === "transfer_ownership") {
      if (actorRole !== "owner") {
        return errorJson(req, 403, "forbidden",
          "Only the owner can transfer ownership.");
      }
      if (userId === caller.id) {
        return errorJson(req, 400, "cannot_transfer_to_self",
          "You are already the owner of this FinJournal OS.");
      }
      if (target.status !== "approved" || !targetVerified) {
        return errorJson(req, 422, "not_approved",
          "The new owner must be an approved, email-verified user.");
      }
      const password = typeof body.password === "string"
        ? body.password
        : typeof body.current_password === "string"
        ? body.current_password
        : "";
      if (!password) {
        return errorJson(req, 400, "password_required",
          "Enter your current password to confirm transferring ownership.");
      }
      if (!rateLimitOk(`transfer-ownership:${caller.id}`, 5, 15 * 60_000)) {
        return errorJson(req, 429, "rate_limited",
          "Too many attempts. Please wait a few minutes and try again.");
      }
      const anon = anonClient();
      if (!anon) {
        return errorJson(req, 500, "reauth_unavailable",
          "Password verification is not available right now. Please try again later.");
      }
      const { data: reauth, error: reauthError } =
        await anon.auth.signInWithPassword({
          email: callerProfile.email, password,
        });
      if (reauthError || !reauth.user || reauth.user.id !== caller.id) {
        return errorJson(req, 403, "invalid_password",
          "The password you entered is not correct.");
      }
      // Discard the throwaway reauth session; tokens are never returned.
      await anon.auth.signOut().catch(() => {});

      // Atomic swap in SQL (old owner -> admin, target -> owner); the
      // RPC is service_role-only and sets the transaction-local flag
      // the owner-protection trigger requires.
      const { error: rpcError } = await svc.rpc("transfer_ownership", {
        p_old: caller.id,
        p_new: userId,
      });
      if (rpcError) {
        const known = [
          "Only the current owner can transfer ownership.",
          "The new owner must be an approved, email-verified user.",
          "That account is already the owner.",
          "Ownership cannot be transferred to the same account.",
        ].find((m) => rpcError.message?.includes(m));
        return errorJson(req, 422, "transfer_failed",
          known ?? "Ownership could not be transferred. Please try again.");
      }
      await writeAudit(svc, caller.id, "admin_transfer_ownership", {
        target_email: target.email,
        previous_owner_email: callerProfile.email,
        old_role: target.role,
        role: "owner",
      }, userId);
      const mailNew = await sendEmail(accountNotice("ownership_received", target));
      const mailOld = await sendEmail(
        accountNotice("ownership_transferred", callerProfile),
      );
      return json(req, {
        ok: true, action, user_id: userId, role: "owner",
        previous_owner_id: caller.id, previous_owner_role: "admin",
        email_sent: mailNew.sent,
        previous_owner_email_sent: mailOld.sent,
        ...(mailNew.sent ? {} : { email_error: mailNew.error }),
      });
    }

    return errorJson(req, 400, "unknown_action",
      "action must be approve, reject, block, activate, unblock, set_modules, set_role, delete_user or transfer_ownership.");
  } catch {
    // Never leak internal error details or secrets to the client.
    return errorJson(req, 500, "internal_error", "Something went wrong. Please try again.");
  }
});
