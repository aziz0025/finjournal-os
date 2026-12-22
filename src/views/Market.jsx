import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  describeError, fetchMarketBackgroundStatus,
  fetchMarketNotificationPrefs, fetchMarketPrices,
  fetchMarketSignals, fetchTelegramStatus, recordMarketSignal,
  runMarketBackgroundEvaluation, saveMarketNotificationPrefs,
  saveMarketPushSubscription, sendTelegramTest, updateMarketSignal,
} from '../api.js';
import { ErrorBox, Icon, Loading } from '../components/ui.jsx';
import {
  MARKET_MAX_CANDLES, MARKET_SECRET_NAMES, MARKET_SYMBOLS, MARKET_TIMEFRAMES,
  candleRange, changeDirection, formatCandleTime, formatChange,
  formatMarketDateTime, formatMarketPrice, formatSpread,
  isFallbackQuote, isMarketSymbol, isMarketTimeframe, marketSymbol,
  normalizeCandles, quoteStatusLabel, sanitizeMarketQuote,
} from '../lib/market.js';
import { analyzeSmc, backtestSmc, smcLabelLayout } from '../lib/smc.js';
import {
  DEFAULT_VISIBLE_BARS, candleGapIndices, chartBounds, clampChartView,
  isDefaultChartView, layoutChartLabels, panChartView,
  visibleCandleRange, zoomChartView,
} from '../lib/chartViewport.js';
import {
  MT_IMPORT_MAX_FILE_BYTES, MT_IMPORT_MAX_ROWS, MT_ROLLING_CANDLES,
  MT_SERVER_OFFSETS, aggregateMtCandles,
  detectMtFilename, formatServerOffset, parseMetaTraderHistory,
  planMtImportBatches,
} from '../lib/mtImport.js';
import {
  SIGNAL_MIN_CONFIDENCE, SIGNAL_MIN_RR, SIGNAL_ORDER_TYPES,
  SIGNAL_STATUSES, SIGNAL_TIMEFRAME, backgroundEvaluatorSummary,
  buildSignalRecord, evaluateSignal, signalCooldownBlock,
  signalEventLabel,
} from '../lib/signals.js';
import { registerServiceWorker } from '../lib/serviceWorker.js';
import { getNumberLocale, translateText } from '../lib/i18n.js';

/* Market (v13.17.7) — SMC Analysis Robot + strict M5 signal
   history (read-only) + IG prices + Telegram alerts + the
   every-minute background evaluator (pg_cron/pg_net server-side,
   so collection, signal evaluation and Telegram alerts continue
   with the app closed; this page only shows its last check).
   Signals are
   M5 XAUUSD/EURUSD only (min 1:3 RR, confidence >= 70, kill
   zone + HTF + sweep + displacement + FVG/OB); other timeframes
   are analysis only and never recorded or notified.
   The browser never sees IG credentials: it calls the
   `market-prices` Edge Function with the signed-in user's token,
   and the function (holding the IG secrets) returns snapshots and
   candles. Nothing here can place, change or close a trade. */

// Own candles: snapshot polling 5s builds/stores OHLC server-side;
// candle reads are own DB only, no IG historical allowance.
const SNAPSHOT_REFRESH_MS = 5_000;
const CANDLE_REFRESH_MS = 15_000;
const HTF_TTL_MS = 60_000;
const PREFS_KEY = 'fj-market-prefs';
const CACHE_KEY = 'fj-market-cache-v3'; // XAUUSD/EURUSD cache
function loadMarketCache() {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY) || '{}'); } catch { return {}; }
}
function saveMarketCache(patch) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ ...loadMarketCache(), ...patch }));
  } catch { /* storage full/blocked: cache is best-effort */ }
}
export function candleBackoffMs(failures, message = '') {
    return Math.min(1_800_000, 60_000 * 2 ** Math.max(0, failures - 1));
}

function loadPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    return {
      symbol: isMarketSymbol(saved.symbol) ? saved.symbol : 'XAUUSD',
      timeframe: isMarketTimeframe(saved.timeframe) ? saved.timeframe : 'M5',
      chartType: saved.chartType === 'line' ? 'line' : 'candles',
      smc: saved.smc !== false,
    };
  } catch {
    return { symbol: 'XAUUSD', timeframe: 'M5', chartType: 'candles', smc: true };
  }
}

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
          (the publishable <code>sb_publishable_</code> key is not a JWT,
          so the platform check would reject the background call; this
          function still verifies the signed-in approved user / internal
          cron secret itself — every other function keeps Verify JWT ON),
          and deploy.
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
        snapshots and own stored candles. It has no order or position
        endpoints, so it cannot open, change or close any trade.
      </p>
    </div>
  );
}

