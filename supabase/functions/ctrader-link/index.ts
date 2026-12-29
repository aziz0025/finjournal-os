import { errorJson, handleOptions, json } from "../_shared/cors.ts";
import { getCaller, loadProfile, rateLimitOk, readJson, serviceClient } from "../_shared/supabase.ts";
import { type Call, HISTORICAL, onlyNew, remember, syncAccount, T } from "../_shared/ctrader.ts";

// ctrader-link v14.24.0 — reads the user's own cTrader accounts through
// the official Open API and adds the trades to the journal.
//
// Body (JSON):
//   { "action": "config" }                      signed in: is it set up?
//   { "action": "link", code, redirect_uri, from }  signed in: finish the
//       permission the user gave on cTrader's own page (view only)
//   { "action": "sync" }                        signed in: look now
//   { "action": "watch" }                       signed in, Trading page open:
//       look every 10 seconds for about 100 seconds
//   { "action": "tick" }                        the database schedule
// "tick" needs no sign-in and is why Verify JWT is OFF: it says nothing
// back and only runs links that are due (ctrader_claim), so calling it
// more often changes nothing.
//
// Secrets: CTRADER_CLIENT_ID, CTRADER_CLIENT_SECRET (openapi.ctrader.com).
// The user's tokens are stored AES-GCM encrypted with a key made from
// the client secret and never leave this function.

const AUTH_URL = "https://id.ctrader.com/my/settings/openapi/grantingaccess/";
const TOKEN_URL = "https://openapi.ctrader.com/apps/token";
// JSON is spoken on port 5036 only.
const hostOf = (kind: "live" | "demo") => `wss://${kind}.ctraderapi.com:5036`;
const RUN_MS = 100_000; // the platform stops a run after 150 s
const LOOK_MS = 10_000;
const RENEW_MS = 5 * 864e5;

const clientId = () => (Deno.env.get("CTRADER_CLIENT_ID") ?? "").trim();
const clientSecret = () => (Deno.env.get("CTRADER_CLIENT_SECRET") ?? "").trim();
type Svc = ReturnType<typeof serviceClient>;

class ApiError extends Error {
  code: string;
  constructor(code: string, text = "") { super(text || code); this.code = code; }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ---------------- tokens ---------------- */

async function aesKey(): Promise<CryptoKey> {
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`finjournal:${clientSecret()}`));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function seal(value: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(JSON.stringify(value));
  return `${b64(iv)}.${b64(new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(), data)))}`;
}
async function unseal(text: string): Promise<{ access: string; refresh: string }> {
  try {
    const [iv, data] = text.split(".").map(unb64);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await aesKey(), data);
    return JSON.parse(new TextDecoder().decode(plain));
  } catch { throw new ApiError("reconnect"); } // the client secret was changed
}

async function askTokens(params: Record<string, string>) {
  const url = new URL(TOKEN_URL);
  const all = { ...params, client_id: clientId(), client_secret: clientSecret() };
  for (const [k, v] of Object.entries(all)) url.searchParams.set(k, v);
  let body: Record<string, unknown>;
  try {
    const res = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
    body = await res.json();
  } catch { throw new ApiError("unreachable"); } // never the URL: it holds the secret
  if (typeof body.accessToken !== "string" || typeof body.refreshToken !== "string") {
    throw new ApiError("refused", String(body.description ?? body.errorCode ?? "").slice(0, 200));
  }
  return {
    tokens: await seal({ access: body.accessToken, refresh: body.refreshToken }),
    access: body.accessToken,
    expires_at: new Date(Date.now() + (Number(body.expiresIn) || 2_592_000) * 1000).toISOString(),
  };
}

/* ---------------- connection ---------------- */

