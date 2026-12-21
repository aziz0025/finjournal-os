/* FinJournal OS v13.16.0 — SMC signal records (pure logic).
   v13.15.3: the same pure logic is generated into the
   market-prices Edge Function (scripts/build-market-shared.py)
   so the every-minute background evaluator records/evaluates
   signals with exactly the browser's rules, app open or closed.
   Strict signals: M5 XAUUSD/EURUSD only, minimum
   1:3 RR, confidence >= 70, with kill zone + HTF alignment +
   sweep + displacement + FVG/OB all required; other timeframes
   are analysis only and are never recorded or notified. A 2-hour
   per-symbol/direction cooldown (24 M5 bars; and any still-open
   signal for that symbol/direction) suppresses repeats.
   Turns a read-only SMC analysis signal into a persisted signal
   record with a broker-style order type, and follows it forward
   (Pending -> Active -> TP / SL / Expired / Invalidated) against
   candles. No React, no network, no orders: this only records and
   evaluates analysis signals; it cannot place or change a trade.

   Order type, from where the entry sits vs the current price:
     long,  entry below price  -> Buy Limit   (wait for a dip)
     long,  entry above price  -> Buy Stop    (wait for a breakout)
     long,  entry at price     -> Market Buy
     short, entry above price  -> Sell Limit  (wait for a rally)
     short, entry below price  -> Sell Stop   (wait for a breakdown)
     short, entry at price     -> Market Sell
   "At price" means |entry - currentPrice| <= tolerance, where
   tolerance is an absolute price distance. Callers pass a sensible
   tolerance (buildSignalRecord uses max(spread, 5% of risk)); the
   bare default is 0, i.e. only an exact touch is a market order.

   Evaluation is pessimistic and causal:
   - candles starting before the signal was created are ignored
     (the forming candle at creation time is skipped, so its
     pre-signal extremes can never trigger or stop the signal);
   - a Pending signal triggers when a candle range includes the
     entry; if that same candle also reaches the stop loss, the
     signal is Active and then stopped out in that candle (price
     must pass the entry to reach the stop), but a take-profit
     touch in the trigger candle does NOT count (the TP may have
     been touched before the retrace to entry);
   - an Active signal hitting TP and SL in one candle is SL
     (stop assumed first, like the SMC backtest);
   - a Pending signal whose stop is reached without the entry
     being touched first is Invalidated;
   - Pending/Active signals expire after maxAgeBars bars of their
     timeframe (default 100) — checked by candle time / now, so a
     quiet market still expires them;
   - an optional currentPrice is checked after the candles (live
     quote between candle closes) with the same rules. */

export const SIGNAL_ORDER_TYPES = [
  'Market Buy', 'Market Sell', 'Buy Limit', 'Buy Stop',
  'Sell Limit', 'Sell Stop',
];
export const SIGNAL_STATUSES = [
  'Pending', 'Active', 'TP', 'SL', 'Expired', 'Invalidated',
];
export const SIGNAL_TERMINAL_STATUSES = ['TP', 'SL', 'Expired', 'Invalidated'];
export const SIGNAL_TIMEFRAME_SECONDS = {
  M1: 60, M5: 300, M15: 900, H1: 3600, H4: 14400, D1: 86400,
};
export const SIGNAL_DEFAULT_MAX_AGE_BARS = 100;
export const SIGNAL_TIMEFRAME = 'M5';
export const SIGNAL_SYMBOLS = ['XAUUSD', 'EURUSD'];
export const SIGNAL_MIN_RR = 3;
export const SIGNAL_MIN_CONFIDENCE = 70;
export const SIGNAL_COOLDOWN_MS = 2 * 60 * 60 * 1000;
export const SIGNAL_QUALITY_KEYS = [
  'killZone', 'htfAligned', 'sweep', 'displacement', 'fvgOrOb',
];
/** Rolling candle retention: latest 300 per symbol/timeframe. */
export const MARKET_ROLLING_CANDLES = 300;

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
};
const iso = (v) => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const decimalsFor = (symbol) => (symbol === 'EURUSD' ? 5 : 2);
const roundTo = (value, decimals) => {
  const f = 10 ** decimals;
  return Math.round(Number(value) * f) / f;
};

