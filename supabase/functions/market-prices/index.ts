import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { errorJson, handleOptions, json } from "../_shared/cors.ts";
import { getCaller, loadProfile, rateLimitOk, readJson, serviceClient, writeAudit } from "../_shared/supabase.ts";
// Pure SMC + signal logic generated verbatim from src/lib/smc.js +
// src/lib/signals.js (scripts/build-market-shared.py), so the
// background evaluator uses exactly the browser rules.
import {
  SIGNAL_COOLDOWN_MS, SIGNAL_MIN_CONFIDENCE, SIGNAL_MIN_RR,
  SIGNAL_ORDER_TYPES, SIGNAL_STATUSES, SIGNAL_TIMEFRAME,
  analyzeSmc, backgroundEvaluatorSummary, buildSignalRecord,
  evaluateSignal,
} from "../_shared/market-smc.ts";
export {
  SIGNAL_COOLDOWN_MS, SIGNAL_MIN_CONFIDENCE, SIGNAL_MIN_RR,
  SIGNAL_ORDER_TYPES, SIGNAL_STATUSES, SIGNAL_TIMEFRAME,
};

// market-prices — read-only IG market data + SMC signals (strict M5).
//
// Request body (JSON), signed-in approved users only:
//   { "action": "snapshot" }
//   { "action": "candles", "symbol": "XAUUSD", "timeframe": "M5" }
//   { "action": "signals", "symbol": "XAUUSD", "status": "Pending" }
//   { "action": "record_signal", "signal": { ... } }
//   { "action": "signal_update", "id": "...", "status": "TP", ... }
//   { "action": "notification_prefs" }            (get own prefs)
//   { "action": "notification_prefs", "prefs": {...} }  (set own)
//   { "action": "push_subscription", "subscription": {...} }
//   { "action": "telegram_status" }
//   { "action": "telegram_test" }   (owner/admin only)
//   { "action": "background_status" }  (last background check)
//   { "action": "background_evaluate" }  (v13.15.3: pg_cron every
//     minute via pg_net with the x-market-cron-secret header, or
//     owner/admin manual run; collect + evaluate + Telegram)
//   { "action": "import_history", "symbol": "XAUUSD",
//     "timeframe": "M15", "environment": "demo",
//     "candles": [{ "time": "2026-12-18T08:00:00.000Z", "open": 3650.1,
//       "high": 3652, "low": 3649.5, "close": 3651.25, "volume": 1234 }] }
// Signal actions persist shared SMC analysis signals (order type,
// entry zone, SL/TP, status/result) and per-user notification
// prefs / Web Push subscriptions. The browser and the v13.15.3
// background evaluator share the pure src/lib/smc.js +
// src/lib/signals.js logic (generated into _shared/market-smc.ts);
// this function re-validates every field and only allows forward
// status transitions (terminal states are immutable, enforced
// again in the update_market_signal_status RPC). Analysis records
// only: no action here can place, change or close a trade.
//
// Background evaluator (strict M5): Supabase pg_cron runs every
// minute and pg_net POSTs {action:"background_evaluate"} with an
// x-market-cron-secret header whose value comes from Supabase
// Vault (never from SQL/repo text). Only a constant-time match
// against the MARKET_CRON_SECRET Edge Function secret bypasses
// the signed-in approved-user gate, and only for that one action;
// every other action still requires an approved user (an
// owner/admin may also run background_evaluate manually). The run
// collects XAUUSD/EURUSD snapshots (rolling latest 300 candles),
// evaluates open M5 signals, records new strict M5 setups and
// sends Telegram created/triggered/TP/SL alerts exactly once via
// the market_signal_notifications claim table, so alerts arrive
// with the app closed. Overlap is prevented by the
// market_background_runs claim (one running row, database
// enforced); every run is logged there for the Market UI.
// import_history stores user-confirmed MetaTrader history into the
// shared market_candles (source metatrader_import) via the
// service-role-only import_market_candles RPC. It needs no IG
// secrets and makes no IG call; every candle is re-validated here
// (allow-listed symbol/timeframe, sane OHLC, UTC bucket alignment,
// limits, in-batch de-duplication) before anything is written.
//
// Secrets (Supabase Dashboard -> Edge Functions -> Secrets; names
// only ever leave this function, never values):
//   IG_USERNAME, IG_PASSWORD, IG_API_KEY, IG_ENV ("demo" | "live")
//   TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID (optional:
//   signal created/triggered/TP/SL messages via the Telegram Bot
//   API; read only via Deno.env here, never sent to the browser,
//   never stored in the repo/frontend. Unset = gracefully off.)
//   MARKET_CRON_SECRET (v13.15.3: internal secret for the pg_cron
//   background evaluator; the matching value lives in Supabase
//   Vault for pg_net. Names only ever leave this function.)
// With any secret missing — or IG_ENV not demo/live — the function
// answers HTTP 200 { ok:true, configured:false, missing:[...] } so
// the Market page can show setup instructions instead of an error.
//
// READ-ONLY BY DESIGN. The only IG REST calls this file can make are:
//   POST /session            (login; tokens returned in headers)
//   GET  /markets?epics=...  (snapshot: bid/offer/change/high/low)
//   (no IG historical endpoint is called)
// There are no order, position or account endpoints here, and the
// symbol/timeframe allow-lists below mean callers cannot ask for
// anything else. IG reference: https://labs.ig.com/rest-trading-api-guide.html
//
// IG traffic is protected by an in-memory cache (snapshot 5s,
// own candles from Postgres), in-flight de-duplication, a cached
// IG session (re-login once on 401) and a per-user rate limit, so
// many signed-in users share one IG account quota. Stale cached data
// is served (marked stale) if IG is briefly unreachable.


const IG_HOSTS: Record<string, string> = {
  demo: "https://demo-api.ig.com/gateway/deal",
  live: "https://api.ig.com/gateway/deal",
};

interface SymbolDef {
  symbol: string;
  name: string;
  decimals: number;
  // IG quotes FX pairs in points (EURUSD 10681.45 = 1.068145):
  // divide every IG price/change by this to get the real price.
  // Gold is already a real price (scale 1).
  scale: number;
  // IG epics differ slightly by account type/region (CFD vs spread
  // bet vs cash). The first epic that IG accepts is remembered.
  epics: string[];
  search: string;
  nameKeys: string[];
}

const SYMBOLS: SymbolDef[] = [
  {
    symbol: "XAUUSD", name: "Gold / US Dollar", decimals: 2, scale: 1,
    epics: ["CS.D.CFDGOLD.CFD.IP", "CS.D.CFDGOLD.TODAY.IP", "CS.D.USCGC.TODAY.IP", "CS.D.CFDGOLD.BMU.IP"],
    search: "Spot Gold", nameKeys: ["gold"],
  },
  {
    symbol: "EURUSD", name: "Euro / US Dollar", decimals: 5, scale: 10_000,
    epics: ["CS.D.EURUSD.TODAY.IP", "CS.D.EURUSD.CFD.IP", "CX.D.EURUSD.CASH.IP"],
    search: "EUR/USD", nameKeys: ["eur/usd", "eurusd"],
  },
];

// Own candles (v13.14.5): IG is polled for live snapshots only and
// every quote is merged into public.market_candles. The normal chart
// path NEVER calls IG historical prices endpoint, so weekly allowance is unused.
const TIMEFRAMES: Record<string, { seconds: number; points: number }> = {
  M1: { seconds: 60, points: 180 }, M5: { seconds: 300, points: 180 },
  M15: { seconds: 900, points: 180 }, H1: { seconds: 3600, points: 180 },
  H4: { seconds: 14400, points: 180 }, D1: { seconds: 86400, points: 180 },
};
const SNAPSHOT_CACHE_MS = 5_000;
const SNAPSHOT_STALE_MS = 300_000;
const CANDLE_STALE_MS = 86_400_000;
export const OWN_CANDLE_MESSAGE = "Candles are built and stored by FinJournal OS from live IG snapshots; IG historical allowance is not used.";
const IG_TIMEOUT_MS = 8_000;
/** Hard cap on candles returned per read (latest N, indexed desc
 *  query). Stored history may be far larger; reads never scan it. */
export const MAX_CANDLE_POINTS = 300;
export function clampCandlePoints(points: unknown): number {
  const n = Math.floor(Number(points));
  if (!Number.isFinite(n) || n < 1) return MAX_CANDLE_POINTS;
  return Math.min(n, MAX_CANDLE_POINTS);
}
/** Public-fallback / seed fetches must never hang the function:
 *  before v13.14.5 they had no timeout at all, so one slow source
 *  (probed sequentially for six symbols) ran into the Edge runtime
 *  limit and the client saw a non-JSON edge_function_error. */
const PUBLIC_TIMEOUT_MS = 3_000;
const DB_TIMEOUT_MS = 10_000;
/** How long a candle read waits for the snapshot collect before
 *  serving stored candles anyway (keeps the whole request well
 *  inside the browser's 25s abort). */
const CANDLE_COLLECT_WAIT_MS = 10_000;
function dbAbortSignal(timeoutMs = DB_TIMEOUT_MS): AbortSignal {
  return AbortSignal.timeout(timeoutMs);
}
/** Overall budget for optional probing/search/public fallback in one
 *  snapshot; past it we serve the zero quote + own-candle fallback
 *  instead of stacking 8s IG timeouts until the runtime kills us. */
const SNAPSHOT_PROBE_BUDGET_MS = 20_000;
async function fetchWithTimeout(url: string, init: RequestInit = {},
                                timeoutMs = PUBLIC_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
const SECRET_NAMES = ["IG_USERNAME", "IG_PASSWORD", "IG_API_KEY", "IG_ENV"];

interface IgConfig {
  username: string;
  password: string;
  apiKey: string;
  env: "demo" | "live";
  base: string;
}

function readConfig(): { config: IgConfig | null; missing: string[]; invalidEnv: boolean } {
  const values: Record<string, string> = {};
  const missing: string[] = [];
  for (const name of SECRET_NAMES) {
    const value = (Deno.env.get(name) ?? "").trim();
    if (!value) missing.push(name);
    values[name] = value;
  }
  if (missing.length) return { config: null, missing, invalidEnv: false };
  const env = values.IG_ENV.toLowerCase();
  if (env !== "demo" && env !== "live") {
    return { config: null, missing: [], invalidEnv: true };
  }
  return {
    config: {
      username: values.IG_USERNAME,
      password: values.IG_PASSWORD,
      apiKey: values.IG_API_KEY,
      env,
      base: IG_HOSTS[env],
    },
    missing: [],
    invalidEnv: false,
  };
}

// ---- in-memory state (per warm Edge Function instance) ----
interface CacheEntry { at: number; body: Record<string, unknown> }
const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<Record<string, unknown>>>();
const resolvedEpic = new Map<string, string>();
let igSession: { cst: string; securityToken: string; env: string } | null = null;
let loginInFlight: Promise<void> | null = null;

class IgError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function num(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/** A real price is strictly positive. IG demo snapshots return 0
 *  bid/offer/high/low for some epics (gold/FX/BTC) while candles are
 *  real, so 0 must be treated as "no live quote", never a price. */
function priceNum(value: unknown): number | null {
  const n = num(value);
  return n !== null && n > 0 ? n : null;
}

/** IG points -> real price (EURUSD 10681.45 -> 1.068145 exactly;
 *  rounded to 10dp so binary float noise never leaks to the UI). */
function scaled(def: SymbolDef, value: number | null): number | null {
  if (value === null) return null;
  return def.scale === 1 ? value : Number((value / def.scale).toFixed(10));
}

/** Sanity ranges per symbol. A mis-scaled FX price (0.00011) or a
 *  zero BTC fallback must never be displayed or stored as a candle. */
export const PRICE_RANGES: Record<string, [number, number]> = {
  XAUUSD: [100, 20000],
  EURUSD: [0.2, 5],
};
export function plausiblePrice(symbol: string, value: unknown): number | null {
  const n = priceNum(value);
  const range = PRICE_RANGES[symbol];
  return n !== null && range && n >= range[0] && n <= range[1] ? n : null;
}
export function plausibleCandle(symbol: string, c: Record<string, unknown>): boolean {
  return ["open","high","low","close"].every((k) => plausiblePrice(symbol, c[k]) !== null);
}

/** IG snapshot bulk quotes FX in points (10681.45), but IG market
 *  search rows and public sources already carry the real price
 *  (1.068145). Dividing a real price by 10000 produced 0.00011, so
 *  decide the unit from the row's own bid magnitude: FX bid < 10 is
 *  already real, >= 10 is points. Public prices are NEVER scaled. */
export function igScaled(def: SymbolDef, value: number | null,
                         referenceBid: number | null): number | null {
  if (value === null) return null;
  if (def.scale === 1) return value;
  if (referenceBid !== null && Math.abs(referenceBid) < 10)
    return Number(value.toFixed(10));
  return scaled(def, value);
}

async function igFetch(
  config: IgConfig,
  path: string,
  version: string,
  init: { method?: string; body?: unknown; auth?: boolean } = {},
): Promise<{ status: number; headers: Headers; data: Record<string, unknown> }> {
  const headers: Record<string, string> = {
    "X-IG-API-KEY": config.apiKey,
    "Accept": "application/json; charset=UTF-8",
    "Content-Type": "application/json; charset=UTF-8",
    "VERSION": version,
  };
  if (init.auth !== false && igSession) {
    headers["CST"] = igSession.cst;
    headers["X-SECURITY-TOKEN"] = igSession.securityToken;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), IG_TIMEOUT_MS);
  try {
    const response = await fetch(`${config.base}${path}`, {
      method: init.method ?? "GET",
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: controller.signal,
    });
    let data: Record<string, unknown> = {};
    try {
      const parsed = await response.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        data = parsed as Record<string, unknown>;
      }
    } catch { /* empty/non-JSON body: status carries the meaning */ }
    return { status: response.status, headers: response.headers, data };
  } catch {
    logIgUpstream(502, "ig_unreachable");
    throw new IgError(502, "ig_unreachable");
  } finally {
    clearTimeout(timer);
  }
}

