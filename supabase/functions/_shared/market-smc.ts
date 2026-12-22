// FinJournal OS v13.17.2 — GENERATED FILE, do not edit.
// Pure SMC + signal logic for the market-prices Edge
// Function background evaluator, generated verbatim from
// the frontend modules by scripts/build-market-shared.py:
//   src/lib/smc.js sha256:42f5016f3bc3406d4abab07b44ac6b84961bcbbb85179cc81c1f358558f84e43
//   src/lib/signals.js sha256:1996ffac6391ae68a53360f90e944267ad89b5eeb4d0737b3d264d4e97ed0dad
// Edit src/lib/smc.js / src/lib/signals.js, then regenerate
// this file and the edge-functions/ paste bundles. The
// parity test (tests/v13153-m5-strict-signals.test.js)
// fails if this file is stale or behaves differently.
// @ts-nocheck -- plain-JS pure logic, shared with the browser.

// ---- generated from src/lib/smc.js ----
/* FinJournal OS v13.17.2 — SMC Analysis Robot (read-only).
   v13.15.3 strict signals: M5 XAUUSD/EURUSD only, minimum 1:3 RR
   to the nearest realistic opposing liquidity/structure level,
   confidence >= 70, and kill zone + HTF alignment + liquidity
   sweep + displacement + FVG/OB entry zone are all required
   before a setup is recordable/notifiable. Other timeframes are
   analysis only. See signal.quality / qualityFailures.
   Causal Smart Money Concepts engine over closed candles only.
   Clean-room implementation from published definitions (see
   research report 2026-12-21): swings are known only at their
   confirmation bar (index + R), BOS/CHoCH need a close beyond a
   confirmed swing, MSS = CHoCH + displacement, sweeps must close
   back inside, FVG/OB zones exist only from confirmation time.
   Analysis only: no orders, no trading, no profit claim. */

export const SMC_DEFAULTS = {
  internalSwing: 2, externalSwing: 5, atrPeriod: 14,
  displacementBodyMultiple: 1.5, displacementRangeAtr: 1.2,
  minFvgAtr: 0.05, sweepAtr: 0.05, eqToleranceAtr: 0.15,
  minRr: 3, targetR: 3, minConfidence: 70, signalTimeframe: 'M5',
};

const smcNum = (v) => { const n = Number(v); return Number.isFinite(n) ? n : NaN; };

/** Price rounded to the symbol's decimals, thousands separators. */
export function formatSmcPrice(value, decimals = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  const d = Math.max(0, Math.min(8, Math.trunc(decimals) || 0));
  return n.toLocaleString('en-GB', {
    minimumFractionDigits: d, maximumFractionDigits: d,
  });
}

/**
 * De-overlap chart label baselines: labels keep their order and a
 * minimum vertical gap, clamped inside [minY, maxY], so Entry/TP/SL
 * never print on top of each other when levels are close.
 */
export function smcLabelLayout(labels, { minGap = 14, minY = 0, maxY = Infinity } = {}) {
  const sorted = [...labels].sort((a, b) => a.y - b.y);
  let prev = -Infinity;
  for (const l of sorted) {
    l.y = Math.max(l.y, prev + minGap, minY);
    prev = l.y;
  }
  let next = Infinity;
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    sorted[i].y = Math.min(sorted[i].y, next - minGap, maxY);
    next = sorted[i].y;
  }
  return Object.fromEntries(sorted.map((l) => [l.key, l.y]));
}


export function normalizeSmcCandles(candles) {
  if (!Array.isArray(candles)) return [];
  const byTime = new Map();
  for (const c of candles) {
    if (!c) continue;
    const time = String(c.time || '');
    const open = smcNum(c.open); const high = smcNum(c.high);
    const low = smcNum(c.low); const close = smcNum(c.close);
    if (!time || ![open, high, low, close].every((v) => Number.isFinite(v) && v > 0)) continue;
    byTime.set(time, { time, open, high: Math.max(high, open, close), low: Math.min(low, open, close), close });
  }
  return [...byTime.values()].sort((a, b) => (a.time < b.time ? -1 : 1));
}