/** One signed-in connection; every message waits for its own answer. */
async function connect(host: string): Promise<{ call: Call; close: () => void }> {
  const ws = new WebSocket(host);
  const waiting = new Map<string, { ok: (v: Record<string, unknown>) => void; no: (e: Error) => void }>();
  const drop = () => { for (const w of waiting.values()) w.no(new ApiError("unreachable")); waiting.clear(); };
  await new Promise<void>((ok, no) => {
    const timer = setTimeout(() => { no(new ApiError("unreachable")); ws.close(); }, 10_000);
    ws.onopen = () => { clearTimeout(timer); ok(); };
    ws.onerror = () => { clearTimeout(timer); no(new ApiError("unreachable")); drop(); };
    ws.onclose = () => { clearTimeout(timer); no(new ApiError("unreachable")); drop(); };
  });
  ws.onmessage = (e) => {
    let m;
    try { m = JSON.parse(String(e.data)); } catch { return; }
    const w = waiting.get(m.clientMsgId);
    if (!w) return; // events and heartbeats
    waiting.delete(m.clientMsgId);
    const p = m.payload ?? {};
    if (p.errorCode) w.no(new ApiError(String(p.errorCode), String(p.description ?? "")));
    else w.ok(p);
  };
  const beat = setInterval(() => { if (ws.readyState === 1) ws.send(JSON.stringify({ payloadType: 51, payload: {} })); }, 10_000);
  let count = 0;
  let nextHistorical = 0;
  const once = (type: number, payload: Record<string, unknown>) => new Promise<Record<string, unknown>>((ok, no) => {
    if (ws.readyState !== 1) return no(new ApiError("unreachable"));
    const id = `fj${++count}`;
    const timer = setTimeout(() => { waiting.delete(id); no(new ApiError("unreachable")); }, 20_000);
    waiting.set(id, {
      ok: (v) => { clearTimeout(timer); ok(v); }, no: (e) => { clearTimeout(timer); no(e); },
    });
    ws.send(JSON.stringify({ clientMsgId: id, payloadType: type, payload }));
  });
  const call: Call = async (type, payload) => {
    for (let tries = 0; ; tries += 1) {
      if (HISTORICAL.has(type)) {
        const wait = nextHistorical - Date.now();
        nextHistorical = Math.max(Date.now(), nextHistorical) + 250;
        if (wait > 0) await sleep(wait);
      }
      try { return await once(type, payload); } catch (e) {
        if (tries >= 3 || !/FREQUENCY|BLOCKED_PAYLOAD/.test((e as ApiError).code ?? "")) throw e;
        await sleep(1500 * (tries + 1));
      }
    }
  };
  const close = () => { clearInterval(beat); try { ws.close(); } catch { /* closed */ } };
  try { await call(T.appAuth, { clientId: clientId(), clientSecret: clientSecret() }); } catch (e) { close(); throw e; }
  return { call, close };
}

/* ---------------- one user's run ---------------- */

/** What the Settings page can explain (see CtraderSync.jsx). */
function reasonOf(e: unknown): string {
  const code = String((e as ApiError)?.code ?? "");
  if (/_CLIENT_/.test(code)) return "app";
  if (code === "reconnect" || code === "refused" || /TOKEN|NOT_AUTHORIZED|ACCOUNT_AUTH/.test(code)) return "reconnect";
  return code === "unreachable" ? "unreachable" : "failed";
}

// deno-lint-ignore no-explicit-any
async function runLink(svc: Svc, link: any, end: number, watch = false): Promise<void> {
  const user = link.user_id;
  // The date in "created_at" makes sure a disconnected or new link is
  // never overwritten by a run that started before.
  // It answers false when the user has disconnected meanwhile.
  const save = async (values: Record<string, unknown>) => {
    const { data, error } = await svc.from("ctrader_links").update(values)
      .eq("user_id", user).eq("created_at", link.created_at).select("user_id");
    if (error) throw new Error(error.message);
    return data.length > 0;
  };
  const lines: Record<string, Awaited<ReturnType<typeof connect>>> = {};
  let error = "";
  let more = false;
  const cursors = { ...link.cursors };
  const accounts: Record<string, unknown>[] = [];
  const looks = new Set<() => Promise<unknown>>();
  try {
    let { access, refresh } = await unseal(link.tokens);
    if (Date.parse(link.expires_at) - Date.now() < RENEW_MS) {
      const fresh = await askTokens({ grant_type: "refresh_token", refresh_token: refresh });
      // At once: the old pair no longer works.
      await save({ tokens: fresh.tokens, expires_at: fresh.expires_at });
      access = fresh.access;
    }
    const line = async (kind: "live" | "demo") => lines[kind] ??= await connect(hostOf(kind));
    const list = await (await line("live")).call(T.accounts, { accessToken: access });
    for (const account of (list.ctidTraderAccount ?? []) as Record<string, unknown>[]) {
      const id = String(account.ctidTraderAccountId);
      const number = String(account.traderLogin ?? "");
      const shown = { number, live: Boolean(account.isLive), broker: account.brokerTitleShort ?? "" };
      try {
        const { call } = await line(account.isLive ? "live" : "demo");
        await call(T.accountAuth, { ctidTraderAccountId: account.ctidTraderAccountId, accessToken: access });
        const ask = watch ? remember(call) : call;
        const ingest = onlyNew(async (data) => {
          const { data: answer, error: e } = await svc.rpc("ctrader_ingest", {
            p_user: user, p_data: data, p_from: link.sync_from,
          });
          if (e) throw new Error(e.message);
          return answer;
        });
        const look = async () => {
          const known = await svc.rpc("ctrader_known", { p_user: user, p_number: number });
          if (known.error) throw new Error(known.error.message);
          const done = await syncAccount({
            call: ask, account, known: known.data, from: Date.parse(link.sync_from), cursor: Number(cursors[id] ?? 0),
            now: Date.now(), timeLeft: () => Date.now() < end, ingest,
          });
          cursors[id] = done.cursor;
          return done;
        };
        const result = await look();
        if (watch && !result.more) looks.add(look);
        more ||= result.more;
        if (result.failed) error ||= "partial";
        accounts.push({ ...shown, ok: true });
      } catch (e) {
        console.error("ctrader account", (e as ApiError).code ?? "", (e as Error).message);
        accounts.push({ ...shown, ok: false });
        error ||= reasonOf(e);
      }
    }
    while (looks.size && !more && Date.now() + LOOK_MS < end) {
      const next = Date.now() + LOOK_MS;
      if (!await save({ last_sync_at: new Date().toISOString(), last_error: error, cursors, accounts })) return;
      await sleep(next - Date.now());
      for (const look of looks) {
        // Not an error yet: the next run starts anew and tells.
        try { await look(); } catch (e) { looks.delete(look); console.error("ctrader look", (e as Error).message); }
      }
    }
  } catch (e) {
    console.error("ctrader link", (e as ApiError).code ?? "", (e as Error).message);
    error = reasonOf(e);
  } finally {
    for (const l of Object.values(lines)) l.close();
  }
  const worked = accounts.some((a) => a.ok);
  // Permission gone or app refused: ask again in some hours, not minutes.
  const pause = !worked && (error === "reconnect" || error === "app") ? 6 * 36e5 : 150_000;
  await save({
    busy_until: null, last_error: error, cursors, ...(accounts.length ? { accounts } : {}),
    next_at: new Date(Date.now() + (more ? 0 : pause)).toISOString(),
    ...(worked ? { last_sync_at: new Date().toISOString() } : {}),
  });
}

