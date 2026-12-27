import { errorJson, handleOptions, json } from "../_shared/cors.ts";
import { getCaller, loadProfile, rateLimitOk, readJson, serviceClient } from "../_shared/supabase.ts";
import {
  isClosedStatus, keepLastWhenClosed, serveMarket,
  type MarketBody, type MarketError, type MarketStore,
} from "../_shared/market-share.ts";

// market-prices v13.18.1 — read-only IG market DETAILS only.
//
// Request body (JSON), signed-in approved users only:
//   { "action": "snapshot" }
// Returns exactly 10 symbols (XAUUSD, EURUSD, GBPUSD, USDJPY,
// USDCHF, XAGUSD, BTCUSD, US30, NAS100, USOIL) with price (mid),
// bid, ask, spread, daily change + %, high, low, status and
// update time. The chart, SMC robot, signals/signal history,
// candle collection/import, background evaluator and Telegram
// alerts were removed in v13.18.0 at the user's request because
// the chart slowed the app; every other action is rejected. The only
// thing stored is the shared price snapshot (v14.3.0).
//
// Secrets (Supabase Dashboard -> Edge Functions -> Secrets; names
// only ever leave this function, never values):
//   IG_USERNAME, IG_PASSWORD, IG_API_KEY, IG_ENV ("demo" | "live")
// With any secret missing — or IG_ENV not demo/live — the function
// answers HTTP 200 { ok:true, configured:false, missing:[...] } so
// the Market page can show setup instructions instead of an error.
//
// READ-ONLY BY DESIGN. The only IG REST calls this file can make are:
//   POST /session            (login; tokens returned in headers)
//   GET  /markets?epics=...  (snapshot: bid/offer/change/high/low)
//   GET  /markets?searchTerm=... (epic discovery for a zeroed epic)
// There are no order, position, account or historical-price
// endpoints here, and the symbol allow-list below means callers
// cannot ask for anything else.
// IG reference: https://labs.ig.com/rest-trading-api-guide.html
//
// IG traffic is protected by one snapshot shared by every user in the
// database (see _shared/market-share.ts): at most one IG snapshot call
// in 5 seconds while a market is open, one a minute while all are
// closed, none while nobody has Market open, and a longer pause when
// IG refuses. The IG session is reused (re-login once on 401) and
// epic searches are rare. A labelled public quote fills a symbol
// IG is not quoting; its bid/ask/spread stay null — never invented.

const IG_HOSTS: Record<string, string> = {
  demo: "https://demo-api.ig.com/gateway/deal",
  live: "https://api.ig.com/gateway/deal",
};

interface SymbolDef {
  symbol: string;
  name: string;
  decimals: number;
  // IG quotes some instruments in points (EURUSD 10681.45 =
  // 1.068145, USDJPY 16166.8 = 161.668, silver 4124.0 = 41.240,
  // US crude 8623.5 = 86.235 dollars/barrel: IG oil is quoted in
  // cents, one pip = 1 cent/barrel): divide by this to get the
  // real price. Gold, Bitcoin and the indices are already real
  // prices (scale 1). The unit
  // is detected from the row's own magnitude (see igScaled), so
  // a search row that already carries the real price is never
  // divided again.
  scale: number;
  // IG epics differ slightly by account type/region (CFD vs spread
  // bet vs cash). The first epic that IG accepts is remembered.
  epics: string[];
  search: string;
  // Extra IG market-search terms tried (in order, once-a-minute
  // probe only) when the primary term finds no live row.
  searches?: string[];
  nameKeys: string[];
  // Labelled public-fallback ticker (Stooq), real price units.
  stooq: string;
}