/** ATR (Wilder-style simple mean of true range), causal. */
export function atrSeries(rows, period = 14) {
  const out = new Array(rows.length).fill(null);
  let sum = 0;
  for (let i = 0; i < rows.length; i += 1) {
    const prevClose = i > 0 ? rows[i - 1].close : rows[i].open;
    const tr = Math.max(rows[i].high - rows[i].low,
      Math.abs(rows[i].high - prevClose), Math.abs(rows[i].low - prevClose));
    sum += tr;
    if (i >= period) {
      const j = i - period;
      const pc = j > 0 ? rows[j - 1].close : rows[j].open;
      sum -= Math.max(rows[j].high - rows[j].low,
        Math.abs(rows[j].high - pc), Math.abs(rows[j].low - pc));
    }
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

/** Fractal swings; known only at confirmIndex = index + R. */
export function findSwings(rows, length = 2) {
  const swings = [];
  for (let i = length; i + length < rows.length; i += 1) {
    let isHigh = true; let isLow = true;
    for (let k = 1; k <= length; k += 1) {
      if (!(rows[i].high > rows[i - k].high && rows[i].high >= rows[i + k].high)) isHigh = false;
      if (!(rows[i].low < rows[i - k].low && rows[i].low <= rows[i + k].low)) isLow = false;
    }
    if (isHigh) swings.push({ type: 'high', index: i, confirmIndex: i + length, price: rows[i].high, time: rows[i].time });
    if (isLow) swings.push({ type: 'low', index: i, confirmIndex: i + length, price: rows[i].low, time: rows[i].time });
  }
  return swings;
}

export function isDisplacement(rows, i, atr) {
  if (i < 1 || !atr) return false;
  const c = rows[i];
  const body = Math.abs(c.close - c.open);
  const range = c.high - c.low;
  if (range <= 0 || body / range < 0.65) return false;
  const bodies = rows.slice(Math.max(0, i - 20), i).map((r) => Math.abs(r.close - r.open)).sort((a, b) => a - b);
  const median = bodies.length ? bodies[Math.floor(bodies.length / 2)] : 0;
  const big = (median > 0 && body >= SMC_DEFAULTS.displacementBodyMultiple * median)
    || range >= SMC_DEFAULTS.displacementRangeAtr * atr;
  if (!big) return false;
  const pos = (c.close - c.low) / range;
  return c.close > c.open ? pos >= 0.75 : pos <= 0.25;
}

/** Structure state machine over confirmed external swings. */
export function marketStructure(rows, swings, atrs) {
  const events = [];
  let trend = 'none';
  let lastHigh = null; let lastLow = null;
  const confirmed = [...swings].sort((a, b) => a.confirmIndex - b.confirmIndex);
  let ptr = 0;
  for (let i = 0; i < rows.length; i += 1) {
    while (ptr < confirmed.length && confirmed[ptr].confirmIndex <= i) {
      const s = confirmed[ptr]; ptr += 1;
      if (s.type === 'high') lastHigh = s; else lastLow = s;
    }
    const atr = atrs[i] || 0;
    const buffer = Math.max(0.05 * atr, 1e-9);
    const close = rows[i].close;
    if (lastHigh && close > lastHigh.price + buffer && lastHigh.brokenAt === undefined) {
      const kind = trend === 'down' ? 'CHoCH' : 'BOS';
      const disp = isDisplacement(rows, i, atr) || isDisplacement(rows, i - 1, atrs[i - 1]);
      events.push({ kind: kind === 'CHoCH' && disp ? 'MSS' : kind, direction: 'up', index: i, time: rows[i].time, level: lastHigh.price, swingIndex: lastHigh.index, displacement: disp });
      lastHigh = { ...lastHigh, brokenAt: i };
      trend = 'up';
    } else if (lastLow && close < lastLow.price - buffer && lastLow.brokenAt === undefined) {
      const kind = trend === 'up' ? 'CHoCH' : 'BOS';
      const disp = isDisplacement(rows, i, atr) || isDisplacement(rows, i - 1, atrs[i - 1]);
      events.push({ kind: kind === 'CHoCH' && disp ? 'MSS' : kind, direction: 'down', index: i, time: rows[i].time, level: lastLow.price, swingIndex: lastLow.index, displacement: disp });
      lastLow = { ...lastLow, brokenAt: i };
      trend = 'down';
    }
    // Infer initial trend from swing sequence once both exist.
    if (trend === 'none' && lastHigh && lastLow) {
      trend = lastHigh.index > lastLow.index ? 'up' : 'down';
    }
  }
  return { trend, events, lastHigh, lastLow };
}

/** Equal highs/lows liquidity pools from confirmed swings. */
export function liquidityPools(swings, atr) {
  const pools = [];
  const tol = Math.max(SMC_DEFAULTS.eqToleranceAtr * (atr || 0), 1e-9);
  for (const type of ['high', 'low']) {
    const list = swings.filter((s) => s.type === type);
    for (let a = 0; a < list.length; a += 1) {
      for (let b = a + 1; b < list.length; b += 1) {
        if (list[b].index - list[a].index < 5) continue;
        if (Math.abs(list[a].price - list[b].price) <= tol) {
          pools.push({
            side: type === 'high' ? 'BSL' : 'SSL', type: type === 'high' ? 'EQH' : 'EQL',
            price: (list[a].price + list[b].price) / 2,
            fromIndex: list[a].index, toIndex: list[b].index,
            confirmIndex: list[b].confirmIndex,
          });
        }
      }
    }
  }
  // Every confirmed swing is also a (single) liquidity pool.
  for (const s of swings) {
    pools.push({
      side: s.type === 'high' ? 'BSL' : 'SSL', type: s.type === 'high' ? 'SwingHigh' : 'SwingLow',
      price: s.price, fromIndex: s.index, toIndex: s.index, confirmIndex: s.confirmIndex,
    });
  }
  return pools.sort((a, b) => a.confirmIndex - b.confirmIndex);
}

/** Sweep: trades beyond pool, closes back inside, rejection wick. */
export function findSweeps(rows, pools, atrs) {
  const sweeps = [];
  for (const pool of pools) {
    for (let i = pool.confirmIndex + 1; i < rows.length; i += 1) {
      const atr = atrs[i] || 0;
      const min = SMC_DEFAULTS.sweepAtr * atr;
      const c = rows[i]; const range = c.high - c.low;
      if (range <= 0) continue;
      if (pool.side === 'SSL' && c.low < pool.price - min && c.close > pool.price) {
        const wick = (Math.min(c.open, c.close) - c.low) / range;
        if (wick >= 0.4) { sweeps.push({ side: 'SSL', direction: 'up', index: i, time: c.time, poolPrice: pool.price, extreme: c.low, poolType: pool.type }); break; }
      }
      if (pool.side === 'BSL' && c.high > pool.price + min && c.close < pool.price) {
        const wick = (c.high - Math.max(c.open, c.close)) / range;
        if (wick >= 0.4) { sweeps.push({ side: 'BSL', direction: 'down', index: i, time: c.time, poolPrice: pool.price, extreme: c.high, poolType: pool.type }); break; }
      }
      // Acceptance: close beyond pool = breakout, pool consumed.
      if ((pool.side === 'SSL' && c.close < pool.price) || (pool.side === 'BSL' && c.close > pool.price)) break;
    }
  }
  return sweeps.sort((a, b) => a.index - b.index);
}

/** Fair value gaps + inversion FVGs, known at close of bar t. */
export function findFvgs(rows, atrs) {
  const fvgs = [];
  for (let i = 2; i < rows.length; i += 1) {
    const atr = atrs[i] || 0;
    const minSize = SMC_DEFAULTS.minFvgAtr * atr;
    if (rows[i].low > rows[i - 2].high && rows[i].low - rows[i - 2].high >= minSize) {
      fvgs.push({ direction: 'up', kind: 'FVG', fromIndex: i - 2, index: i, time: rows[i].time, bottom: rows[i - 2].high, top: rows[i].low, ce: (rows[i - 2].high + rows[i].low) / 2 });
    }
    if (rows[i].high < rows[i - 2].low && rows[i - 2].low - rows[i].high >= minSize) {
      fvgs.push({ direction: 'down', kind: 'FVG', fromIndex: i - 2, index: i, time: rows[i].time, bottom: rows[i].high, top: rows[i - 2].low, ce: (rows[i].high + rows[i - 2].low) / 2 });
    }
  }
  for (const f of fvgs) {
    f.mitigated = false; f.inverted = false;
    for (let i = f.index + 1; i < rows.length; i += 1) {
      const c = rows[i];
      if (f.direction === 'up') {
        if (c.low <= f.ce) f.mitigated = true;
        if (c.close < f.bottom) { f.inverted = true; f.invertIndex = i; break; }
      } else {
        if (c.high >= f.ce) f.mitigated = true;
        if (c.close > f.top) { f.inverted = true; f.invertIndex = i; break; }
      }
    }
    if (f.inverted) f.kind = 'IFVG';
  }
  return fvgs;
}

/** Order blocks from displacement legs causing BOS/MSS; breaker /
    mitigation when violated after / without a prior sweep. */
export function findBlocks(rows, events, sweeps) {
  const blocks = [];
  for (const ev of events) {
    const dir = ev.direction;
    // Last opposite-close candle before the break bar.
    let origin = -1;
    for (let i = ev.index; i >= Math.max(0, ev.index - 6); i -= 1) {
      const c = rows[i];
      if (dir === 'up' ? c.close < c.open : c.close > c.open) { origin = i; break; }
    }
    if (origin < 0) continue;
    const c = rows[origin];
    const sweptBefore = sweeps.some((s) => s.direction === dir && s.index <= ev.index && s.index >= ev.index - 15);
    const block = {
      kind: 'OB', direction: dir, fromIndex: origin, index: ev.index, time: ev.time,
      bottom: c.low, top: c.high, mean: (c.low + c.high) / 2,
      sweptBefore, mitigated: false, violated: false,
    };
    for (let i = ev.index + 1; i < rows.length; i += 1) {
      const bar = rows[i];
      if (dir === 'up') {
        if (bar.low <= block.top && bar.low >= block.bottom) block.mitigated = true;
        if (bar.close < block.bottom) { block.violated = true; block.violateIndex = i; break; }
      } else {
        if (bar.high >= block.bottom && bar.high <= block.top) block.mitigated = true;
        if (bar.close > block.top) { block.violated = true; block.violateIndex = i; break; }
      }
    }
    if (block.violated) block.kind = block.sweptBefore ? 'Breaker' : 'Mitigation';
    blocks.push(block);
  }
  return blocks;
}

/** Dealing range, premium/discount, OTE from last external swings. */
export function dealingRange(rows, externalSwings) {
  const highs = externalSwings.filter((s) => s.type === 'high');
  const lows = externalSwings.filter((s) => s.type === 'low');
  if (!highs.length || !lows.length || !rows.length) return null;
  const high = highs[highs.length - 1].price;
  const low = lows[lows.length - 1].price;
  if (!(high > low)) return null;
  const eq = (high + low) / 2;
  const price = rows[rows.length - 1].close;
  const pct = (price - low) / (high - low);
  return {
    high, low, eq, price, positionPct: pct,
    zone: price > eq ? 'premium' : price < eq ? 'discount' : 'equilibrium',
    oteLong: { top: high - 0.62 * (high - low), bottom: high - 0.79 * (high - low) },
    oteShort: { bottom: low + 0.62 * (high - low), top: low + 0.79 * (high - low) },
  };
}

const KILL_ZONES = [
  ['Asian', 20, 24], ['London', 2, 5], ['London Silver Bullet', 3, 4],
  ['New York AM', 7, 10], ['NY Silver Bullet', 10, 11],
  ['London Close', 10, 12], ['New York PM', 13.5, 16],
];

/** Kill-zone membership in America/New_York time (DST-aware). */
export function killZoneAt(time) {
  const date = new Date(time);
  if (Number.isNaN(date.getTime())) return { active: [], label: 'Unknown' };
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', hour12: false,
  }).formatToParts(date);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value || 0) % 24;
  const minute = Number(parts.find((p) => p.type === 'minute')?.value || 0);
  const t = hour + minute / 60;
  const active = KILL_ZONES.filter(([, a, b]) => t >= a && t < b).map(([n]) => n);
  return { active, label: active.length ? active.join(' + ') : 'Outside kill zones', nyTime: t };
}

