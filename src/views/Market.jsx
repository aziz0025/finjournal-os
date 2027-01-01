import React, {
  useCallback, useEffect, useMemo, useRef, useState,
} from 'react';
import { describeError, fetchMarketPrices } from '../api.js';
import { ErrorBox, Icon, Loading, RowMore } from '../components/ui.jsx';
import {
  MARKET_LIVE_POLL_MS, MARKET_SECRET_NAMES, MARKET_SYMBOLS,
  changeDirection, formatChange,
  formatMarketDateTime, formatMarketDateTimeShort, formatMarketPrice, formatSpread,
  isClosedQuote, isFallbackQuote, isSnapshotStale, quoteStatusLabel,
  sanitizeMarketQuote, snapshotBackoffMs, tickDirection,
} from '../lib/market.js';

/* Market (v13.18.1) — details only, fast by design.
   Exactly 10 symbols in one shared-section box: live price, bid,
   ask, spread, daily change (absolute + %), high, low, updated
   time and status, ticking green/red on real received moves.
   The chart, SMC robot, signals/signal history, candle
   collection/import, background evaluator and Telegram alerts
   were removed at the user's request because the chart slowed
   the app. The browser never sees IG credentials: it calls the
   `market-prices` Edge Function with the signed-in user's token
   and the function (holding the IG secrets) returns one shared
   snapshot. Nothing here can place, change or close a trade,
   and nothing is stored: closing Market stops all polling. */

const SNAPSHOT_REFRESH_MS = MARKET_LIVE_POLL_MS;

function SetupInstructions({ missing, invalidEnv, functionMissing }) {
  return (
    <div className="card section-box market-setup">
      <h3>Connect IG market data (read-only)</h3>
      <p className="muted">
        Market prices come from IG through a small server function, so your
        IG login never reaches the browser and nothing here can trade.
        {functionMissing
          ? ' The market-prices function is not deployed yet, or IG is not configured.'
          : invalidEnv
            ? ' IG_ENV is set to something other than demo or live.'
            : ' IG is not configured yet.'}
      </p>
      <ol className="market-setup-steps">
        <li>
          In Supabase, open <strong>Edge Functions → Deploy a new function</strong>,
          name it exactly <code>market-prices</code>, paste the whole
          <code> edge-functions/market-prices.ts</code> file from this release,
          turn <strong>Verify JWT OFF for market-prices only</strong>
          (the publishable <code>sb_publishable_</code> key is not a JWT;
          this function still verifies the signed-in approved user itself —
          every other function keeps Verify JWT ON), and deploy.
        </li>
        <li>
          Open <strong>Edge Functions → Secrets</strong> and add these four
          secrets (names only — enter the values there, never in GitHub,
          the website settings or chat):
          <span className="market-secret-names">
            {MARKET_SECRET_NAMES.map((name) => (
              <code key={name} className={missing?.includes(name) ? 'is-missing' : ''}>
                {name}
              </code>
            ))}
          </span>
        </li>
        <li>
          Set <code>IG_ENV</code> to <code>demo</code> for an IG demo account
          or <code>live</code> for a live account — the username, password
          and API key must belong to that same environment.
        </li>
        <li>Wait a minute, then press Refresh below.</li>
      </ol>
      <p className="muted small">
        Read-only: the function only logs in to IG and reads market
        snapshots. It has no order or position endpoints, so it cannot
        open, change or close any trade.
      </p>
    </div>
  );
}

function DetailRow({ label, children, tone, wrap }) {
  return (
    <div className={`market-detail${wrap ? ' market-detail-wrap' : ''}`}>
      <span>{label}</span>
      <strong className={tone ? `is-${tone}` : undefined}>{children}</strong>
    </div>
  );
}

