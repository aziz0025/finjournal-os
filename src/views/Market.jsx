import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { describeError, fetchMarketPrices } from '../api.js';
import { ErrorBox, Icon, Loading } from '../components/ui.jsx';
import {
  MARKET_SECRET_NAMES, MARKET_SYMBOLS, MARKET_TIMEFRAMES,
  candleRange, changeDirection, formatCandleTime, formatChange,
  formatMarketDateTime, formatMarketPrice, formatSpread,
  isFallbackQuote, isMarketSymbol, isMarketTimeframe, marketSymbol,
  normalizeCandles, quoteStatusLabel,
} from '../lib/market.js';
import { analyzeSmc, backtestSmc, smcLabelLayout } from '../lib/smc.js';

/* Market (v13.13.1) — SMC Analysis Robot (read-only) + — read-only IG prices.
   The browser never sees IG credentials: it calls the
   `market-prices` Edge Function with the signed-in user's token,
   and the function (holding the IG secrets) returns snapshots and
   candles. Nothing here can place, change or close a trade. */

const SNAPSHOT_REFRESH_MS = 15_000;
const CANDLE_REFRESH_MS = 60_000;
const PREFS_KEY = 'fj-market-prefs';

function loadPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    return {
      symbol: isMarketSymbol(saved.symbol) ? saved.symbol : 'XAUUSD',
      timeframe: isMarketTimeframe(saved.timeframe) ? saved.timeframe : 'M15',
      chartType: saved.chartType === 'line' ? 'line' : 'candles',
      smc: saved.smc !== false,
    };
  } catch {
    return { symbol: 'XAUUSD', timeframe: 'M15', chartType: 'candles', smc: true };
  }
}

function SetupInstructions({ missing, invalidEnv, functionMissing }) {
  return (
    <div className="card market-setup">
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
          keep <strong>Verify JWT</strong> on, and deploy.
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
        snapshots and historical prices. It has no order or position
        endpoints, so it cannot open, change or close any trade.
      </p>
    </div>
  );
}

