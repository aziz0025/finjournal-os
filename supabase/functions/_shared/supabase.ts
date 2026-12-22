// Shared Supabase helpers for FinJournal OS Edge Functions.
//
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are injected automatically
// by Supabase into every Edge Function. The service-role key bypasses
// Row Level Security, so it must NEVER be sent to the browser or put in
// the frontend .env file. It only lives here, on the server side.

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

export interface Profile {
  id: string;
  email: string;
  name: string | null;
  role: string; // 'owner' | 'admin' | 'manager' | 'support' | 'user'
  status: string; // 'unverified' | 'pending' | 'approved' | 'rejected' | 'blocked'
  modules: Record<string, boolean> | null;
  email_verified?: boolean | null;
  base_currency: string | null;
  timezone: string | null;
  // v13.17.2 UI language ('en' | 'de' | 'fa'); absent before the
  // SQL upgrade, in which case English applies.
  language?: string | null;
}

export function serviceClient(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) {
    throw new Error("Supabase environment is not configured");
  }
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

/**
 * Verify the caller's JWT (Authorization: Bearer <token>) and return the
 * auth user, or null if missing/invalid. Never trust a user id sent in
 * the request body — always derive it from the verified token.
 */
export async function getCaller(
  svc: SupabaseClient,
  req: Request,
): Promise<{ id: string; email: string | null } | null> {
  const auth = req.headers.get("Authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) return null;
  const { data, error } = await svc.auth.getUser(token);
  if (error || !data.user) return null;
  return { id: data.user.id, email: data.user.email ?? null };
}

export async function loadProfile(
  svc: SupabaseClient,
  userId: string,
): Promise<Profile | null> {
  const withLanguage = await svc
    .from("profiles")
    .select("id,email,name,role,status,modules,base_currency,timezone,email_verified,language")
    .eq("id", userId)
    .maybeSingle();
  if (!withLanguage.error && withLanguage.data) {
    return withLanguage.data as Profile;
  }
  // Before upgrade-v13.17.0.sql there is no language column; retry
  // without it so admin/email actions never break on deploy order.
  if (withLanguage.error
    && !/language/i.test(withLanguage.error.message || "")) return null;
  const { data, error } = await svc
    .from("profiles")
    .select("id,email,name,role,status,modules,base_currency,timezone,email_verified")
    .eq("id", userId)
    .maybeSingle();
  if (error || !data) return null;
  return data as Profile;
}

/** Best-effort audit log. Never fails the main action. */
export async function writeAudit(
  svc: SupabaseClient,
  actorId: string,
  action: string,
  details: Record<string, unknown>,
  targetUserId?: string,
): Promise<void> {
  try {
    const actor = await loadProfile(svc, actorId).catch(() => null);
    await svc.from("audit_log").insert({
      actor_id: actorId,
      actor_email: actor?.email ?? null,
      target_user_id: targetUserId ?? null,
      action,
      details,
    });
  } catch {
    // Audit logging must not break the user-facing action.
  }
}

const BUCKETS = ["trade-attachments", "personal-backups"] as const;

/**
 * Delete every storage object under {userId}/ in both private buckets.
 * Lists recursively because trade attachments may sit in sub-folders.
 * Best-effort: returns a list of warnings instead of throwing.
 */
export async function deleteUserStorage(
  svc: SupabaseClient,
  userId: string,
): Promise<string[]> {
  const warnings: string[] = [];
  for (const bucket of BUCKETS) {
    try {
      const paths: string[] = [];
      await collectPaths(svc, bucket, userId, paths);
      // Remove in batches of 100 (storage API limit friendly).
      for (let i = 0; i < paths.length; i += 100) {
        const batch = paths.slice(i, i + 100);
        const { error } = await svc.storage.from(bucket).remove(batch);
        if (error) warnings.push(`${bucket}: ${error.message}`);
      }
    } catch (e) {
      warnings.push(`${bucket}: ${e instanceof Error ? e.message : "unknown error"}`);
    }
  }
  return warnings;
}

async function collectPaths(
  svc: SupabaseClient,
  bucket: string,
  prefix: string,
  out: string[],
): Promise<void> {
  const pageSize = 100;
  let offset = 0;
  // Paginate until a short page comes back.
  for (;;) {
    const { data, error } = await svc.storage
      .from(bucket)
      .list(prefix, { limit: pageSize, offset });
    if (error) throw new Error(error.message);
    if (!data || data.length === 0) return;
    for (const entry of data) {
      const path = `${prefix}/${entry.name}`;
      // Folders come back with a null id; files have an id.
      if (entry.id === null) {
        await collectPaths(svc, bucket, path, out);
      } else {
        out.push(path);
      }
    }
    if (data.length < pageSize) return;
    offset += pageSize;
  }
}

/** Count approved admins (used to protect the last admin when no
 * owner exists yet; once an owner exists the owner remains in charge,
 * so the sole admin may be blocked/demoted/deleted by the owner). */
export async function countApprovedAdmins(svc: SupabaseClient): Promise<number> {
  const { count, error } = await svc
    .from("profiles")
    .select("id", { count: "exact", head: true })
    .eq("role", "admin")
    .eq("status", "approved");
  if (error) throw new Error("Could not check admin accounts");
  return count ?? 0;
}

/** Count approved owners (0 or 1; the database enforces at most one). */
export async function countApprovedOwners(svc: SupabaseClient): Promise<number> {
  const { count, error } = await svc
    .from("profiles")
    .select("id", { count: "exact", head: true })
    .eq("role", "owner")
    .eq("status", "approved");
  if (error) throw new Error("Could not check owner account");
  return count ?? 0;
}

/** Parse a JSON request body safely; returns null on invalid JSON. */
export async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = await req.json();
    if (body && typeof body === "object" && !Array.isArray(body)) {
      return body as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

/**
 * Anon-key client, used only to re-verify a password the caller just
 * typed (delete-account reauth). SUPABASE_ANON_KEY is injected by
 * Supabase into every Edge Function, like the service-role key.
 */
export function anonClient(): SupabaseClient | null {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_ANON_KEY") ??
    Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

/**
 * Best-effort in-memory rate limit (per function instance). Returns true
 * when the call is allowed. This only slows abuse down; the real guards
 * are JWT verification + the role/status checks in each function.
 */
const rateBuckets = new Map<string, number[]>();
export function rateLimitOk(
  key: string,
  maxCalls: number,
  windowMs: number,
): boolean {
  const now = Date.now();
  const hits = (rateBuckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= maxCalls) {
    rateBuckets.set(key, hits);
    return false;
  }
  hits.push(now);
  rateBuckets.set(key, hits);
  return true;
}