function biasFrom(rows) {
  if (rows.length < 30) return { trend: 'none', label: 'Not enough HTF candles' };
  const atrs = atrSeries(rows);
  const swings = findSwings(rows, SMC_DEFAULTS.externalSwing);
  const { trend, events } = marketStructure(rows, swings, atrs);
  const last = events[events.length - 1];
  return {
    trend,
    label: trend === 'up' ? 'Bullish' : trend === 'down' ? 'Bearish' : 'Neutral',
    lastEvent: last ? `${last.kind} ${last.direction}` : null,
  };
}

/**
 * Full causal analysis of the fetched candles. `htfCandles` (higher
 * timeframe, already closed bars as returned) drives HTF bias;
 * without it the external structure of this timeframe is used and
 * labelled as such. Signal = ICT-2022-style state machine:
 * sweep -> MSS+displacement -> retrace into FVG/OB in
 * discount (long) / premium (short). Read-only analysis.
 */
export function analyzeSmc(candles, { htfCandles = null, spread = 0, decimals = 2, timeframe = null, symbol = null } = {}) {
  const rows = normalizeSmcCandles(candles);
  const empty = {
    rows, ready: false, trend: 'none', bias: { trend: 'none', label: 'No data' },
    events: [], sweeps: [], fvgs: [], blocks: [], pools: [], range: null,
    killZone: { active: [], label: 'Unknown' }, signal: null, atr: null,
  };
  if (rows.length < 40) return { ...empty, reason: 'Not enough candles for SMC analysis yet.' };
  const atrs = atrSeries(rows);
  const atr = atrs[atrs.length - 1] || 0;
  const internal = findSwings(rows, SMC_DEFAULTS.internalSwing);
  const external = findSwings(rows, SMC_DEFAULTS.externalSwing);
  const structure = marketStructure(rows, external, atrs);
  const pools = liquidityPools(internal, atr);
  const sweeps = findSweeps(rows, pools, atrs);
  const fvgs = findFvgs(rows, atrs);
  const blocks = findBlocks(rows, structure.events, sweeps);
  const range = dealingRange(rows, external);
  const killZone = killZoneAt(rows[rows.length - 1].time);
  const htfRows = normalizeSmcCandles(htfCandles || []);
  const bias = htfRows.length >= 30
    ? { ...biasFrom(htfRows), source: 'HTF candles' }
    : { trend: structure.trend, label: structure.trend === 'up' ? 'Bullish' : structure.trend === 'down' ? 'Bearish' : 'Neutral', source: 'This timeframe (external structure)' };

  const signal = buildSignal({ rows, atr, structure, sweeps, fvgs, blocks, range, killZone, bias, spread, decimals, timeframe, symbol, pools, external });
  return {
    rows, ready: true, trend: structure.trend, bias,
    events: structure.events, sweeps, fvgs, blocks, pools, range,
    killZone, signal, atr,
    lastEvent: structure.events[structure.events.length - 1] || null,
    lastSweep: sweeps[sweeps.length - 1] || null,
  };
}