function MarketChart({ candles, symbol, timeframe, chartType, smc }) {
  const [hover, setHover] = useState(null);
  const rows = useMemo(() => normalizeCandles(candles), [candles]);
  const range = useMemo(() => {
    const base = candleRange(rows);
    if (!base || !smc?.signal) return base;
    const levels = [smc.signal.entry, smc.signal.stop, smc.signal.target].filter(Number.isFinite);
    if (!levels.length) return base;
    return { min: Math.min(base.min, ...levels), max: Math.max(base.max, ...levels) };
  }, [rows, smc]);

  if (!rows.length || !range) {
    return (
      <div className="market-chart-empty">
        <p className="muted">No candles returned for {symbol} yet. The market may be closed — try Refresh or another timeframe.</p>
      </div>
    );
  }

  const W = 960;
  const H = 420;
  const padL = 8;
  const padR = 92;
  const padT = 14;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const x = (i) => padL + (rows.length === 1 ? plotW / 2 : (i / (rows.length - 1)) * plotW);
  const y = (v) => padT + (1 - (v - range.min) / (range.max - range.min)) * plotH;
  const step = rows.length > 1 ? plotW / (rows.length - 1) : plotW;
  const bodyW = Math.max(2, Math.min(14, step * 0.62));
  const ticks = Array.from({ length: 5 }, (_, i) => range.min + ((range.max - range.min) * i) / 4);
  const timeTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(f * (rows.length - 1)));
  const last = rows[rows.length - 1];
  const active = hover !== null && rows[hover] ? rows[hover] : last;
  const linePoints = rows.map((row, i) => `${x(i).toFixed(1)},${y(row.close).toFixed(1)}`).join(' ');

  const onPointer = (event) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width) return;
    const px = ((event.clientX - rect.left) / rect.width) * W;
    const i = Math.round(((px - padL) / plotW) * (rows.length - 1));
    setHover(Math.max(0, Math.min(rows.length - 1, i)));
  };

  return (
    <div className="market-chart-wrap">
      <div className="market-ohlc" aria-live="polite">
        <span>{formatMarketDateTime(active.time)}</span>
        <span>O <strong>{formatMarketPrice(active.open, symbol)}</strong></span>
        <span>H <strong>{formatMarketPrice(active.high, symbol)}</strong></span>
        <span>L <strong>{formatMarketPrice(active.low, symbol)}</strong></span>
        <span>C <strong>{formatMarketPrice(active.close, symbol)}</strong></span>
      </div>
      <svg
        className="market-chart"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`${symbol} ${timeframe} ${chartType === 'line' ? 'line' : 'candlestick'} chart, ${rows.length} candles, last close ${formatMarketPrice(last.close, symbol)}`}
        onPointerMove={onPointer}
        onPointerDown={onPointer}
        onPointerLeave={() => setHover(null)}
      >
        {ticks.map((tick) => (
          <g key={tick}>
            <line x1={padL} x2={padL + plotW} y1={y(tick)} y2={y(tick)} className="market-gridline" />
            <text x={padL + plotW + 8} y={y(tick) + 4} className="market-axis">
              {formatMarketPrice(tick, symbol)}
            </text>
          </g>
        ))}
        <line
          x1={padL} x2={padL + plotW} y1={y(last.close)} y2={y(last.close)}
          className="market-last-line"
        />
        {chartType === 'line' ? (
          <polyline points={linePoints} className="market-line" fill="none" />
        ) : rows.map((row, i) => {
          const up = row.close >= row.open;
          const top = y(Math.max(row.open, row.close));
          const height = Math.max(1, Math.abs(y(row.open) - y(row.close)));
          return (
            <g key={row.time} className={up ? 'market-candle-up' : 'market-candle-down'}>
              <line x1={x(i)} x2={x(i)} y1={y(row.high)} y2={y(row.low)} className="market-wick" />
              <rect x={x(i) - bodyW / 2} y={top} width={bodyW} height={height} className="market-body" />
            </g>
          );
        })}
        {smc && smc.ready && (
          <g className="smc-overlays" aria-hidden="true">
            {smc.range && (
              <>
                <rect x={padL} width={plotW} y={y(smc.range.high)} height={Math.max(1, y(smc.range.eq) - y(smc.range.high))} className="smc-premium" />
                <rect x={padL} width={plotW} y={y(smc.range.eq)} height={Math.max(1, y(smc.range.low) - y(smc.range.eq))} className="smc-discount" />
                <line x1={padL} x2={padL + plotW} y1={y(smc.range.eq)} y2={y(smc.range.eq)} className="smc-eq-line" />
                <text x={padL + 4} y={y(smc.range.eq) - 4} className="smc-label">EQ · {smc.range.zone}</text>
              </>
            )}
            {smc.fvgs.filter((f) => !f.mitigated && !f.inverted).slice(-4).map((f, i) => (
              <g key={`fvg-${i}`}>
                <rect x={x(Math.min(f.index, rows.length - 1))} width={Math.max(8, padL + plotW - x(Math.min(f.index, rows.length - 1)))} y={y(f.top)} height={Math.max(1, y(f.bottom) - y(f.top))} className={f.direction === 'up' ? 'smc-fvg-up' : 'smc-fvg-down'} />
                <text x={x(Math.min(f.index, rows.length - 1)) + 3} y={y(f.top) - 3} className="smc-label">{f.kind}</text>
              </g>
            ))}
            {smc.blocks.filter((b) => !b.violated).slice(-3).map((b, i) => (
              <g key={`ob-${i}`}>
                <rect x={x(Math.min(b.fromIndex, rows.length - 1))} width={Math.max(8, padL + plotW - x(Math.min(b.fromIndex, rows.length - 1)))} y={y(b.top)} height={Math.max(1, y(b.bottom) - y(b.top))} className={b.direction === 'up' ? 'smc-ob-up' : 'smc-ob-down'} />
                <text x={x(Math.min(b.fromIndex, rows.length - 1)) + 3} y={y(b.bottom) + 12} className="smc-label">{b.kind}</text>
              </g>
            ))}
            {smc.events.slice(-4).map((e, i) => (
              <g key={`ev-${i}`}>
                <line x1={x(Math.min(e.swingIndex, rows.length - 1))} x2={x(Math.min(e.index, rows.length - 1))} y1={y(e.level)} y2={y(e.level)} className={e.direction === 'up' ? 'smc-event-up' : 'smc-event-down'} />
                <text x={x(Math.min(e.index, rows.length - 1))} y={y(e.level) + (e.direction === 'up' ? -5 : 13)} textAnchor="middle" className="smc-label">{e.kind}</text>
              </g>
            ))}
            {smc.sweeps.slice(-3).map((sw, i) => (
              <text key={`sw-${i}`} x={x(Math.min(sw.index, rows.length - 1))} y={y(sw.extreme) + (sw.direction === 'up' ? 14 : -6)} textAnchor="middle" className="smc-label">{sw.side} sweep</text>
            ))}
            {smc.signal?.entry && (
              <>
                <line x1={padL} x2={padL + plotW} y1={y(smc.signal.entry)} y2={y(smc.signal.entry)} className="smc-entry-line" />
                <line x1={padL} x2={padL + plotW} y1={y(smc.signal.stop)} y2={y(smc.signal.stop)} className="smc-stop-line" />
                <line x1={padL} x2={padL + plotW} y1={y(smc.signal.target)} y2={y(smc.signal.target)} className="smc-target-line" />
                {(() => {
                  const labelY = smcLabelLayout([
                    { key: 'entry', y: y(smc.signal.entry) - 4 },
                    { key: 'stop', y: y(smc.signal.stop) + 12 },
                    { key: 'target', y: y(smc.signal.target) - 4 },
                  ], { minGap: 14, minY: padT + 10, maxY: padT + plotH - 2 });
                  return (<>
                    <text x={padL + 4} y={labelY.entry} className="smc-label">Entry {formatMarketPrice(smc.signal.entry, symbol)}</text>
                    <text x={padL + 4} y={labelY.stop} className="smc-label">SL {formatMarketPrice(smc.signal.stop, symbol)}</text>
                    <text x={padL + 4} y={labelY.target} className="smc-label">TP {formatMarketPrice(smc.signal.target, symbol)}</text>
                  </>);
                })()}
              </>
            )}
          </g>
        )}
        {hover !== null && rows[hover] && (
          <g>
            <line x1={x(hover)} x2={x(hover)} y1={padT} y2={padT + plotH} className="market-crosshair" />
            <circle cx={x(hover)} cy={y(rows[hover].close)} r="4" className="market-crosshair-dot" />
          </g>
        )}
        {timeTicks.map((i) => (
          <text
            key={i}
            x={Math.max(padL + 24, Math.min(padL + plotW - 24, x(i)))}
            y={H - 8}
            textAnchor="middle"
            className="market-axis"
          >
            {formatCandleTime(rows[i].time, timeframe)}
          </text>
        ))}
      </svg>
    </div>
  );
}