const SYMBOLS: SymbolDef[] = [
  {
    symbol: "XAUUSD", name: "Gold / US Dollar", decimals: 2, scale: 1,
    epics: ["CS.D.CFDGOLD.CFD.IP", "CS.D.CFDGOLD.TODAY.IP", "CS.D.USCGC.TODAY.IP", "CS.D.CFDGOLD.BMU.IP"],
    search: "Spot Gold", nameKeys: ["gold"], stooq: "xauusd",
  },
  {
    symbol: "EURUSD", name: "Euro / US Dollar", decimals: 5, scale: 10_000,
    epics: ["CS.D.EURUSD.TODAY.IP", "CS.D.EURUSD.CFD.IP", "CX.D.EURUSD.CASH.IP"],
    search: "EUR/USD", nameKeys: ["eur/usd", "eurusd"], stooq: "eurusd",
  },
  {
    symbol: "GBPUSD", name: "Pound / US Dollar", decimals: 5, scale: 10_000,
    epics: ["CS.D.GBPUSD.TODAY.IP", "CS.D.GBPUSD.CFD.IP"],
    search: "GBP/USD", nameKeys: ["gbp/usd", "gbpusd"], stooq: "gbpusd",
  },
  {
    symbol: "USDJPY", name: "US Dollar / Japanese Yen", decimals: 3, scale: 100,
    epics: ["CS.D.USDJPY.TODAY.IP", "CS.D.USDJPY.CFD.IP"],
    search: "USD/JPY", nameKeys: ["usd/jpy", "usdjpy"], stooq: "usdjpy",
  },
  {
    symbol: "USDCHF", name: "US Dollar / Swiss Franc", decimals: 5, scale: 10_000,
    epics: ["CS.D.USDCHF.TODAY.IP", "CS.D.USDCHF.CFD.IP"],
    search: "USD/CHF", nameKeys: ["usd/chf", "usdchf"], stooq: "usdchf",
  },
  {
    symbol: "XAGUSD", name: "Silver / US Dollar", decimals: 3, scale: 100,
    epics: ["CS.D.USCSI.TODAY.IP", "CS.D.CFDSILVER.CFD.IP", "CS.D.CFDSILVER.TODAY.IP", "CS.D.CFDSILVER.BMU.IP"],
    search: "Spot Silver", nameKeys: ["silver"], stooq: "xagusd",
  },
  {
    symbol: "BTCUSD", name: "Bitcoin / US Dollar", decimals: 2, scale: 1,
    epics: ["CS.D.BITCOIN.TODAY.IP", "CS.D.BITCOIN.CFD.IP"],
    search: "Bitcoin", nameKeys: ["bitcoin"], stooq: "btc.v",
  },
  {
    symbol: "US30", name: "Dow Jones 30", decimals: 2, scale: 1,
    epics: ["IX.D.DOW.DAILY.IP", "IX.D.DOW.BMU.IP", "IX.D.DOW.CASH.IP"],
    search: "Wall Street", nameKeys: ["wall street", "dow"], stooq: "^dji",
  },
  {
    symbol: "NAS100", name: "Nasdaq 100", decimals: 2, scale: 1,
    epics: ["IX.D.NASDAQ.CASH.IP", "IX.D.NASDAQ.IFMM.IP", "IX.D.NASDAQ.DAILY.IP"],
    search: "US Tech 100", nameKeys: ["us tech 100", "nasdaq"], stooq: "^ndx",
  },
  {
    // v13.18.1 fix: IG quotes US crude in CENTS (bid 8623.5 =
    // $86.24/barrel), not dollars. With scale 1 the [1,1000]
    // sanity range rejected every live IG oil quote, so the
    // card showed Tradeable with blank prices whenever the
    // public fallback also failed. scale 100 + magnitude
    // detection (igScaled) also accepts a real-price row
    // (86.24, divisor 1) without dividing it again.
    symbol: "USOIL", name: "US Crude Oil", decimals: 2, scale: 100,
    epics: ["CC.D.CL.USS.IP", "CC.D.CL.BMU.IP", "EN.D.CL.Month1.IP", "CC.D.CL.CFD.IP"],
    search: "Oil - US Crude",
    searches: ["Oil - US Crude", "US Crude", "Crude Oil"],
    nameKeys: ["us crude", "crude oil", "oil - us"], stooq: "cl.f",
  },
];

export const MARKET_SYMBOL_NAMES = SYMBOLS.map((s) => s.symbol);

// v14.3.0: refresh timing, the shared snapshot and what happens when
// IG refuses (e.g. HTTP 403 error.public-api.exceeded-api-key-allowance)
// live in _shared/market-share.ts.
/** Alternative-epic / market-search probing for a zeroed IG
 *  snapshot is throttled to once in five minutes per symbol; between
 *  probes the known epic + labelled public fallback serve. */
const EPIC_PROBE_INTERVAL_MS = 300_000;
const IG_TIMEOUT_MS = 8_000;
/** Public-fallback fetches must never hang the function. */
const PUBLIC_TIMEOUT_MS = 3_000;
/** Overall budget for optional probing/search/public fallback in
 *  one snapshot; past it we serve what we have instead of
 *  stacking timeouts until the runtime kills us. */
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
 *  bid/offer/high/low for some epics while the market is real,
 *  so 0 must be treated as "no live quote", never a price. */
function priceNum(value: unknown): number | null {
  const n = num(value);
  return n !== null && n > 0 ? n : null;
}

/** Sanity ranges per symbol (mirrors src/lib/market.js). A
 *  mis-scaled FX price (0.00011), an undivided points quote
 *  (10681.45 EURUSD) or a zero/tiny fallback must never be
 *  displayed as a price. */
export const PRICE_RANGES: Record<string, [number, number]> = {
  XAUUSD: [100, 20000],
  EURUSD: [0.2, 5],
  GBPUSD: [0.2, 5],
  USDJPY: [20, 500],
  USDCHF: [0.2, 5],
  XAGUSD: [1, 1000],
  BTCUSD: [1000, 2000000],
  US30: [1000, 300000],
  NAS100: [1000, 300000],
  USOIL: [1, 1000],
};
export function plausiblePrice(symbol: string, value: unknown): number | null {
  const n = priceNum(value);
  const range = PRICE_RANGES[symbol];
  return n !== null && range && n >= range[0] && n <= range[1] ? n : null;
}

/** IG points -> real price, unit detected from the row's own
 *  reference magnitude: a reference already inside the sane range
 *  is a real price (search rows, public sources — never divided);
 *  a reference that only becomes sane after dividing by the
 *  points scale (or ten times it, for 3-decimal points quotes)
 *  is points. The same divisor then applies to bid/ask/change/
 *  high/low from that row, so a daily change is never scaled
 *  differently from its price. Public prices are NEVER scaled. */