function QuoteCard({ def, quote, tick, stale, timeZone }) {
  const clean = quote ? sanitizeMarketQuote(quote) : null;
  const direction = changeDirection(clean);
  const status = quoteStatusLabel(clean);
  const late = stale && !isClosedQuote(clean) && clean?.mid !== null;
  // A public-fallback price is stamped when the fallback was
  // fetched; an IG quote with its own update_time.
  const updated = isFallbackQuote(clean)
    ? clean?.fallback_time || clean?.update_time || null
    : clean?.update_time || clean?.fallback_time || null;
  return (
    <article className="market-quote" aria-label={`${def.symbol} ${def.name}`}>
      <div className="market-quote-top">
        <strong>{def.symbol}</strong>
        <span className={`market-status${status === 'Tradeable' && !late ? ' is-open' : ''}`}>
          {late ? 'Delayed' : status}
        </span>
      </div>
      <RowMore />
      <div className="market-quote-name">{def.name}</div>
      <div
        key={`${def.symbol}-${tick?.seq || 0}`}
        className={`market-quote-price market-tick is-${tick?.direction || 'flat'}`}
      >
        {formatMarketPrice(clean?.mid, def.symbol)}
      </div>
      <div className={`market-quote-change is-${direction}`}
        aria-label="Daily change">
        {formatChange(clean)}
      </div>
      <div className="market-details">
        <DetailRow label="Bid" tone={tick?.direction}>
          {formatMarketPrice(clean?.bid, def.symbol)}
        </DetailRow>
        <DetailRow label="Ask" tone={tick?.direction}>
          {formatMarketPrice(clean?.ask, def.symbol)}
        </DetailRow>
        <DetailRow label="Spread">{formatSpread(clean)}</DetailRow>
        <DetailRow label="High">{formatMarketPrice(clean?.high, def.symbol)}</DetailRow>
        <DetailRow label="Low">{formatMarketPrice(clean?.low, def.symbol)}</DetailRow>
        <DetailRow label="Updated" wrap>
          {updated ? formatMarketDateTimeShort(updated, timeZone) : '—'}
        </DetailRow>
      </div>
      {isFallbackQuote(clean) ? (
        <p className="muted small market-fallback-note">
          Public quote — no bid/ask from IG right now.
        </p>
      ) : null}
    </article>
  );
}