function SmcPanel({ smc, backtest, symbol, timeframe }) {
  if (!smc) return null;
  if (!smc.ready) {
    return (
      <div className="card smc-panel">
        <h3>SMC Analysis Robot</h3>
        <p className="muted">{smc.reason || 'Waiting for enough candles…'}</p>
      </div>
    );
  }
  const sig = smc.signal || {};
  const stateLabel = {
    ready: 'Ready — price in entry zone', 'waiting-retrace': 'Waiting for retrace',
    watching: 'Watching', waiting: 'Waiting for structure', invalidated: 'Invalidated',
    'no-trade': 'No trade',
  }[sig.state] || sig.state || '—';
  return (
    <div className="card smc-panel">
      <div className="smc-panel-head">
        <h3>SMC Analysis Robot · {symbol} {timeframe}</h3>
        <span className={`badge smc-state is-${sig.state || 'waiting'}`}>{stateLabel}</span>
      </div>
      <p className="muted small">
        Read-only analysis on the fetched IG candles — it cannot place,
        change or close any trade, and it is not financial advice.
      </p>
      <div className="smc-grid">
        <div><span>HTF bias</span><strong>{smc.bias.label}</strong><small>{smc.bias.source}</small></div>
        <div><span>Structure</span><strong>{smc.trend}</strong><small>{smc.lastEvent ? `${smc.lastEvent.kind} ${smc.lastEvent.direction}` : 'No break yet'}</small></div>
        <div><span>Dealing range</span><strong>{smc.range ? smc.range.zone : '—'}</strong><small>{smc.range ? `${Math.round(smc.range.positionPct * 100)}% of range` : ''}</small></div>
        <div><span>Kill zone (NY)</span><strong>{smc.killZone.active.length ? 'Active' : 'Outside'}</strong><small>{smc.killZone.label}</small></div>
        <div><span>Direction</span><strong>{sig.direction === 'up' ? 'Long idea' : sig.direction === 'down' ? 'Short idea' : '—'}</strong><small>Confidence {sig.confidence ?? 0}/100</small></div>
        <div><span>Entry</span><strong>{formatMarketPrice(sig.entry, symbol)}</strong><small>{sig.entryZone ? `${formatMarketPrice(sig.entryZone.bottom, symbol)} – ${formatMarketPrice(sig.entryZone.top, symbol)}` : ''}</small></div>
        <div><span>Stop loss</span><strong>{formatMarketPrice(sig.stop, symbol)}</strong><small>{sig.risk ? `Risk ${formatMarketPrice(sig.risk, symbol, { allowZero: true })}` : ''}</small></div>
        <div><span>Take profit</span><strong>{formatMarketPrice(sig.target, symbol)}</strong><small>{sig.rr ? `${sig.rr}R target` : ''}</small></div>
      </div>
      {sig.reasons?.length > 0 && (
        <ul className="smc-reasons">
          {sig.reasons.map((r) => <li key={r}>{r}</li>)}
        </ul>
      )}
      {sig.invalidation && <p className="muted small"><strong>Invalidation:</strong> {sig.invalidation}</p>}
      {backtest && (
        <div className="smc-backtest">
          <h4>Backtest on these fetched candles ({backtest.bars} bars)</h4>
          {backtest.trades ? (
            <p className="muted small">
              {backtest.trades} trades · Win rate {Math.round(backtest.winRate * 100)}% ·
              Expectancy {backtest.expectancyR.toFixed(2)}R · Total {backtest.totalR.toFixed(2)}R ·
              Profit factor {backtest.profitFactor === null ? '—' : backtest.profitFactor.toFixed(2)} ·
              Max drawdown {backtest.maxDrawdownR.toFixed(2)}R
            </p>
          ) : <p className="muted small">No completed setup in this candle window yet.</p>}
          <p className="muted small">{backtest.caveat}</p>
        </div>
      )}
    </div>
  );
}