/**
 * Nearest realistic opposing liquidity/structure target.
 * Candidates are major levels in the profit direction (external
 * swing highs/lows, equal-high/low pools, dealing-range extreme).
 * The NEAREST such level is the take profit: price is expected to
 * react there, so jumping over a nearer opposing level to claim a
 * bigger RR is not realistic. Returns { target, rr, label } only
 * when that nearest level is at least minRr (default 1:3) away;
 * otherwise null (setup rejected, never a projected 3R target
 * with no structure behind it).
 */
export function selectOpposingTarget({ direction, entry, risk, candidates = [], minRr = SMC_DEFAULTS.minRr } = {}) {
  const long = direction === 'up';
  if (!long && direction !== 'down') return null;
  if (!(Number(entry) > 0) || !(Number(risk) > 0)) return null;
  const levels = (Array.isArray(candidates) ? candidates : [])
    .map((c) => (typeof c === 'number'
      ? { price: c, label: 'opposing structure' }
      : { price: smcNum(c?.price), label: String(c?.label || 'opposing structure') }))
    .filter((c) => Number.isFinite(c.price)
      && (long ? c.price > entry : c.price < entry))
    .sort((a, b) => (long ? a.price - b.price : b.price - a.price));
  if (!levels.length) return null;
  const nearest = levels[0];
  const rr = Math.abs(nearest.price - entry) / risk;
  if (rr < minRr - 1e-9) return null;
  return { target: nearest.price, rr, label: nearest.label };
}