export function igScaled(def: SymbolDef, value: number | null,
                         reference: number | null): number | null {
  if (value === null) return null;
  if (def.scale === 1) return value;
  const divisors = [1, def.scale, def.scale * 10];
  let divisor = def.scale;
  if (reference !== null && reference !== 0) {
    const found = divisors.find(
      (d) => plausiblePrice(def.symbol, Math.abs(reference) / d) !== null);
    if (found !== undefined) divisor = found;
  }
  return Number((value / divisor).toFixed(10));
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


/** IG update times (v13.18.1): the bulk snapshot's updateTime is
 *  IG-local (Europe/London) wall time with NO offset, while the
 *  search rows also carry updateTimeUTC. Passing the naive local
 *  string through made browsers parse it as the USER's local
 *  time, so in Berlin (CET, UTC+1) every card's Updated time
 *  showed exactly 1 hour behind the header's UTC fetched_at.
 *  Normalise every quote time to an ISO-8601 UTC instant here:
 *  prefer an explicit UTC field, accept epoch s/ms and ISO with
 *  offset as-is, and read a naive date-time as Europe/London
 *  wall time (IG's local zone; GMT in winter, BST in summer). */
function zonedWallToUtcMs(
  y: number, mo: number, d: number, h: number, mi: number,
  sec: number, ms: number, timeZone: string,
): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi, sec, ms);
  const offsetAt = (instant: number): number => {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
      hour12: false,
    }).formatToParts(new Date(instant));
    const v: Record<string, number> = {};
    for (const part of parts) {
      if (part.type !== "literal") v[part.type] = Number(part.value);
    }
    return Date.UTC(v.year, v.month - 1, v.day, v.hour % 24,
      v.minute, v.second) - instant;
  };
  let utc = guess - offsetAt(guess);
  utc = guess - offsetAt(utc); // settle across a DST boundary
  return utc;
}

export function igUpdateTimeIso(...values: unknown[]): string | null {
  for (const value of values) {
    if (value === null || value === undefined || value === "") continue;
    // Epoch milliseconds / seconds (number or numeric string).
    const numeric = typeof value === "number" ? value
      : /^\d{10,}$/.test(String(value).trim())
        ? Number(String(value).trim()) : NaN;
    if (Number.isFinite(numeric) && numeric > 0) {
      const ms = numeric > 1e11 ? numeric : numeric * 1000;
      const date = new Date(ms);
      if (!Number.isNaN(date.getTime())) return date.toISOString();
      continue;
    }
    const text = String(value).trim();
    // ISO-8601 with an explicit zone: already an instant.
    if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(text)) {
      const date = new Date(text);
      if (!Number.isNaN(date.getTime())) return date.toISOString();
      continue;
    }
    // Naive date-time: IG-local (Europe/London) wall time.
    let m = text.match(
      /^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/);
    if (m) {
      return new Date(zonedWallToUtcMs(
        Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]),
        Number(m[5]), Number(m[6] ?? 0),
        Number((m[7] ?? "0").padEnd(3, "0")), "Europe/London",
      )).toISOString();
    }
    m = text.match(
      /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})[ ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (m) {
      const year = Number(m[3]) < 100 ? 2000 + Number(m[3]) : Number(m[3]);
      return new Date(zonedWallToUtcMs(
        year, Number(m[2]), Number(m[1]), Number(m[4]),
        Number(m[5]), Number(m[6] ?? 0), 0, "Europe/London",
      )).toISOString();
    }
    // Bare local time of day: today in London, or yesterday if
    // that would still be in the future.
    m = text.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (m) {
      const now = new Date();
      const london = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Europe/London", year: "numeric", month: "2-digit",
        day: "2-digit",
      }).formatToParts(now);
      const v: Record<string, number> = {};
      for (const part of london) {
        if (part.type !== "literal") v[part.type] = Number(part.value);
      }
      let ms = zonedWallToUtcMs(v.year, v.month, v.day, Number(m[1]),
        Number(m[2]), Number(m[3] ?? 0), 0, "Europe/London");
      if (ms > now.getTime() + 60_000) ms -= 86_400_000;
      return new Date(ms).toISOString();
    }
  }
  return null;
}