function MarketChart({ candles, symbol, timeframe, chartType, smc }) {
  const [hover, setHover] = useState(null);
  const [view, setView] = useState(null); // null = latest ~120 candles
  const [dragging, setDragging] = useState(false);
  const svgRef = useRef(null);
  const pointers = useRef(new Map());
  const gesture = useRef(null);
  const lastTap = useRef(0);
  const prevCount = useRef(0);
  const clipId = React.useId().replace(/[^a-zA-Z0-9]/g, '');
  const rows = useMemo(() => normalizeCandles(candles, symbol), [candles, symbol]);
  const range = useMemo(() => {
    const base = candleRange(rows);
    if (!base || !smc?.signal) return base;
    const levels = [smc.signal.entry, smc.signal.stop, smc.signal.target].filter(Number.isFinite);
    if (!levels.length) return base;
    return { min: Math.min(base.min, ...levels), max: Math.max(base.max, ...levels) };
  }, [rows, smc]);

  const W = 960;
  const H = 420;
  const padL = 8;
  const padR = 92;
  const padT = 14;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const bounds = useMemo(() => {
    if (!range) return null;
    const b = chartBounds(rows.length, range.min, range.max);
    const tail = rows.slice(-DEFAULT_VISIBLE_BARS);
    if (tail.length) {
      let lo = Math.min(...tail.map((r) => r.low));
      let hi = Math.max(...tail.map((r) => r.high));
      const levels = [smc?.signal?.entry, smc?.signal?.stop, smc?.signal?.target].filter(Number.isFinite);
      if (levels.length) { lo = Math.min(lo, ...levels); hi = Math.max(hi, ...levels); }
      const pad = hi > lo ? (hi - lo) * 0.06 : Math.max(Math.abs(hi) * 0.001, 0.0001);
      b.default = { ...b.default, min: lo - pad, max: hi + pad };
    }
    return b;
  }, [rows, range, smc]);
  const effective = view && bounds ? clampChartView(view, bounds) : bounds?.default;

  // Live refresh appending a candle: a zoomed view parked at the right
  // edge follows the new candle; a view looking at history stays put.
  useEffect(() => {
    const prev = prevCount.current;
    prevCount.current = rows.length;
    if (!prev || rows.length <= prev) return;
    setView((current) => {
      if (!current || current.end < prev - 1.01) return current;
      const delta = rows.length - prev;
      return { ...current, start: current.start + delta, end: current.end + delta };
    });
  }, [rows.length]);

  const toData = useCallback((clientX, clientY) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect?.width || !rect?.height || !effective) return null;
    const px = ((clientX - rect.left) / rect.width) * W;
    const py = ((clientY - rect.top) / rect.height) * H;
    return {
      px, py,
      index: effective.start + ((px - padL) / plotW) * (effective.end - effective.start),
      price: effective.max - ((py - padT) / plotH) * (effective.max - effective.min),
    };
  }, [effective, plotW, plotH]);

  const zoomAt = useCallback((factor, clientX, clientY) => {
    if (!bounds) return;
    const anchor = clientX === undefined
      ? {
        index: (effective.start + effective.end) / 2,
        price: (effective.min + effective.max) / 2,
      }
      : toData(clientX, clientY);
    if (!anchor) return;
    setView(zoomChartView(effective, factor, anchor.index, anchor.price, bounds));
  }, [bounds, effective, toData]);

  // Wheel zoom must not scroll the page: React attaches wheel as
  // passive, so bind a non-passive listener directly.
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return undefined;
    const onWheel = (event) => {
      event.preventDefault();
      const strength = event.ctrlKey ? 0.01 : 0.0016;
      const factor = Math.exp(-event.deltaY * strength);
      zoomAt(Math.min(1.6, Math.max(0.625, factor)), event.clientX, event.clientY);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAt]);

  if (!rows.length || !range || !effective) {
    return (
      <div className="market-chart-empty">
        <p className="muted">No candles returned for {symbol} yet. The market may be closed — try Refresh or another timeframe.</p>
      </div>
    );
  }

  const x = (i) => padL + ((i - effective.start) / (effective.end - effective.start)) * plotW;
  const y = (v) => padT + (1 - (v - effective.min) / (effective.max - effective.min)) * plotH;
  const step = plotW / Math.max(1, effective.end - effective.start);
  const bodyW = Math.max(2, Math.min(22, step * 0.62));
  const ticks = Array.from({ length: 5 }, (_, i) => effective.min + ((effective.max - effective.min) * i) / 4);
  const timeTicks = [0, 0.25, 0.5, 0.75, 1].map(
    (f) => effective.start + f * (effective.end - effective.start),
  );
  const last = rows[rows.length - 1];
  const active = hover !== null && rows[hover] ? rows[hover] : last;
  const visible = visibleCandleRange(effective, rows.length);
  const visibleRows = rows.slice(visible.from, visible.to + 1);
  const linePoints = visibleRows
    .map((row, k) => `${x(visible.from + k).toFixed(1)},${y(row.close).toFixed(1)}`).join(' ');
  const clampLabelX = (px) => Math.max(padL + 4, Math.min(padL + plotW - 76, px));
  const clampLabelY = (py) => Math.max(padT + 10, Math.min(padT + plotH - 4, py));
  const gapIndices = candleGapIndices(rows, timeframe);
  const smcLabels = [];
  if (smc?.ready) {
    if (smc.range) smcLabels.push({ key: 'eq', x: padL + 4, y: y(smc.range.eq) - 4, width: 90 });
    smc.fvgs.filter((f) => !f.mitigated && !f.inverted).slice(-4).forEach((f, i) =>
      smcLabels.push({ key: `fvg-${i}`, x: clampLabelX(x(Math.min(f.index, rows.length - 1)) + 3), y: y(f.top) - 3 }));
    smc.blocks.filter((b) => !b.violated).slice(-3).forEach((b, i) =>
      smcLabels.push({ key: `ob-${i}`, x: clampLabelX(x(Math.min(b.fromIndex, rows.length - 1)) + 3), y: y(b.bottom) + 12 }));
    smc.events.slice(-4).forEach((e, i) =>
      smcLabels.push({ key: `ev-${i}`, x: clampLabelX(x(Math.min(e.index, rows.length - 1))), y: y(e.level) + (e.direction === 'up' ? -5 : 13) }));
    smc.sweeps.slice(-3).forEach((sw, i) =>
      smcLabels.push({ key: `sw-${i}`, x: clampLabelX(x(Math.min(sw.index, rows.length - 1))), y: y(sw.extreme) + (sw.direction === 'up' ? 14 : -6), width: 90 }));
    if (smc.signal?.entry) {
      smcLabels.push({ key: 'entry', x: padL + 4, y: y(smc.signal.entry) - 4, width: 130 });
      smcLabels.push({ key: 'stop', x: padL + 4, y: y(smc.signal.stop) + 12, width: 130 });
      smcLabels.push({ key: 'target', x: padL + 4, y: y(smc.signal.target) - 4, width: 130 });
    }
  }
  const labelPos = layoutChartLabels(smcLabels, { minGap: 14, minY: padT + 10, maxY: padT + plotH - 4 });

  const setHoverAt = (clientX, clientY) => {
    const data = toData(clientX, clientY);
    if (!data) return;
    setHover(Math.max(0, Math.min(rows.length - 1, Math.round(data.index))));
  };

  const onPointerDown = (event) => {
    event.currentTarget.setPointerCapture?.(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      gesture.current = {
        mode: 'pinch',
        dist: Math.hypot(a.x - b.x, a.y - b.y),
        midX: (a.x + b.x) / 2,
        midY: (a.y + b.y) / 2,
        moved: 99,
      };
      setDragging(true);
      return;
    }
    gesture.current = {
      mode: 'pan', lastX: event.clientX, lastY: event.clientY,
      startX: event.clientX, startY: event.clientY,
      startedAt: Date.now(), moved: 0, pointerType: event.pointerType,
    };
    setHoverAt(event.clientX, event.clientY);
  };

  const onPointerMove = (event) => {
    const tracked = pointers.current.get(event.pointerId);
    if (!tracked) {
      // Plain mouse hover (no button held): crosshair only.
      if (event.pointerType === 'mouse' && !event.buttons) {
        setHoverAt(event.clientX, event.clientY);
      }
      return;
    }
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const g = gesture.current;
    if (!g || !bounds) return;
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect?.width) return;
    const scaleX = W / rect.width;
    const scaleY = H / rect.height;

    if (g.mode === 'pinch' && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const midX = (a.x + b.x) / 2;
      const midY = (a.y + b.y) / 2;
      const spanX = effective.end - effective.start;
      const spanY = effective.max - effective.min;
      const panned = panChartView(
        effective,
        -((midX - g.midX) * scaleX / plotW) * spanX,
        ((midY - g.midY) * scaleY / plotH) * spanY,
        bounds,
      );
      const anchor = toData(midX, midY);
      setView(anchor && g.dist > 0
        ? zoomChartView(panned, dist / g.dist, anchor.index, anchor.price, bounds)
        : panned);
      gesture.current = { ...g, dist, midX, midY };
      return;
    }

    const dx = event.clientX - g.lastX;
    const dy = event.clientY - g.lastY;
    g.moved = Math.max(g.moved, Math.hypot(event.clientX - g.startX, event.clientY - g.startY));
    if (g.moved > 4) setDragging(true);
    if (dx || dy) {
      const spanX = effective.end - effective.start;
      const spanY = effective.max - effective.min;
      setView(panChartView(
        effective,
        -((dx * scaleX) / plotW) * spanX,
        ((dy * scaleY) / plotH) * spanY,
        bounds,
      ));
    }
    gesture.current = { ...g, lastX: event.clientX, lastY: event.clientY };
    setHoverAt(event.clientX, event.clientY);
  };

  const endPointer = (event) => {
    const g = gesture.current;
    pointers.current.delete(event.pointerId);
    if (pointers.current.size === 1) {
      // Pinch -> one finger left: restart pan from that finger.
      const [only] = [...pointers.current.values()];
      gesture.current = {
        mode: 'pan', lastX: only.x, lastY: only.y, startX: only.x, startY: only.y,
        startedAt: Date.now(), moved: 99, pointerType: event.pointerType,
      };
      return;
    }
    if (pointers.current.size > 0) return;
    setDragging(false);
    if (g && g.mode === 'pan' && g.moved <= 6 && Date.now() - g.startedAt < 400) {
      setHoverAt(event.clientX, event.clientY);
      if (g.pointerType === 'touch') {
        const now = Date.now();
        if (now - lastTap.current < 350) { setView(null); lastTap.current = 0; }
        else lastTap.current = now;
      }
    }
    gesture.current = null;
  };

  const onKeyDown = (event) => {
    if (!bounds) return;
    const spanX = effective.end - effective.start;
    const spanY = effective.max - effective.min;
    const pan = (di, dp) => setView(panChartView(effective, di, dp, bounds));
    if (event.key === 'ArrowLeft') pan(-spanX * 0.1, 0);
    else if (event.key === 'ArrowRight') pan(spanX * 0.1, 0);
    else if (event.key === 'ArrowUp') pan(0, spanY * 0.1);
    else if (event.key === 'ArrowDown') pan(0, -spanY * 0.1);
    else if (event.key === '+' || event.key === '=') zoomAt(1.4);
    else if (event.key === '-' || event.key === '_') zoomAt(1 / 1.4);
    else if (event.key === '0') setView(null);
    else return;
    event.preventDefault();
  };

  return (
    <div className="market-chart-wrap">
      <div className="market-ohlc" aria-live="polite">
        <span>{formatMarketDateTime(active.time)}</span>
        <span>O <strong>{formatMarketPrice(active.open, symbol)}</strong></span>
        <span>H <strong>{formatMarketPrice(active.high, symbol)}</strong></span>
        <span>L <strong>{formatMarketPrice(active.low, symbol)}</strong></span>
        <span>C <strong>{formatMarketPrice(active.close, symbol)}</strong></span>
        <span className="market-chart-tools" role="group" aria-label="Chart zoom">
          <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => zoomAt(1.4)}>+</button>
          <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => zoomAt(1 / 1.4)}>−</button>
          <button
            type="button" aria-label="Reset chart view" title="Reset view (double-click chart)"
            onClick={() => setView(null)}
            disabled={!view || isDefaultChartView(effective, bounds)}
          >
            Reset
          </button>
        </span>
      </div>
      <svg
        ref={svgRef}
        className={`market-chart${dragging ? ' is-dragging' : ''}`}
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        tabIndex={0}
        aria-label={`${symbol} ${timeframe} ${chartType === 'line' ? 'line' : 'candlestick'} chart, ${rows.length} candles, last close ${formatMarketPrice(last.close, symbol)}. Drag to pan, scroll or pinch to zoom, double-click to reset.`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onPointerLeave={() => { if (!pointers.current.size) setHover(null); }}
        onDoubleClick={() => setView(null)}
        onKeyDown={onKeyDown}
      >
        <defs>
          <clipPath id={`market-plot-${clipId}`}>
            <rect x={padL} y={padT} width={plotW} height={plotH} />
          </clipPath>
        </defs>
        {ticks.map((tick) => (
          <g key={tick}>
            <line x1={padL} x2={padL + plotW} y1={y(tick)} y2={y(tick)} className="market-gridline" />
            <text x={padL + plotW + 8} y={y(tick) + 4} className="market-axis">
              {formatMarketPrice(tick, symbol)}
            </text>
          </g>
        ))}
        <g clipPath={`url(#market-plot-${clipId})`}>
          <line
            x1={padL} x2={padL + plotW} y1={y(last.close)} y2={y(last.close)}
            className="market-last-line"
          />
          {gapIndices.filter((i) => i > visible.from && i <= visible.to).map((i) => (
            <line key={`gap-${i}`} x1={x(i - 0.5)} x2={x(i - 0.5)} y1={padT} y2={padT + plotH} className="market-gap-line" />
          ))}
          {chartType === 'line' ? (
            <polyline points={linePoints} className="market-line" fill="none" />
          ) : visibleRows.map((row, k) => {
            const i = visible.from + k;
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
                  <text x={labelPos.eq?.x ?? padL + 4} y={labelPos.eq?.y ?? clampLabelY(y(smc.range.eq) - 4)} className="smc-label">EQ · {smc.range.zone}</text>
                </>
              )}
              {smc.fvgs.filter((f) => !f.mitigated && !f.inverted).slice(-4).map((f, i) => (
                <g key={`fvg-${i}`}>
                  <rect x={x(Math.min(f.index, rows.length - 1))} width={Math.max(0, padL + plotW - x(Math.min(f.index, rows.length - 1)))} y={y(f.top)} height={Math.max(1, y(f.bottom) - y(f.top))} className={f.direction === 'up' ? 'smc-fvg-up' : 'smc-fvg-down'} />
                  <text x={labelPos[`fvg-${i}`]?.x} y={labelPos[`fvg-${i}`]?.y} className="smc-label">{f.kind}</text>
                </g>
              ))}
              {smc.blocks.filter((b) => !b.violated).slice(-3).map((b, i) => (
                <g key={`ob-${i}`}>
                  <rect x={x(Math.min(b.fromIndex, rows.length - 1))} width={Math.max(0, padL + plotW - x(Math.min(b.fromIndex, rows.length - 1)))} y={y(b.top)} height={Math.max(1, y(b.bottom) - y(b.top))} className={b.direction === 'up' ? 'smc-ob-up' : 'smc-ob-down'} />
                  <text x={labelPos[`ob-${i}`]?.x} y={labelPos[`ob-${i}`]?.y} className="smc-label">{b.kind}</text>
                </g>
              ))}
              {smc.events.slice(-4).map((e, i) => (
                <g key={`ev-${i}`}>
                  <line x1={x(Math.min(e.swingIndex, rows.length - 1))} x2={x(Math.min(e.index, rows.length - 1))} y1={y(e.level)} y2={y(e.level)} className={e.direction === 'up' ? 'smc-event-up' : 'smc-event-down'} />
                  <text x={labelPos[`ev-${i}`]?.x} y={labelPos[`ev-${i}`]?.y} textAnchor="middle" className="smc-label">{e.kind}</text>
                </g>
              ))}
              {smc.sweeps.slice(-3).map((sw, i) => (
                <text key={`sw-${i}`} x={labelPos[`sw-${i}`]?.x} y={labelPos[`sw-${i}`]?.y} textAnchor="middle" className="smc-label">{sw.side} sweep</text>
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
                      <text x={padL + 4} y={labelPos.entry?.y ?? labelY.entry} className="smc-label">Entry {formatMarketPrice(smc.signal.entry, symbol)}</text>
                      <text x={padL + 4} y={labelPos.stop?.y ?? labelY.stop} className="smc-label">SL {formatMarketPrice(smc.signal.stop, symbol)}</text>
                      <text x={padL + 4} y={labelPos.target?.y ?? labelY.target} className="smc-label">TP {formatMarketPrice(smc.signal.target, symbol)}</text>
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
        </g>
        {timeTicks.map((indexValue, k) => {
          const i = Math.max(0, Math.min(rows.length - 1, Math.round(indexValue)));
          return (
            <text
              key={k}
              x={Math.max(padL + 24, Math.min(padL + plotW - 24, x(indexValue)))}
              y={H - 8}
              textAnchor="middle"
              className="market-axis"
            >
              {formatCandleTime(rows[i].time, timeframe)}
            </text>
          );
        })}
      </svg>
      <p className="muted small market-chart-hint">
        Drag to pan · Scroll or pinch to zoom · Double-click / double-tap to reset
      </p>
    </div>
  );
}

function SmcPanel({ smc, backtest, symbol, timeframe, currentPrice, spread }) {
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
  const record = buildSignalRecord(sig, {
    symbol, timeframe, currentPrice, spread,
  });
  return (
    <div className="card smc-panel">
      <div className="smc-panel-head">
        <h3>SMC Analysis Robot · {symbol} {timeframe}</h3>
        {record && (
          <span className={`badge signal-order is-${record.direction}`}>
            {record.order_type}
          </span>
        )}
        <span className={`badge smc-state is-${sig.state || 'waiting'}`}>{stateLabel}</span>
      </div>
      <p className="muted small">
        Read-only analysis on FinJournal own stored candles — it cannot place,
        change or close any trade, and it is not financial advice.
        Signals are {SIGNAL_TIMEFRAME} only, minimum 1:{SIGNAL_MIN_RR} RR,
        confidence at least {SIGNAL_MIN_CONFIDENCE}/100, with kill zone,
        HTF alignment, liquidity sweep, displacement and an FVG/OB entry
        zone all required.
        {timeframe !== SIGNAL_TIMEFRAME
          ? ` This ${timeframe} view is analysis only — nothing here is recorded or notified; switch to ${SIGNAL_TIMEFRAME} for signals.`
          : record
            ? ` This setup is recorded in the signal history below as a ${record.order_type}.`
            : sig.qualityFailures?.length
              ? ` Not recorded/notified: ${sig.qualityFailures.join(' ')}`
              : ''}
      </p>
      <div className="smc-grid kpi-cards">
        <div><span>HTF bias</span><strong>{smc.bias.label}</strong><small>{smc.bias.source}</small></div>
        <div><span>Structure</span><strong>{smc.trend}</strong><small>{smc.lastEvent ? `${smc.lastEvent.kind} ${smc.lastEvent.direction}` : 'No break yet'}</small></div>
        <div><span>Dealing range</span><strong>{smc.range ? smc.range.zone : '—'}</strong><small>{smc.range ? `${Math.round(smc.range.positionPct * 100)}% of range` : ''}</small></div>
        <div><span>Kill zone (NY)</span><strong>{smc.killZone.active.length ? 'Active' : 'Outside'}</strong><small>{smc.killZone.label}</small></div>
        <div><span>Direction</span><strong>{sig.direction === 'up' ? 'Long idea' : sig.direction === 'down' ? 'Short idea' : '—'}</strong><small>Confidence {sig.confidence ?? 0}/100</small></div>
        <div><span>Entry</span><strong>{formatMarketPrice(sig.entry, symbol)}</strong><small>{sig.entryZone ? `${formatMarketPrice(sig.entryZone.bottom, symbol)} – ${formatMarketPrice(sig.entryZone.top, symbol)}` : ''}</small></div>
        <div><span>Stop loss</span><strong>{formatMarketPrice(sig.stop, symbol)}</strong><small>{sig.risk ? `Risk ${formatMarketPrice(sig.risk, symbol, { allowZero: true })}` : ''}</small></div>
        <div><span>Take profit</span><strong>{formatMarketPrice(sig.target, symbol)}</strong><small>{sig.target && sig.rr ? `${Number(sig.rr).toFixed(2)}R at opposing liquidity/structure` : 'No opposing level at 1:3 — rejected'}</small></div>
      </div>
      {sig.reasons?.length > 0 && (
        <ul className="smc-reasons">
          {sig.reasons.map((r) => <li key={r}>{r}</li>)}
        </ul>
      )}
      {sig.invalidation && <p className="muted small"><strong>Invalidation:</strong> {sig.invalidation}</p>}
      {backtest && (
        <div className="smc-backtest">
          <h4>Backtest on these own stored candles ({backtest.bars} bars)</h4>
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



/* Signal history + notification center (v13.15.3). Shared strict
   M5 SMC
   analysis signals recorded by the robot: order type, entry zone,
   SL/TP, status and result. Analysis only — nothing here can
   place, change or close a trade. Notifications are in-app plus
   browser notifications while the app is open/installed; closed-
   app push needs Web Push (VAPID) server keys, wired below but
   inactive until VITE_VAPID_PUBLIC_KEY is configured. */
const NOTIFICATIONS_KEY = 'fj-market-notifications-v1';
const VAPID_PUBLIC_KEY = import.meta.env.VITE_VAPID_PUBLIC_KEY || '';

function loadNotifications() {
  try {
    const rows = JSON.parse(localStorage.getItem(NOTIFICATIONS_KEY) || '[]');
    return Array.isArray(rows) ? rows.slice(0, 100) : [];
  } catch { return []; }
}
function saveNotifications(rows) {
  try {
    localStorage.setItem(NOTIFICATIONS_KEY, JSON.stringify(rows.slice(0, 100)));
  } catch { /* storage full/blocked: notifications are best-effort */ }
}

/* v13.17.7: one shared registration for the whole app (safe cache +
 * update in lib/serviceWorker.js); Market reuses it for push. */
const registerMarketServiceWorker = registerServiceWorker;

function urlBase64ToUint8Array(base64) {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

async function showBrowserNotification(rawTitle, rawBody) {
  const title = translateText(rawTitle);
  const body = translateText(rawBody);
  if (!('Notification' in window) || Notification.permission !== 'granted') {
    return;
  }
  try {
    const registration = await registerMarketServiceWorker();
    if (registration?.showNotification) {
      await registration.showNotification(title, {
        body, icon: './favicon.svg', badge: './favicon.svg',
        tag: `finjournal-signal-${title}`,
      });
      return;
    }
  } catch { /* fall through to the plain Notification constructor */ }
  try { new Notification(title, { body, icon: './favicon.svg' }); }
  catch { /* browser refused (e.g. needs a service worker) */ }
}

function SignalHistoryPanel({
  signals, signalsError, notifications, prefs, onPrefsChange,
  onMarkAllRead, browserPermission, onEnableNotifications,
  pushState, telegramStatus, telegramTestState, onTelegramTest,
  backgroundStatus, backgroundRunState, onRunBackground,
}) {
  const [symbolFilter, setSymbolFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [orderFilter, setOrderFilter] = useState('all');
  const [showNotifications, setShowNotifications] = useState(false);
  const unread = notifications.filter((n) => !n.read).length;
  const visible = signals.filter((s) => (
    (symbolFilter === 'all' || s.symbol === symbolFilter)
    && (statusFilter === 'all' || s.status === statusFilter)
    && (orderFilter === 'all' || s.order_type === orderFilter)
  ));
  const toggleSymbol = (symbol) => {
    const symbols = prefs.symbols.includes(symbol)
      ? prefs.symbols.filter((x) => x !== symbol)
      : [...prefs.symbols, symbol];
    onPrefsChange({ ...prefs, symbols });
  };
  return (
    <div className="card section-box signal-panel">
      <div className="signal-panel-head">
        <h3>SMC Signal History</h3>
        <button
          type="button" className="btn signal-bell"
          aria-expanded={showNotifications}
          aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`}
          onClick={() => setShowNotifications((v) => !v)}
        >
          <Icon name="bell" size={15} />
          Notifications{unread ? ` (${unread})` : ''}
        </button>
      </div>
      <p className="muted small">
        Strict M5 signals only: a ready / waiting-retrace XAUUSD or
        EURUSD setup is recorded once only when it reaches at least
        1:{SIGNAL_MIN_RR} RR to the nearest opposing liquidity/structure,
        confidence at least {SIGNAL_MIN_CONFIDENCE}/100, inside a kill
        zone with HTF alignment, a liquidity sweep, displacement and an
        FVG/OB entry zone (2-hour cooldown per symbol/direction). Other
        timeframes are analysis only. Each signal keeps its order type
        (Market Buy/Sell, Buy/Sell Limit/Stop), entry zone, stop loss
        and take profit, then is followed to TP, SL, Expired or
        Invalidated. Analysis history only — it cannot place or change
        trades, and it is not financial advice.
      </p>
      <div className="signal-telegram">
        <strong>Telegram alerts</strong>
        {telegramStatus === null ? (
          <span className="muted small">
            Checking Telegram configuration…
          </span>
        ) : telegramStatus.configured ? (
          <span className="muted small">
            Configured — new, triggered, TP and SL M5 signals are sent
            to Telegram by the market-prices function.
          </span>
        ) : (
          <span className="muted small">
            Not configured — add{' '}
            {(telegramStatus.missing?.length
              ? telegramStatus.missing
              : ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID'])
              .map((name) => <code key={name}>{name}</code>)
              .reduce((acc, el) => (acc.length ? [...acc, ' and ', el] : [el]), [])}
            {' '}in Supabase → Edge Functions → Secrets (values there
            only, never in GitHub, the website or chat), redeploy
            market-prices, then refresh.
          </span>
        )}
        {telegramStatus?.can_test && (
          <button
            type="button" className="btn"
            onClick={onTelegramTest}
            disabled={telegramTestState === 'sending'}
          >
            {telegramTestState === 'sending'
              ? 'Sending test…' : 'Send Telegram test'}
          </button>
        )}
        {telegramTestState && telegramTestState !== 'sending' && (
          <span className="muted small" role="status">
            {telegramTestState}
          </span>
        )}
      </div>
      <div className="signal-telegram signal-background">
        <strong>Background evaluator</strong>
        {backgroundStatus === null ? (
          <span className="muted small">
            Checking the background evaluator…
          </span>
        ) : (() => {
          const summary = backgroundEvaluatorSummary(
            backgroundStatus.last_run || null, new Date());
          const lastRun = backgroundStatus.last_run || null;
          return (
            <span className="muted small">
              {backgroundStatus.setup_required
                ? 'Not set up yet — run upgrade-v13.15.2.sql then upgrade-v13.15.3.sql and finish BACKGROUND-EVALUATOR-SETUP-v13.15.3.md (pg_cron + pg_net every minute, MARKET_CRON_SECRET in Edge Function secrets and market_cron_secret in Vault; values there only, never in GitHub, the website or chat).'
                : `${summary.label}. `
                  + (summary.lastCheckAt
                    ? `Last background check ${formatMarketDateTime(summary.lastCheckAt)}`
                      + `${lastRun?.trigger ? ` (${lastRun.trigger})` : ''}`
                      + `${summary.status ? ` · status ${summary.status}` : ''}. `
                    : 'No background check has run yet. ')
                  + `Next expected about ${formatMarketDateTime(summary.nextExpectedAt)}. `
                  + 'It collects XAUUSD/EURUSD and evaluates strict M5 signals every minute, even with the app closed.'
                  + (summary.errorCode
                    ? ` Last error: ${summary.errorCode}.` : '')
                  + (!backgroundStatus.cron_secret_configured
                    ? ' MARKET_CRON_SECRET is not configured in Edge Function secrets yet.'
                    : '')}
            </span>
          );
        })()}
        {backgroundStatus?.can_run_manual && (
          <button
            type="button" className="btn"
            onClick={onRunBackground}
            disabled={backgroundRunState === 'running'}
          >
            {backgroundRunState === 'running'
              ? 'Running check…' : 'Run background check now'}
          </button>
        )}
        {backgroundRunState && backgroundRunState !== 'running' && (
          <span className="muted small" role="status">
            {backgroundRunState}
          </span>
        )}
      </div>
      {signalsError && (
        <p className="alert alert-warn" role="alert">{signalsError}</p>
      )}

      {showNotifications && (
        <div className="signal-notifications">
          <div className="signal-notifications-head">
            <strong>Notification center</strong>
            {unread > 0 && (
              <button type="button" className="btn" onClick={onMarkAllRead}>
                Mark all read
              </button>
            )}
          </div>
          {notifications.length ? (
            <ul className="signal-notification-list">
              {notifications.map((n) => (
                <li key={n.id} className={n.read ? '' : 'is-unread'}>
                  <strong>{n.title}</strong>
                  <span>{n.body}</span>
                  <small>{formatMarketDateTime(n.at)}</small>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small">
              No notifications yet. New, triggered, TP, SL, expired and
              invalidated signals will appear here.
            </p>
          )}
          <div className="signal-prefs">
            <label>
              <input
                type="checkbox" checked={prefs.in_app_enabled}
                onChange={(e) => onPrefsChange(
                  { ...prefs, in_app_enabled: e.target.checked })}
              />
              <span>In-app notifications</span>
            </label>
            <label>
              <input
                type="checkbox" checked={prefs.browser_enabled}
                onChange={(e) => onPrefsChange(
                  { ...prefs, browser_enabled: e.target.checked })}
              />
              <span>Browser notifications (while the app is open)</span>
            </label>
            {MARKET_SYMBOLS.map((def) => (
              <label key={def.symbol}>
                <input
                  type="checkbox"
                  checked={prefs.symbols.includes(def.symbol)}
                  onChange={() => toggleSymbol(def.symbol)}
                />
                <span>{def.symbol}</span>
              </label>
            ))}
            <label className="signal-min-confidence">
              <span>Minimum confidence</span>
              <input
                type="number" min="0" max="100" step="5"
                value={prefs.min_confidence}
                aria-label="Minimum confidence for notifications"
                onChange={(e) => onPrefsChange({
                  ...prefs,
                  min_confidence: Math.max(0, Math.min(100,
                    Number(e.target.value) || 0)),
                })}
              />
            </label>
          </div>
          <div className="row signal-enable-row">
            <button
              type="button" className="btn btn-primary"
              onClick={onEnableNotifications}
              disabled={browserPermission === 'granted' && prefs.browser_enabled}
            >
              {browserPermission === 'granted'
                ? 'Browser notifications enabled'
                : 'Enable notifications'}
            </button>
            {browserPermission === 'denied' && (
              <span className="muted small">
                Notifications are blocked in this browser — allow them in
                the browser/site settings, then try again.
              </span>
            )}
            {browserPermission === 'unsupported' && (
              <span className="muted small">
                This browser does not support notifications; in-app
                notifications above still work.
              </span>
            )}
          </div>
          <p className="muted small">
            Browser notifications work on phone, tablet and computer while
            FinJournal OS is open or installed. Notifications while the
            app is fully closed need Web Push server keys (VAPID), which
            are {VAPID_PUBLIC_KEY
              ? `configured — this device is ${pushState}.`
              : 'not configured yet, so closed-app push is not active.'}
          </p>
        </div>
      )}

      <div className="signal-filters">
        <label className="field">
          <span>Symbol</span>
          <select value={symbolFilter} aria-label="Filter signals by symbol"
            onChange={(e) => setSymbolFilter(e.target.value)}>
            <option value="all">All symbols</option>
            {MARKET_SYMBOLS.map((def) => (
              <option key={def.symbol} value={def.symbol}>{def.symbol}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Status</span>
          <select value={statusFilter} aria-label="Filter signals by status"
            onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="all">All statuses</option>
            {SIGNAL_STATUSES.map((status) => (
              <option key={status} value={status}>{status}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Order type</span>
          <select value={orderFilter} aria-label="Filter signals by order type"
            onChange={(e) => setOrderFilter(e.target.value)}>
            <option value="all">All order types</option>
            {SIGNAL_ORDER_TYPES.map((type) => (
              <option key={type} value={type}>{type}</option>
            ))}
          </select>
        </label>
      </div>

      {visible.length ? (
        <ul className="signal-list">
          {visible.map((s) => (
            <li key={s.id || s.dedupe_key} className="signal-row">
              <div className="signal-row-head">
                <strong>{s.symbol} {s.timeframe}</strong>
                <span className={`badge signal-order is-${s.direction}`}>
                  {s.order_type}
                </span>
                <span className={`badge signal-status is-${String(s.status).toLowerCase()}`}>
                  {s.status}
                </span>
                <span className="muted small">
                  {s.direction === 'up' ? 'Long' : 'Short'} · Confidence{' '}
                  {s.confidence}/100
                </span>
              </div>
              <div className="signal-grid kpi-cards">
                <div><span>Entry</span><strong>{formatMarketPrice(s.entry, s.symbol)}</strong>
                  <small>{s.entry_zone_bottom != null && s.entry_zone_top != null
                    ? `${formatMarketPrice(s.entry_zone_bottom, s.symbol)} – ${formatMarketPrice(s.entry_zone_top, s.symbol)}`
                    : ''}</small></div>
                <div><span>Stop loss</span><strong>{formatMarketPrice(s.stop_loss, s.symbol)}</strong></div>
                <div><span>Take profit</span><strong>{formatMarketPrice(s.take_profit, s.symbol)}</strong>
                  <small>{s.rr != null ? `${Number(s.rr).toFixed(2)}R` : ''}</small></div>
                <div><span>Price at signal</span><strong>{formatMarketPrice(s.current_price_at_signal, s.symbol)}</strong></div>
                <div><span>Received</span><strong>{formatMarketDateTime(s.created_at)}</strong></div>
                <div><span>Triggered</span><strong>{s.triggered_at ? formatMarketDateTime(s.triggered_at) : '—'}</strong></div>
                <div><span>Result</span><strong>{s.result_at ? formatMarketDateTime(s.result_at) : '—'}</strong>
                  <small>{s.result_price != null
                    ? `${formatMarketPrice(s.result_price, s.symbol)}${s.result_r != null ? ` · ${Number(s.result_r) > 0 ? '+' : ''}${Number(s.result_r).toFixed(2)}R` : ''}`
                    : ''}</small></div>
              </div>
              {Array.isArray(s.reasons) && s.reasons.length > 0 && (
                <details className="signal-reasons">
                  <summary>Reasons</summary>
                  <ul>{s.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
                  {s.invalidation && (
                    <p className="muted small">
                      <strong>Invalidation:</strong> {s.invalidation}
                    </p>
                  )}
                </details>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small">
          No signals recorded yet for this filter. When the SMC robot finds
          a strict M5 setup (1:{SIGNAL_MIN_RR}+ RR, confidence{' '}
          {SIGNAL_MIN_CONFIDENCE}+, kill zone, HTF, sweep, displacement,
          FVG/OB) it is recorded here automatically.
        </p>
      )}
    </div>
  );
}


/* Import history (v13.15.3): MetaTrader MT4/MT5 export -> preview
   -> explicit confirm -> shared market_candles via the
   market-prices import_history action. Selecting a file only
   parses it in the browser; nothing is sent until Confirm. */
function ImportHistoryPanel({ environment, defaultSymbol, defaultTimeframe, onImported }) {
  const [symbol, setSymbol] = useState(defaultSymbol);
  const [timeframe, setTimeframe] = useState(defaultTimeframe);
  const [offsetMinutes, setOffsetMinutes] = useState(120);
  const [aggregate, setAggregate] = useState(true);
  const [fileName, setFileName] = useState('');
  const [detected, setDetected] = useState(null);
  const [parsed, setParsed] = useState(null);
  const [error, setError] = useState('');
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState('');
  const [result, setResult] = useState(null);
  const textRef = useRef('');

  // Follow the chart selection until a file is chosen (after that,
  // the filename detection / user's own selects win).
  useEffect(() => {
    if (!fileName) { setSymbol(defaultSymbol); setTimeframe(defaultTimeframe); }
  }, [defaultSymbol, defaultTimeframe, fileName]);

  const reparse = useCallback((text, sym, tf, offset) => {
    if (!text) { setParsed(null); return; }
    try {
      setParsed(parseMetaTraderHistory(text, {
        symbol: sym, timeframe: tf, offsetMinutes: offset,
      }));
      setError('');
    } catch (err) {
      setParsed(null);
      setError(describeError(err));
    }
  }, []);

  const onFile = async (file) => {
    setResult(null);
    setProgress('');
    if (!file) return;
    if (file.size > MT_IMPORT_MAX_FILE_BYTES) {
      setError(`File is too large (maximum ${Math.round(MT_IMPORT_MAX_FILE_BYTES / 1024 / 1024)} MB). Split the export and import it in parts.`);
      return;
    }
    const guess = detectMtFilename(file.name);
    const sym = guess.symbol || symbol;
    const tf = guess.timeframe || timeframe;
    setDetected(guess.symbol || guess.timeframe ? guess : null);
    setSymbol(sym);
    setTimeframe(tf);
    setFileName(file.name);
    try {
      const text = await file.text();
      textRef.current = text;
      reparse(text, sym, tf, offsetMinutes);
    } catch {
      setError('The file could not be read. Export it again as CSV, TSV or TXT.');
    }
  };

  const changeSymbol = (value) => {
    setSymbol(value); setResult(null);
    reparse(textRef.current, value, timeframe, offsetMinutes);
  };
  const changeTimeframe = (value) => {
    setTimeframe(value); setResult(null);
    reparse(textRef.current, symbol, value, offsetMinutes);
  };
  const changeOffset = (value) => {
    const offset = Number(value);
    setOffsetMinutes(offset); setResult(null);
    reparse(textRef.current, symbol, timeframe, offset);
  };

  const aggregateCounts = useMemo(() => {
    if (!parsed?.candles.length || !aggregate || timeframe !== 'M1') return [];
    return ['M5', 'M15', 'H1', 'H4', 'D1'].map((target) => ({
      timeframe: target,
      count: aggregateMtCandles(parsed.candles, 'M1', target).length,
    }));
  }, [parsed, aggregate, timeframe]);

  const confirmImport = async () => {
    if (!parsed?.candles.length || importing) return;
    const batches = planMtImportBatches(parsed.candles, timeframe, { aggregate });
    setImporting(true);
    setError('');
    setResult(null);
    const totals = { inserted: 0, updated: 0, skipped: 0, pruned: 0 };
    try {
      for (let i = 0; i < batches.length; i += 1) {
        setProgress(`Importing batch ${i + 1} of ${batches.length} (${batches[i].timeframe}, ${batches[i].candles.length.toLocaleString(getNumberLocale())} candles)…`);
        const response = await fetchMarketPrices({
          action: 'import_history',
          symbol,
          timeframe: batches[i].timeframe,
          environment: environment || 'demo',
          candles: batches[i].candles,
        });
        totals.inserted += Number(response?.inserted || 0);
        totals.updated += Number(response?.updated || 0);
        totals.skipped += Number(response?.skipped || 0);
        totals.pruned += Number(response?.pruned || 0);
      }
      setResult({ ...totals, symbol, timeframe });
      setProgress('');
      onImported?.();
    } catch (err) {
      setProgress('');
      setError(`${describeError(err)} Batches already imported stay imported; importing the same file again is safe (same candles are updated, never duplicated).`);
    } finally {
      setImporting(false);
    }
  };

  const delimiterLabel = parsed
    ? { '\t': 'tab', ';': 'semicolon', ',': 'comma' }[parsed.delimiter]
    : '';
  const candleLine = (label, candle) => candle && (
    <span>
      {label} {formatMarketDateTime(candle.time)} UTC · O{' '}
      {formatMarketPrice(candle.open, symbol)} · H{' '}
      {formatMarketPrice(candle.high, symbol)} · L{' '}
      {formatMarketPrice(candle.low, symbol)} · C{' '}
      {formatMarketPrice(candle.close, symbol)}
      {candle.volume !== null && candle.volume !== undefined
        ? ` · Vol ${Number(candle.volume).toLocaleString(getNumberLocale())}` : ''}
    </span>
  );

  return (
    <div className="card section-box market-import">
      <h3>Import history</h3>
      <p className="muted small">
        Import a MetaTrader 4 / 5 history export (CSV, TSV or TXT) into the
        shared Market candles for the {environment === 'live' ? 'Live' : 'Demo'}{' '}
        environment, so charts and SMC have real history. Selecting a file
        only shows a preview — nothing is imported until you confirm.
        Imported candles replace older imported or snapshot-built history
        for the same time; the current live candle is never overwritten.
        This cannot place or change trades.
      </p>
      <p className="muted small">
        Market keeps XAUUSD and EURUSD only. One file may hold at most{' '}
        {MT_IMPORT_MAX_ROWS.toLocaleString(getNumberLocale())} rows
        ({Math.round(MT_IMPORT_MAX_FILE_BYTES / 1024 / 1024)} MB); split a
        larger export and import it in parts. Stored history is a rolling
        latest {MT_ROLLING_CANDLES} candles per symbol and timeframe
        (M1, M5, M15, H1, H4 and D1 alike): only the newest{' '}
        {MT_ROLLING_CANDLES} candles of each timeframe are kept, older
        imported candles are pruned automatically (shown as pruned), and
        live snapshot collection prunes the same way, so a heavy M1 file
        cannot bloat the database again. Charts load the latest{' '}
        {MARKET_MAX_CANDLES} candles and show about the latest 120.
        After a prune, an admin can reclaim disk space by running
        VACUUM ANALYZE on market_candles as a separate SQL query.
      </p>
      <div className="market-import-grid">
        <label className="field">
          <span>Symbol</span>
          <select value={symbol} onChange={(e) => changeSymbol(e.target.value)}
            aria-label="Import symbol" disabled={importing}>
            {MARKET_SYMBOLS.map((def) => (
              <option key={def.symbol} value={def.symbol}>
                {def.symbol} — {def.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Timeframe</span>
          <select value={timeframe} onChange={(e) => changeTimeframe(e.target.value)}
            aria-label="Import timeframe" disabled={importing}>
            {MARKET_TIMEFRAMES.map((tf) => (
              <option key={tf.id} value={tf.id}>{tf.id} ({tf.label})</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>MetaTrader server time</span>
          <select value={offsetMinutes} onChange={(e) => changeOffset(e.target.value)}
            aria-label="MetaTrader server time offset" disabled={importing}>
            {MT_SERVER_OFFSETS.map((offset) => (
              <option key={offset} value={offset}>
                Server is {formatServerOffset(offset)} → store in UTC
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>History file (CSV, TSV or TXT)</span>
          <input type="file" accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
            aria-label="MetaTrader history file" disabled={importing}
            onChange={(e) => onFile(e.target.files?.[0])} />
        </label>
      </div>
      <p className="muted small">
        In MetaTrader: open the chart, press Home to load history, then
        right-click the chart → Save As (MT5) or History Center → Export
        (MT4). Many broker servers run {formatServerOffset(120)} or{' '}
        {formatServerOffset(180)} — check the preview times below against
        your chart before confirming.
      </p>
      {detected && (
        <p className="muted small" role="status">
          Detected from the filename:{' '}
          {[detected.symbol, detected.timeframe].filter(Boolean).join(' ') || '—'}
          {' '}— the selects above were set to match; change them if they are wrong.
        </p>
      )}
      {timeframe === 'M1' && (
        <label className="market-import-aggregate">
          <input type="checkbox" checked={aggregate} disabled={importing}
            onChange={(e) => setAggregate(e.target.checked)} />
          <span>
            Also build M5, M15, H1, H4 and D1 candles from this M1 history
          </span>
        </label>
      )}
      {error && <ErrorBox message={error} />}
      {parsed && (
        <div className="market-import-preview" aria-live="polite">
          <p className="muted small">
            <strong>{fileName}</strong> · {delimiterLabel}-separated
            {parsed.hasHeader ? ' with header' : ' without header'} ·{' '}
            {parsed.totalRows.toLocaleString(getNumberLocale())} rows read ·{' '}
            <strong>{parsed.candles.length.toLocaleString(getNumberLocale())} valid {symbol} {timeframe} candles</strong>
            {parsed.duplicates
              ? ` · ${parsed.duplicates.toLocaleString(getNumberLocale())} duplicate time${parsed.duplicates === 1 ? '' : 's'} (last row kept)` : ''}
            {parsed.errorCount
              ? ` · ${parsed.errorCount.toLocaleString(getNumberLocale())} row error${parsed.errorCount === 1 ? '' : 's'} (not imported)` : ' · no row errors'}
          </p>
          {parsed.first && (
            <p className="muted small market-import-range">
              Range (UTC): {formatMarketDateTime(parsed.first.time)} →{' '}
              {formatMarketDateTime(parsed.last.time)}
              <br />{candleLine('First:', parsed.first)}
              <br />{candleLine('Last:', parsed.last)}
            </p>
          )}
          {aggregateCounts.length > 0 && (
            <p className="muted small">
              Aggregated from M1:{' '}
              {aggregateCounts.map((row) => `${row.timeframe} ${row.count.toLocaleString(getNumberLocale())}`).join(' · ')}
              {' '}(buckets at the very start/end of the file may be partial)
            </p>
          )}
          {parsed.errors.length > 0 && (
            <ul className="market-import-errors">
              {parsed.errors.slice(0, 8).map((rowError) => (
                <li key={rowError.line}>
                  Line {rowError.line}: {rowError.reason}
                </li>
              ))}
              {parsed.errorCount > 8 && (
                <li>…and {(parsed.errorCount - 8).toLocaleString(getNumberLocale())} more row errors</li>
              )}
            </ul>
          )}
          {!parsed.candles.length && (
            <p className="alert alert-warn" role="alert">
              No valid candles for {symbol} {timeframe} in this file. Check the
              symbol, timeframe and server offset, then choose the file again.
            </p>
          )}
        </div>
      )}
      {progress && <p className="muted" role="status">{progress}</p>}
      {result && (
        <p className="alert alert-ok" role="status">
          Imported {result.symbol} {result.timeframe} history:{' '}
          {result.inserted.toLocaleString(getNumberLocale())} new,{' '}
          {result.updated.toLocaleString(getNumberLocale())} updated
          {result.skipped
            ? `, ${result.skipped.toLocaleString(getNumberLocale())} skipped (current live candle protected)` : ''}
          {result.pruned
            ? `, ${result.pruned.toLocaleString(getNumberLocale())} pruned (rolling latest ${MT_ROLLING_CANDLES} kept)` : ''}.
          Charts and SMC now use this history.
        </p>
      )}
      <div className="row market-import-actions">
        <button type="button" className="btn btn-primary"
          disabled={!parsed?.candles.length || importing}
          onClick={confirmImport}>
          {importing
            ? 'Importing…'
            : parsed?.candles.length
              ? `Confirm import of ${parsed.candles.length.toLocaleString(getNumberLocale())} ${symbol} ${timeframe} candles`
              : 'Confirm import'}
        </button>
      </div>
    </div>
  );
}

export default function Market() {
  const [prefs, setPrefs] = useState(loadPrefs);
  const { symbol, timeframe, chartType, smc: smcOn } = prefs;
  const [snapshot, setSnapshot] = useState(() => loadMarketCache().snapshot || null);
  const [candles, setCandles] = useState(() => loadMarketCache().candles || null);
  const [htfCandles, setHtfCandles] = useState(() => loadMarketCache().htf?.candles || null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [autoRefresh, setAutoRefresh] = useState(true);
  const inFlight = useRef({ snapshot: false, candles: false });
  const candleRetry = useRef({ failures: 0, blockedUntil: 0 });
  const htfCache = useRef(loadMarketCache().htf || {});
  const requestSeq = useRef(0);
  /* Signal history + notifications (v13.15.3, M5 only). */
  const [signals, setSignals] = useState([]);
  const [signalsError, setSignalsError] = useState('');
  const [notifications, setNotifications] = useState(loadNotifications);
  const [notifPrefs, setNotifPrefs] = useState({
    in_app_enabled: true, browser_enabled: false,
    symbols: ['XAUUSD', 'EURUSD'], min_confidence: 0,
  });
  const [browserPermission, setBrowserPermission] = useState(
    () => ('Notification' in window ? Notification.permission : 'unsupported'));
  const [pushState, setPushState] = useState('not subscribed');
  const [telegramStatus, setTelegramStatus] = useState(null);
  const [telegramTestState, setTelegramTestState] = useState('');
  const [backgroundStatus, setBackgroundStatus] = useState(null);
  const [backgroundRunState, setBackgroundRunState] = useState('');
  const [signalCandles, setSignalCandles] = useState(null);
  const prefsRef = useRef(notifPrefs);
  prefsRef.current = notifPrefs;
  const lastRecordedKey = useRef('');
  const signalUpdateInFlight = useRef(new Set());

  const notifySignalEvent = useCallback((event, signal) => {
    const prefs = prefsRef.current;
    if (!signal || !prefs.symbols.includes(signal.symbol)
        || Number(signal.confidence || 0) < prefs.min_confidence) return;
    const title = signalEventLabel(event, signal);
    const body = `Entry ${formatMarketPrice(signal.entry, signal.symbol)} · `
      + `SL ${formatMarketPrice(signal.stop_loss, signal.symbol)} · `
      + `TP ${formatMarketPrice(signal.take_profit, signal.symbol)}`
      + (signal.result_r != null
        ? ` · ${Number(signal.result_r) > 0 ? '+' : ''}${Number(signal.result_r).toFixed(2)}R`
        : '');
    if (prefs.in_app_enabled) {
      setNotifications((prev) => {
        const next = [{
          id: `${Date.now()}-${signal.id || signal.dedupe_key}-${event}`,
          at: new Date().toISOString(), event, title, body, read: false,
        }, ...prev].slice(0, 100);
        saveNotifications(next);
        return next;
      });
    }
    if (prefs.browser_enabled) showBrowserNotification(title, body);
  }, []);

  const upsertSignalLocal = useCallback((signal) => {
    if (!signal) return;
    setSignals((prev) => {
      const rest = prev.filter((row) => row.id !== signal.id
        && row.dedupe_key !== signal.dedupe_key);
      return [signal, ...rest]
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
        .slice(0, 100);
    });
  }, []);

  const loadSignals = useCallback(async () => {
    try {
      const rows = await fetchMarketSignals({ limit: 100 });
      setSignals(rows);
      setSignalsError('');
    } catch (err) {
      setSignalsError(`${describeError(err)} Signal history is unavailable until upgrade-v13.15.3.sql has run (after the earlier Market upgrades) and market-prices is redeployed.`);
    }
  }, []);

  const loadBackgroundStatus = useCallback(async () => {
    try {
      setBackgroundStatus(await fetchMarketBackgroundStatus()
        || { setup_required: true, last_run: null });
    } catch {
      setBackgroundStatus({ setup_required: true, last_run: null });
    }
  }, []);

  useEffect(() => {
    loadSignals();
    loadBackgroundStatus();
    fetchMarketNotificationPrefs()
      .then((prefs) => { if (prefs) setNotifPrefs((prev) => ({ ...prev, ...prefs })); })
      .catch(() => { /* defaults stay; panel explains setup */ });
    registerMarketServiceWorker();
    fetchTelegramStatus()
      .then((status) => setTelegramStatus(status
        || { configured: false, missing: [], can_test: false }))
      .catch(() => setTelegramStatus(
        { configured: false, missing: [], can_test: false }));
    const timer = setInterval(() => {
      if (!document.hidden) { loadSignals(); loadBackgroundStatus(); }
    }, 60_000);
    return () => clearInterval(timer);
  }, [loadSignals, loadBackgroundStatus]);

  const changeNotifPrefs = useCallback((prefs) => {
    setNotifPrefs(prefs);
    saveMarketNotificationPrefs(prefs)
      .then((saved) => { if (saved) setNotifPrefs((prev) => ({ ...prev, ...saved })); })
      .catch(() => { /* local prefs still apply this session */ });
  }, []);

  const enableNotifications = useCallback(async () => {
    if (!('Notification' in window)) {
      setBrowserPermission('unsupported');
      return;
    }
    const permission = await Notification.requestPermission();
    setBrowserPermission(permission);
    if (permission !== 'granted') return;
    changeNotifPrefs({ ...prefsRef.current, browser_enabled: true });
    const registration = await registerMarketServiceWorker();
    if (VAPID_PUBLIC_KEY && registration?.pushManager) {
      try {
        const subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
        });
        await saveMarketPushSubscription(subscription.toJSON());
        setPushState('subscribed for closed-app push');
      } catch {
        setPushState('not subscribed (push subscription failed)');
      }
    }
    showBrowserNotification('FinJournal OS notifications enabled',
      'SMC signal notifications will appear here while the app is open.');
  }, [changeNotifPrefs]);

  const markAllNotificationsRead = useCallback(() => {
    setNotifications((prev) => {
      const next = prev.map((n) => ({ ...n, read: true }));
      saveNotifications(next);
      return next;
    });
  }, []);

  const sendTelegramTestMessage = useCallback(async () => {
    setTelegramTestState('sending');
    try {
      const telegram = await sendTelegramTest();
      setTelegramStatus((prev) => ({
        ...(prev || {}),
        configured: Boolean(telegram?.configured),
        missing: telegram?.missing || prev?.missing || [],
        can_test: prev?.can_test ?? true,
      }));
      setTelegramTestState(telegram?.sent
        ? 'Test message sent to Telegram.'
        : telegram?.configured
          ? 'Telegram test failed — check the bot token/chat id in Edge Function secrets.'
          : 'Telegram is not configured yet (see the secret names above).');
    } catch (err) {
      setTelegramTestState(describeError(err));
    }
  }, []);


  const runBackgroundNow = useCallback(async () => {
    setBackgroundRunState('running');
    try {
      const result = await runMarketBackgroundEvaluation();
      setBackgroundRunState(result?.skipped
        ? 'A background check is already running.'
        : `Background check finished: ${result?.status || 'done'}`
          + `${result?.error_code ? ` (${result.error_code})` : ''}.`);
      await Promise.all([loadSignals(), loadBackgroundStatus()]);
    } catch (err) {
      setBackgroundRunState(describeError(err));
    }
  }, [loadSignals, loadBackgroundStatus]);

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
      setSnapshot(result); saveMarketCache({ snapshot: result });
      setError('');
    } catch (err) {
      setError(describeError(err));
    } finally {
      inFlight.current.snapshot = false;
      setLoading(false);
    }
  }, []);

  const loadCandles = useCallback(async (forSymbol, forTimeframe, force = false) => {
    const seq = ++requestSeq.current;
    if (!force && Date.now() < candleRetry.current.blockedUntil) return;
    if (inFlight.current.candles) return;
    inFlight.current.candles = true;
    try {
      const result = await fetchMarketPrices({
        action: 'candles', symbol: forSymbol, timeframe: forTimeframe,
        limit: MARKET_MAX_CANDLES,
      });
      candleRetry.current = { failures: 0, blockedUntil: 0 };
      if (requestSeq.current === seq) {
        setCandles(result); saveMarketCache({ candles: result });
        if (result?.configured === false) setSnapshot((prev) => prev || result);
        setError('');
      }
    } catch (err) {
      const message = describeError(err);
      candleRetry.current.failures += 1;
      candleRetry.current.blockedUntil = Date.now()
        + candleBackoffMs(candleRetry.current.failures, message);
      if (requestSeq.current === seq) setError(message);
    } finally {
      inFlight.current.candles = false;
      setLoading(false);
    }
  }, []);

  const refreshAll = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.all([loadSnapshot(), loadCandles(symbol, timeframe, true)]);
    } finally {
      setRefreshing(false);
    }
  }, [loadSnapshot, loadCandles, symbol, timeframe]);

  useEffect(() => { loadSnapshot(); }, [loadSnapshot]);
  useEffect(() => { loadCandles(symbol, timeframe); }, [loadCandles, symbol, timeframe]);
  useEffect(() => {
    let cancelled = false;
    const htf = timeframe === 'D1' || timeframe === 'H4' ? 'D1' : 'H4';
    const key = `${symbol}:${htf}`;
    const hit = htfCache.current;
    if (hit.key === key && Date.now() - (hit.at || 0) < HTF_TTL_MS) {
      setHtfCandles(hit.candles || null); return undefined;
    }
    if (Date.now() < candleRetry.current.blockedUntil) return undefined;
    fetchMarketPrices({ action: 'candles', symbol, timeframe: htf, limit: MARKET_MAX_CANDLES })
      .then((result) => {
        if (cancelled) return;
        const entry = { key, at: Date.now(), candles: result?.candles || null };
        htfCache.current = entry; saveMarketCache({ htf: entry });
        setHtfCandles(entry.candles);
      })
      .catch(() => { /* keep last HTF candles; own DB read */ });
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
    () => new Map(quotes.map((quote) => [quote.symbol, sanitizeMarketQuote(quote)])),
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
    () => (smcOn && candleRows.length ? analyzeSmc(candleRows, { htfCandles, spread: smcSpread, decimals: marketSymbol(symbol).decimals, timeframe, symbol }) : null),
    [smcOn, candleRows, htfCandles, smcSpread, timeframe, symbol],
  );
  const smcBacktest = useMemo(
    () => (smcOn && candleRows.length >= 80 ? backtestSmc(candleRows, { spread: smcSpread, timeframe, symbol, decimals: marketSymbol(symbol).decimals }) : null),
    [smcOn, candleRows, smcSpread, timeframe, symbol],
  );

  /* Record a strict M5 ready / waiting-retrace SMC setup once (server
     de-duplicates on dedupe_key; client only sends when the key
     changes, so refresh polling never spams). */
  useEffect(() => {
    if (!smcOn || !smc?.signal || !selected?.mid) return;
    const record = buildSignalRecord(smc.signal, {
      symbol, timeframe, currentPrice: selected.mid,
      environment: environment || 'demo', spread: smcSpread,
    });
    if (!record || record.dedupe_key === lastRecordedKey.current) return;
    // 2-hour cooldown / one open per symbol+direction (server
    // enforces the same; this just avoids pointless requests).
    if (signalCooldownBlock(record, signals)) return;
    lastRecordedKey.current = record.dedupe_key;
    recordMarketSignal(record)
      .then((result) => {
        const saved = result?.signal || record;
        if (result?.signal) upsertSignalLocal(saved);
        setSignalsError('');
        if (result?.created) notifySignalEvent('new', saved);
      })
      .catch((err) => {
        setSignalsError(`${describeError(err)} Signal history is unavailable until upgrade-v13.15.3.sql has run (after the earlier Market upgrades) and market-prices is redeployed.`);
      });
  }, [smcOn, smc, selected, symbol, timeframe, environment, smcSpread,
    signals, notifySignalEvent, upsertSignalLocal]);

  /* Signals are M5 only, so open signals are always followed on
     M5 candles — fetched separately while another timeframe is on
     screen, so triggered/TP/SL (and Telegram) still fire. */
  useEffect(() => {
    if (timeframe === SIGNAL_TIMEFRAME) return undefined;
    let cancelled = false;
    const loadSignalCandles = () => {
      if (document.hidden) return;
      fetchMarketPrices({
        action: 'candles', symbol, timeframe: SIGNAL_TIMEFRAME,
        limit: MARKET_MAX_CANDLES,
      }).then((result) => {
        if (!cancelled && result?.candles) {
          setSignalCandles({ symbol, candles: result.candles });
        }
      }).catch(() => { /* next minute retries */ });
    };
    loadSignalCandles();
    const timer = setInterval(loadSignalCandles, 60_000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [symbol, timeframe]);

  /* Follow open M5 signals for the visible symbol on every
     candle/quote refresh; forward transitions are validated and
     stored server-side, terminal states never change. */
  useEffect(() => {
    const followRows = timeframe === SIGNAL_TIMEFRAME
      ? candleRows
      : (signalCandles?.symbol === symbol ? signalCandles.candles : []);
    if (!followRows.length) return;
    const open = signals.filter((s) => (
      (s.status === 'Pending' || s.status === 'Active')
      && s.symbol === symbol && s.timeframe === SIGNAL_TIMEFRAME
      && (!environment || !s.environment || s.environment === environment)
      && !signalUpdateInFlight.current.has(s.id)
    ));
    for (const signal of open) {
      const { signal: next, changed, event } = evaluateSignal(
        signal, followRows,
        { now: new Date(), currentPrice: selected?.mid || null });
      if (!changed || !event) continue;
      signalUpdateInFlight.current.add(signal.id);
      updateMarketSignal({
        id: signal.id, status: next.status,
        triggered_at: next.triggered_at, result_at: next.result_at,
        result_price: next.result_price, result_r: next.result_r,
      })
        .then((result) => {
          const saved = result?.signal || next;
          upsertSignalLocal(saved);
          if (result?.changed) notifySignalEvent(event, saved);
        })
        .catch(() => { /* next refresh retries the same transition */ })
        .finally(() => signalUpdateInFlight.current.delete(signal.id));
    }
  }, [signals, candleRows, signalCandles, selected, symbol, timeframe,
    environment, notifySignalEvent, upsertSignalLocal]);


  return (
    <div className="market-page">
      <div className="page-head market-head">
        <div>
          <h2>Market</h2>
          <p>
            Live IG prices for gold (XAUUSD) and euro (EURUSD) only.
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
          Showing last saved own candles; live snapshot collection continues automatically.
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
        <section className="section-box page-section-box market-section-box" aria-label="Market prices and analysis">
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
              key={`${symbol}-${timeframe}`}
              candles={candleRows}
              symbol={symbol}
              timeframe={timeframe}
              chartType={chartType}
              smc={smc}
            />
            <p className="muted small market-foot">
              Source: IG{environment ? ` (${environment})` : ''} · Updated{' '}
              {formatMarketDateTime(fetchedAt)}
              {autoRefresh ? ' · Prices refresh every 5 seconds; candles are built and stored by FinJournal OS (no IG historical allowance).' : ' · Live refresh is off.'}
              {' '}Prices are indicative and may be delayed; check IG before trading.
            </p>
          </div>
          {smcOn && <SmcPanel smc={smc} backtest={smcBacktest} symbol={symbol} timeframe={timeframe} currentPrice={selected?.mid} spread={smcSpread} />}
        </section>
      )}

      <SignalHistoryPanel
        signals={signals}
        signalsError={signalsError}
        notifications={notifications}
        prefs={notifPrefs}
        onPrefsChange={changeNotifPrefs}
        onMarkAllRead={markAllNotificationsRead}
        browserPermission={browserPermission}
        onEnableNotifications={enableNotifications}
        pushState={pushState}
        telegramStatus={telegramStatus}
        telegramTestState={telegramTestState}
        onTelegramTest={sendTelegramTestMessage}
        backgroundStatus={backgroundStatus}
        backgroundRunState={backgroundRunState}
        onRunBackground={runBackgroundNow}
      />

      <ImportHistoryPanel
        environment={environment || 'demo'}
        defaultSymbol={symbol}
        defaultTimeframe={timeframe}
        onImported={refreshAll}
      />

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