/** Broker-style order type for a direction/entry/current price. */
export function orderTypeFor(direction, entry, currentPrice, tolerance = 0) {
  const e = num(entry);
  const p = num(currentPrice);
  const tol = Math.max(0, num(tolerance) || 0);
  if (!Number.isFinite(e) || !Number.isFinite(p)) return null;
  const long = direction === 'up' || direction === 'long';
  const short = direction === 'down' || direction === 'short';
  if (!long && !short) return null;
  if (Math.abs(e - p) <= tol) return long ? 'Market Buy' : 'Market Sell';
  if (long) return e < p ? 'Buy Limit' : 'Buy Stop';
  return e > p ? 'Sell Limit' : 'Sell Stop';
}

export function isMarketOrderType(orderType) {
  return orderType === 'Market Buy' || orderType === 'Market Sell';
}

/**
 * Deterministic de-duplication key: the same SMC setup seen again
 * on the next refresh produces the same key, so the server keeps
 * exactly one record. Built from symbol, timeframe, direction,
 * entry/stop rounded to the symbol's decimals, and the structure
 * event time (or the entry zone when there is no event time).
 */
export function signalDedupeKey({
  symbol, timeframe, direction, entry, stop, entryZone, eventTime,
} = {}) {
  const d = decimalsFor(symbol);
  const anchor = eventTime
    ? iso(eventTime) || String(eventTime)
    : entryZone
      ? `zone:${roundTo(entryZone.bottom, d)}-${roundTo(entryZone.top, d)}`
      : 'noevent';
  return [
    'smc', symbol || '?', timeframe || '?', direction || '?',
    `e${roundTo(entry, d)}`, `s${roundTo(stop, d)}`, anchor,
  ].join('|');
}

/**
 * Build the persisted record for an SMC analysis signal
 * (analyzeSmc().signal). Returns null when the analysis has no
 * usable entry/stop/target or the state is not recordable
 * (only 'ready' and 'waiting-retrace' are recorded).
 * Record fields are snake_case, matching market_signals columns.
 */
export function buildSignalRecord(analysisSignal, {
  symbol, timeframe, currentPrice, now, environment = 'demo',
  spread = 0, tolerance = null,
} = {}) {
  const sig = analysisSignal || {};
  if (sig.state && sig.state !== 'ready' && sig.state !== 'waiting-retrace') {
    return null;
  }
  // Strict gate (v13.15.3): M5 XAUUSD/EURUSD only, every quality
  // flag present. RR/confidence are checked from the prices below.
  if (timeframe !== SIGNAL_TIMEFRAME) return null;
  if (!SIGNAL_SYMBOLS.includes(symbol)) return null;
  const quality = sig.quality || {};
  if (!SIGNAL_QUALITY_KEYS.every((k) => quality[k] === true)) return null;
  if (sig.recordable === false) return null;
  const direction = sig.direction;
  const entry = num(sig.entry);
  const stop = num(sig.stop ?? sig.stop_loss);
  const target = num(sig.target ?? sig.take_profit);
  const price = num(currentPrice);
  if ((direction !== 'up' && direction !== 'down')
      || ![entry, stop, target, price].every(Number.isFinite)) return null;
  const long = direction === 'up';
  // Sanity: stop and target must sit on the correct sides.
  if (long ? !(stop < entry && target > entry) : !(stop > entry && target < entry)) {
    return null;
  }
  const risk = Math.abs(entry - stop);
  if (!(risk > 0)) return null;
  // RR is always recomputed from entry/SL/TP (a claimed rr in the
  // analysis is never trusted) and must reach the 1:3 minimum.
  const rr = Math.abs(target - entry) / risk;
  if (!(rr >= SIGNAL_MIN_RR - 1e-9)) return null;
  const confidence = Math.round(num(sig.confidence) || 0);
  if (!(confidence >= SIGNAL_MIN_CONFIDENCE && confidence <= 100)) {
    return null;
  }
  // Entry must sit inside its FVG/OB zone (precise entry).
  const zoneCheck = sig.entryZone || sig.entry_zone || null;
  if (!zoneCheck
      || !(num(zoneCheck.bottom) <= entry && entry <= num(zoneCheck.top))) {
    return null;
  }
  const tol = tolerance === null || tolerance === undefined
    ? Math.max(Math.abs(num(spread) || 0), 0.05 * risk)
    : Math.max(0, num(tolerance) || 0);
  const orderType = orderTypeFor(direction, entry, price, tol);
  if (!orderType) return null;
  const createdAt = iso(now) || new Date().toISOString();
  const market = isMarketOrderType(orderType);
  const zone = sig.entryZone || sig.entry_zone || null;
  const eventTime = sig.event?.time || sig.event_time || null;
  return {
    environment: environment === 'live' ? 'live' : 'demo',
    symbol,
    timeframe,
    direction,
    order_type: orderType,
    entry,
    entry_zone_top: zone ? num(zone.top) : null,
    entry_zone_bottom: zone ? num(zone.bottom) : null,
    stop_loss: stop,
    take_profit: target,
    rr: Math.round(rr * 10000) / 10000,
    confidence,
    // Quality attestation for server re-validation; not a DB column
    // (the Edge Function validates it, then strips it before insert).
    quality: {
      kill_zone: true, htf_aligned: true, sweep: true,
      displacement: true, fvg_or_ob: true,
      zone_kind: quality.zoneKind || null,
    },
    reasons: Array.isArray(sig.reasons)
      ? sig.reasons.map((r) => String(r)).slice(0, 20) : [],
    invalidation: sig.invalidation ? String(sig.invalidation) : null,
    current_price_at_signal: price,
    status: market ? 'Active' : 'Pending',
    created_at: createdAt,
    triggered_at: market ? createdAt : null,
    result_at: null,
    result_price: null,
    result_r: null,
    dedupe_key: signalDedupeKey({
      symbol, timeframe, direction, entry, stop,
      entryZone: zone, eventTime,
    }),
    source: 'smc_robot',
  };
}