function toQuote(def: SymbolDef, detail: Record<string, unknown> | null): Quote {
  const snapshot = (detail?.snapshot ?? {}) as Record<string, unknown>;
  const instrument = (detail?.instrument ?? {}) as Record<string, unknown>;
  const rawBid = priceNum(snapshot.bid);
  const rawAsk = priceNum(snapshot.offer);
  const rawHigh = priceNum(snapshot.high);
  const rawLow = priceNum(snapshot.low);
  // Unit reference: whichever price field IG actually filled.
  const reference = rawBid ?? rawAsk ?? rawHigh ?? rawLow;
  // IG can return a tiny positive bid/offer (rounds to 0.0) with
  // a real percentage change. Positive is not enough: only a
  // plausible price is a live snapshot, otherwise probe/fallback.
  const bid = plausiblePrice(def.symbol, igScaled(def, rawBid, reference));
  const ask = plausiblePrice(def.symbol, igScaled(def, rawAsk, reference));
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
    // A zeroed snapshot also zeroes change/high/low; only trust
    // them when a live bid/ask exists (fallback fills its own).
    change: bid !== null || ask !== null
      ? igScaled(def, num(snapshot.netChange), reference) : null,
    change_percent: bid !== null || ask !== null
      ? num(snapshot.percentageChange) : null,
    high: plausiblePrice(def.symbol, igScaled(def, rawHigh, reference)),
    low: plausiblePrice(def.symbol, igScaled(def, rawLow, reference)),
    last_price: null,
    price_source: bid !== null || ask !== null ? "snapshot" : null,
    is_fallback: false,
    fallback_time: null,
    status: typeof snapshot.marketStatus === "string" ? snapshot.marketStatus : null,
    update_time: igUpdateTimeIso(snapshot.updateTimeUTC, snapshot.updateTime),
    available: bid !== null || ask !== null,
  };
}

const zeroLogAt = new Map<string, number>();
const lastEpicProbeAt = new Map<string, number>();
function epicProbeDue(symbol: string): boolean {
  const now = Date.now();
  if (now - (lastEpicProbeAt.get(symbol) ?? 0) < EPIC_PROBE_INTERVAL_MS) {
    return false;
  }
  lastEpicProbeAt.set(symbol, now);
  return true;
}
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

/** IG's weekend products (IX.D.SUNEURUSD…, "Weekend EUR/USD") are
 *  separate markets, closed from Monday to Friday. Taking one for the
 *  real symbol showed EURUSD as closed all week (v14.15.0). */
export function isWeekendMarket(epic: unknown, name: unknown = ""): boolean {
  return /^[A-Z]{2}\.D\.SUN(?!\.)/i.test(String(epic ?? ""))
    || /\b(weekend|sunday)\b/i.test(String(name ?? ""));
}

/** The symbol's epic of the kind this account uses for its other
 *  symbols (…CFD.IP or …TODAY.IP): an unknown one fails the bulk call. */
function likelyEpic(def: SymbolDef, epics: Iterable<unknown>): string {
  for (const other of epics) {
    const kind = String(other ?? "").split(".").slice(-2).join(".");
    const match = kind && def.epics.find((epic) => epic.endsWith(`.${kind}`));
    if (match) return match;
  }
  return def.epics[0];
}

export function scoreEpicCandidate(def: SymbolDef, market: Record<string, unknown>): number {
  const epic = typeof market.epic === "string" ? market.epic : "";
  if (!epic || isWeekendMarket(epic, market.instrumentName ?? market.name)) return -1000;
  const name = String(market.instrumentName ?? market.name ?? "").toLowerCase();
  let score = 0;
  const idx = def.epics.indexOf(epic);
  if (idx >= 0) score += 60 - 5 * idx;
  if (def.nameKeys.some((k) => name.includes(k))) score += 30;
  if (/\.(TODAY|DAILY|CFD|CASH|BMU|IFMM|USS|Month\d+)\.IP$/.test(epic)) score += 8;
  if (String(market.marketStatus ?? "").toUpperCase() === "TRADEABLE") score += 6;
  // A search row that itself carries a live bid/offer beats a
  // known epic whose snapshot is zeroed.
  const rawBid = priceNum(market.bid);
  const reference = rawBid ?? priceNum(market.offer);
  if (plausiblePrice(def.symbol, igScaled(def, rawBid, reference)) !== null ||
      plausiblePrice(def.symbol, igScaled(def, priceNum(market.offer), reference)) !== null) {
    score += 100;
  }
  for (const bad of ["mini", "weekend", "future", "option", "forward",
                     "binary", "sprint", "turbo"]) {
    if (name.includes(bad)) score -= 40;
  }
  // USOIL is WTI/US crude, never Brent and never the weekend
  // contract: hard-reject, so a live Brent/weekend row can
  // never outscore the real US crude row (or fill in for it).
  if (def.symbol === "USOIL"
      && (name.includes("brent") || name.includes("weekend"))) return -1000;
  return score;
}

/** IG documented market search: GET /markets?searchTerm= (v2).
 *  Rows carry epic + bid/offer + marketStatus, so a live row can
 *  be used directly and its epic remembered. */