/** Sanitized upstream log: HTTP status + IG errorCode only, never
 *  credentials, tokens, headers or raw IG bodies. */
function logIgUpstream(status: number, code: string): void {
  console.error("market-prices IG upstream error", {
    upstream_status: status,
    error_code: code || "unknown",
  });
}

/** Log in to IG (POST /session v2); tokens arrive in response headers. */
async function igLogin(config: IgConfig): Promise<void> {
  const { status, headers, data } = await igFetch(config, "/session", "2", {
    method: "POST",
    auth: false,
    body: { identifier: config.username, password: config.password },
  });
  const cst = headers.get("CST") ?? "";
  const securityToken = headers.get("X-SECURITY-TOKEN") ?? "";
  if (status < 200 || status >= 300 || !cst || !securityToken) {
    igSession = null;
    const code = igErrorCode(data) || "ig_login_failed";
    logIgUpstream(status || 502, code);
    throw new IgError(status || 502, code);
  }
  igSession = { cst, securityToken, env: config.env };
}

async function ensureSession(config: IgConfig): Promise<void> {
  if (igSession && igSession.env === config.env) return;
  if (!loginInFlight) {
    loginInFlight = igLogin(config).finally(() => { loginInFlight = null; });
  }
  await loginInFlight;
}

/** Authenticated IG GET; one re-login + retry if the session expired. */
async function igGet(
  config: IgConfig,
  path: string,
  version: string,
): Promise<Record<string, unknown>> {
  await ensureSession(config);
  let result = await igFetch(config, path, version);
  if (result.status === 401) {
    igSession = null;
    await ensureSession(config);
    result = await igFetch(config, path, version);
  }
  if (result.status < 200 || result.status >= 300) {
    const code = igErrorCode(result.data) || "ig_request_failed";
    // 404 epic fallbacks are expected probing; log everything else.
    if (result.status !== 404) logIgUpstream(result.status, code);
    throw new IgError(result.status, code);
  }
  return result.data;
}

/** IG error codes are safe identifiers; never echo raw IG bodies. */
function igErrorCode(data: Record<string, unknown>): string {
  const code = typeof data.errorCode === "string" ? data.errorCode : "";
  return /^[a-z0-9._-]{1,80}$/i.test(code) ? code : "";
}

function isEpicNotFound(err: unknown): boolean {
  return err instanceof IgError &&
    (err.status === 404 || err.code.includes("epic-not-found") ||
      err.code.includes("unsupported.epic"));
}

interface Quote extends Record<string, unknown> { symbol: string }

function toQuote(def: SymbolDef, detail: Record<string, unknown> | null): Quote {
  const snapshot = (detail?.snapshot ?? {}) as Record<string, unknown>;
  const instrument = (detail?.instrument ?? {}) as Record<string, unknown>;
  const rawBid = priceNum(snapshot.bid);
  // IG can return a tiny positive bid/offer (rounds to
  // 0.0) with a real percentage change. Positive is not enough: only
  // a plausible price is a live snapshot, otherwise probe/fallback.
  const bid = plausiblePrice(def.symbol, igScaled(def, rawBid, rawBid));
  const ask = plausiblePrice(def.symbol, igScaled(def, priceNum(snapshot.offer), rawBid));
  const epic = typeof instrument.epic === "string" && instrument.epic
    ? instrument.epic
    : resolvedEpic.get(def.symbol) ?? def.epics[0];
  return {
    symbol: def.symbol,
    name: def.name,
    epic,
    decimals: def.decimals,
    bid,
    ask,
    mid: bid !== null && ask !== null ? (bid + ask) / 2 : bid ?? ask,
    spread: bid !== null && ask !== null ? ask - bid : null,
    // A zeroed snapshot also zeroes change/high/low; only trust them
    // when a live bid/ask exists (fallback fills them from candles).
    change: bid !== null || ask !== null ? igScaled(def, num(snapshot.netChange), rawBid) : null,
    change_percent: bid !== null || ask !== null
      ? num(snapshot.percentageChange) : null,
    high: plausiblePrice(def.symbol, igScaled(def, priceNum(snapshot.high), rawBid)),
    low: plausiblePrice(def.symbol, igScaled(def, priceNum(snapshot.low), rawBid)),
    last_price: null,
    price_source: bid !== null || ask !== null ? "snapshot" : null,
    is_fallback: false,
    fallback_time: null,
    status: typeof snapshot.marketStatus === "string" ? snapshot.marketStatus : null,
    update_time: typeof snapshot.updateTime === "string" ? snapshot.updateTime : null,
    available: bid !== null || ask !== null,
  };
}


interface DailyCandle {
  time: string; open: number; high: number; low: number; close: number;
}

/** Fill a zero-quote from its latest candle: last close as the price,
 *  candle high/low, change vs candle open. Bid/ask/spread stay null —
 *  a last close must never pretend to be a live two-way quote. */
function applyCandleFallback(quote: Quote, candle: DailyCandle): void {
  if (!plausibleCandle(quote.symbol, candle as unknown as Record<string, unknown>)) return;
  quote.mid = candle.close;
  quote.last_price = candle.close;
  quote.high = candle.high;
  quote.low = candle.low;
  quote.change = candle.close - candle.open;
  quote.change_percent = candle.open > 0
    ? ((candle.close - candle.open) / candle.open) * 100 : null;
  quote.price_source = "last_candle";
  quote.is_fallback = true;
  quote.fallback_time = candle.time || null;
  quote.available = true;
}


const zeroLogAt = new Map<string, number>();
/** Sanitized per-symbol diagnostic: status + zero flags only. */
function logZeroSnapshot(def: SymbolDef, quote: Quote): void {
  const now = Date.now();
  if (now - (zeroLogAt.get(def.symbol) ?? 0) < 300_000) return;
  zeroLogAt.set(def.symbol, now);
  console.error("market-prices zero IG snapshot", {
    symbol: def.symbol, epic: quote.epic, status: quote.status,
    bid_zero: quote.bid === null, offer_zero: quote.ask === null,
  });
}
export function scoreEpicCandidate(def: SymbolDef, market: Record<string, unknown>): number {
  const epic = typeof market.epic === "string" ? market.epic : "";
  if (!epic) return -1000;
  const name = String(market.instrumentName ?? market.name ?? "").toLowerCase();
  let score = 0;
  const idx = def.epics.indexOf(epic);
  if (idx >= 0) score += 60 - 5 * idx;
  if (def.nameKeys.some((k) => name.includes(k))) score += 30;
  if (/\.(TODAY|DAILY|CFD)\.IP$/.test(epic)) score += 8;
  if (String(market.marketStatus ?? "").toUpperCase() === "TRADEABLE") score += 6;
  // A search row that itself carries a live bid/offer beats a known
  // epic whose snapshot is zeroed (the v13.14.5 stuck-epic bug).
  const rawBid = priceNum(market.bid);
  if (plausiblePrice(def.symbol, igScaled(def, rawBid, rawBid)) !== null ||
      plausiblePrice(def.symbol, igScaled(def, priceNum(market.offer), rawBid)) !== null) score += 100;
  for (const bad of ["mini","weekend","future","option","forward","binary","sprint","turbo"])
    if (name.includes(bad)) score -= 40;
  return score;
}
/** IG documented market search: GET /markets?searchTerm= (v1/v2).
 *  Rows carry epic + bid/offer + marketStatus, so a live row can be
 *  used directly and its epic remembered. */
async function searchQuote(config: IgConfig, def: SymbolDef): Promise<Quote | null> {
  try {
    const data = await igGet(config,
      `/markets?searchTerm=${encodeURIComponent(def.search)}&pageSize=50`, "2");
    const rows = Array.isArray(data.markets) ? data.markets as Record<string, unknown>[] : [];
    const ranked = [...rows].sort((a,b)=>scoreEpicCandidate(def,b)-scoreEpicCandidate(def,a));
    for (const row of ranked) {
      if (scoreEpicCandidate(def,row) <= 0) break;
      const rawBid = priceNum(row.bid);
      const bid = plausiblePrice(def.symbol, igScaled(def, rawBid, rawBid));
      const ask = plausiblePrice(def.symbol, igScaled(def, priceNum(row.offer), rawBid));
      if (bid === null && ask === null) continue;
      const epic = String(row.epic);
      resolvedEpic.set(def.symbol, epic);
      return { symbol: def.symbol, name: def.name, epic, decimals: def.decimals,
        bid, ask, mid: bid!==null&&ask!==null?(bid+ask)/2:bid??ask,
        spread: bid!==null&&ask!==null?ask-bid:null,
        change: igScaled(def, num(row.netChange), rawBid), change_percent: num(row.percentageChange),
        high: plausiblePrice(def.symbol, igScaled(def, priceNum(row.high), rawBid)), low: plausiblePrice(def.symbol, igScaled(def, priceNum(row.low), rawBid)),
        last_price: null, price_source: "snapshot", is_fallback: false,
        fallback_time: null, status: typeof row.marketStatus==="string"?row.marketStatus:null,
        update_time: typeof row.updateTime==="string"?row.updateTime:null, available: true };
    }
    // No live search row: remember best epic for next bulk call.
    if (ranked.length && scoreEpicCandidate(def,ranked[0]) > 0)
      resolvedEpic.set(def.symbol, String(ranked[0].epic));
  } catch { /* search is best-effort */ }
  return null;
}
/** Public live-quote fallback (only when IG snapshot is zero):
 *  Stooq intraday quote CSV (XAU/EUR) + Frankfurter EUR rate,
 *  no key. Labelled price_source=public_fallback, cached 60s,
 *  disable with MARKET_PUBLIC_FALLBACK=false. Personal-use sources;
 *  IG remains primary and replaces it as soon as it quotes again. */
const publicCache = new Map<string,{at:number,price:number|null,attempts:Array<Record<string,unknown>>}>();
export interface PublicQuoteResult { price:number|null; attempts:Array<Record<string,unknown>> }
export function parseStooqQuote(csv: string): number | null {
  const lines = csv.trim().split(/\r?\n/);
  if (lines.length < 2) return null;
  const cols = lines[1].split(",");
  const close = Number(cols[6]);
  return Number.isFinite(close) && close > 0 ? close : null;
}
/** Stooq daily CSV (Date,Open,High,Low,Close,...): last close, real price. */
export function parseStooqDaily(csv: string): number | null {
  const lines = csv.trim().split(/\r?\n/).filter(Boolean);
  for (let i = lines.length - 1; i >= 1; i--) {
    const close = Number(lines[i].split(",")[4]);
    if (Number.isFinite(close) && close > 0) return close;
  }
  return null;
}
/** Frankfurter reference rate: {rates:{USD:1.0688}} for base EUR. */
export function parseFrankfurter(data: unknown): number | null {
  const rates = (data as Record<string, unknown>)?.rates as Record<string, unknown> | undefined;
  return priceNum(rates?.USD);
}
async function fetchJson(url: string): Promise<unknown> {
  const r = await fetchWithTimeout(url, { headers: { "Accept": "application/json" } });
  if (!r.ok) throw new Error(`http_${r.status}`);
  return await r.json();
}
async function publicQuote(def: SymbolDef): Promise<PublicQuoteResult> {
  if ((Deno.env.get("MARKET_PUBLIC_FALLBACK") ?? "").toLowerCase() === "false")
    return { price:null, attempts:[{source:"disabled",ok:false}] };
  const hit = publicCache.get(def.symbol);
  // Cache successes 60s, failures only 15s so a blocked endpoint
  // does not pin the price at zero while the next source would work.
  if (hit && Date.now() - hit.at < (hit.price !== null ? 60_000 : 15_000))
    return { price:hit.price, attempts:hit.attempts };
  let price: number | null = null;
  const attempts: Array<[string, () => Promise<number | null>]> = [];
  if (STOOQ[def.symbol]) {
    // Stooq already returns the REAL price (EURUSD 1.068xx): never
    // divide by the IG points scale here.
    attempts.push(["stooq_quote", async () => {
      const r = await fetchWithTimeout(`https://stooq.com/q/l/?s=${encodeURIComponent(STOOQ[def.symbol])}&f=sd2t2ohlcv&h&e=csv`);
      if (!r.ok) throw new Error(`http_${r.status}`);
      return parseStooqQuote(await r.text());
    }]);
    attempts.push(["stooq_daily", async () => {
      const r = await fetchWithTimeout(`https://stooq.com/q/d/l/?s=${encodeURIComponent(STOOQ[def.symbol])}&i=d`);
      if (!r.ok) throw new Error(`http_${r.status}`);
      return parseStooqDaily(await r.text());
    }]);
    if (def.symbol === "EURUSD") {
      attempts.push(["frankfurter", async () => parseFrankfurter(await fetchJson(
        "https://api.frankfurter.dev/v1/latest?base=EUR&symbols=USD"))]);
    }
  }
  const diagnostics: Array<Record<string,unknown>> = [];
  for (const [source, attempt] of attempts) {
    try {
      price = plausiblePrice(def.symbol, await attempt());
      diagnostics.push({source, ok: price !== null,
        ...(price === null ? {error:"implausible_or_empty"} : {})});
    } catch (err) {
      price = null;
      const msg = err instanceof Error ? err.message : "";
      diagnostics.push({source, ok:false,
        error:/^http_\d+$/.test(msg) ? msg : "fetch_failed"});
    }
    if (price !== null) break;
  }
  if (price === null)
    console.error("market-prices public fallback failed",
      {symbol:def.symbol, attempts:diagnostics});
  publicCache.set(def.symbol, { at: Date.now(), price, attempts:diagnostics });
  return { price, attempts:diagnostics };
}
function applyPublicFallback(quote: Quote, price: number): void {
  quote.bid = null; quote.ask = null; quote.spread = null;
  quote.mid = price; quote.last_price = price;
  quote.price_source = "public_fallback"; quote.is_fallback = true;
  quote.fallback_time = new Date().toISOString(); quote.available = true;
}