/**
 * Cooldown / de-duplication against existing signals: returns a
 * reason string when `record` must be suppressed, else null.
 * Suppressed when another signal for the same environment, symbol
 * and direction is still Pending/Active, or was created within
 * the last 2 hours. The same dedupe_key is not a cooldown block
 * (the server returns the existing row unchanged instead).
 */
export function signalCooldownBlock(record, existingSignals, now) {
  if (!record) return 'no-record';
  const nowMs = now === undefined || now === null
    ? Date.now()
    : (now instanceof Date ? now.getTime() : new Date(now).getTime());
  for (const other of Array.isArray(existingSignals) ? existingSignals : []) {
    if (!other || other.dedupe_key === record.dedupe_key) continue;
    if ((other.environment || 'demo') !== (record.environment || 'demo')) continue;
    if (other.symbol !== record.symbol) continue;
    if (other.direction !== record.direction) continue;
    if (other.timeframe && other.timeframe !== SIGNAL_TIMEFRAME) continue;
    if (other.status === 'Pending' || other.status === 'Active') {
      return 'open-signal';
    }
    const createdMs = Date.parse(other.created_at || '');
    if (Number.isFinite(createdMs) && Number.isFinite(nowMs)
        && nowMs - createdMs < SIGNAL_COOLDOWN_MS
        && createdMs <= nowMs + 5 * 60_000) {
      return 'cooldown-2h';
    }
  }
  return null;
}

/** R multiple of exiting at `price` (signed, direction-aware). */
export function signalResultR(signal, price) {
  const entry = num(signal?.entry);
  const stop = num(signal?.stop_loss ?? signal?.stop);
  const exit = num(price);
  const risk = Math.abs(entry - stop);
  if (![entry, stop, exit].every(Number.isFinite) || !(risk > 0)) return null;
  const long = signal.direction === 'up';
  const r = (long ? exit - entry : entry - exit) / risk;
  return Math.round(r * 10000) / 10000;
}

function normalizeSignal(signal) {
  const s = { ...(signal || {}) };
  s.entry = num(s.entry);
  s.stop_loss = num(s.stop_loss ?? s.stop);
  s.take_profit = num(s.take_profit ?? s.target);
  s.rr = num(s.rr);
  s.status = SIGNAL_STATUSES.includes(s.status) ? s.status : 'Pending';
  s.created_at = iso(s.created_at) || null;
  s.triggered_at = iso(s.triggered_at) || null;
  s.result_at = iso(s.result_at) || null;
  return s;
}

/**
 * Follow one signal forward against candles (oldest first, any
 * order accepted). Returns { signal, changed, event } where event
 * is 'triggered' | 'tp' | 'sl' | 'expired' | 'invalidated' | null
 * (the last / most important transition, for notifications; a
 * signal that triggers and stops out in one candle reports 'sl').
 * Terminal signals never change. Options: now (ISO/Date/ms),
 * currentPrice (live quote checked after candles),
 * maxAgeBars (default 100) or maxAgeMs (explicit override).
 */