export default function Market({ user }) {
  const [snapshot, setSnapshot] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [documentVisible, setDocumentVisible] = useState(
    () => typeof document === 'undefined' || document.visibilityState !== 'hidden',
  );
  const [ticks, setTicks] = useState({});
  const [nowMs, setNowMs] = useState(() => Date.now());
  const inFlight = useRef(false);
  const failures = useRef(0);
  const lastFetchedAt = useRef(null);
  const previousMids = useRef({});
  const tickSeq = useRef(0);

  const loadSnapshot = useCallback(async () => {
    if (inFlight.current) return { ok: false, skipped: true };
    inFlight.current = true;
    try {
      const result = await fetchMarketPrices({ action: 'snapshot' });
      failures.current = 0;
      setError('');
      const duplicate = result?.fetched_at
        && result.fetched_at === lastFetchedAt.current;
      if (!duplicate) {
        lastFetchedAt.current = result?.fetched_at || null;
        const nextTicks = {};
        for (const quote of result?.quotes || []) {
          const clean = sanitizeMarketQuote(quote);
          const direction = tickDirection(
            previousMids.current[clean.symbol], clean.mid,
          );
          if (direction !== 'flat') {
            tickSeq.current += 1;
            nextTicks[clean.symbol] = { direction, seq: tickSeq.current };
          }
          if (clean.mid !== null) previousMids.current[clean.symbol] = clean.mid;
        }
        if (Object.keys(nextTicks).length) {
          setTicks((current) => ({ ...current, ...nextTicks }));
        }
      }
      setSnapshot(result);
      setNowMs(Date.now());
      return { ok: true, result };
    } catch (err) {
      failures.current += 1;
      setError(describeError(err));
      return {
        ok: false,
        failures: failures.current,
        rateLimited: err?.status === 429,
      };
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const onVisibility = () => {
      setDocumentVisible(document.visibilityState !== 'hidden');
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  /* Live scheduler: poll every 5s while Market is open, Live is
     on and the tab is visible; pause while hidden, resume at
     once on return, back off on errors (longer on 429). The
     shared snapshot on the server absorbs every user/tab. */
  useEffect(() => {
    if (!autoRefresh || !documentVisible) return undefined;
    let cancelled = false;
    let timer = 0;
    const run = async () => {
      const result = await loadSnapshot();
      if (cancelled) return;
      const hinted = Number(result?.result?.poll_after_ms);
      const delay = result?.ok
        ? (Number.isFinite(hinted) && hinted >= 1_000 && hinted <= 60_000
          ? hinted : SNAPSHOT_REFRESH_MS)
        // Another load was already running: look again soon.
        : result?.skipped ? 1_500
        : snapshotBackoffMs(result?.failures || 1, {
          rateLimited: Boolean(result?.rateLimited),
        });
      timer = window.setTimeout(run, delay);
    };
    run();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [autoRefresh, documentVisible, loadSnapshot]);

  /* One initial load even if Live is off / the tab starts
     hidden (the scheduler's in-flight guard de-duplicates it),
     plus a 1s clock so the Stale label appears on time. */
  useEffect(() => {
    loadSnapshot();
    const timer = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [loadSnapshot]);

  const quotesBySymbol = useMemo(() => {
    const map = {};
    for (const quote of snapshot?.quotes || []) map[quote.symbol] = quote;
    return map;
  }, [snapshot]);

  // Header and every card share the user's Settings timezone.
  const timeZone = user?.timezone || undefined;
  const configured = Boolean(snapshot) && snapshot.configured !== false;
  const hasQuotes = Array.isArray(snapshot?.quotes) && snapshot.quotes.length > 0;
  // v13.19.2: IG itself unavailable (e.g. API-key allowance
  // exhausted) — the Edge Function serves an all-symbols
  // labelled public-fallback snapshot instead of an error.
  // Never label that Live IG.
  const publicFallback = Boolean(snapshot?.fallback);
  const allClosed = hasQuotes && snapshot.quotes.every(isClosedQuote);
  // Not renewed as planned: IG refused, or no answer came through.
  const delayed = Boolean(snapshot) && (Boolean(snapshot.delayed) || Boolean(error)
    || (autoRefresh && !allClosed && isSnapshotStale(snapshot.fetched_at, nowMs)));
  const environment = snapshot?.environment;

  return (
    <div className="page market-page">
      <div className="card section-box market-section">
        <div className="market-head">
          <div>
            <h2>
              Market{' '}
              {snapshot && configured ? (
                publicFallback
                  ? <span className="market-stale-badge">Public</span>
                  : !autoRefresh
                    ? <span className="market-stale-badge">Paused</span>
                    : allClosed
                      ? <span className="market-stale-badge">Closed</span>
                    : delayed
                      ? <span className="market-stale-badge">Delayed</span>
                      : <span className="market-live-badge">Live</span>
              ) : null}
            </h2>
            <p className="muted page-intro intro-text">
              Live details for 10 symbols — price, bid, ask, spread,
              daily change, high and low. Read-only; nothing here can trade.
            </p>
            <p className="muted small">
              Prices update every 5 seconds while a market is open.
              A closed market keeps its last price until it opens again.
              {snapshot?.fetched_at ? (
                <> Updated {formatMarketDateTime(snapshot.fetched_at, timeZone)}</>
              ) : null}
            </p>
            {delayed && hasQuotes && !publicFallback ? (
              <p className="muted small" role="status">
                New prices are delayed right now. The last prices stay here and update by themselves.
              </p>
            ) : null}
          </div>
          <div className="market-head-actions">
            {environment ? (
              <span className="market-env-badge">
                IG {environment === 'demo' ? 'Demo' : 'Live'}
              </span>
            ) : null}
            <button
              type="button"
              className={`btn${autoRefresh ? ' btn-primary' : ''}`}
              aria-pressed={autoRefresh}
              onClick={() => setAutoRefresh((v) => !v)}
            >
              <Icon name={autoRefresh ? 'pause' : 'play'} size={16} />
              Live
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => loadSnapshot()}
            >
              <Icon name="refresh" size={16} />
              Refresh
            </button>
          </div>
        </div>

        {loading && !snapshot ? <Loading label="Loading market prices…" /> : null}
        {error && !hasQuotes ? <ErrorBox message={error} onRetry={() => loadSnapshot()} /> : null}
        {publicFallback && hasQuotes ? (
          <p className="muted small market-fallback-banner" role="status">
            IG is unavailable right now — showing labelled public quotes.
            Bid, ask and spread stay empty; they are never invented.
          </p>
        ) : null}

        {snapshot && !configured ? (
          <SetupInstructions
            missing={snapshot.missing}
            invalidEnv={snapshot.error === 'ig_invalid_environment'}
            functionMissing={false}
          />
        ) : null}

        {configured && hasQuotes ? (
          <div className="market-quotes">
            {MARKET_SYMBOLS.map((def) => (
              <QuoteCard
                key={def.symbol}
                def={def}
                quote={quotesBySymbol[def.symbol]}
                tick={ticks[def.symbol]}
                stale={delayed}
                timeZone={timeZone}
              />
            ))}
          </div>
        ) : null}

        <p className="muted small market-foot">
          Prices are indicative and may be delayed; check IG before trading.
          A labelled Public quote has no IG bid/ask, so bid, ask and spread
          stay empty — they are never invented.
        </p>
      </div>
    </div>
  );
}