/** Last line of defence: no zero/implausible price leaves the API. */
export function sanitizeQuote(quote: Quote): Quote {
  quote.bid = plausiblePrice(quote.symbol, quote.bid);
  quote.ask = plausiblePrice(quote.symbol, quote.ask);
  quote.mid = plausiblePrice(quote.symbol, quote.mid);
  quote.last_price = plausiblePrice(quote.symbol, quote.last_price);
  quote.high = plausiblePrice(quote.symbol, quote.high);
  quote.low = plausiblePrice(quote.symbol, quote.low);
  quote.spread = quote.bid !== null && quote.ask !== null
    ? Number(quote.ask) - Number(quote.bid) : null;
  if (quote.mid === null) {
    quote.price_source = null; quote.available = false;
    quote.change = null; quote.change_percent = null;
  }
  return quote;
}
async function fetchSnapshot(config: IgConfig, svc?: SupabaseClient): Promise<Record<string, unknown>> {
  const probeDeadline = Date.now() + SNAPSHOT_PROBE_BUDGET_MS;
  const probeTimeLeft = () => Date.now() < probeDeadline;
  const epics = SYMBOLS.map((def) => resolvedEpic.get(def.symbol) ?? def.epics[0]);
  let details: Record<string, unknown>[] = [];
  try {
    const data = await igGet(
      config,
      `/markets?epics=${epics.map(encodeURIComponent).join(",")}&filter=SNAPSHOT_ONLY`,
      "2",
    );
    details = Array.isArray(data.marketDetails)
      ? data.marketDetails as Record<string, unknown>[]
      : [];
  } catch (err) {
    // One unknown epic fails the whole bulk call on some accounts:
    // fall back to per-symbol lookups with epic alternatives.
    if (!isEpicNotFound(err)) throw err;
    details = [];
  }

  const byEpic = new Map<string, Record<string, unknown>>();
  for (const detail of details) {
    const instrument = (detail.instrument ?? {}) as Record<string, unknown>;
    if (typeof instrument.epic === "string") byEpic.set(instrument.epic, detail);
  }

  const quotes: Quote[] = [];
  for (const def of SYMBOLS) {
    const known = resolvedEpic.get(def.symbol) ?? def.epics[0];
    const found = byEpic.get(known);
    if (found) {
      const q = toQuote(def, found);
      if (q.price_source === "snapshot") {
        resolvedEpic.set(def.symbol, known);
        quotes.push(q);
        continue;
      }
      // Zero snapshot on the known epic: do NOT stick to it. Probe
      // alternative epics, then IG market search (live rows win).
      logZeroSnapshot(def, q);
      let live: Quote | null = null;
      for (const epic of def.epics.filter((e) => e !== known)) {
        if (!probeTimeLeft()) break;
        try {
          const data = await igGet(config,
            `/markets?epics=${encodeURIComponent(epic)}&filter=SNAPSHOT_ONLY`, "2");
          const rows = Array.isArray(data.marketDetails)
            ? data.marketDetails as Record<string, unknown>[] : [];
          if (rows.length) {
            const cand = toQuote(def, rows[0]);
            if (cand.price_source === "snapshot") {
              resolvedEpic.set(def.symbol, epic); live = cand; break;
            }
          }
        } catch (err) { if (!isEpicNotFound(err)) throw err; }
      }
      quotes.push(live ?? (probeTimeLeft() ? await searchQuote(config, def) : null) ?? q);
      continue;
    }
    // Missing from the bulk answer: try each candidate epic in turn.
    let quote: Quote | null = null;
    for (const epic of def.epics) {
      if (!probeTimeLeft()) break;
      try {
        const data = await igGet(
          config,
          `/markets?epics=${encodeURIComponent(epic)}&filter=SNAPSHOT_ONLY`,
          "2",
        );
        const rows = Array.isArray(data.marketDetails)
          ? data.marketDetails as Record<string, unknown>[]
          : [];
        if (rows.length) {
          resolvedEpic.set(def.symbol, epic);
          quote = toQuote(def, rows[0]);
          break;
        }
      } catch (err) {
        if (!isEpicNotFound(err)) throw err;
      }
    }
    quotes.push(quote ?? toQuote(def, null));
  }

  // Still zero after IG probing/search: public live quote seeds own
  // candles (labelled), never a displayed 0.00.
  for (const quote of quotes) {
    if (quote.price_source === "snapshot" || !probeTimeLeft()) continue;
    const def = SYMBOLS.find((x) => x.symbol === quote.symbol)!;
    const result = await publicQuote(def);
    const price = result.price;
    quote.fallback_attempts = result.attempts;
    if (price !== null) applyPublicFallback(quote, price);
  }
  for (const quote of quotes) sanitizeQuote(quote);
  const observedAt = new Date().toISOString();
  let candleStore: Record<string, unknown> = { stored: false };
  if (svc) candleStore = await recordQuotes(svc, config.env, quotes, observedAt);
  // Zero snapshot: fill from our own latest stored daily candle.
  if (svc) {
    for (const quote of quotes) {
      if (quote.price_source) continue;
      const own = await readOwnCandles(svc, config.env, quote.symbol, "D1", 1).catch(() => []);
      if (own.length) applyCandleFallback(quote, own[own.length - 1]);
    }
  }
  return {
    ok: true,
    configured: true,
    source: "IG snapshot + FinJournal own candles",
    candle_store: candleStore,
    environment: config.env,
    fetched_at: observedAt,
    quotes,
  };
}

function bucketStart(observedAt: string, timeframe: string): string | null {
  const seconds = TIMEFRAMES[timeframe]?.seconds;
  const ms = Date.parse(observedAt);
  if (!seconds || !Number.isFinite(ms)) return null;
  return new Date(Math.floor(ms / (seconds * 1000)) * seconds * 1000).toISOString();
}

/** Pure aggregation used by tests and documented storage semantics. */
export function aggregateTicks(ticks: Record<string, unknown>[], timeframe: string) {
  const rows = new Map<string, Record<string, unknown>>();
  for (const tick of [...ticks].sort((a,b)=>String(a.observed_at||a.time).localeCompare(String(b.observed_at||b.time)))) {
    const price = priceNum(tick.mid ?? tick.price ?? tick.close);
    const bucket = bucketStart(String(tick.observed_at || tick.time || ""), timeframe);
    if (!bucket || price === null) continue;
    const bid = priceNum(tick.bid), ask = priceNum(tick.ask);
    const row = rows.get(bucket);
    if (!row) rows.set(bucket,{time:bucket,open:price,high:price,low:price,close:price,bid,ask,spread:bid!==null&&ask!==null?ask-bid:null,ticks:1});
    else { row.high=Math.max(Number(row.high),price); row.low=Math.min(Number(row.low),price); row.close=price;
      if(bid!==null)row.bid=bid; if(ask!==null)row.ask=ask;
      row.spread=row.bid!==null&&row.ask!==null?Number(row.ask)-Number(row.bid):null; row.ticks=Number(row.ticks)+1; }
  }
  return [...rows.values()];
}

async function recordQuotes(svc: SupabaseClient, environment: string, quotes: Quote[], observedAt: string) {
  const payload = quotes.filter(q=>plausiblePrice(q.symbol,q.mid)!==null).map(q=>({
    symbol:q.symbol, mid:q.mid,
    bid:plausiblePrice(q.symbol,q.bid), ask:plausiblePrice(q.symbol,q.ask),
    observed_at:observedAt,
    source:q.price_source==="public_fallback" ? "public_fallback:v13.15.3" : "ig_snapshot:v13.15.3",
  }));
  if (!payload.length) return { stored:false, reason:"no_live_quotes" };
  const { data, error } = await svc.rpc("record_market_quotes", { p_environment: environment, p_quotes: payload }).abortSignal(dbAbortSignal());
  if (error) return { stored:false, setup_required:true,
    message:"Run upgrade-v13.14.sql to create FinJournal own Market candles." };
  return { stored:true, rows:Number(data||0), observed_at:observedAt };
}

async function readOwnCandles(svc: SupabaseClient, environment:string, symbol:string, timeframe:string, points:number) {
  // Latest N only via the (environment,symbol,timeframe,
  // bucket_start desc) index, hard-capped at MAX_CANDLE_POINTS,
  // with an abort timeout so a slow query cannot hang the function.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DB_TIMEOUT_MS);
  let data, error;
  try {
    ({ data, error } = await svc.from("market_candles")
      .select("bucket_start,open,high,low,close,bid,ask,spread,ticks,source,updated_at")
      .eq("environment",environment).eq("symbol",symbol).eq("timeframe",timeframe)
      .order("bucket_start",{ascending:false}).limit(clampCandlePoints(points))
      .abortSignal(controller.signal));
  } finally {
    clearTimeout(timer);
  }
  if (error) throw error;
  // Ignore mis-scaled legacy rows (e.g. EURUSD 0.00011) even before
  // the v13.14.5 cleanup SQL deletes them.
  return (data||[]).filter((r:Record<string,unknown>)=>plausibleCandle(symbol,r))
    .reverse().map((r:Record<string,unknown>)=>({
    time:String(r.bucket_start), open:Number(r.open), high:Number(r.high),
    low:Number(r.low), close:Number(r.close), bid:r.bid===null?null:Number(r.bid),
    ask:r.ask===null?null:Number(r.ask), spread:r.spread===null?null:Number(r.spread),
    ticks:Number(r.ticks||0), source:String(r.source||"ig_snapshot"),
    updated_at:String(r.updated_at||""),
  }));
}

// Optional seed fallback (OFF unless MARKET_SEED_ENABLED=true; research
// found no single free no-key source legally clean for all symbols):
// Stooq daily CSV for XAUUSD/EURUSD. Seeds are labelled,
// inserted ignore-duplicates, throttled 6h, and never overwrite own IG
// snapshot candles. If a source/terms/availability changes, own live
// accumulation continues unaffected.
const SEED_TTL_MS = 6*3_600_000;
const seedAt = new Map<string,number>();
const STOOQ: Record<string,string> = {XAUUSD:"xauusd",EURUSD:"eurusd"};
async function seedCandles(svc:SupabaseClient, environment:string, def:SymbolDef, timeframe:string) {
  if ((Deno.env.get("MARKET_SEED_ENABLED")||"").toLowerCase()!=="true") return 0;
  const key=`${def.symbol}:${timeframe}`;
  if (Date.now()-(seedAt.get(key)||0)<SEED_TTL_MS) return 0;
  seedAt.set(key,Date.now());
  let rows:Record<string,unknown>[]=[];
  try {
    if (timeframe==="D1" && STOOQ[def.symbol]) {
      const r=await fetchWithTimeout(`https://stooq.com/q/d/l/?s=${encodeURIComponent(STOOQ[def.symbol])}&i=d`);
      if(!r.ok) return 0;
      const lines=(await r.text()).trim().split(/\r?\n/).slice(1).slice(-MAX_CANDLE_POINTS);
      rows=lines.flatMap(line=>{const [d,o,h,l,c]=line.split(",");
        return d&&Number(c)>0?[{environment,symbol:def.symbol,timeframe,bucket_start:`${d}T00:00:00.000Z`,
          open:Number(o),high:Number(h),low:Number(l),close:Number(c),ticks:1,source:"seed:stooq-daily:v13.15.3"}]:[];});
    }
  } catch { return 0; }
  rows=rows.filter(r=>plausibleCandle(def.symbol,r));
  if(!rows.length) return 0;
  const {error}=await svc.from("market_candles").upsert(rows,{onConflict:"environment,symbol,timeframe,bucket_start",ignoreDuplicates:true}).abortSignal(dbAbortSignal());
  if (error) return 0;
  // Rolling latest 300 also after a seed insert (best-effort).
  await svc.rpc("prune_market_candles",{p_environment:environment,p_symbol:def.symbol,p_timeframe:timeframe}).abortSignal(dbAbortSignal()).catch(()=>null);
  return rows.length;
}

async function fetchCandles(config:IgConfig, svc:SupabaseClient, def:SymbolDef, timeframe:string, points?:unknown) {
  // Collect one fresh snapshot first (5s shared cache), then read
  // own DB. The collect is time-boxed: a slow IG/public probe must
  // never block the chart, which reads stored candles regardless.
  await Promise.race([
    cached(`snapshot:${config.env}`,SNAPSHOT_CACHE_MS,SNAPSHOT_STALE_MS,()=>fetchSnapshot(config,svc)).catch(()=>null),
    new Promise((resolve) => setTimeout(resolve, CANDLE_COLLECT_WAIT_MS)),
  ]);
  const limit = clampCandlePoints(points ?? TIMEFRAMES[timeframe].points);
  let candles=await readOwnCandles(svc,config.env,def.symbol,timeframe,limit).catch(()=>[]);
  let seeded=0;
  if(candles.length<20){ seeded=await seedCandles(svc,config.env,def,timeframe);
    if(seeded) candles=await readOwnCandles(svc,config.env,def.symbol,timeframe,limit).catch(()=>candles); }
  return { ok:true, configured:true, source:"FinJournal own candles (IG live snapshots)",
    environment:config.env, symbol:def.symbol, name:def.name, timeframe,
    fetched_at:new Date().toISOString(), candles: candles.slice(-MAX_CANDLE_POINTS), seeded,
    message:candles.length?OWN_CANDLE_MESSAGE:"Own candles are collecting from live IG snapshots; keep Market open or schedule collect.",
    setup_required:candles.length===0 };
}