async function searchQuote(config: IgConfig, def: SymbolDef): Promise<Quote | null> {
  // Primary term first, then any extra terms (USOIL: "Oil - US
  // Crude", "US Crude", "Crude Oil") until a live row is found.
  // This only runs inside the once-a-minute epic probe, so the
  // extra terms never multiply steady-state IG traffic.
  const terms = def.searches?.length ? def.searches : [def.search];
  let bestEpic: string | null = null;
  let bestScore = 0;
  for (const term of terms) {
    try {
      const data = await igGet(config,
        `/markets?searchTerm=${encodeURIComponent(term)}&pageSize=50`, "2");
      const rows = Array.isArray(data.markets) ? data.markets as Record<string, unknown>[] : [];
      const ranked = [...rows].sort((a, b) => scoreEpicCandidate(def, b) - scoreEpicCandidate(def, a));
      for (const row of ranked) {
        const score = scoreEpicCandidate(def, row);
        if (score <= 0) break;
        if (score > bestScore) { bestScore = score; bestEpic = String(row.epic); }
        const rawBid = priceNum(row.bid);
        const rawAsk = priceNum(row.offer);
        const reference = rawBid ?? rawAsk ?? priceNum(row.high) ?? priceNum(row.low);
        const bid = plausiblePrice(def.symbol, igScaled(def, rawBid, reference));
        const ask = plausiblePrice(def.symbol, igScaled(def, rawAsk, reference));
        if (bid === null && ask === null) continue;
        const epic = String(row.epic);
        resolvedEpic.set(def.symbol, epic);
        return {
          symbol: def.symbol, name: def.name, epic, decimals: def.decimals,
          bid, ask, mid: bid !== null && ask !== null ? (bid + ask) / 2 : bid ?? ask,
          spread: bid !== null && ask !== null ? ask - bid : null,
          change: igScaled(def, num(row.netChange), reference),
          change_percent: num(row.percentageChange),
          high: plausiblePrice(def.symbol, igScaled(def, priceNum(row.high), reference)),
          low: plausiblePrice(def.symbol, igScaled(def, priceNum(row.low), reference)),
          last_price: null, price_source: "snapshot", is_fallback: false,
          fallback_time: null,
          status: typeof row.marketStatus === "string" ? row.marketStatus : null,
          update_time: igUpdateTimeIso(row.updateTimeUTC, row.updateTime),
          available: true,
        };
      }
    } catch { /* search is best-effort; try the next term */ }
  }
  // No live search row: remember the best epic for the next bulk call.
  if (bestEpic) resolvedEpic.set(def.symbol, bestEpic);
  return null;
}

/** Public live-quote fallback (only when IG is not quoting a
 *  symbol): Stooq quote/daily CSV per symbol + Frankfurter EUR
 *  rate, no key. Labelled price_source=public_fallback, cached
 *  60s, disable with MARKET_PUBLIC_FALLBACK=false. Personal-use
 *  sources; IG remains primary and replaces it as soon as it
 *  quotes again. Bid/ask/spread are never fabricated from it. */
const publicCache = new Map<string, { at: number; result: PublicQuoteResult }>();
export interface PublicQuoteResult {
  price: number | null;
  high: number | null;
  low: number | null;
  change: number | null;
  change_percent: number | null;
  attempts: Array<Record<string, unknown>>;
}
const EMPTY_PUBLIC: PublicQuoteResult = {
  price: null, high: null, low: null,
  change: null, change_percent: null, attempts: [],
};

/** Stooq quote CSV (Symbol,Date,Time,Open,High,Low,Close,Volume). */
export function parseStooqQuote(csv: string): number | null {
  const lines = csv.trim().split(/\r?\n/);
  if (lines.length < 2) return null;
  const close = Number(lines[1].split(",")[6]);
  return Number.isFinite(close) && close > 0 ? close : null;
}
export function parseStooqQuoteRow(csv: string): Omit<PublicQuoteResult, "attempts"> | null {
  const lines = csv.trim().split(/\r?\n/);
  if (lines.length < 2) return null;
  const cols = lines[1].split(",");
  const open = priceNum(cols[3]);
  const high = priceNum(cols[4]);
  const low = priceNum(cols[5]);
  const close = priceNum(cols[6]);
  if (close === null) return null;
  return {
    price: close, high, low,
    change: open !== null ? close - open : null,
    change_percent: open !== null && open > 0
      ? ((close - open) / open) * 100 : null,
  };
}
/** Stooq daily CSV (Date,Open,High,Low,Close,Volume): last row. */
export function parseStooqDaily(csv: string): number | null {
  const lines = csv.trim().split(/\r?\n/).filter(Boolean);
  for (let i = lines.length - 1; i >= 1; i--) {
    const close = Number(lines[i].split(",")[4]);
    if (Number.isFinite(close) && close > 0) return close;
  }
  return null;
}
export function parseStooqDailyRow(csv: string): Omit<PublicQuoteResult, "attempts"> | null {
  const lines = csv.trim().split(/\r?\n/).filter(Boolean);
  for (let i = lines.length - 1; i >= 1; i--) {
    const cols = lines[i].split(",");
    const open = priceNum(cols[1]);
    const high = priceNum(cols[2]);
    const low = priceNum(cols[3]);
    const close = priceNum(cols[4]);
    if (close === null) continue;
    return {
      price: close, high, low,
      change: open !== null ? close - open : null,
      change_percent: open !== null && open > 0
        ? ((close - open) / open) * 100 : null,
    };
  }
  return null;
}
/** Yahoo Finance chart quote (WTI front month CL=F), used only
 *  as an extra labelled public fallback for USOIL when IG is
 *  not quoting and Stooq (cl.f) is unreachable/retired. Real
 *  dollars/barrel; bid/ask/spread are never taken from it. */