async function runDue(svc: Svc, user: string | null, watch = false): Promise<void> {
  const { data, error } = await svc.rpc("ctrader_claim", { p_user: user });
  if (error) { console.error("ctrader claim", error.message); return; }
  const end = Date.now() + RUN_MS;
  await Promise.all((data ?? []).map((link: unknown) =>
    runLink(svc, link, end, watch).catch((e) => console.error("ctrader run", (e as Error).message))));
}
function later(work: Promise<void>) {
  // deno-lint-ignore no-explicit-any
  const runtime = (globalThis as any).EdgeRuntime;
  if (runtime?.waitUntil) runtime.waitUntil(work);
}

/* ---------------- requests ---------------- */

Deno.serve(async (req) => {
  const preflight = handleOptions(req);
  if (preflight) return preflight;
  if (req.method !== "POST") return errorJson(req, 405, "method_not_allowed");
  const body = await readJson(req);
  const configured = Boolean(clientId() && clientSecret());
  try {
    const svc = serviceClient();
    if (body?.action === "tick") {
      if (configured) later(runDue(svc, null));
      return json(req, { ok: true });
    }
    const caller = await getCaller(svc, req);
    if (!caller) return errorJson(req, 401, "unauthorized", "Please sign in again.");
    const profile = await loadProfile(svc, caller.id);
    if (profile?.status !== "approved") return errorJson(req, 403, "forbidden");
    if (!rateLimitOk(`ctrader:${caller.id}`, 20, 60_000)) {
      return errorJson(req, 429, "rate_limited");
    }
    if (body?.action === "config") {
      return json(req, { ok: true, configured, ...(configured ? { url: AUTH_URL, client_id: clientId() } : {}) });
    }
    if (!configured) {
      return errorJson(req, 503, "not_configured", "The direct cTrader connection is not set up on the server yet.");
    }
    if (body?.action === "sync" || body?.action === "watch") {
      later(runDue(svc, caller.id, body.action === "watch"));
      return json(req, { ok: true });
    }
    if (body?.action === "link") {
      const code = String(body.code ?? "");
      const from = Date.parse(String(body.from ?? ""));
      if (!code || code.length > 500 || Number.isNaN(from)) return errorJson(req, 400, "invalid_request");
      const fresh = await askTokens({
        grant_type: "authorization_code", code, redirect_uri: String(body.redirect_uri ?? ""),
      });
      const { error } = await svc.from("ctrader_links").upsert({
        user_id: caller.id, tokens: fresh.tokens, expires_at: fresh.expires_at,
        sync_from: new Date(from).toISOString(), fn_url: new URL("/functions/v1/ctrader-link", Deno.env.get("SUPABASE_URL")).href,
        created_at: new Date().toISOString(), next_at: new Date().toISOString(), busy_until: null,
        last_sync_at: null, last_error: "", accounts: [], cursors: {},
      }, { onConflict: "user_id" });
      if (error) throw new Error(error.message);
      later(runDue(svc, caller.id));
      return json(req, { ok: true });
    }
    return errorJson(req, 400, "invalid_request");
  } catch (e) {
    const code = (e as ApiError).code;
    if (code === "unreachable") return errorJson(req, 502, code, "cTrader did not answer. Please try again.");
    if (code === "refused") {
      console.error("ctrader token", (e as Error).message);
      return errorJson(req, 400, code, "cTrader did not accept the permission. Please connect again.");
    }
    console.error("ctrader-link", (e as Error).message);
    return errorJson(req, 500, "server_error", "Something went wrong. Please try again.");
  }
});