/** Cache + de-duplicate + stale-on-error wrapper for IG reads. */
async function cached(
  key: string,
  freshMs: number,
  staleMs: number,
  load: () => Promise<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < freshMs) {
    return { ...hit.body, cached: true, stale: false };
  }
  const pending = inFlight.get(key);
  if (pending) return pending;
  const promise = (async () => {
    try {
      const body = await load();
      cache.set(key, { at: Date.now(), body });
      return { ...body, cached: false, stale: false };
    } catch (err) {
      const stale = cache.get(key);
      if (stale && Date.now() - stale.at < staleMs) {
        return { ...stale.body, cached: true, stale: true };
      }
      throw err;
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, promise);
  return promise;
}


// ---- MetaTrader history import (v13.15.0 rolling 300) ----
// The browser parses/previews the MT4/MT5 file and only sends
// candles after the user confirms; nothing here trusts that parse.
export const IMPORT_MAX_CANDLES = 5_000;
/** Rolling retention (v13.15.0): exactly the latest 300 candles
 *  per environment/symbol/timeframe are stored, for every
 *  timeframe. Each imported batch is trimmed to its latest 300
 *  here, and the import_market_candles RPC prunes the stored
 *  series back to 300 after the upsert, so a heavy M1 export can
 *  never bloat market_candles again. */
export const ROLLING_CANDLES = 300;
export function trimImportCandles<T extends { time: string }>(
  candles: T[], keep: number = ROLLING_CANDLES,
): { kept: T[]; pruned: number } {
  const rows = [...candles].sort((a, b) => a.time < b.time ? -1 : 1);
  const limit = Math.max(0, Math.trunc(keep) || 0);
  return { kept: limit ? rows.slice(-limit) : [],
    pruned: Math.max(0, rows.length - limit) };
}
export const IMPORT_SOURCE = "metatrader_import";

export interface ImportCandle {
  time: string; open: number; high: number; low: number;
  close: number; volume: number | null;
}

/** Validate + de-duplicate one import batch. Returns the cleaned
 *  candles (oldest first, last row wins per bucket) or an error
 *  message naming the first bad candle; a bad batch writes nothing. */
export function validateImportCandles(
  symbol: string, timeframe: string, raw: unknown, nowMs: number,
): { candles: ImportCandle[]; duplicates: number } | { error: string } {
  const seconds = TIMEFRAMES[timeframe]?.seconds;
  if (!seconds) return { error: `Unknown timeframe: ${timeframe}` };
  if (!Array.isArray(raw) || raw.length === 0) {
    return { error: "No candles to import." };
  }
  if (raw.length > IMPORT_MAX_CANDLES) {
    return { error: `Too many candles in one batch (maximum ${IMPORT_MAX_CANDLES}).` };
  }
  const byBucket = new Map<string, ImportCandle>();
  let duplicates = 0;
  for (let i = 0; i < raw.length; i++) {
    const row = (raw[i] ?? {}) as Record<string, unknown>;
    const at = Date.parse(String(row.time ?? row.bucket_start ?? ""));
    if (!Number.isFinite(at)) return { error: `Candle ${i + 1}: invalid time.` };
    if (at < Date.UTC(2000, 0, 1)) return { error: `Candle ${i + 1}: time before 2000.` };
    if (at > nowMs + 86_400_000) return { error: `Candle ${i + 1}: time is in the future.` };
    if (at % (seconds * 1000) !== 0) {
      return { error: `Candle ${i + 1}: time is not aligned to the ${timeframe} bucket.` };
    }
    const open = plausiblePrice(symbol, row.open);
    const high = plausiblePrice(symbol, row.high);
    const low = plausiblePrice(symbol, row.low);
    const close = plausiblePrice(symbol, row.close);
    if (open === null || high === null || low === null || close === null) {
      return { error: `Candle ${i + 1}: price outside the sane range for ${symbol}.` };
    }
    if (high < Math.max(open, close) || low > Math.min(open, close) || high < low) {
      return { error: `Candle ${i + 1}: high/low do not bracket open/close.` };
    }
    let volume: number | null = null;
    if (row.volume !== null && row.volume !== undefined && row.volume !== "") {
      volume = num(row.volume);
      if (volume === null || volume < 0 || volume > 1e15) {
        return { error: `Candle ${i + 1}: invalid volume.` };
      }
    }
    const time = new Date(at).toISOString();
    if (byBucket.has(time)) duplicates++;
    byBucket.set(time, { time, open, high, low, close, volume });
  }
  return {
    candles: [...byBucket.values()].sort((a, b) => a.time < b.time ? -1 : 1),
    duplicates,
  };
}

/** Aggregate imported M1 candles to a higher timeframe (UTC
 *  epoch-aligned): open first, high max, low min, close last,
 *  volume summed. [] when target is not a multiple above source. */
export function aggregateImportCandles(
  candles: ImportCandle[], fromTimeframe: string, toTimeframe: string,
): ImportCandle[] {
  const from = TIMEFRAMES[fromTimeframe]?.seconds;
  const to = TIMEFRAMES[toTimeframe]?.seconds;
  if (!from || !to || to <= from || to % from !== 0) return [];
  const byBucket = new Map<string, ImportCandle>();
  for (const candle of [...candles].sort((a, b) => a.time < b.time ? -1 : 1)) {
    const bucket = bucketStart(candle.time, toTimeframe);
    if (!bucket) continue;
    const row = byBucket.get(bucket);
    if (!row) byBucket.set(bucket, { ...candle, time: bucket });
    else {
      row.high = Math.max(row.high, candle.high);
      row.low = Math.min(row.low, candle.low);
      row.close = candle.close;
      if (candle.volume !== null) row.volume = (row.volume ?? 0) + candle.volume;
    }
  }
  return [...byBucket.values()];
}

async function importHistory(
  svc: ReturnType<typeof serviceClient>, callerId: string, body: Record<string, unknown>,
  fallbackEnvironment: string,
): Promise<Record<string, unknown>> {
  const symbol = typeof body.symbol === "string" ? body.symbol.toUpperCase() : "";
  const timeframe = typeof body.timeframe === "string"
    ? body.timeframe.toUpperCase() : "";
  const environment = typeof body.environment === "string"
    ? body.environment.toLowerCase() : fallbackEnvironment;
  if (!SYMBOLS.some((s) => s.symbol === symbol)) {
    return { __status: 400, __code: "invalid_symbol",
      __message: `Symbol must be one of ${SYMBOLS.map((s) => s.symbol).join(", ")}.` };
  }
  if (!TIMEFRAMES[timeframe]) {
    return { __status: 400, __code: "invalid_timeframe",
      __message: `Timeframe must be one of ${Object.keys(TIMEFRAMES).join(", ")}.` };
  }
  if (environment !== "demo" && environment !== "live") {
    return { __status: 400, __code: "invalid_environment",
      __message: "Environment must be demo or live." };
  }
  const checked = validateImportCandles(symbol, timeframe, body.candles, Date.now());
  if ("error" in checked) {
    return { __status: 400, __code: "invalid_import_candle", __message: checked.error };
  }
  // Optional server-side aggregation of a complete M1 batch; the
  // Market page aggregates the whole file itself and sends each
  // timeframe separately, so chunk boundaries never split a bucket.
  const groups: Array<{ timeframe: string; candles: ImportCandle[] }> = [
    { timeframe, candles: checked.candles },
  ];
  if (body.aggregate === true && timeframe === "M1") {
    for (const target of ["M5", "M15", "H1", "H4", "D1"]) {
      groups.push({ timeframe: target,
        candles: aggregateImportCandles(checked.candles, "M1", target) });
    }
  }
  const results: Record<string, unknown>[] = [];
  let inserted = 0, updated = 0, skipped = 0, pruned = 0;
  for (const group of groups) {
    const trimmed = trimImportCandles(group.candles);
    let groupPruned = trimmed.pruned;
    group.candles = trimmed.kept;
    if (!group.candles.length) {
      pruned += groupPruned;
      results.push({ timeframe: group.timeframe, candles: 0,
        inserted: 0, updated: 0, skipped: 0, pruned: groupPruned });
      continue;
    }
    const { data, error } = await svc.rpc("import_market_candles", {
      p_environment: environment, p_symbol: symbol,
      p_timeframe: group.timeframe, p_candles: group.candles,
    }).abortSignal(dbAbortSignal(30_000));
    if (error) {
      const missing = error.code === "PGRST202" || error.code === "42883"
        || /import_market_candles/.test(error.message || "");
      return { __status: missing ? 503 : 500,
        __code: missing ? "import_setup_required" : "import_failed",
        __message: missing
          ? "Run upgrade-v13.15.0.sql in the Supabase SQL Editor, then import again."
          : "The history import failed. Nothing in this batch was stored; please try again." };
    }
    const counts = (data ?? {}) as Record<string, unknown>;
    inserted += Number(counts.inserted || 0);
    updated += Number(counts.updated || 0);
    skipped += Number(counts.skipped || 0);
    // Stored-series prune reported by the RPC (rolling latest 300).
    groupPruned += Number(counts.pruned || 0);
    pruned += groupPruned;
    results.push({ timeframe: group.timeframe, candles: group.candles.length,
      inserted: Number(counts.inserted || 0),
      updated: Number(counts.updated || 0),
      skipped: Number(counts.skipped || 0), pruned: groupPruned });
  }
  await writeAudit(svc, callerId, "market_history_import", {
    symbol, timeframe, environment, source: IMPORT_SOURCE,
    candles: checked.candles.length, duplicates: checked.duplicates,
    inserted, updated, skipped, pruned,
    first: checked.candles[0]?.time ?? null,
    last: checked.candles[checked.candles.length - 1]?.time ?? null,
    aggregated: groups.length > 1,
  });
  return { ok: true, action: "import_history", symbol, timeframe,
    environment, source: IMPORT_SOURCE,
    received: Array.isArray(body.candles) ? body.candles.length : 0,
    candles: checked.candles.length, duplicates: checked.duplicates,
    inserted, updated, skipped, pruned, results,
    first: checked.candles[0]?.time ?? null,
    last: checked.candles[checked.candles.length - 1]?.time ?? null };
}


// ---- SMC signal history + notifications (v13.15.3) ----
// Strict M5 signals: M5 XAUUSD/EURUSD only, minimum 1:3 RR,
// confidence >= 70, kill zone + HTF alignment + sweep +
// displacement + FVG/OB required (quality attestation re-checked
// here), 2-hour per-symbol/direction cooldown plus one open
// signal per symbol/direction. Telegram notifications (created /
// triggered / TP / SL) are best-effort: a Telegram failure never
// fails saving the signal, and the telegram status is returned.
// Shared analysis signals in public.market_signals (service-role
// only, like market_candles). The browser builds/evaluates signals
// with src/lib/signals.js; everything is re-validated here and
// status transitions are forward-only (also enforced in the RPC).
// SIGNAL_ORDER_TYPES / SIGNAL_STATUSES / SIGNAL_TIMEFRAME (M5) /
// SIGNAL_MIN_RR (3) / SIGNAL_MIN_CONFIDENCE (70) /
// SIGNAL_COOLDOWN_MS (2h) are imported above from the generated
// shared module — one definition for browser and server alike.
const SIGNAL_TERMINAL = ["TP", "SL", "Expired", "Invalidated"];

// ---- Telegram notifications (strict M5) ----
// Bot token + chat id come only from Edge Function secrets via
// Deno.env. Values never leave this function: status answers carry
// configured/missing-names only, logs carry HTTP status only (the
// Bot API URL contains the token, so it is never logged), and the
// frontend/repo hold no Telegram credential at all.
const TELEGRAM_SECRET_NAMES = ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"];
const TELEGRAM_TIMEOUT_MS = 5_000;

export interface TelegramStatus {
  configured: boolean;
  sent: boolean;
  reason?: string;
  missing?: string[];
  http_status?: number;
  // v13.15.3 exactly-once claim bookkeeping.
  claimed?: boolean;
  event?: string;
}

function telegramConfig(): { token: string; chatId: string; missing: string[] } {
  const token = (Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "").trim();
  const chatId = (Deno.env.get("TELEGRAM_CHAT_ID") ?? "").trim();
  const values: Record<string, string> = {
    TELEGRAM_BOT_TOKEN: token, TELEGRAM_CHAT_ID: chatId,
  };
  const missing = TELEGRAM_SECRET_NAMES.filter((name) => !values[name]);
  return { token, chatId, missing };
}

export function telegramConfigured(): { configured: boolean; missing: string[] } {
  const { missing } = telegramConfig();
  return { configured: missing.length === 0, missing };
}

/** Send one Telegram message. Never throws: every outcome is a
 *  status object, so signal saving can never fail on Telegram. */
async function sendTelegramMessage(text: string): Promise<TelegramStatus> {
  const { token, chatId, missing } = telegramConfig();
  if (missing.length) {
    return { configured: false, sent: false, reason: "not_configured", missing };
  }
  try {
    const response = await fetchWithTimeout(
      `https://api.telegram.org/bot${token}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId, text, disable_web_page_preview: true,
        }),
      },
      TELEGRAM_TIMEOUT_MS,
    );
    let ok = false;
    try {
      const data = await response.json() as Record<string, unknown>;
      ok = data?.ok === true;
    } catch { ok = false; }
    if (response.ok && ok) return { configured: true, sent: true };
    console.error("market-prices telegram send failed",
      { http_status: response.status });
    return { configured: true, sent: false, reason: "telegram_error",
      http_status: response.status };
  } catch {
    console.error("market-prices telegram send failed",
      { http_status: 0, error: "fetch_failed" });
    return { configured: true, sent: false, reason: "fetch_failed" };
  }
}

type TelegramLanguage = "en" | "de" | "fa";
function telegramLanguage(value: unknown): TelegramLanguage {
  const code = String(value || "").trim().toLowerCase().slice(0, 2);
  return code === "de" || code === "fa" ? code : "en";
}
const TELEGRAM_LOCALES: Record<TelegramLanguage, string> = {
  en: "en-GB", de: "de-DE", fa: "fa-AF-u-ca-gregory",
};

function telegramPrice(
  symbol: string,
  value: unknown,
  language: TelegramLanguage = "en",
): string {
  const n = num(value);
  if (n === null) return "—";
  const decimals = symbol === "EURUSD" ? 5 : 2;
  return n.toLocaleString(TELEGRAM_LOCALES[language], {
    minimumFractionDigits: decimals, maximumFractionDigits: decimals,
  });
}

function telegramTime(
  value: unknown,
  language: TelegramLanguage = "en",
): string | null {
  if (!value) return null;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return null;
  const berlin = new Intl.DateTimeFormat(TELEGRAM_LOCALES[language], {
    timeZone: "Europe/Berlin", day: "2-digit", month: "short",
    year: "numeric", hour: "2-digit", minute: "2-digit",
    hour12: false,
  }).format(date);
  return `${berlin} Europe/Berlin (${date.toISOString()} UTC)`;
}

/** Telegram text for a signal event: order type, entry, SL, TP,
 *  RR, confidence, status and the relevant times. Analysis only. */
export function formatTelegramSignalMessage(
  event: "new" | "triggered" | "tp" | "sl",
  signal: Record<string, unknown>,
  language: TelegramLanguage = "en",
): string {
  const symbol = String(signal.symbol || "");
  const copy = {
    en: {
      title: {
        new: "New SMC signal",
        triggered: "SMC signal triggered",
        tp: "SMC signal take profit hit",
        sl: "SMC signal stop loss hit",
      },
      long: "Long", short: "Short", entry: "Entry",
      stopLoss: "Stop loss", takeProfit: "Take profit",
      confidence: "Confidence", status: "Status",
      created: "Created", triggered: "Triggered", result: "Result",
      resultR: "Result R",
      footer: "Analysis only — not financial advice, no order was placed.",
    },
    de: {
      title: {
        new: "Neues SMC-Signal",
        triggered: "SMC-Signal ausgelöst",
        tp: "SMC-Signal: Take Profit erreicht",
        sl: "SMC-Signal: Stop Loss erreicht",
      },
      long: "Long", short: "Short", entry: "Einstieg",
      stopLoss: "Stop Loss", takeProfit: "Take Profit",
      confidence: "Konfidenz", status: "Status",
      created: "Erstellt", triggered: "Ausgelöst", result: "Ergebnis",
      resultR: "Ergebnis R",
      footer: "Nur Analyse — keine Finanzberatung, es wurde keine Order platziert.",
    },
    fa: {
      title: {
        new: "سیگنال جدید SMC",
        triggered: "سیگنال SMC فعال شد",
        tp: "سیگنال SMC: حد سود زده شد",
        sl: "سیگنال SMC: حد ضرر زده شد",
      },
      long: "خرید (Long)", short: "فروش (Short)", entry: "ورود",
      stopLoss: "حد ضرر", takeProfit: "حد سود",
      confidence: "اطمینان", status: "وضعیت",
      created: "ایجاد شد", triggered: "فعال شد", result: "نتیجه",
      resultR: "نتیجه R",
      footer: "فقط تحلیل است — مشاوره مالی نیست و هیچ سفارشی ثبت نشده است.",
    },
  }[language];
  const rr = num(signal.rr);
  const lines = [
    `FinJournal OS — ${copy.title[event]}`,
    `${symbol} M5 · ${String(signal.order_type || "")} · ${
      signal.direction === "up" ? copy.long : copy.short}`,
    `${copy.entry}: ${telegramPrice(symbol, signal.entry, language)}`,
    `${copy.stopLoss}: ${telegramPrice(symbol, signal.stop_loss, language)}`,
    `${copy.takeProfit}: ${telegramPrice(symbol, signal.take_profit, language)}`,
    `RR: ${rr !== null ? `1:${rr.toFixed(2)}` : "—"} · ${copy.confidence}: ${
      signal.confidence ?? "—"}/100 · ${copy.status}: ${String(signal.status || "")}`,
  ];
  const created = telegramTime(signal.created_at, language);
  if (created) lines.push(`${copy.created}: ${created}`);
  const triggered = telegramTime(signal.triggered_at, language);
  if (triggered && event !== "new") lines.push(`${copy.triggered}: ${triggered}`);
  if (event === "tp" || event === "sl") {
    const resultAt = telegramTime(signal.result_at, language);
    if (resultAt) lines.push(`${copy.result}: ${resultAt}`);
    const resultR = num(signal.result_r);
    if (resultR !== null) {
      lines.push(`${copy.resultR}: ${resultR > 0 ? "+" : ""}${resultR.toFixed(2)}R`);
    }
  }
  lines.push(copy.footer);
  return lines.join("\n");
}

/** Owner's saved UI language for Telegram alerts (v13.17.2).
 *  English before the SQL upgrade or on any lookup failure;
 *  cached briefly so a retry batch does not query per signal. */
let telegramLanguageCache: { at: number; language: TelegramLanguage } | null = null;
async function ownerTelegramLanguage(
  svc: ReturnType<typeof serviceClient>,
): Promise<TelegramLanguage> {
  if (telegramLanguageCache
    && Date.now() - telegramLanguageCache.at < 60_000) {
    return telegramLanguageCache.language;
  }
  let language: TelegramLanguage = "en";
  try {
    const { data, error } = await svc.from("profiles")
      .select("language").eq("role", "owner").limit(1).maybeSingle();
    if (!error && data) language = telegramLanguage(data.language);
  } catch { /* English fallback */ }
  telegramLanguageCache = { at: Date.now(), language };
  return language;
}

type TelegramSignalEvent = "new" | "triggered" | "tp" | "sl";

function isMissingRpcError(
  error: { code?: string; message?: string } | null,
  name: string,
): boolean {
  return error?.code === "PGRST202" || error?.code === "42883"
    || error?.code === "42P01"
    || new RegExp(name).test(error?.message || "");
}

/**
 * Send one signal Telegram alert exactly once (v13.15.3).
 * The (signal_id, event) row in market_signal_notifications is
 * claimed atomically before sending, so the browser, the
 * background evaluator and retries can never duplicate an alert:
 * whoever claims sends, everyone else sees already_notified.
 * A failed / not-configured attempt is recorded and retried by
 * the background evaluator (see retryPendingTelegramNotifications);
 * a claim abandoned for over 10 minutes (function died mid-send)
 * may be reclaimed. Telegram has no idempotency key, so a death
 * between Telegram accepting the message and recording the result
 * is the one unavoidable duplicate window — it is minutes wide,
 * not per-refresh. If the claim RPC is missing (Edge deployed
 * before upgrade-v13.15.3.sql) the alert still sends directly,
 * exactly like v13.15.1, and says so in the result.
 */
async function notifyTelegramSignalOnce(
  svc: ReturnType<typeof serviceClient>,
  event: TelegramSignalEvent,
  signal: Record<string, unknown> | null,
): Promise<TelegramStatus> {
  const { configured, missing } = telegramConfigured();
  if (!signal || typeof signal.id !== "string" || !signal.id) {
    return { configured, sent: false, reason: "no_signal", event,
      ...(configured ? {} : { missing }) };
  }
  const signalId = signal.id;
  const language = await ownerTelegramLanguage(svc);
  const { data: claim, error: claimError } = await svc.rpc(
    "claim_market_signal_notification",
    { p_signal_id: signalId, p_event: event },
  ).abortSignal(dbAbortSignal());
  if (claimError) {
    if (isMissingRpcError(claimError, "claim_market_signal_notification")) {
      const sent = await sendTelegramMessage(
        formatTelegramSignalMessage(event, signal, language));
      return { ...sent, claimed: false, event,
        reason: sent.sent
          ? "sent_without_claim_setup_required" : sent.reason };
    }
    return { configured, sent: false, reason: "claim_failed",
      claimed: false, event,
      ...(configured ? {} : { missing }) };
  }
  if (!(claim as Record<string, unknown> | null)?.claimed) {
    return { configured, sent: false, reason: "already_notified",
      claimed: false, event,
      ...(configured ? {} : { missing }) };
  }
  const status = await sendTelegramMessage(
    formatTelegramSignalMessage(event, signal, language));
  // Record the outcome so failures are retried and successes are
  // never resent. Best-effort: the send result stands either way.
  await svc.rpc("finish_market_signal_notification", {
    p_signal_id: signalId, p_event: event,
    p_status: status.sent ? "sent"
      : status.configured ? "failed" : "not_configured",
    p_http_status: status.http_status ?? null,
    p_error_code: status.sent ? null : (status.reason ?? "send_failed"),
  }).abortSignal(dbAbortSignal()).catch(() => null);
  return { ...status, claimed: true, event };
}

function telegramStatusResult(role: string): Record<string, unknown> {
  const { configured, missing } = telegramConfigured();
  return {
    ok: true, action: "telegram_status",
    telegram: {
      configured, missing,
      can_test: role === "owner" || role === "admin",
    },
  };
}

async function telegramTest(
  svc: ReturnType<typeof serviceClient>, callerId: string, role: string,
): Promise<Record<string, unknown>> {
  if (role !== "owner" && role !== "admin") {
    return signalError(403, "forbidden",
      "Only the owner or an admin can send a Telegram test message.");
  }
  const callerProfile = await loadProfile(svc, callerId).catch(() => null);
  const language = telegramLanguage(callerProfile?.language);
  const testText = {
    en: "FinJournal OS — Telegram test notification.\n"
      + "M5 XAUUSD/EURUSD SMC signal alerts (created, triggered, "
      + "TP, SL) will arrive here. Analysis only.",
    de: "FinJournal OS — Telegram-Testbenachrichtigung.\n"
      + "M5-XAUUSD/EURUSD-SMC-Signalwarnungen (erstellt, ausgelöst, "
      + "TP, SL) kommen hier an. Nur Analyse.",
    fa: "FinJournal OS — اعلان آزمایشی تلگرام.\n"
      + "هشدارهای سیگنال SMC در M5 برای XAUUSD/EURUSD (ایجاد، فعال‌شدن، "
      + "TP، SL) اینجا می‌رسند. فقط تحلیل است.",
  }[language];
  const telegram = await sendTelegramMessage(testText);
  await writeAudit(svc, callerId, "market_telegram_test", {
    configured: telegram.configured, sent: telegram.sent,
    reason: telegram.reason ?? null,
  });
  return { ok: true, action: "telegram_test", telegram };
}


function signalError(status: number, code: string, message: string) {
  return { __status: status, __code: code, __message: message };
}
function signalSetupError(error: { code?: string; message?: string } | null) {
  const missing = error?.code === "PGRST202" || error?.code === "42883"
    || error?.code === "42P01"
    || /market_signal|market_notification|market_push|upsert_market_signal|update_market_signal/.test(error?.message || "");
  return missing
    ? signalError(503, "signals_setup_required",
      "Run upgrade-v13.15.3.sql in the Supabase SQL Editor (after the earlier Market upgrades), then try again.")
    : signalError(500, "signals_failed",
      "The signal request failed. Please try again.");
}
function cleanSignalTime(value: unknown, nowMs: number): string | null {
  if (value === null || value === undefined || value === "") return null;
  const ms = Date.parse(String(value));
  if (!Number.isFinite(ms)) return null;
  if (ms > nowMs + 5 * 60_000 || ms < nowMs - 366 * 86_400_000) return null;
  return new Date(ms).toISOString();
}

/** Validate a client-built signal record; returns the clean row
 *  for upsert_market_signal or an error object. Exported for tests. */
export function validateSignalRecord(
  raw: unknown, nowMs: number,
): Record<string, unknown> | { error: string } {
  const s = (raw ?? {}) as Record<string, unknown>;
  const symbol = typeof s.symbol === "string" ? s.symbol.toUpperCase() : "";
  const timeframe = typeof s.timeframe === "string"
    ? s.timeframe.toUpperCase() : "";
  const environment = typeof s.environment === "string"
    ? s.environment.toLowerCase() : "demo";
  const direction = s.direction === "up" || s.direction === "down"
    ? s.direction : "";
  const orderType = SIGNAL_ORDER_TYPES.includes(String(s.order_type))
    ? String(s.order_type) : "";
  if (!SYMBOLS.some((d) => d.symbol === symbol)) {
    return { error: "Signal symbol must be XAUUSD or EURUSD." };
  }
  if (timeframe !== SIGNAL_TIMEFRAME) {
    return { error: "Signals are M5 only; other timeframes are analysis only." };
  }
  if (environment !== "demo" && environment !== "live") {
    return { error: "Signal environment must be demo or live." };
  }
  if (!direction || !orderType) {
    return { error: "Signal direction/order type is invalid." };
  }
  const long = direction === "up";
  if (long !== orderType.includes("Buy")) {
    return { error: "Order type does not match the direction." };
  }
  const entry = plausiblePrice(symbol, s.entry);
  const stop = plausiblePrice(symbol, s.stop_loss);
  const target = plausiblePrice(symbol, s.take_profit);
  const priceAt = plausiblePrice(symbol, s.current_price_at_signal);
  if (entry === null || stop === null || target === null || priceAt === null) {
    return { error: "Signal prices are outside the sane range." };
  }
  if (long ? !(stop < entry && target > entry)
           : !(stop > entry && target < entry)) {
    return { error: "Stop loss / take profit are on the wrong side of entry." };
  }
  const zoneTop = s.entry_zone_top === null || s.entry_zone_top === undefined
    ? null : plausiblePrice(symbol, s.entry_zone_top);
  const zoneBottom = s.entry_zone_bottom === null
      || s.entry_zone_bottom === undefined
    ? null : plausiblePrice(symbol, s.entry_zone_bottom);
  if (zoneTop === null || zoneBottom === null || zoneTop < zoneBottom
      || entry < zoneBottom || entry > zoneTop) {
    return { error: "Signal entry must sit inside its FVG/OB entry zone." };
  }
  const risk = Math.abs(entry - stop);
  // RR recomputed from prices; minimum 1:3 (strict M5), sanity cap 20.
  const rr = Math.abs(target - entry) / risk;
  if (!(rr >= SIGNAL_MIN_RR - 1e-9 && rr <= 20)) {
    return { error: "Signal RR must be at least 1:3." };
  }
  const confidence = Math.round(Number(s.confidence));
  if (!Number.isFinite(confidence)
      || confidence < SIGNAL_MIN_CONFIDENCE || confidence > 100) {
    return { error: `Signal confidence must be ${SIGNAL_MIN_CONFIDENCE}-100.` };
  }
  // Quality attestation from the SMC engine, re-checked here and
  // stripped before insert (not a database column): kill zone, HTF
  // alignment, sweep, displacement and FVG/OB are all required.
  const quality = (s.quality ?? {}) as Record<string, unknown>;
  if (quality.kill_zone !== true || quality.htf_aligned !== true
      || quality.sweep !== true || quality.displacement !== true
      || quality.fvg_or_ob !== true) {
    return { error: "Signal quality gate failed: kill zone, HTF alignment, sweep, displacement and FVG/OB are all required." };
  }
  const reasons = Array.isArray(s.reasons)
    ? s.reasons.filter((r) => typeof r === "string")
      .map((r) => String(r).slice(0, 300)).slice(0, 20)
    : [];
  const dedupeKey = typeof s.dedupe_key === "string"
    ? s.dedupe_key.trim() : "";
  if (!dedupeKey || dedupeKey.length > 300) {
    return { error: "Signal dedupe key is missing." };
  }
  const market = orderType.startsWith("Market");
  const status = market ? "Active" : "Pending";
  if (s.status !== undefined && s.status !== status) {
    return { error: "Signal status does not match its order type." };
  }
  const createdAt = cleanSignalTime(s.created_at, nowMs)
    || new Date(nowMs).toISOString();
  if (Date.parse(createdAt) < nowMs - 7 * 86_400_000) {
    return { error: "Signal is too old to record." };
  }
  return {
    environment, symbol, timeframe, direction, order_type: orderType,
    entry, entry_zone_top: zoneTop, entry_zone_bottom: zoneBottom,
    stop_loss: stop, take_profit: target,
    rr: Math.round(rr * 10000) / 10000, confidence, reasons,
    invalidation: typeof s.invalidation === "string"
      ? s.invalidation.slice(0, 500) : null,
    current_price_at_signal: priceAt, status, created_at: createdAt,
    triggered_at: market ? createdAt : null,
    dedupe_key: dedupeKey, source: "smc_robot",
  };
}

async function listSignals(
  svc: ReturnType<typeof serviceClient>, body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const limitRaw = Math.floor(Number(body.limit));
  const limit = Number.isFinite(limitRaw)
    ? Math.max(1, Math.min(200, limitRaw)) : 100;
  let query = svc.from("market_signals").select("*")
    .order("created_at", { ascending: false }).limit(limit);
  const symbol = typeof body.symbol === "string"
    ? body.symbol.toUpperCase() : "";
  const timeframe = typeof body.timeframe === "string"
    ? body.timeframe.toUpperCase() : "";
  const environment = typeof body.environment === "string"
    ? body.environment.toLowerCase() : "";
  if (symbol) {
    if (!SYMBOLS.some((d) => d.symbol === symbol)) {
      return signalError(400, "invalid_symbol", "Symbol must be XAUUSD or EURUSD.");
    }
    query = query.eq("symbol", symbol);
  }
  if (timeframe) {
    if (timeframe !== SIGNAL_TIMEFRAME) {
      return signalError(400, "invalid_timeframe",
        "Signals are M5 only.");
    }
    query = query.eq("timeframe", timeframe);
  }
  if (environment === "demo" || environment === "live") {
    query = query.eq("environment", environment);
  }
  if (typeof body.status === "string" && body.status) {
    if (!SIGNAL_STATUSES.includes(body.status)) {
      return signalError(400, "invalid_status", "Unknown signal status.");
    }
    query = query.eq("status", body.status);
  }
  if (typeof body.order_type === "string" && body.order_type) {
    if (!SIGNAL_ORDER_TYPES.includes(body.order_type)) {
      return signalError(400, "invalid_order_type", "Unknown order type.");
    }
    query = query.eq("order_type", body.order_type);
  }
  const { data, error } = await query.abortSignal(dbAbortSignal());
  if (error) return signalSetupError(error);
  return { ok: true, action: "signals", signals: data ?? [] };
}

/**
 * Persist one already-validated strict signal record (shared by
 * the browser record_signal action and the background evaluator):
 * cooldown / one-open suppression, dedupe upsert, exactly-once
 * Telegram "new" alert. callerId is null for background runs
 * (no user actor to audit; the run log is the record).
 */
async function persistSignalRecord(
  svc: ReturnType<typeof serviceClient>,
  checked: Record<string, unknown>,
  callerId: string | null,
): Promise<Record<string, unknown>> {
  const { configured, missing } = telegramConfigured();
  const telegramOff = (reason: string): TelegramStatus => ({
    configured, sent: false, reason,
    ...(configured ? {} : { missing }),
  });
  // Cooldown / de-duplication (strict M5): one open signal per
  // environment/symbol/direction, and no new signal for that
  // symbol/direction within 2 hours of the previous one. The same
  // dedupe_key falls through to the upsert, which returns the
  // existing row unchanged (created=false, no repeat Telegram).
  const { data: recent, error: recentError } = await svc
    .from("market_signals").select("*")
    .eq("environment", String(checked.environment))
    .eq("symbol", String(checked.symbol))
    .eq("timeframe", SIGNAL_TIMEFRAME)
    .eq("direction", String(checked.direction))
    .order("created_at", { ascending: false }).limit(20)
    .abortSignal(dbAbortSignal());
  if (recentError) return signalSetupError(recentError);
  const nowMs = Date.now();
  for (const other of (recent ?? []) as Record<string, unknown>[]) {
    if (other.dedupe_key === checked.dedupe_key) continue;
    const open = other.status === "Pending" || other.status === "Active";
    const createdMs = Date.parse(String(other.created_at || ""));
    const cooling = Number.isFinite(createdMs)
      && nowMs - createdMs < SIGNAL_COOLDOWN_MS;
    if (open || cooling) {
      return { created: false, suppressed: true,
        reason: open ? "open-signal" : "cooldown-2h",
        signal: other, telegram: telegramOff("suppressed") };
    }
  }
  const { data, error } = await svc.rpc("upsert_market_signal", {
    p_signal: checked,
  }).abortSignal(dbAbortSignal());
  if (error) {
    // Partial unique index race: another open signal won. Suppress
    // gracefully instead of failing the recording browser.
    if (error.code === "23505"
        || /market_signals_one_open/.test(error.message || "")) {
      return { created: false, suppressed: true,
        reason: "open-signal", signal: null,
        telegram: telegramOff("suppressed") };
    }
    return signalSetupError(error);
  }
  const result = (data ?? {}) as Record<string, unknown>;
  const saved = (result.signal ?? null) as Record<string, unknown> | null;
  let telegram: TelegramStatus;
  if (result.created) {
    if (callerId) {
      await writeAudit(svc, callerId, "market_signal_recorded", {
        symbol: checked.symbol, timeframe: checked.timeframe,
        order_type: checked.order_type, confidence: checked.confidence,
        rr: checked.rr,
      });
    }
    // Best-effort + exactly once: Telegram failure never fails
    // the saved signal, and a duplicate record never resends.
    telegram = await notifyTelegramSignalOnce(svc, "new", saved);
  } else {
    telegram = telegramOff("duplicate");
  }
  return { created: Boolean(result.created), signal: saved, telegram };
}

async function recordSignal(
  svc: ReturnType<typeof serviceClient>, callerId: string, body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const checked = validateSignalRecord(body.signal, Date.now());
  if ("error" in checked) {
    return signalError(400, "invalid_signal", String(checked.error));
  }
  const result = await persistSignalRecord(svc, checked, callerId);
  if (typeof result.__status === "number") return result;
  return { ok: true, action: "record_signal", ...result };
}

async function updateSignal(
  svc: ReturnType<typeof serviceClient>, body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const id = typeof body.id === "string" ? body.id : "";
  const status = typeof body.status === "string" ? body.status : "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return signalError(400, "invalid_signal", "Signal id is invalid.");
  }
  if (!SIGNAL_STATUSES.includes(status) || status === "Pending") {
    return signalError(400, "invalid_status", "Unknown signal status.");
  }
  const { data: existing, error: readError } = await svc
    .from("market_signals").select("*").eq("id", id).maybeSingle()
    .abortSignal(dbAbortSignal());
  if (readError) return signalSetupError(readError);
  if (!existing) return signalError(404, "signal_not_found", "Signal not found.");
  const current = String(existing.status);
  if (SIGNAL_TERMINAL.includes(current) || current === status) {
    const { configured, missing } = telegramConfigured();
    return { ok: true, action: "signal_update", changed: false,
      signal: existing,
      telegram: { configured, sent: false, reason: "unchanged",
        ...(configured ? {} : { missing }) } };
  }
  if (current === "Active" && status === "Pending") {
    return signalError(400, "invalid_transition",
      "Signals only move forward.");
  }
  const nowMs = Date.now();
  const createdMs = Date.parse(String(existing.created_at));
  const triggeredAt = cleanSignalTime(body.triggered_at, nowMs);
  const resultAt = cleanSignalTime(body.result_at, nowMs);
  for (const at of [triggeredAt, resultAt]) {
    if (at && Date.parse(at) < createdMs - 60_000) {
      return signalError(400, "invalid_signal_time",
        "Signal times cannot be before the signal was created.");
    }
  }
  let resultPrice: number | null = null;
  let resultR: number | null = null;
  if (SIGNAL_TERMINAL.includes(status)) {
    resultPrice = plausiblePrice(String(existing.symbol), body.result_price);
    if (resultPrice === null) {
      return signalError(400, "invalid_signal",
        "Result price is outside the sane range.");
    }
    resultR = num(body.result_r);
    if (resultR !== null && (resultR < -2 || resultR > 20)) {
      return signalError(400, "invalid_signal", "Result R is invalid.");
    }
    if (status === "TP" && resultR === null) resultR = num(existing.rr);
    if (status === "SL") resultR = -1;
  }
  const applied = await applySignalTransition(svc, existing, status, {
    triggeredAt, resultAt, resultPrice, resultR,
  });
  if (typeof applied.__status === "number") return applied;
  return { ok: true, action: "signal_update", ...applied };
}

/**
 * Apply one forward status transition (shared by the browser
 * signal_update action and the background evaluator) and send the
 * Telegram alerts for it exactly once. Events: a Pending signal
 * that triggers (including triggering and hitting TP/SL in the
 * same candle/quote) sends "triggered" first, then "tp"/"sl";
 * Expired/Invalidated stay in-app only. A Market signal is born
 * Active, so its "new" alert is its trigger alert (no separate
 * "triggered" message). Best-effort: a Telegram failure never
 * fails the saved transition; the claim row is retried by the
 * background evaluator.
 */
async function applySignalTransition(
  svc: ReturnType<typeof serviceClient>,
  existing: Record<string, unknown>,
  status: string,
  times: {
    triggeredAt: string | null; resultAt: string | null;
    resultPrice: number | null; resultR: number | null;
  },
): Promise<Record<string, unknown>> {
  const nowIso = new Date().toISOString();
  const { data, error } = await svc.rpc("update_market_signal_status", {
    p_id: existing.id, p_status: status,
    p_triggered_at: times.triggeredAt
      || (status === "Active" ? nowIso : null),
    p_result_at: SIGNAL_TERMINAL.includes(status)
      ? (times.resultAt || nowIso) : null,
    p_result_price: times.resultPrice, p_result_r: times.resultR,
  }).abortSignal(dbAbortSignal());
  if (error) return signalSetupError(error);
  const result = (data ?? {}) as Record<string, unknown>;
  const saved = (result.signal ?? null) as Record<string, unknown> | null;
  const events: TelegramSignalEvent[] = [];
  if (result.changed && saved) {
    if (existing.status === "Pending" && !existing.triggered_at
        && saved.triggered_at
        && status !== "Expired" && status !== "Invalidated") {
      events.push("triggered");
    }
    if (status === "TP") events.push("tp");
    if (status === "SL") events.push("sl");
  }
  const telegrams: TelegramStatus[] = [];
  for (const event of events) {
    telegrams.push(await notifyTelegramSignalOnce(svc, event, saved));
  }
  const { configured, missing } = telegramConfigured();
  const telegram: TelegramStatus = telegrams.length
    ? telegrams[telegrams.length - 1]
    : { configured, sent: false,
        reason: result.changed ? "not_notified" : "unchanged",
        ...(configured ? {} : { missing }) };
  return { changed: Boolean(result.changed), signal: saved,
    telegram, telegrams, events };
}

const DEFAULT_NOTIFICATION_PREFS = {
  in_app_enabled: true, browser_enabled: false,
  symbols: ["XAUUSD", "EURUSD"], min_confidence: 0,
};

async function notificationPrefs(
  svc: ReturnType<typeof serviceClient>, callerId: string, body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (body.prefs !== undefined) {
    const raw = (body.prefs ?? {}) as Record<string, unknown>;
    const symbols = Array.isArray(raw.symbols)
      ? [...new Set(raw.symbols.map((x) => String(x).toUpperCase())
        .filter((x) => x === "XAUUSD" || x === "EURUSD"))]
      : DEFAULT_NOTIFICATION_PREFS.symbols;
    const minConfidence = Math.round(Number(raw.min_confidence ?? 0));
    if (!Number.isFinite(minConfidence)
        || minConfidence < 0 || minConfidence > 100) {
      return signalError(400, "invalid_prefs",
        "Minimum confidence must be 0-100.");
    }
    const prefs = {
      user_id: callerId,
      in_app_enabled: raw.in_app_enabled !== false,
      browser_enabled: raw.browser_enabled === true,
      symbols, min_confidence: minConfidence,
    };
    const { data, error } = await svc.from("market_notification_prefs")
      .upsert(prefs, { onConflict: "user_id" }).select("*").single()
      .abortSignal(dbAbortSignal());
    if (error) return signalSetupError(error);
    return { ok: true, action: "notification_prefs", prefs: data };
  }
  const { data, error } = await svc.from("market_notification_prefs")
    .select("*").eq("user_id", callerId).maybeSingle()
    .abortSignal(dbAbortSignal());
  if (error) return signalSetupError(error);
  return { ok: true, action: "notification_prefs",
    prefs: data ?? { user_id: callerId, ...DEFAULT_NOTIFICATION_PREFS } };
}

async function pushSubscription(
  svc: ReturnType<typeof serviceClient>, callerId: string, body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (typeof body.unsubscribe_endpoint === "string"
      && body.unsubscribe_endpoint) {
    const { error } = await svc.from("market_push_subscriptions").delete()
      .eq("user_id", callerId).eq("endpoint", body.unsubscribe_endpoint)
      .abortSignal(dbAbortSignal());
    if (error) return signalSetupError(error);
    return { ok: true, action: "push_subscription", subscribed: false };
  }
  const sub = (body.subscription ?? {}) as Record<string, unknown>;
  const keys = (sub.keys ?? {}) as Record<string, unknown>;
  const endpoint = typeof sub.endpoint === "string" ? sub.endpoint : "";
  const p256dh = typeof keys.p256dh === "string" ? keys.p256dh : "";
  const auth = typeof keys.auth === "string" ? keys.auth : "";
  let endpointOk = false;
  try {
    endpointOk = new URL(endpoint).protocol === "https:"
      && endpoint.length <= 2000;
  } catch { endpointOk = false; }
  if (!endpointOk || !p256dh || p256dh.length > 500
      || !auth || auth.length > 500) {
    return signalError(400, "invalid_subscription",
      "Push subscription is invalid.");
  }
  const { error } = await svc.from("market_push_subscriptions").upsert({
    user_id: callerId, endpoint, p256dh, auth,
    user_agent: typeof body.user_agent === "string"
      ? body.user_agent.slice(0, 300) : null,
  }, { onConflict: "user_id,endpoint" }).abortSignal(dbAbortSignal());
  if (error) return signalSetupError(error);
  return { ok: true, action: "push_subscription", subscribed: true };
}


// ---- Background evaluator (v13.15.3) ----
// pg_cron (every minute) -> pg_net -> this action, so strict M5
// signals are collected, recorded, followed to TP/SL/Expired/
// Invalidated and sent to Telegram with the app closed. The only
// credential on that path is the internal MARKET_CRON_SECRET:
// pg_net reads its copy from Supabase Vault at call time (the SQL
// contains only the Vault secret NAME), this function reads its
// copy from Edge Function secrets, and the comparison is
// constant-time. No service-role key is ever sent over HTTP: the
// function uses its own injected service client internally, as
// every action here does. Verify JWT is OFF for market-prices
// ONLY in the Dashboard: the project's publishable key
// (sb_publishable_...) is not a JWT, so the platform Verify JWT
// check would reject pg_net's call before this code runs. This
// function therefore applies the internal-secret / approved-user
// gate itself (see the handler below: getCaller verifies the
// signed-in user's token; background_evaluate needs the exact
// internal secret or an owner/admin login). Every other Edge
// Function keeps Verify JWT ON.

export const MARKET_CRON_SECRET_HEADER = "x-market-cron-secret";
export const MARKET_CRON_SECRET_MIN_LENGTH = 16;
export const MARKET_BACKGROUND_SCHEDULE = "* * * * *";

/** Constant-time string comparison (no early exit on mismatch;
 *  length difference is folded into the result). */
export function constantTimeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  const len = Math.max(ea.length, eb.length);
  for (let i = 0; i < len; i++) {
    diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  }
  return diff === 0;
}

function cronSecretValue(): string {
  return (Deno.env.get("MARKET_CRON_SECRET") ?? "").trim();
}

/** Configured = present and long enough. Names/booleans only ever
 *  leave this function; the value never does. */
export function cronSecretConfigured(): boolean {
  return cronSecretValue().length >= MARKET_CRON_SECRET_MIN_LENGTH;
}

/** True only when the request carries the exact internal secret. */
export function cronSecretMatches(req: Request): boolean {
  const expected = cronSecretValue();
  const provided = req.headers.get(MARKET_CRON_SECRET_HEADER) ?? "";
  return expected.length >= MARKET_CRON_SECRET_MIN_LENGTH
    && provided.length > 0
    && constantTimeEqual(provided, expected);
}

function backgroundSetupError(
  error: { code?: string; message?: string } | null,
) {
  const missing = isMissingRpcError(error, "market_background")
    || /market_background_runs/.test(error?.message || "");
  return missing
    ? signalError(503, "background_setup_required",
      "Run upgrade-v13.15.3.sql then upgrade-v13.15.3.sql in the Supabase SQL Editor, then try again.")
    : signalError(500, "background_failed",
      "The background evaluator request failed. Please try again.");
}

/** Retry Telegram alerts whose claim row is failed / not yet
 *  configured / abandoned. Runs at the start of every background
 *  run, so a transient Telegram outage delays an alert by about
 *  a minute instead of losing it. Exactly-once is preserved by
 *  the claim RPC inside notifyTelegramSignalOnce. */
async function retryPendingTelegramNotifications(
  svc: ReturnType<typeof serviceClient>,
): Promise<Record<string, unknown>> {
  const { data, error } = await svc.rpc(
    "list_pending_market_signal_notifications", { p_limit: 10 },
  ).abortSignal(dbAbortSignal());
  if (error) {
    return { retried: 0, sent: 0, failed: 0,
      setup_required: isMissingRpcError(
        error, "list_pending_market_signal_notifications") };
  }
  const rows = Array.isArray(data) ? data as Record<string, unknown>[] : [];
  let sent = 0;
  let failed = 0;
  for (const row of rows) {
    const event = String(row.event || "") as TelegramSignalEvent;
    if (!["new", "triggered", "tp", "sl"].includes(event)) continue;
    const signal = (row.signal ?? null) as Record<string, unknown> | null;
    if (!signal) continue;
    const status = await notifyTelegramSignalOnce(svc, event, signal);
    if (status.sent) sent++;
    else if (status.reason !== "already_notified") failed++;
  }
  return { retried: rows.length, sent, failed };
}

function telegramFailed(status: unknown): boolean {
  const t = (status ?? {}) as TelegramStatus;
  return !t.sent
    && t.reason !== "already_notified"
    && t.reason !== "duplicate"
    && t.reason !== "suppressed"
    && t.reason !== "unchanged"
    && t.reason !== "not_notified";
}

/**
 * One background run: claim (overlap-proof), retry pending
 * Telegram alerts, collect fresh XAUUSD/EURUSD snapshots into the
 * rolling latest-300 candles, evaluate every open M5 signal
 * (triggered/TP/SL/Expired/Invalidated), then analyse M5 with
 * H4 HTF bias and record a new strict setup when one passes.
 * Always answers HTTP 200 once claimed (status/error live in the
 * run log + response), so pg_net/cron see a completed invocation
 * and the Market UI shows the real outcome.
 */
async function runBackgroundEvaluation(
  svc: ReturnType<typeof serviceClient>, trigger: "cron" | "manual",
): Promise<Record<string, unknown>> {
  const { data: claimData, error: claimError } = await svc.rpc(
    "claim_market_background_run", { p_trigger: trigger },
  ).abortSignal(dbAbortSignal());
  if (claimError) return backgroundSetupError(claimError);
  const claim = (claimData ?? {}) as Record<string, unknown>;
  if (!claim.claimed) {
    return { ok: true, action: "background_evaluate", skipped: true,
      reason: "already_running", trigger,
      run: claim.run ?? null,
      background: backgroundEvaluatorSummary(claim.run ?? null) };
  }
  const run = (claim.run ?? {}) as Record<string, unknown>;
  const runId = String(run.id || "");
  const details: Record<string, unknown> = {
    trigger, symbols: {}, created: [], transitions: [],
    suppressed: [], telegram: [], errors: [],
  };
  const errors = details.errors as Record<string, unknown>[];
  const telegramLog = details.telegram as Record<string, unknown>[];
  let status: "success" | "partial" | "error" = "success";
  let errorCode: string | null = null;
  const markPartial = () => { if (status === "success") status = "partial"; };

  try {
    const retries = await retryPendingTelegramNotifications(svc);
    details.notification_retries = retries;
    if (Number(retries.failed || 0) > 0) markPartial();

    const { config, missing, invalidEnv } = readConfig();
    if (!config) {
      status = "error";
      errorCode = invalidEnv
        ? "ig_invalid_environment" : "ig_not_configured";
      details.missing = missing;
      errors.push({ code: errorCode, missing });
    } else {
      details.environment = config.env;
      // Fresh collect (not the browser snapshot cache): one IG
      // snapshot for both symbols, merged into all six timeframes
      // and pruned to the rolling latest 300 by the RPC.
      const snapshot = await fetchSnapshot(config, svc);
      details.fetched_at = snapshot.fetched_at ?? null;
      details.candle_store = snapshot.candle_store ?? null;
      const quotes = Array.isArray(snapshot.quotes)
        ? snapshot.quotes as Quote[] : [];
      const quoteBySymbol = new Map(quotes.map((q) => [q.symbol, q]));
      details.quotes = quotes.map((q) => ({
        symbol: q.symbol, mid: q.mid ?? null,
        price_source: q.price_source ?? null,
      }));
      const candleStore = (snapshot.candle_store ?? {}) as
        Record<string, unknown>;
      if (!candleStore.stored
          && quotes.some((q) => plausiblePrice(q.symbol, q.mid) !== null)) {
        markPartial();
        errors.push({ code: "candle_store_failed" });
      }

      let anyQuote = false;
      for (const def of SYMBOLS) {
        const sym: Record<string, unknown> = {};
        (details.symbols as Record<string, unknown>)[def.symbol] = sym;
        try {
          const quote = quoteBySymbol.get(def.symbol);
          const mid = plausiblePrice(def.symbol, quote?.mid);
          const spread = num(quote?.spread) ?? 0;
          sym.mid = mid;
          sym.price_source = quote?.price_source ?? null;
          if (mid !== null) anyQuote = true;
          else {
            markPartial();
            errors.push({ symbol: def.symbol, code: "no_live_quote" });
          }
          const m5 = await readOwnCandles(
            svc, config.env, def.symbol, SIGNAL_TIMEFRAME,
            MAX_CANDLE_POINTS);
          const h4 = await readOwnCandles(
            svc, config.env, def.symbol, "H4", MAX_CANDLE_POINTS);
          sym.candles = { M5: m5.length, H4: h4.length };

          // 1) Follow open signals first (same pessimistic rules
          // as the browser): triggered / TP / SL / Expired /
          // Invalidated, Telegram exactly once per event.
          const { data: open, error: openError } = await svc
            .from("market_signals").select("*")
            .eq("environment", config.env)
            .eq("symbol", def.symbol)
            .eq("timeframe", SIGNAL_TIMEFRAME)
            .in("status", ["Pending", "Active"])
            .order("created_at", { ascending: true }).limit(20)
            .abortSignal(dbAbortSignal());
          if (openError) throw openError;
          for (const signal of (open ?? []) as
              Record<string, unknown>[]) {
            const evaluated = evaluateSignal(signal, m5, {
              now: new Date(), currentPrice: mid,
            });
            if (!evaluated.changed) continue;
            const next = evaluated.signal as Record<string, unknown>;
            const applied = await applySignalTransition(
              svc, signal, String(next.status), {
                triggeredAt: (next.triggered_at as string) ?? null,
                resultAt: (next.result_at as string) ?? null,
                resultPrice: num(next.result_price),
                resultR: num(next.result_r),
              });
            if (typeof applied.__status === "number") {
              markPartial();
              errors.push({ symbol: def.symbol,
                code: "signal_transition_failed",
                signal_id: signal.id });
              continue;
            }
            (details.transitions as Record<string, unknown>[]).push({
              symbol: def.symbol, signal_id: signal.id,
              from: signal.status, to: next.status,
              event: evaluated.event, changed: applied.changed,
            });
            for (const t of (applied.telegrams as TelegramStatus[])) {
              telegramLog.push({ symbol: def.symbol,
                signal_id: signal.id, event: t.event,
                sent: t.sent, reason: t.reason ?? null });
              if (telegramFailed(t)) markPartial();
            }
          }

          // 2) Analyse M5 (H4 HTF bias, like the browser) and
          // record a new setup only when the full strict gate
          // passes. buildSignalRecord + validateSignalRecord +
          // cooldown/one-open are the same checks as record_signal.
          if (mid !== null) {
            const analysis = analyzeSmc(m5, {
              htfCandles: h4, spread, decimals: def.decimals,
              timeframe: SIGNAL_TIMEFRAME, symbol: def.symbol,
            });
            const sig = analysis.signal as
              Record<string, unknown> | null;
            sym.analysis = {
              ready: Boolean(analysis.ready),
              state: sig?.state ?? null,
              direction: sig?.direction ?? null,
              confidence: sig?.confidence ?? null,
              recordable: Boolean(sig?.recordable),
              quality_failures: sig?.qualityFailures ?? [],
            };
            const record = buildSignalRecord(sig, {
              symbol: def.symbol, timeframe: SIGNAL_TIMEFRAME,
              currentPrice: mid, now: new Date(),
              environment: config.env, spread,
            });
            if (record) {
              const checked = validateSignalRecord(record, Date.now());
              if ("error" in checked) {
                markPartial();
                errors.push({ symbol: def.symbol,
                  code: "signal_record_rejected",
                  message: String(checked.error) });
              } else {
                const persisted = await persistSignalRecord(
                  svc, checked, null);
                if (typeof persisted.__status === "number") {
                  markPartial();
                  errors.push({ symbol: def.symbol,
                    code: "signal_record_failed" });
                } else if (persisted.created) {
                  const saved = (persisted.signal ?? {}) as
                    Record<string, unknown>;
                  (details.created as Record<string, unknown>[]).push({
                    symbol: def.symbol, signal_id: saved.id ?? null,
                    order_type: saved.order_type ?? null,
                    status: saved.status ?? null,
                  });
                  const t = persisted.telegram as TelegramStatus;
                  telegramLog.push({ symbol: def.symbol,
                    signal_id: saved.id ?? null, event: "new",
                    sent: t?.sent ?? false,
                    reason: t?.reason ?? null });
                  if (telegramFailed(t)) markPartial();
                } else if (persisted.suppressed) {
                  (details.suppressed as Record<string, unknown>[])
                    .push({ symbol: def.symbol,
                      reason: persisted.reason ?? null });
                }
              }
            }
          }
        } catch (err) {
          markPartial();
          errors.push({ symbol: def.symbol,
            code: err instanceof IgError ? err.code
              : "symbol_evaluation_failed" });
        }
      }
      if (!anyQuote) {
        status = "error";
        errorCode = "no_live_quotes";
      }
    }
  } catch (err) {
    status = "error";
    errorCode = err instanceof IgError ? err.code : "background_failed";
    errors.push({ code: errorCode });
  }

  let finishedData: unknown = null;
  let finishError: unknown = null;
  try {
    const finishedResult = await svc.rpc(
      "finish_market_background_run", {
        p_run_id: runId, p_status: status,
        p_details: details, p_error_code: errorCode,
      },
    ).abortSignal(dbAbortSignal());
    finishedData = finishedResult.data;
    finishError = finishedResult.error;
  } catch (err) {
    finishError = err;
  }
  const finished = ((finishedData as Record<string, unknown> | null)
    ?.run ?? null) as Record<string, unknown> | null;
  const finalRun = finished ?? {
    ...run, status, finished_at: new Date().toISOString(),
    error_code: errorCode, details,
    ...(finishError ? { finish_recorded: false } : {}),
  };
  return { ok: true, action: "background_evaluate", skipped: false,
    trigger, run: finalRun, status, error_code: errorCode,
    details,
    background: backgroundEvaluatorSummary(finalRun),
    telegram: telegramConfigured(),
    cron_secret_configured: cronSecretConfigured() };
}

/** Last background check for the Market UI (approved users). */
async function backgroundStatus(
  svc: ReturnType<typeof serviceClient>, role: string,
): Promise<Record<string, unknown>> {
  const base = {
    schedule: MARKET_BACKGROUND_SCHEDULE,
    cron_secret_configured: cronSecretConfigured(),
    cron_secret_name: "MARKET_CRON_SECRET",
    vault_secret_name: "market_cron_secret",
    telegram: telegramConfigured(),
    can_run_manual: role === "owner" || role === "admin",
  };
  const { data, error } = await svc.from("market_background_runs")
    .select("*").order("started_at", { ascending: false }).limit(1)
    .abortSignal(dbAbortSignal());
  if (error) {
    return { ok: true, action: "background_status",
      background: { ...base, setup_required: true,
        message: "Run upgrade-v13.15.3.sql then upgrade-v13.15.3.sql "
          + "in the Supabase SQL Editor and finish the background "
          + "evaluator setup (BACKGROUND-EVALUATOR-SETUP-v13.15.3.md).",
        last_run: null, last_success_at: null,
        summary: backgroundEvaluatorSummary(null) } };
  }
  const lastRun = ((data ?? [])[0] ?? null) as
    Record<string, unknown> | null;
  let lastSuccessAt: unknown = null;
  try {
    const { data: successRows } = await svc.from("market_background_runs")
      .select("finished_at").in("status", ["success", "partial"])
      .order("started_at", { ascending: false }).limit(1)
      .abortSignal(dbAbortSignal());
    lastSuccessAt = ((successRows ?? [])[0] as
      Record<string, unknown> | undefined)?.finished_at ?? null;
  } catch { /* last run above is the essential status */ }
  return { ok: true, action: "background_status",
    background: { ...base, setup_required: false,
      last_run: lastRun, last_success_at: lastSuccessAt,
      summary: backgroundEvaluatorSummary(lastRun) } };
}

Deno.serve(async (req: Request) => {
  const preflight = handleOptions(req);
  if (preflight) return preflight;
  if (req.method !== "POST") {
    return errorJson(req, 405, "method_not_allowed");
  }

  try {
    const svc = serviceClient();
    // Bounded body: the largest legitimate request is a 5,000
    // candle history-import batch, far under this cap.
    const contentLength = Number(req.headers.get("content-length") || 0);
    if (contentLength > 5_000_000) {
      return errorJson(req, 413, "payload_too_large",
        "Request body is too large.");
    }
    const body = await readJson(req);
    const action = typeof body?.action === "string" ? body.action : "snapshot";
    const BACKGROUND_ACTIONS = ["background_evaluate", "collect_evaluate"];
    // Background evaluator (v13.15.3): the internal secret bypasses
    // the user JWT gate for this one action only, and only on a
    // constant-time match. A wrong secret header is rejected
    // outright (rate-limited, generic 401, nothing logged about
    // the value); no header at all falls through to the approved-
    // user gate below, where only owner/admin may run it manually.
    if (BACKGROUND_ACTIONS.includes(action)
        && req.headers.has(MARKET_CRON_SECRET_HEADER)) {
      if (!cronSecretMatches(req)) {
        if (!rateLimitOk("market-background-auth-fail", 10, 60_000)) {
          return errorJson(req, 429, "rate_limited",
            "Too many requests. Please wait a moment.");
        }
        return errorJson(req, 401, "unauthorized", "Unauthorized.");
      }
      if (!rateLimitOk("market-background-cron", 10, 60_000)) {
        return errorJson(req, 429, "rate_limited",
          "Too many background runs. Please wait a moment.");
      }
      const result = await runBackgroundEvaluation(svc, "cron");
      if (typeof result.__status === "number") {
        return errorJson(req, result.__status, String(result.__code),
          String(result.__message));
      }
      return json(req, result);
    }
    const caller = await getCaller(svc, req);
    if (!caller) return errorJson(req, 401, "unauthorized", "Please sign in again.");
    const profile = await loadProfile(svc, caller.id);
    if (!profile || profile.status !== "approved") {
      return errorJson(req, 403, "forbidden", "Your account is not approved yet.");
    }
    const SIGNAL_ACTIONS = ["signals", "record_signal", "signal_update",
      "notification_prefs", "push_subscription",
      "telegram_status", "telegram_test", "background_status"];
    if (action !== "snapshot" && action !== "candles" && action !== "collect"
        && action !== "import_history" && !SIGNAL_ACTIONS.includes(action)
        && !BACKGROUND_ACTIONS.includes(action)) {
      return errorJson(req, 400, "invalid_action",
        "Action must be snapshot, collect, candles, import_history, "
        + "signals, record_signal, signal_update, notification_prefs, "
        + "push_subscription, telegram_status, telegram_test, "
        + "background_status or background_evaluate.");
    }
    if (BACKGROUND_ACTIONS.includes(action)) {
      // Manual run from the Market page: owner/admin only (the
      // every-minute pg_cron path above uses the internal secret).
      if (profile.role !== "owner" && profile.role !== "admin") {
        return errorJson(req, 403, "forbidden",
          "Only the owner or an admin can run the background evaluator manually.");
      }
      if (!rateLimitOk(`market-background-manual:${caller.id}`, 6, 600_000)) {
        return errorJson(req, 429, "rate_limited",
          "Too many manual background runs. Please wait a few minutes.");
      }
      const result = await runBackgroundEvaluation(svc, "manual");
      if (typeof result.__status === "number") {
        return errorJson(req, result.__status, String(result.__code),
          String(result.__message));
      }
      return json(req, result);
    }
    // Imports arrive as sequential confirmed batches, so they get
    // their own (still bounded) bucket instead of the polling one.
    const rateOk = action === "import_history"
      ? rateLimitOk(`market-import:${caller.id}`, 120, 600_000)
      : SIGNAL_ACTIONS.includes(action)
        ? rateLimitOk(`market-signals:${caller.id}`, 180, 60_000)
        : rateLimitOk(`market-prices:${caller.id}`, 60, 60_000);
    if (!rateOk) {
      return errorJson(req, 429, "rate_limited", "Too many market requests. Please wait a moment.");
    }

    const { config, missing, invalidEnv } = readConfig();
    if (SIGNAL_ACTIONS.includes(action)) {
      // Signal history/prefs need no IG secrets and make no IG
      // call; authenticated + approved above is the gate.
      // Telegram test sends a real message: tight extra rate limit
      // on top of the signal bucket (owner/admin checked inside).
      if (action === "telegram_test"
          && !rateLimitOk(`market-telegram-test:${caller.id}`, 5, 600_000)) {
        return errorJson(req, 429, "rate_limited",
          "Too many Telegram test messages. Please wait a few minutes.");
      }
      const result = action === "signals"
        ? await listSignals(svc, body ?? {})
        : action === "record_signal"
          ? await recordSignal(svc, caller.id, body ?? {})
          : action === "signal_update"
            ? await updateSignal(svc, body ?? {})
            : action === "notification_prefs"
              ? await notificationPrefs(svc, caller.id, body ?? {})
              : action === "telegram_status"
                ? telegramStatusResult(profile.role)
                : action === "telegram_test"
                  ? await telegramTest(svc, caller.id, profile.role)
                  : action === "background_status"
                    ? await backgroundStatus(svc, profile.role)
                    : await pushSubscription(svc, caller.id, body ?? {});
      if (typeof result.__status === "number") {
        return errorJson(req, result.__status, String(result.__code),
          String(result.__message));
      }
      return json(req, result);
    }
    if (action === "import_history") {
      // Shared-candle import needs no IG secrets and makes no IG
      // call; authenticated + approved above is the gate.
      const result = await importHistory(svc, caller.id, body ?? {},
        config?.env ?? "demo");
      if (typeof result.__status === "number") {
        return errorJson(req, result.__status, String(result.__code),
          String(result.__message));
      }
      return json(req, result);
    }
    if (!config) {
      return json(req, {
        ok: true,
        configured: false,
        error: invalidEnv ? "ig_invalid_environment" : "ig_not_configured",
        missing,
        message: invalidEnv
          ? "IG_ENV must be demo or live."
          : "IG market data is not configured yet.",
        fetched_at: new Date().toISOString(),
        quotes: [],
        candles: [],
      });
    }

    if (action === "snapshot" || action === "collect") {
      const result = await cached(
        `snapshot:${config.env}`,
        SNAPSHOT_CACHE_MS,
        SNAPSHOT_STALE_MS,
        () => fetchSnapshot(config, svc),
      );
      return json(req, result);
    }

    const symbol = typeof body?.symbol === "string" ? body.symbol.toUpperCase() : "";
    const timeframe = typeof body?.timeframe === "string"
      ? body.timeframe.toUpperCase()
      : "M5";
    const def = SYMBOLS.find((s) => s.symbol === symbol);
    if (!def) {
      return errorJson(
        req, 400, "invalid_symbol",
        `Symbol must be one of ${SYMBOLS.map((s) => s.symbol).join(", ")}.`,
      );
    }
    if (!TIMEFRAMES[timeframe]) {
      return errorJson(
        req, 400, "invalid_timeframe",
        `Timeframe must be one of ${Object.keys(TIMEFRAMES).join(", ")}.`,
      );
    }
    const result = await fetchCandles(config, svc, def, timeframe, body?.limit);
    return json(req, result);
  } catch (err) {
    if (err instanceof IgError) {
      // Upstream IG failures are gateway failures here, never the
      // client's 4xx: always 502, with the exact sanitized IG
      // errorCode surfaced so the UI can show what IG actually said.
      const code = /^[a-z0-9._-]{1,80}$/i.test(err.code) ? err.code : "ig_error";
      return errorJson(req, 502, code, `IG market data is temporarily unavailable (IG HTTP ${err.status}, errorCode: ${code}). Own stored candles remain available.`);
    }
    return errorJson(req, 500, "internal_error", "Something went wrong. Please try again.");
  }
});