/** Strict v13.15.3 quality gate failures for a built signal. */
export function signalQualityFailures(signal, { timeframe = null, symbol = null } = {}) {
  const sig = signal || {};
  const q = sig.quality || {};
  const failures = [];
  if (timeframe !== null && timeframe !== undefined
      && timeframe !== SMC_DEFAULTS.signalTimeframe) {
    failures.push(`Signals are M5 only (this is ${timeframe} analysis).`);
  }
  if (symbol && !['XAUUSD', 'EURUSD'].includes(symbol)) {
    failures.push('Signals are XAUUSD/EURUSD only.');
  }
  if (!q.killZone) failures.push('Outside a kill zone.');
  if (!q.htfAligned) failures.push('HTF bias does not agree (or no HTF candles).');
  if (!q.sweep) failures.push('No liquidity sweep before the shift.');
  if (!q.displacement) failures.push('No displacement on the break leg.');
  if (!q.fvgOrOb) failures.push('No FVG/OB entry zone (OTE alone is not enough).');
  if (!(Number(sig.rr) >= SMC_DEFAULTS.minRr - 1e-9)) {
    failures.push('Nearest opposing liquidity/structure is under 1:3 RR.');
  }
  if (!(Number(sig.confidence) >= SMC_DEFAULTS.minConfidence)) {
    failures.push(`Confidence under ${SMC_DEFAULTS.minConfidence}/100.`);
  }
  return failures;
}

