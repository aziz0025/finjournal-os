/* FinJournal OS v13.14.4 — Market chart viewport (TradingView-like nav).
   Pure geometry, shared verbatim by both editions. A view is data
   coordinates: { start, end } candle indices (fractional) and
   { min, max } prices. Bounds describe the full data so zoom/pan can
   be clamped without ever losing the chart. No trading, read-only. */

export const MIN_VISIBLE_BARS = 8;

function finite(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function defaultChartView(count, min, max) {
  const n = Math.max(1, Math.round(finite(count, 1)));
  let lo = finite(min, 0);
  let hi = finite(max, lo + 1);
  if (hi <= lo) { const mid = (lo + hi) / 2 || 1; lo = mid - 0.5; hi = mid + 0.5; }
  return { start: 0, end: Math.max(1, n - 1), min: lo, max: hi };
}

export function chartBounds(count, min, max) {
  const base = defaultChartView(count, min, max);
  return { count: Math.max(1, Math.round(finite(count, 1))), ...base };
}

export function clampChartView(view, bounds) {
  const b = bounds || defaultChartView(2, 0, 1);
  const fullSpanX = Math.max(1, b.end - b.start);
  const fullSpanY = Math.max(Number.EPSILON, b.max - b.min);
  const minSpanX = Math.min(MIN_VISIBLE_BARS, fullSpanX);
  const maxSpanX = fullSpanX * 1.6;
  const minSpanY = fullSpanY * 0.02;
  const maxSpanY = fullSpanY * 3;

  let spanX = finite(view?.end, b.end) - finite(view?.start, b.start);
  let spanY = finite(view?.max, b.max) - finite(view?.min, b.min);
  spanX = Math.min(maxSpanX, Math.max(minSpanX, spanX > 0 ? spanX : fullSpanX));
  spanY = Math.min(maxSpanY, Math.max(minSpanY, spanY > 0 ? spanY : fullSpanY));

  // Keep at least part of the data in frame: the centre may travel a
  // quarter-span past either edge (empty space right of the last
  // candle, like TradingView), never further.
  const centreX = (finite(view?.start, b.start) + finite(view?.end, b.end)) / 2;
  const centreY = (finite(view?.min, b.min) + finite(view?.max, b.max)) / 2;
  const clampedX = Math.min(
    b.end + spanX * 0.25,
    Math.max(b.start - spanX * 0.25, centreX),
  );
  const clampedY = Math.min(
    b.max + fullSpanY,
    Math.max(b.min - fullSpanY, centreY),
  );
  return {
    start: clampedX - spanX / 2,
    end: clampedX + spanX / 2,
    min: clampedY - spanY / 2,
    max: clampedY + spanY / 2,
  };
}

/* Zoom by `factor` (>1 zooms in) keeping the anchor data point —
   the candle index / price under the cursor or pinch midpoint — at
   exactly the same fraction of the plot. */
export function zoomChartView(view, factor, anchorIndex, anchorPrice, bounds) {
  const f = Math.min(10, Math.max(0.1, finite(factor, 1) || 1));
  const spanX = (view.end - view.start) / f;
  const spanY = (view.max - view.min) / f;
  const fracX = (finite(anchorIndex, (view.start + view.end) / 2) - view.start)
    / (view.end - view.start);
  const fracY = (finite(anchorPrice, (view.min + view.max) / 2) - view.min)
    / (view.max - view.min);
  const start = finite(anchorIndex, view.start) - fracX * spanX;
  const min = finite(anchorPrice, view.min) - fracY * spanY;
  return clampChartView(
    { start, end: start + spanX, min, max: min + spanY },
    bounds,
  );
}

/* Pan by data deltas: positive dIndex moves the window towards newer
   candles, positive dPrice moves it towards higher prices. */
export function panChartView(view, dIndex, dPrice, bounds) {
  const di = finite(dIndex, 0);
  const dp = finite(dPrice, 0);
  return clampChartView({
    start: view.start + di,
    end: view.end + di,
    min: view.min + dp,
    max: view.max + dp,
  }, bounds);
}

export function isDefaultChartView(view, bounds) {
  if (!view || !bounds) return true;
  const epsX = Math.max(1e-9, (bounds.end - bounds.start) * 1e-9);
  const epsY = Math.max(1e-12, (bounds.max - bounds.min) * 1e-9);
  return Math.abs(view.start - bounds.start) <= epsX
    && Math.abs(view.end - bounds.end) <= epsX
    && Math.abs(view.min - bounds.min) <= epsY
    && Math.abs(view.max - bounds.max) <= epsY;
}

/* Index range of candles worth rendering for a view (one spare each
   side so wicks/lines entering the plot are not cut mid-shape). */
export function visibleCandleRange(view, count) {
  const n = Math.max(0, Math.round(finite(count, 0)));
  if (!n) return { from: 0, to: -1 };
  return {
    from: Math.max(0, Math.floor(view.start) - 1),
    to: Math.min(n - 1, Math.ceil(view.end) + 1),
  };
}