export function parseYahooQuote(data: unknown): Omit<PublicQuoteResult, "attempts"> | null {
  const result = (data as Record<string, unknown>)?.chart as Record<string, unknown> | undefined;
  const rows = Array.isArray(result?.result) ? result.result as Record<string, unknown>[] : [];
  const meta = (rows[0]?.meta ?? {}) as Record<string, unknown>;
  const price = priceNum(meta.regularMarketPrice);
  if (price === null) return null;
  const prev = priceNum(meta.chartPreviousClose) ?? priceNum(meta.previousClose);
  return {
    price,
    high: priceNum(meta.regularMarketDayHigh),
    low: priceNum(meta.regularMarketDayLow),
    change: prev !== null ? price - prev : null,
    change_percent: prev !== null && prev > 0
      ? ((price - prev) / prev) * 100 : null,
  };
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
  if ((Deno.env.get("MARKET_PUBLIC_FALLBACK") ?? "").toLowerCase() === "false") {
    return { ...EMPTY_PUBLIC, attempts: [{ source: "disabled", ok: false }] };
  }
  const hit = publicCache.get(def.symbol);
  // Cache successes 60s, failures only 15s so a blocked endpoint
  // does not pin the price at zero while the next source would work.
  if (hit && Date.now() - hit.at < (hit.result.price !== null ? 60_000 : 15_000)) {
    return hit.result;
  }
  // Stooq already returns the REAL price (EURUSD 1.068xx, USDJPY
  // 161.6x, silver 41.2x): never divide by the IG points scale.
  const attempts: Array<[string, () => Promise<Omit<PublicQuoteResult, "attempts"> | null>]> = [
    ["stooq_quote", async () => {
      const r = await fetchWithTimeout(
        `https://stooq.com/q/l/?s=${encodeURIComponent(def.stooq)}&f=sd2t2ohlcv&h&e=csv`);
      if (!r.ok) throw new Error(`http_${r.status}`);
      return parseStooqQuoteRow(await r.text());
    }],
    ["stooq_daily", async () => {
      const r = await fetchWithTimeout(
        `https://stooq.com/q/d/l/?s=${encodeURIComponent(def.stooq)}&i=d`);
      if (!r.ok) throw new Error(`http_${r.status}`);
      return parseStooqDailyRow(await r.text());
    }],
  ];
  if (def.symbol === "USOIL") {
    // WTI front month; Stooq cl.f stays first, Yahoo is the
    // second labelled public source (never bid/ask).
    attempts.push(["yahoo_cl_f", async () => parseYahooQuote(await fetchJson(
      "https://query1.finance.yahoo.com/v8/finance/chart/CL%3DF?interval=1d&range=5d"))]);
  }
  if (def.symbol === "EURUSD") {
    attempts.push(["frankfurter", async () => {
      const price = parseFrankfurter(await fetchJson(
        "https://api.frankfurter.dev/v1/latest?base=EUR&symbols=USD"));
      return price === null ? null
        : { price, high: null, low: null, change: null, change_percent: null };
    }]);
  }
  const diagnostics: Array<Record<string, unknown>> = [];
  let found: Omit<PublicQuoteResult, "attempts"> | null = null;
  for (const [source, attempt] of attempts) {
    try {
      const row = await attempt();
      const price = row ? plausiblePrice(def.symbol, row.price) : null;
      diagnostics.push({
        source, ok: price !== null,
        ...(price === null ? { error: "implausible_or_empty" } : {}),
      });
      if (row && price !== null) {
        found = {
          price,
          high: plausiblePrice(def.symbol, row.high),
          low: plausiblePrice(def.symbol, row.low),
          change: row.change,
          change_percent: row.change_percent,
        };
        break;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      diagnostics.push({
        source, ok: false,
        error: /^http_\d+$/.test(msg) ? msg : "fetch_failed",
      });
    }
  }
  if (!found) {
    console.error("market-prices public fallback failed",
      { symbol: def.symbol, attempts: diagnostics });
  }
  const result: PublicQuoteResult = {
    ...(found ?? { price: null, high: null, low: null, change: null, change_percent: null }),
    attempts: diagnostics,
  };
  publicCache.set(def.symbol, { at: Date.now(), result });
  return result;
}

function applyPublicFallback(quote: Quote, pub: PublicQuoteResult): void {
  if (pub.price === null) return;
  quote.bid = null; quote.ask = null; quote.spread = null;
  quote.mid = pub.price; quote.last_price = pub.price;
  if (pub.high !== null) quote.high = pub.high;
  if (pub.low !== null) quote.low = pub.low;
  quote.change = pub.change;
  quote.change_percent = pub.change_percent;
  quote.price_source = "public_fallback"; quote.is_fallback = true;
  quote.fallback_time = new Date().toISOString();
  quote.update_time = quote.fallback_time; quote.available = true;
}

/** Last line of defence: no zero/implausible price leaves the API,
 *  and spread exists only for a real two-way IG quote. */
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

/** Resolve one symbol: bulk row first; a zeroed/missing epic is
 *  probed (alternative epics, then IG market search) at most
 *  once in five minutes, so live polling cannot multiply IG calls
 *  while an epic is zeroed. */
async function resolveQuote(
  config: IgConfig,
  def: SymbolDef,
  byEpic: Map<string, Record<string, unknown>>,
  probeTimeLeft: () => boolean,
  hasLast: boolean,
): Promise<Quote> {
  const known = resolvedEpic.get(def.symbol) ?? def.epics[0];
  const found = byEpic.get(known);
  if (found) {
    const q = toQuote(def, found);
    if (q.price_source === "snapshot") {
      resolvedEpic.set(def.symbol, known);
      return q;
    }
    logZeroSnapshot(def, q);
    // Closed with a known last price: nothing to search for.
    if (hasLast && isClosedStatus(q.status)) return q;
    if (!epicProbeDue(def.symbol)) return q;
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
            resolvedEpic.set(def.symbol, epic);
            return cand;
          }
        }
      } catch {
        // v13.19.2: a probe failure (incl. allowance 403) is
        // per-symbol, never fatal to the other live IG quotes;
        // the zero quote is filled by the labelled public
        // fallback below.
        break;
      }
    }
    return (probeTimeLeft() ? await searchQuote(config, def) : null) ?? q;
  }
  // Missing from the bulk answer: try each candidate epic in
  // turn (same once-a-minute probe throttle as above).
  if (!epicProbeDue(def.symbol)) return toQuote(def, null);
  for (const epic of def.epics) {
    if (!probeTimeLeft()) break;
    try {
      const data = await igGet(config,
        `/markets?epics=${encodeURIComponent(epic)}&filter=SNAPSHOT_ONLY`, "2");
      const rows = Array.isArray(data.marketDetails)
        ? data.marketDetails as Record<string, unknown>[] : [];
      if (rows.length) {
        resolvedEpic.set(def.symbol, epic);
        const q = toQuote(def, rows[0]);
        if (q.price_source === "snapshot") return q;
        // Known epic exists but is zeroed: search may find a
        // live alternative; otherwise keep the zero quote for
        // the labelled public fallback below.
        return (probeTimeLeft() ? await searchQuote(config, def) : null) ?? q;
      }
    } catch (err) {
      // Epic-not-found: try the next candidate. Any other IG
      // failure (incl. allowance 403): stop probing this symbol
      // and let the labelled public fallback fill it (v13.19.2).
      if (!isEpicNotFound(err)) break;
    }
  }
  return (probeTimeLeft() ? await searchQuote(config, def) : null)
    ?? toQuote(def, null);
}