function buildSignal({ rows, atr, structure, sweeps, fvgs, blocks, range, killZone, bias, spread, decimals = 2, timeframe = null, symbol = null, pools = [], external = [] }) {
  const px = (v) => formatSmcPrice(v, decimals);
  const roundPx = (v) => {
    const f = 10 ** Math.max(0, Math.min(8, Math.trunc(decimals) || 0));
    return Math.round(Number(v) * f) / f;
  };
  const lastIndex = rows.length - 1;
  const price = rows[lastIndex].close;
  const recentEvent = [...structure.events].reverse()
    .find((e) => lastIndex - e.index <= 30 && (e.kind === 'MSS' || e.kind === 'CHoCH' || e.kind === 'BOS'));
  if (!recentEvent) {
    return { state: 'waiting', direction: null, reasons: ['No recent BOS/CHoCH/MSS on confirmed swings.'], invalidation: 'A confirmed structure break starts a new setup.', confidence: 0, recordable: false, quality: {}, qualityFailures: ['No recent structure break.'] };
  }
  const dir = recentEvent.direction;
  const long = dir === 'up';
  const reasons = [`${recentEvent.kind} ${dir} at ${px(recentEvent.level)}`];
  let confidence = recentEvent.kind === 'MSS' ? 35 : recentEvent.kind === 'CHoCH' ? 25 : 20;
  if (recentEvent.displacement) { confidence += 15; reasons.push('Displacement on the break leg.'); }
  const sweep = [...sweeps].reverse().find((s) => s.direction === dir && s.index <= recentEvent.index && recentEvent.index - s.index <= 15);
  if (sweep) { confidence += 20; reasons.push(`${sweep.side} liquidity swept (${sweep.poolType}) before the shift.`); }
  else reasons.push('No liquidity sweep before the shift (weaker setup).');
  const htfAligned = bias.trend === dir && bias.source === 'HTF candles';
  if (bias.trend === dir) { confidence += 15; reasons.push(`HTF bias agrees (${bias.label}, ${bias.source}).`); }
  else if (bias.trend !== 'none') { confidence -= 15; reasons.push(`Against HTF bias (${bias.label}) — counter-trend bucket.`); }
  if (killZone.active.length) { confidence += 5; reasons.push(`Inside kill zone: ${killZone.label} (New York time).`); }
  else reasons.push('Outside kill zones.');

  // Entry zone: freshest unmitigated FVG or OB in direction, else OTE
  // (OTE is analysis context only; it never makes a signal recordable).
  const zoneFvg = [...fvgs].reverse().find((f) => f.direction === dir && !f.inverted && !f.mitigated && f.index <= recentEvent.index + 3 && lastIndex - f.index <= 30);
  const zoneBlock = [...blocks].reverse().find((b) => b.direction === dir && !b.violated && lastIndex - b.index <= 30);
  let entryZone = null; let zoneLabel = null; let zoneKind = null;
  if (zoneFvg) { entryZone = { top: zoneFvg.top, bottom: zoneFvg.bottom }; zoneLabel = `${zoneFvg.kind} ${px(zoneFvg.bottom)}–${px(zoneFvg.top)}`; zoneKind = zoneFvg.kind; confidence += 10; }
  else if (zoneBlock) { entryZone = { top: zoneBlock.top, bottom: zoneBlock.bottom }; zoneLabel = `${zoneBlock.kind} block`; zoneKind = zoneBlock.kind; confidence += 5; }
  else if (range) { entryZone = long ? range.oteLong : range.oteShort; zoneLabel = 'OTE 62–79% retracement'; zoneKind = 'OTE'; }
  if (zoneLabel) reasons.push(`Entry zone: ${zoneLabel}.`);

  if (range) {
    const inDiscount = range.zone === 'discount';
    if ((long && inDiscount) || (!long && range.zone === 'premium')) {
      confidence += 5; reasons.push(`Price in ${range.zone} of the dealing range.`);
    } else reasons.push(`Price in ${range.zone} — longs prefer discount, shorts premium.`);
  }
  confidence = Math.max(0, Math.min(100, confidence));
  const quality = {
    killZone: killZone.active.length > 0,
    htfAligned,
    sweep: Boolean(sweep),
    displacement: Boolean(recentEvent.displacement),
    fvgOrOb: Boolean(zoneFvg || zoneBlock),
    zoneKind,
  };

  if (!entryZone) {
    const partial = { state: 'watching', direction: dir, reasons, confidence, quality, invalidation: 'Close through the protected swing cancels this idea.' };
    return { ...partial, recordable: false, qualityFailures: signalQualityFailures(partial, { timeframe, symbol }) };
  }
  // Precise entry: proximal edge of the FVG/OB zone (first touch on
  // the retrace). Precise SL: beyond the sweep extreme / distal zone
  // edge plus spread/ATR buffer, rounded to the symbol's decimals.
  const entry = roundPx(long ? entryZone.top : entryZone.bottom);
  const buffer = Math.max(spread || 0, 0.05 * atr);
  const sweepExtreme = sweep ? sweep.extreme : (long ? Math.min(...rows.slice(recentEvent.index).map((r) => r.low)) : Math.max(...rows.slice(recentEvent.index).map((r) => r.high)));
  const stop = roundPx(long ? Math.min(sweepExtreme, entryZone.bottom) - buffer : Math.max(sweepExtreme, entryZone.top) + buffer);
  const risk = Math.abs(entry - stop);
  if (!(risk > 0)) return { state: 'no-trade', direction: dir, reasons: [...reasons, 'Invalid stop distance.'], confidence: 0, quality, recordable: false, qualityFailures: ['Invalid stop distance.'], invalidation: '—' };

  // Take profit: nearest opposing liquidity/structure only, and
  // only when it is at least 1:3. No structure at 3R = no signal.
  const opposingSide = long ? 'BSL' : 'SSL';
  const candidates = [
    ...external
      .filter((s) => (long ? s.type === 'high' : s.type === 'low'))
      .map((s) => ({ price: s.price, label: long ? 'external swing high liquidity' : 'external swing low liquidity' })),
    ...(pools || [])
      .filter((p) => p.side === opposingSide && (p.type === 'EQH' || p.type === 'EQL'))
      .map((p) => ({ price: p.price, label: `${p.type} liquidity pool` })),
    ...(range ? [{ price: long ? range.high : range.low, label: 'dealing-range extreme' }] : []),
  ];
  const chosen = selectOpposingTarget({ direction: dir, entry, risk, candidates });
  const target = chosen ? roundPx(chosen.target) : null;
  const rr = target !== null ? Math.abs(target - entry) / risk : 0;
  if (chosen && rr >= SMC_DEFAULTS.minRr - 1e-9) {
    reasons.push(`Take profit at ${chosen.label} ${px(target)} (${rr.toFixed(2)}R, minimum 1:3).`);
  } else {
    reasons.push('Rejected: nearest opposing liquidity/structure is under 1:3 RR (or none in range).');
  }
  const inZone = price >= Math.min(entryZone.bottom, entryZone.top) && price <= Math.max(entryZone.bottom, entryZone.top);
  const passedEntry = long ? price < entryZone.bottom : price > entryZone.top;
  const invalidated = long ? price < stop : price > stop;
  const state = invalidated ? 'invalidated' : inZone ? 'ready' : passedEntry ? 'watching' : 'waiting-retrace';
  const signal = {
    state, direction: dir, entry, entryZone, stop,
    target: rr >= SMC_DEFAULTS.minRr - 1e-9 ? target : null,
    rr: Math.round(rr * 10000) / 10000, risk, confidence,
    reasons, quality,
    invalidation: `Close ${long ? 'below' : 'above'} ${px(stop)} (beyond ${sweep ? 'sweep extreme' : 'zone edge'} + buffer) cancels the setup.`,
    event: recentEvent, sweep: sweep || null,
  };
  signal.qualityFailures = signalQualityFailures(signal, { timeframe, symbol });
  signal.recordable = signal.qualityFailures.length === 0
    && (state === 'ready' || state === 'waiting-retrace');
  if (!signal.recordable && (state === 'ready' || state === 'waiting-retrace')) {
    signal.reasons = [...reasons,
      `Not recorded/notified: ${signal.qualityFailures.join(' ')}`];
  }
  return signal;
}

