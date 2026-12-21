/* FinJournal OS v13.15.2 — SMC Analysis Robot (read-only).
   v13.15.2 strict signals: M15 XAUUSD/EURUSD only, minimum 1:4 RR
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
  minRr: 4, targetR: 4, minConfidence: 70, signalTimeframe: 'M15',
};

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : NaN; };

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
    const open = num(c.open); const high = num(c.high);
    const low = num(c.low); const close = num(c.close);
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
 * when that nearest level is at least minRr (default 1:4) away;
 * otherwise null (setup rejected, never a projected 4R target
 * with no structure behind it).
 */
export function selectOpposingTarget({ direction, entry, risk, candidates = [], minRr = SMC_DEFAULTS.minRr } = {}) {
  const long = direction === 'up';
  if (!long && direction !== 'down') return null;
  if (!(Number(entry) > 0) || !(Number(risk) > 0)) return null;
  const levels = (Array.isArray(candidates) ? candidates : [])
    .map((c) => (typeof c === 'number'
      ? { price: c, label: 'opposing structure' }
      : { price: num(c?.price), label: String(c?.label || 'opposing structure') }))
    .filter((c) => Number.isFinite(c.price)
      && (long ? c.price > entry : c.price < entry))
    .sort((a, b) => (long ? a.price - b.price : b.price - a.price));
  if (!levels.length) return null;
  const nearest = levels[0];
  const rr = Math.abs(nearest.price - entry) / risk;
  if (rr < minRr - 1e-9) return null;
  return { target: nearest.price, rr, label: nearest.label };
}

/** Strict v13.15.2 quality gate failures for a built signal. */
export function signalQualityFailures(signal, { timeframe = null, symbol = null } = {}) {
  const sig = signal || {};
  const q = sig.quality || {};
  const failures = [];
  if (timeframe !== null && timeframe !== undefined
      && timeframe !== SMC_DEFAULTS.signalTimeframe) {
    failures.push(`Signals are M15 only (this is ${timeframe} analysis).`);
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
    failures.push('Nearest opposing liquidity/structure is under 1:4 RR.');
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
  // only when it is at least 1:4. No structure at 4R = no signal.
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
    reasons.push(`Take profit at ${chosen.label} ${px(target)} (${rr.toFixed(2)}R, minimum 1:4).`);
  } else {
    reasons.push('Rejected: nearest opposing liquidity/structure is under 1:4 RR (or none in range).');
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
export function backtestSmc(candles, { spread = 0, maxBars = 400, timeframe = 'M15', symbol = null, decimals = 2 } = {}) {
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