/** v13.19.2: IG itself unavailable (login or bulk snapshot
 *  rejected — e.g. HTTP 403
 *  error.public-api.exceeded-api-key-allowance when the API-key
 *  allowance is exhausted). The per-symbol public fallback
 *  never engaged in that case because the bulk call threw
 *  before any quote existed, so Market showed only an error
 *  and no cards. Build the same labelled public-fallback
 *  snapshot for all 10 symbols instead: real public price,
 *  bid/ask/spread stay null — never fabricated. If every
 *  public source also fails, rethrow the original IG error so
 *  the UI shows the honest error + Retry, not 10 empty cards. */
export function isIgUpstreamFailure(err: unknown): boolean {
  return err instanceof IgError;
}

function safeIgError(err: IgError): MarketError {
  return {
    status: err.status,
    code: /^[a-z0-9._-]{1,80}$/i.test(err.code) ? err.code : "ig_error",
  };
}

async function fetchPublicFallbackSnapshot(config: IgConfig): Promise<MarketBody | null> {
  const quotes: Quote[] = SYMBOLS.map((def) => toQuote(def, null));
  await Promise.all(quotes.map(async (quote) => {
    const def = SYMBOLS.find((x) => x.symbol === quote.symbol)!;
    const pub = await publicQuote(def);
    quote.fallback_attempts = pub.attempts;
    applyPublicFallback(quote, pub);
  }));
  for (const quote of quotes) sanitizeQuote(quote);
  if (!quotes.some((quote) => quote.mid !== null)) return null;
  return {
    ok: true,
    configured: true,
    fallback: true,
    source: "Public fallback (IG unavailable)",
    environment: config.env,
    fetched_at: new Date().toISOString(),
    quotes,
  };
}