export function evaluateSignal(signal, candles, {
  now, currentPrice = null,
  maxAgeBars = SIGNAL_DEFAULT_MAX_AGE_BARS, maxAgeMs = null,
} = {}) {
  const s = normalizeSignal(signal);
  const unchanged = { signal: s, changed: false, event: null };
  if (SIGNAL_TERMINAL_STATUSES.includes(s.status)) return unchanged;
  if (![s.entry, s.stop_loss, s.take_profit].every(Number.isFinite)) {
    return unchanged;
  }
  const long = s.direction === 'up';
  const createdMs = s.created_at ? Date.parse(s.created_at) : NaN;
  const nowMs = now === undefined || now === null
    ? Date.now()
    : (now instanceof Date ? now.getTime() : new Date(now).getTime());
  const tfSeconds = SIGNAL_TIMEFRAME_SECONDS[s.timeframe] || 300;
  const ageLimitMs = maxAgeMs !== null && maxAgeMs !== undefined
    ? num(maxAgeMs)
    : Math.max(1, num(maxAgeBars) || SIGNAL_DEFAULT_MAX_AGE_BARS)
      * tfSeconds * 1000;
  const expiryMs = Number.isFinite(createdMs) ? createdMs + ageLimitMs : NaN;

  let changed = false;
  let event = null;
  const finish = (status, atMs, price, evt) => {
    s.status = status;
    s.result_at = new Date(atMs).toISOString();
    s.result_price = price;
    s.result_r = status === 'TP'
      ? (Number.isFinite(s.rr) && s.rr > 0
        ? Math.round(s.rr * 10000) / 10000
        : signalResultR(s, s.take_profit))
      : status === 'SL' ? -1
        : s.triggered_at ? signalResultR(s, price) : null;
    changed = true;
    event = evt;
  };
  const expire = (atMs, price) => finish('Expired', atMs, price, 'expired');

  // One price-range observation (a candle, or the live quote as a
  // zero-range candle). Returns true when the signal is finished.
  const observe = (atMs, high, low, close, isQuote) => {
    if (Number.isFinite(expiryMs) && atMs > expiryMs) {
      expire(expiryMs, close);
      return true;
    }
    const hitEntry = low <= s.entry && s.entry <= high;
    const hitStop = long ? low <= s.stop_loss : high >= s.stop_loss;
    const hitTarget = long ? high >= s.take_profit : low <= s.take_profit;
    if (s.status === 'Pending') {
      if (!hitEntry && hitStop) {
        finish('Invalidated', atMs, s.stop_loss, 'invalidated');
        return true;
      }
      if (!hitEntry) return false;
      s.status = 'Active';
      s.triggered_at = new Date(atMs).toISOString();
      changed = true;
      event = 'triggered';
      if (hitStop) { // entry passed on the way to the stop
        finish('SL', atMs, s.stop_loss, 'sl');
        return true;
      }
      // TP in the trigger candle does not count (see header),
      // except for a live quote, which is a single known price.
      if (isQuote && hitTarget) {
        finish('TP', atMs, s.take_profit, 'tp');
        return true;
      }
      return false;
    }
    // Active: SL first when both are touched in one candle.
    if (hitStop) { finish('SL', atMs, s.stop_loss, 'sl'); return true; }
    if (hitTarget) { finish('TP', atMs, s.take_profit, 'tp'); return true; }
    return false;
  };

  const rows = (Array.isArray(candles) ? candles : [])
    .map((c) => ({
      at: Date.parse(c?.time || c?.bucket_start || ''),
      high: num(c?.high), low: num(c?.low), close: num(c?.close),
    }))
    .filter((c) => Number.isFinite(c.at)
      && [c.high, c.low, c.close].every(Number.isFinite)
      && (!Number.isFinite(createdMs) || c.at >= createdMs)
      // Strictly after the trigger candle: re-evaluating an Active
      // signal must not count a TP touch from its trigger candle.
      && (!s.triggered_at || s.status !== 'Active'
        || c.at > Date.parse(s.triggered_at)))
    .sort((a, b) => a.at - b.at);

  for (const row of rows) {
    if (observe(row.at, row.high, row.low, row.close, false)) {
      return { signal: s, changed, event };
    }
  }
  const quote = num(currentPrice);
  if (Number.isFinite(quote) && quote > 0 && Number.isFinite(nowMs)) {
    if (observe(nowMs, quote, quote, quote, true)) {
      return { signal: s, changed, event };
    }
  }
  // Quiet market: expiry by wall clock even with no new candles.
  if (Number.isFinite(expiryMs) && Number.isFinite(nowMs)
      && nowMs > expiryMs) {
    expire(expiryMs, Number.isFinite(quote) && quote > 0
      ? quote : (rows.length ? rows[rows.length - 1].close : s.entry));
    return { signal: s, changed, event };
  }
  return { signal: s, changed, event };
}