export default function Market() {
  const [prefs, setPrefs] = useState(loadPrefs);
  const { symbol, timeframe, chartType, smc: smcOn } = prefs;
  const [snapshot, setSnapshot] = useState(null);
  const [candles, setCandles] = useState(null);
  const [htfCandles, setHtfCandles] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [autoRefresh, setAutoRefresh] = useState(true);
  const inFlight = useRef({ snapshot: false, candles: false });
  const requestSeq = useRef(0);

  const updatePrefs = useCallback((patch) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      try { localStorage.setItem(PREFS_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }, []);

  const loadSnapshot = useCallback(async () => {
    if (inFlight.current.snapshot) return;
    inFlight.current.snapshot = true;
    try {
      const result = await fetchMarketPrices({ action: 'snapshot' });
      setSnapshot(result);
      setError('');
    } catch (err) {
      setError(describeError(err));
    } finally {
      inFlight.current.snapshot = false;
      setLoading(false);
    }
  }, []);

  const loadCandles = useCallback(async (forSymbol, forTimeframe) => {
    const seq = ++requestSeq.current;
    if (inFlight.current.candles) return;
    inFlight.current.candles = true;
    try {
      const result = await fetchMarketPrices({
        action: 'candles', symbol: forSymbol, timeframe: forTimeframe,
      });
      if (requestSeq.current === seq) {
        setCandles(result);
        if (result?.configured === false) setSnapshot((prev) => prev || result);
        setError('');
      }
    } catch (err) {
      if (requestSeq.current === seq) setError(describeError(err));
    } finally {
      inFlight.current.candles = false;
      setLoading(false);
    }
  }, []);

  const refreshAll = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.all([loadSnapshot(), loadCandles(symbol, timeframe)]);
    } finally {
      setRefreshing(false);
    }
  }, [loadSnapshot, loadCandles, symbol, timeframe]);

  useEffect(() => { loadSnapshot(); }, [loadSnapshot]);
  useEffect(() => { loadCandles(symbol, timeframe); }, [loadCandles, symbol, timeframe]);
  useEffect(() => {
    let cancelled = false;
    const htf = timeframe === 'D1' || timeframe === 'H4' ? 'D1' : 'H4';
    fetchMarketPrices({ action: 'candles', symbol, timeframe: htf })
      .then((result) => { if (!cancelled) setHtfCandles(result?.candles || null); })
      .catch(() => { if (!cancelled) setHtfCandles(null); });
    return () => { cancelled = true; };
  }, [symbol, timeframe]);

  useEffect(() => {
    if (!autoRefresh) return undefined;
    const snapshotTimer = setInterval(() => {
      if (!document.hidden) loadSnapshot();
    }, SNAPSHOT_REFRESH_MS);
    const candleTimer = setInterval(() => {
      if (!document.hidden) loadCandles(symbol, timeframe);
    }, CANDLE_REFRESH_MS);
    return () => { clearInterval(snapshotTimer); clearInterval(candleTimer); };
  }, [autoRefresh, loadSnapshot, loadCandles, symbol, timeframe]);

  const quotes = snapshot?.quotes || [];
  const quoteBySymbol = useMemo(
    () => new Map(quotes.map((quote) => [quote.symbol, quote])),
    [quotes],
  );
  const selected = quoteBySymbol.get(symbol) || null;
  const configured = snapshot?.configured !== false && candles?.configured !== false;
  const notConfigured = snapshot?.configured === false || candles?.configured === false;
  const missing = snapshot?.missing || candles?.missing || [];
  const invalidEnv = snapshot?.error === 'ig_invalid_environment'
    || candles?.error === 'ig_invalid_environment';
  const environment = snapshot?.environment || candles?.environment || null;
  const fetchedAt = snapshot?.fetched_at || candles?.fetched_at || null;
  const stale = Boolean(snapshot?.stale || candles?.stale);
  const candleRows = candles?.symbol === symbol && candles?.timeframe === timeframe
    ? candles.candles : [];
  const functionMissing = Boolean(error) && !snapshot && !candles;
  const smcSpread = Number(selected?.spread) || 0;
  const smc = useMemo(
    () => (smcOn && candleRows.length ? analyzeSmc(candleRows, { htfCandles, spread: smcSpread, decimals: marketSymbol(symbol).decimals }) : null),
    [smcOn, candleRows, htfCandles, smcSpread],
  );
  const smcBacktest = useMemo(
    () => (smcOn && candleRows.length >= 80 ? backtestSmc(candleRows, { spread: smcSpread }) : null),
    [smcOn, candleRows, smcSpread],
  );

  return (
    <div className="market-page">
      <div className="page-head market-head">
        <div>
          <h2>Market</h2>
          <p>
            Live IG prices for gold, bitcoin, euro, pound, US 30 and Nasdaq 100.
            Read-only — this page cannot place or change trades.
          </p>
        </div>
        <div className="market-head-actions">
          {environment && (
            <span className="badge market-env-badge">
              IG {environment === 'demo' ? 'Demo' : 'Live'}
            </span>
          )}
          <button
            type="button"
            className="btn"
            aria-pressed={autoRefresh}
            onClick={() => setAutoRefresh((value) => !value)}
            title="Refresh prices every 15 seconds"
          >
            <Icon name={autoRefresh ? 'pause' : 'play'} size={15} />
            {autoRefresh ? 'Live on' : 'Live off'}
          </button>
          <button
            type="button" className="btn" aria-pressed={smcOn}
            onClick={() => updatePrefs({ smc: !smcOn })}
            title="Toggle SMC analysis overlays and signal panel"
          >
            SMC {smcOn ? 'on' : 'off'}
          </button>
          <button type="button" className="btn" onClick={refreshAll} disabled={refreshing}>
            <Icon name="refresh" size={15} />
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      {loading && !snapshot && !error && <Loading label="Loading market prices…" />}
      {error && snapshot && (
        <ErrorBox message={`${error} Showing the last prices received.`} onRetry={refreshAll} />
      )}
      {stale && !error && (
        <div className="alert alert-warn" role="status">
          IG is briefly unreachable — showing the last cached prices.
        </div>
      )}

      {(notConfigured || functionMissing) && (
        <>
          <SetupInstructions
            missing={missing}
            invalidEnv={invalidEnv}
            functionMissing={functionMissing}
          />
          <div className="row" style={{ marginTop: 12 }}>
            <button
            type="button" className="btn" aria-pressed={smcOn}
            onClick={() => updatePrefs({ smc: !smcOn })}
            title="Toggle SMC analysis overlays and signal panel"
          >
            SMC {smcOn ? 'on' : 'off'}
          </button>
          <button type="button" className="btn" onClick={refreshAll} disabled={refreshing}>
              <Icon name="refresh" size={15} />
              {refreshing ? 'Checking…' : 'Check again'}
            </button>
          </div>
        </>
      )}

      {configured && quotes.length > 0 && (
        <>
          <div className="market-quotes" role="group" aria-label="Symbols">
            {MARKET_SYMBOLS.map((def) => {
              const quote = quoteBySymbol.get(def.symbol);
              const direction = changeDirection(quote);
              return (
                <button
                  key={def.symbol}
                  type="button"
                  className={`market-quote ${symbol === def.symbol ? 'active' : ''}`}
                  aria-pressed={symbol === def.symbol}
                  onClick={() => updatePrefs({ symbol: def.symbol })}
                >
                  <span className="market-quote-top">
                    <strong>{def.symbol}</strong>
                    <span className={`market-status ${quote?.status === 'TRADEABLE' && !isFallbackQuote(quote) ? 'is-open' : ''}`}>
                      {quoteStatusLabel(quote)}
                    </span>
                  </span>
                  <span className="market-quote-name" title={def.name}>{def.name}</span>
                  <span className="market-quote-price">
                    {formatMarketPrice(quote?.mid, def.symbol)}
                  </span>
                  <span className={`market-quote-change is-${direction}`}>
                    {formatChange(quote)}
                  </span>
                  <span className="market-quote-rows">
                    <span>Bid <strong>{formatMarketPrice(quote?.bid, def.symbol)}</strong></span>
                    <span>Ask <strong>{formatMarketPrice(quote?.ask, def.symbol)}</strong></span>
                    <span>Spread <strong>{formatSpread(quote)}</strong></span>
                  </span>
                </button>
              );
            })}
          </div>

          <div className="card market-chart-card">
            <div className="market-chart-head">
              <div>
                <h3>{symbol} · {marketSymbol(symbol).name}</h3>
                <p className="muted small">
                  Bid {formatMarketPrice(selected?.bid, symbol)} · Ask{' '}
                  {formatMarketPrice(selected?.ask, symbol)} · Spread{' '}
                  {formatSpread(selected)} · Day{' '}
                  <span className={`market-change is-${changeDirection(selected)}`}>
                    {formatChange(selected)}
                  </span>
                  {' '}· High {formatMarketPrice(selected?.high, symbol)} · Low{' '}
                  {formatMarketPrice(selected?.low, symbol)}
                  {isFallbackQuote(selected)
                    ? ' · No live quote (market closed or IG snapshot unavailable) — showing last candle close'
                    : ''}
                </p>
              </div>
              <div className="market-chart-controls">
                <div className="segmented" role="group" aria-label="Timeframe">
                  {MARKET_TIMEFRAMES.map((tf) => (
                    <button
                      key={tf.id}
                      type="button"
                      className={timeframe === tf.id ? 'active' : ''}
                      aria-pressed={timeframe === tf.id}
                      onClick={() => updatePrefs({ timeframe: tf.id })}
                    >
                      {tf.label}
                    </button>
                  ))}
                </div>
                <div className="segmented" role="group" aria-label="Chart type">
                  <button
                    type="button"
                    className={chartType === 'candles' ? 'active' : ''}
                    aria-pressed={chartType === 'candles'}
                    onClick={() => updatePrefs({ chartType: 'candles' })}
                  >
                    Candles
                  </button>
                  <button
                    type="button"
                    className={chartType === 'line' ? 'active' : ''}
                    aria-pressed={chartType === 'line'}
                    onClick={() => updatePrefs({ chartType: 'line' })}
                  >
                    Line
                  </button>
                </div>
              </div>
            </div>
            <MarketChart
              candles={candleRows}
              symbol={symbol}
              timeframe={timeframe}
              chartType={chartType}
              smc={smc}
            />
            <p className="muted small market-foot">
              Source: IG{environment ? ` (${environment})` : ''} · Updated{' '}
              {formatMarketDateTime(fetchedAt)}
              {autoRefresh ? ' · Prices refresh every 15 seconds, candles every minute.' : ' · Live refresh is off.'}
              {' '}Prices are indicative and may be delayed; check IG before trading.
            </p>
          </div>
          {smcOn && <SmcPanel smc={smc} backtest={smcBacktest} symbol={symbol} timeframe={timeframe} />}
        </>
      )}

      {configured && !loading && quotes.length === 0 && !error && (
        <div className="card">
          <p className="muted">No market prices returned yet.</p>
          <div className="row" style={{ marginTop: 12 }}>
            <button type="button" className="btn" onClick={refreshAll}>Refresh</button>
          </div>
        </div>
      )}
    </div>
  );
}