/**
 * Walk-forward backtest on the fetched candles only: at each bar,
 * analyse the prefix (causal), take a 'ready' signal, fill at the
 * entry-zone edge on a later touch, SL before TP inside one bar
 * (pessimistic), subtract spread cost per trade. Small sample —
 * indicative only, never a profit claim.
 */
export function backtestSmc(candles, { spread = 0, maxBars = 400, timeframe = 'M5', symbol = null, decimals = 2 } = {}) {
  const rows = normalizeSmcCandles(candles).slice(-maxBars);
  const trades = [];
  let open = null;
  let pending = null;
  for (let i = 60; i < rows.length; i += 1) {
    const bar = rows[i];
    if (open) {
      const long = open.direction === 'up';
      const hitStop = long ? bar.low <= open.stop : bar.high >= open.stop;
      const hitTarget = long ? bar.high >= open.target : bar.low <= open.target;
      if (hitStop || hitTarget) {
        const exit = hitStop ? open.stop : open.target; // SL first
        const grossR = (long ? exit - open.entry : open.entry - exit) / open.risk;
        const costR = open.risk > 0 ? (spread || 0) / open.risk : 0;
        trades.push({ ...open, exitIndex: i, exit, r: grossR - costR, result: hitStop ? 'SL' : 'TP' });
        open = null;
      }
      continue;
    }
    if (pending) {
      const long = pending.direction === 'up';
      const touched = long ? bar.low <= pending.entry : bar.high >= pending.entry;
      const expired = i - pending.signalIndex > 20 || (long ? bar.close < pending.stop : bar.close > pending.stop);
      if (touched && !expired) { open = { ...pending, fillIndex: i }; pending = null; continue; }
      if (expired) pending = null;
      else continue;
    }
    const analysis = analyzeSmc(rows.slice(0, i + 1), { spread, timeframe, symbol, decimals });
    const s = analysis.signal;
    if (s && s.recordable && (s.state === 'ready' || s.state === 'waiting-retrace') && s.entry && s.stop && s.target) {
      pending = { direction: s.direction, entry: s.entry, stop: s.stop, target: s.target, risk: s.risk, signalIndex: i, confidence: s.confidence };
    }
  }
  const wins = trades.filter((t) => t.r > 0).length;
  const totalR = trades.reduce((sum, t) => sum + t.r, 0);
  const grossWin = trades.filter((t) => t.r > 0).reduce((s, t) => s + t.r, 0);
  const grossLoss = Math.abs(trades.filter((t) => t.r < 0).reduce((s, t) => s + t.r, 0));
  let equity = 0; let peak = 0; let maxDd = 0;
  for (const t of trades) { equity += t.r; peak = Math.max(peak, equity); maxDd = Math.max(maxDd, peak - equity); }
  return {
    trades: trades.length, wins, losses: trades.length - wins,
    winRate: trades.length ? wins / trades.length : null,
    totalR, expectancyR: trades.length ? totalR / trades.length : null,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
    maxDrawdownR: maxDd, bars: rows.length,
    caveat: 'Fetched candles only, spread cost subtracted, SL assumed first inside a bar. Small sample — not proof of edge or profit.',
  };
}