/** Human label for a signal event (notifications / history). */
export function signalEventLabel(event, signal) {
  const what = signal
    ? `${signal.symbol || ''} ${signal.timeframe || ''} ${signal.order_type || ''}`.trim()
    : 'Signal';
  return {
    new: `New signal: ${what}`,
    triggered: `Signal triggered: ${what}`,
    tp: `Take profit hit: ${what}`,
    sl: `Stop loss hit: ${what}`,
    expired: `Signal expired: ${what}`,
    invalidated: `Signal invalidated: ${what}`,
  }[event] || what;
}

/** Keep only the latest `keep` candles (rolling retention helper). */
export function trimToLatestCandles(candles, keep = MARKET_ROLLING_CANDLES) {
  const rows = [...(candles || [])]
    .sort((a, b) => String(a.time).localeCompare(String(b.time)));
  const limit = Math.max(0, Math.trunc(num(keep)) || 0);
  return {
    kept: limit ? rows.slice(-limit) : [],
    pruned: Math.max(0, rows.length - limit),
  };
}

/** Background evaluator schedule: pg_cron every minute (v13.15.3). */
export const MARKET_BACKGROUND_INTERVAL_MS = 60_000;
/** A background check older than this is shown as stale in Market. */
export const MARKET_BACKGROUND_STALE_MS = 3 * 60_000;

/**
 * Summarize the latest background-evaluator run for the Market UI.
 * `run` is the market_background_runs row (or null before the first
 * run / before the background-evaluator upgrade). Returns a status object:
 * state 'never' | 'running' | 'ok' | 'partial' | 'error' | 'stale',
 * the last check time, and when the next minute tick is expected
 * (the next whole minute after `now`, matching '* * * * *').
 */
export function backgroundEvaluatorSummary(run, now) {
  const nowMs = now === undefined || now === null
    ? Date.now()
    : (now instanceof Date ? now.getTime() : new Date(now).getTime());
  const nextExpectedAt = Number.isFinite(nowMs)
    ? new Date(Math.floor(nowMs / MARKET_BACKGROUND_INTERVAL_MS)
      * MARKET_BACKGROUND_INTERVAL_MS
      + MARKET_BACKGROUND_INTERVAL_MS).toISOString()
    : null;
  if (!run || typeof run !== 'object') {
    return {
      state: 'never', label: 'Waiting for the first background check',
      lastCheckAt: null, finishedAt: null, status: null,
      trigger: null, errorCode: null, stale: true, nextExpectedAt,
    };
  }
  const startedMs = Date.parse(run.started_at || '');
  const finishedMs = Date.parse(run.finished_at || '');
  const lastMs = Number.isFinite(finishedMs) ? finishedMs : startedMs;
  const stale = !Number.isFinite(lastMs)
    || (Number.isFinite(nowMs)
      && nowMs - lastMs > MARKET_BACKGROUND_STALE_MS
      && run.status !== 'running');
  const state = run.status === 'running' ? 'running'
    : stale ? 'stale'
      : run.status === 'success' ? 'ok'
        : run.status === 'partial' ? 'partial'
          : run.status === 'error' ? 'error' : 'never';
  const label = {
    running: 'Background check running now',
    ok: 'Background evaluator active (every minute)',
    partial: 'Background check finished with warnings',
    error: 'Last background check failed',
    stale: 'Background checks look stopped (stale)',
    never: 'Waiting for the first background check',
  }[state];
  return {
    state, label,
    lastCheckAt: Number.isFinite(startedMs)
      ? new Date(startedMs).toISOString() : null,
    finishedAt: Number.isFinite(finishedMs)
      ? new Date(finishedMs).toISOString() : null,
    status: run.status || null,
    trigger: run.trigger || null,
    errorCode: run.error_code || null,
    stale, nextExpectedAt,
  };
}