async function fetchIgSnapshot(
  config: IgConfig, last: MarketBody | null,
): Promise<MarketBody> {
  const now = Date.now();
  const lastAt = Date.parse(last?.fetched_at ?? "") || 0;
  const lastAll = last?.quotes ?? [];
  const lastQuotes = new Map(lastAll.filter((q) => !isWeekendMarket(q.epic)).map((q) => [q.symbol, q]));
  // Undo a weekend market remembered by an earlier version.
  for (const def of SYMBOLS) {
    const kept = resolvedEpic.get(def.symbol)
      ?? lastAll.find((q) => q.symbol === def.symbol)?.epic;
    if (isWeekendMarket(kept)) {
      resolvedEpic.set(def.symbol, likelyEpic(def, [...lastQuotes.values()].map((q) => q.epic)));
    }
  }
  // A cold copy of this function learns the working epics from the
  // shared snapshot instead of searching IG for them again.
  for (const [symbol, q] of lastQuotes) {
    if (q.price_source === "snapshot" && typeof q.epic === "string"
      && !resolvedEpic.has(symbol)) resolvedEpic.set(symbol, q.epic);
  }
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

  // Resolve symbols with bounded concurrency: probing a zeroed
  // epic is once-a-minute work, and three at a time keeps the
  // first load fast without bursting IG.
  const quotes: Quote[] = new Array(SYMBOLS.length);
  let next = 0;
  const workers = Array.from({ length: 3 }, async () => {
    while (next < SYMBOLS.length) {
      const index = next;
      next += 1;
      quotes[index] = await resolveQuote(
        config, SYMBOLS[index], byEpic, probeTimeLeft,
        lastQuotes.get(SYMBOLS[index].symbol)?.price_source === "snapshot");
      // A closed market keeps its last price until it opens again.
      quotes[index] = keepLastWhenClosed(
        quotes[index], lastQuotes.get(SYMBOLS[index].symbol), lastAt, now) as Quote;
    }
  });
  await Promise.all(workers);

  // Still zero after IG probing/search: labelled public quote,
  // never a displayed 0.00 and never a fabricated bid/ask.
  await Promise.all(quotes.map(async (quote) => {
    if (quote.price_source === "snapshot" || !probeTimeLeft()) return;
    const def = SYMBOLS.find((x) => x.symbol === quote.symbol)!;
    const pub = await publicQuote(def);
    quote.fallback_attempts = pub.attempts;
    applyPublicFallback(quote, pub);
  }));
  for (const quote of quotes) sanitizeQuote(quote);

  return {
    ok: true,
    configured: true,
    source: "IG snapshot (read-only details)",
    environment: config.env,
    fetched_at: new Date().toISOString(),
    quotes,
  };
}

/** The shared row in public.market_snapshots (service role only). */
function marketStore(svc: ReturnType<typeof serviceClient>, id: string): MarketStore {
  const table = () => svc.from("market_snapshots");
  const check = (error: unknown) => {
    if (error) throw new Error("market_snapshots is not available");
  };
  return {
    async read() {
      const { data, error } = await table()
        .select("body,next_at,failures,error").eq("id", id).maybeSingle();
      check(error);
      if (!data) return null;
      return {
        body: data.body, nextAt: Date.parse(data.next_at),
        failures: data.failures, error: data.error,
      };
    },
    async claim(now, leaseUntil) {
      const at = new Date(now).toISOString();
      // One UPDATE: the database lets exactly one caller through.
      const { data, error } = await table()
        .update({ lease_until: new Date(leaseUntil).toISOString() })
        .eq("id", id).lte("next_at", at).lte("lease_until", at).select("id");
      check(error);
      return (data ?? []).length === 1;
    },
    async save(row) {
      const { error } = await table().update({
        body: row.body, next_at: new Date(row.nextAt).toISOString(),
        failures: row.failures, error: row.error,
        lease_until: new Date(0).toISOString(),
        updated_at: new Date().toISOString(),
      }).eq("id", id);
      check(error);
    },
  };
}

Deno.serve(async (req: Request) => {
  const preflight = handleOptions(req);
  if (preflight) return preflight;
  if (req.method !== "POST") {
    return errorJson(req, 405, "method_not_allowed");
  }

  try {
    const svc = serviceClient();
    // Bounded body: the only legitimate request is a tiny
    // {action:"snapshot"}.
    const contentLength = Number(req.headers.get("content-length") || 0);
    if (contentLength > 100_000) {
      return errorJson(req, 413, "payload_too_large",
        "Request body is too large.");
    }
    const body = await readJson(req);
    const action = typeof body?.action === "string" ? body.action : "snapshot";
    const caller = await getCaller(svc, req);
    if (!caller) return errorJson(req, 401, "unauthorized", "Please sign in again.");
    const profile = await loadProfile(svc, caller.id);
    if (!profile || profile.status !== "approved") {
      return errorJson(req, 403, "forbidden", "Your account is not approved yet.");
    }
    if (action !== "snapshot") {
      return errorJson(req, 400, "invalid_action",
        "Action must be snapshot. Market is details only since v13.18.0.");
    }
    // Live polling bucket: one Market tab polls about every 5s; 180/min
    // covers many tabs/devices, while IG only ever sees the shared
    // refresh in _shared/market-share.ts.
    if (!rateLimitOk(`market-prices:${caller.id}`, 180, 60_000)) {
      return errorJson(req, 429, "rate_limited", "Too many market requests. Please wait a moment.");
    }

    const { config, missing, invalidEnv } = readConfig();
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
      });
    }

    const result = await serveMarket({
      store: marketStore(svc, config.env),
      load: (last) => fetchIgSnapshot(config, last),
      loadFallback: () => fetchPublicFallbackSnapshot(config),
      toError: (err) => isIgUpstreamFailure(err) ? safeIgError(err as IgError) : null,
      makeError: ({ status, code }) => new IgError(status, code),
    });
    return json(req, result);
  } catch (err) {
    if (err instanceof IgError) {
      // Upstream IG failures are gateway failures here, never the
      // client's 4xx: always 502, with the exact sanitized IG
      // errorCode surfaced so the UI can show what IG actually said.
      const code = /^[a-z0-9._-]{1,80}$/i.test(err.code) ? err.code : "ig_error";
      return errorJson(req, 502, code, `IG market data is temporarily unavailable (IG HTTP ${err.status}, errorCode: ${code}).`);
    }
    return errorJson(req, 500, "internal_error", "Something went wrong. Please try again.");
  }
});