// ---- generated from src/lib/signals.js ----
/* FinJournal OS v13.17.2 — SMC signal records (pure logic).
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

const signalNum = (v) => {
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
  const e = signalNum(entry);
  const p = signalNum(currentPrice);
  const tol = Math.max(0, signalNum(tolerance) || 0);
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
  const entry = signalNum(sig.entry);
  const stop = signalNum(sig.stop ?? sig.stop_loss);
  const target = signalNum(sig.target ?? sig.take_profit);
  const price = signalNum(currentPrice);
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
  const confidence = Math.round(signalNum(sig.confidence) || 0);
  if (!(confidence >= SIGNAL_MIN_CONFIDENCE && confidence <= 100)) {
    return null;
  }
  // Entry must sit inside its FVG/OB zone (precise entry).
  const zoneCheck = sig.entryZone || sig.entry_zone || null;
  if (!zoneCheck
      || !(signalNum(zoneCheck.bottom) <= entry && entry <= signalNum(zoneCheck.top))) {
    return null;
  }
  const tol = tolerance === null || tolerance === undefined
    ? Math.max(Math.abs(signalNum(spread) || 0), 0.05 * risk)
    : Math.max(0, signalNum(tolerance) || 0);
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
    entry_zone_top: zone ? signalNum(zone.top) : null,
    entry_zone_bottom: zone ? signalNum(zone.bottom) : null,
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
  const entry = signalNum(signal?.entry);
  const stop = signalNum(signal?.stop_loss ?? signal?.stop);
  const exit = signalNum(price);
  const risk = Math.abs(entry - stop);
  if (![entry, stop, exit].every(Number.isFinite) || !(risk > 0)) return null;
  const long = signal.direction === 'up';
  const r = (long ? exit - entry : entry - exit) / risk;
  return Math.round(r * 10000) / 10000;
}

function normalizeSignal(signal) {
  const s = { ...(signal || {}) };
  s.entry = signalNum(s.entry);
  s.stop_loss = signalNum(s.stop_loss ?? s.stop);
  s.take_profit = signalNum(s.take_profit ?? s.target);
  s.rr = signalNum(s.rr);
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
    ? signalNum(maxAgeMs)
    : Math.max(1, signalNum(maxAgeBars) || SIGNAL_DEFAULT_MAX_AGE_BARS)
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
      high: signalNum(c?.high), low: signalNum(c?.low), close: signalNum(c?.close),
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
  const quote = signalNum(currentPrice);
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
  const limit = Math.max(0, Math.trunc(signalNum(keep)) || 0);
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
