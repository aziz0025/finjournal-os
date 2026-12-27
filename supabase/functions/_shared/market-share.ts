// One shared Market price for everybody (v14.3.0).
//
// IG allows only a few requests a minute per API key. Before, every
// warm copy of this function kept its own cache and asked IG on its
// own. Now the last snapshot lives in public.market_snapshots and a
// short lease lets exactly one request refresh it:
//   - some market open: every 5 s; every market closed: every 60 s,
//     only to notice the opening;
//   - a closed market keeps its last price until it opens again;
//   - IG refuses (allowance used up): wait 1, 2, then 5 minutes and
//     keep showing the last prices with their real time.

export const OPEN_REFRESH_MS = 5_000;
export const CLOSED_REFRESH_MS = 60_000;
/** Longest poll hint the app accepts. */
const MAX_POLL_MS = 60_000;
/** A refresh that dies frees the lease after this long. */
const LEASE_MS = 30_000;
/** A price seen this recently before closing is the closing price. */
const CLOSING_PRICE_MS = 10 * 60_000;

export interface MarketQuote extends Record<string, unknown> { symbol: string }
export interface MarketBody extends Record<string, unknown> {
  fetched_at?: string;
  quotes?: MarketQuote[];
}
export interface MarketError { status: number; code: string }
export interface MarketRow {
  body: MarketBody | null;
  nextAt: number;
  failures: number;
  error: MarketError | null;
}
export interface MarketStore {
  read(): Promise<MarketRow | null>;
  /** True for exactly one caller once the row is due. */
  claim(now: number, leaseUntil: number): Promise<boolean>;
  /** Saves the row and frees the lease. */
  save(row: MarketRow): Promise<void>;
}

/** An auction is still a moving price, so it counts as open. */
export function isClosedStatus(status: unknown): boolean {
  return ["CLOSED", "EDITS_ONLY", "OFFLINE", "SUSPENDED"]
    .includes(String(status ?? "").toUpperCase());
}

/** An IG price (never the public stand-in). */
function hasIgPrice(quote?: MarketQuote | null): boolean {
  return quote?.price_source === "snapshot" && typeof quote.mid === "number";
}

/** IG sends the time of a last price without its date, so on a Sunday
 *  Friday's close looked like Saturday. Steps back to a day on which
 *  the market traded (New York time, as the market week). */
function lastTradedTime(iso: unknown, symbol?: string): unknown {
  if (symbol === "BTCUSD") return iso; // trades at weekends too
  let at = typeof iso === "string" ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return iso;
  for (let i = 0; i < 5; i += 1) {
    const p: Record<string, string> = {};
    for (const part of new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York", weekday: "short", month: "2-digit",
      day: "2-digit", hour: "2-digit", hourCycle: "h23",
    }).formatToParts(new Date(at))) p[part.type] = part.value;
    const evening = Number(p.hour) >= 17;
    const holiday = ["12-25", "01-01"].includes(`${p.month}-${p.day}`);
    const closed = p.weekday === "Sat" || (p.weekday === "Sun" && !evening)
      || (holiday && (!evening || p.weekday === "Fri"));
    if (!closed) break;
    at -= 86_400_000;
  }
  return new Date(at).toISOString();
}

/** A closed market keeps the last price it had, untouched, until IG
 *  says it is open again. */
export function keepLastWhenClosed(
  quote: MarketQuote, last: MarketQuote | undefined, lastAt: number, now: number,
): MarketQuote {
  const closed = isClosedStatus(quote.status);
  // No status and no price tells nothing: a closed market stays closed.
  const unknown = !quote.status && !hasIgPrice(quote) && last?.market_closed === true;
  if (!closed && !unknown) return { ...quote, market_closed: false };
  const kept = { ...last, status: quote.status ?? last?.status, market_closed: true,
    update_time: lastTradedTime(last?.update_time, quote.symbol) } as MarketQuote;
  if (hasIgPrice(last)) {
    if (last!.market_closed === true) return kept;
    // Just closed. If nobody was watching near the close, IG's own
    // closing price is newer than ours.
    if (now - lastAt <= CLOSING_PRICE_MS || !hasIgPrice(quote)) return kept;
  }
  return { ...quote, market_closed: true, update_time: lastTradedTime(quote.update_time, quote.symbol) };
}

/** 1, 2, then 5 minutes when IG refuses; 10, 20, 40, 60 s otherwise. */
export function failureWaitMs(failures: number, error: MarketError): number {
  const n = Math.max(1, failures);
  const refused = error.status === 403 || error.status === 429
    || error.code.includes("allowance");
  if (refused) return [60_000, 120_000, 300_000][Math.min(n, 3) - 1];
  return Math.min(60_000, 10_000 * 2 ** (n - 1));
}

function answer(row: MarketRow, now: number, cached: boolean): MarketBody {
  const left = row.nextAt - now;
  return {
    ...row.body,
    cached,
    // The price is real but could not be renewed; the app says so.
    delayed: row.error !== null,
    ...(row.error ? { ig_error: row.error } : {}),
    poll_after_ms: Math.min(MAX_POLL_MS, Math.max(1_500, left + 300)),
  };
}

export async function serveMarket({ store, load, loadFallback, toError, makeError,
  clock = Date.now,
  sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) }: {
  store: MarketStore;
  load: (last: MarketBody | null) => Promise<MarketBody>;
  /** Labelled public prices, only while there is no IG price at all. */
  loadFallback: () => Promise<MarketBody | null>;
  /** The IG error, or null when it is not one (then it is thrown). */
  toError: (err: unknown) => MarketError | null;
  makeError: (error: MarketError) => Error;
  clock?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<MarketBody> {
  let row = await store.read();
  for (let turn = 0; ; turn += 1) {
    const now = clock();
    const due = !row || row.nextAt <= now;
    if (due && await store.claim(now, now + LEASE_MS)) break;
    if (row?.body) return answer(row, now, true);
    if (row && !due) throw makeError(row.error ?? { status: 502, code: "ig_error" });
    // The very first snapshot is being loaded by someone else.
    if (turn >= 12) throw makeError({ status: 502, code: "ig_busy" });
    await sleep(700);
    row = await store.read();
  }

  const last = row?.body ?? null;
  const started = clock();
  try {
    const body = await load(last);
    const open = (body.quotes ?? []).some((quote) => quote.market_closed !== true);
    const next: MarketRow = {
      body,
      nextAt: started + (open ? OPEN_REFRESH_MS : CLOSED_REFRESH_MS),
      failures: 0,
      error: null,
    };
    await store.save(next);
    return answer(next, clock(), false);
  } catch (err) {
    const error = toError(err);
    const failures = (row?.failures ?? 0) + 1;
    const known = error ?? { status: 500, code: "internal_error" };
    const body = !last || last.fallback === true
      ? await loadFallback().catch(() => null) ?? last : last;
    const next: MarketRow = {
      body, failures, error: known, nextAt: clock() + failureWaitMs(failures, known),
    };
    await store.save(next);
    if (!error || !body) throw err;
    return answer(next, clock(), false);
  }
}
