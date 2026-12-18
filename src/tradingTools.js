import { parseNumber } from './numeric.js';

export { autoPnl, autoRiskAmount, rewardRiskRatio, symbolDistanceValue } from './symbols.js';

/**
 * tradingTools.js — pure trading calculations (v9).
 *
 * No React, no DOM, no network: every function is deterministic and
 * unit-tested in frontend/tests/tradingTools.test.mjs.
 *
 * Conventions
 * -----------
 * - Percentages are given as percents, not fractions: riskPct 1 = 1%.
 *   (winRate is the one exception: 0.55 and 55 are both accepted.)
 * - Money amounts are in the account / quote currency implied by the
 *   instrument. For USD-quoted instruments (XAUUSD, EURUSD, GBPUSD,
 *   BTCUSD, US30, NAS100) that is USD; convert to your base currency
 *   yourself if it differs. USDJPY pip values are in JPY.
 * - A "pip" is defined per instrument by pipSize. For XAUUSD the
 *   common convention used here: point = 0.01, pip = 0.10 (10 points),
 *   1 lot = 100 oz, so a $1.00 move = $100/lot and one pip (0.10)
 *   = $10/lot. Contract size and pip size are always editable in the
 *   UI because brokers differ.
 */

// parseNumber, not Number: calculator fields accept a decimal comma
// ("1,5") from the iOS decimal pad and must still compute.
const num = (v, fallback = 0) => {
  const n = parseNumber(v);
  return Number.isFinite(n) ? n : fallback;
};
const positive = (v) => {
  const n = parseNumber(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
/** Round to avoid 0.30000000000000004 style float noise in results. */
const clean = (v, digits = 10) => {
  if (!Number.isFinite(v)) return 0;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

/* ------------------------------------------------------------------ */
/* Instrument presets                                                  */
/* ------------------------------------------------------------------ */

export const INSTRUMENT_PRESETS = [
  {
    symbol: 'XAUUSD', label: 'Gold · XAUUSD',
    contractSize: 100, pipSize: 0.1, pointSize: 0.01, lotStep: 0.01,
    quoteCurrency: 'USD', exampleEntry: 2650, exampleStopLoss: 2645, exampleTakeProfit: 2660,
    note: '1 lot = 100 oz. Point 0.01, pip 0.10 → $10 per pip per lot; a $1 move = $100/lot.',
  },
  {
    symbol: 'EURUSD', label: 'Euro · EURUSD',
    contractSize: 100000, pipSize: 0.0001, pointSize: 0.00001, lotStep: 0.01,
    quoteCurrency: 'USD', exampleEntry: 1.085, exampleStopLoss: 1.0825, exampleTakeProfit: 1.09,
    note: '1 lot = 100,000 EUR. Pip 0.0001 → $10 per pip per lot.',
  },
  {
    symbol: 'GBPUSD', label: 'Pound · GBPUSD',
    contractSize: 100000, pipSize: 0.0001, pointSize: 0.00001, lotStep: 0.01,
    quoteCurrency: 'USD', exampleEntry: 1.27, exampleStopLoss: 1.267, exampleTakeProfit: 1.276,
    note: '1 lot = 100,000 GBP. Pip 0.0001 → $10 per pip per lot.',
  },
  {
    symbol: 'USDJPY', label: 'Yen · USDJPY',
    contractSize: 100000, pipSize: 0.01, pointSize: 0.001, lotStep: 0.01,
    quoteCurrency: 'JPY', exampleEntry: 155, exampleStopLoss: 154.7, exampleTakeProfit: 155.6,
    note: '1 lot = 100,000 USD. Pip 0.01 → 1,000 JPY per pip per lot (approx. 6.45 USD at 155.00). Results are in JPY — convert to your account currency.',
  },
  {
    symbol: 'BTCUSD', label: 'Bitcoin · BTCUSD',
    contractSize: 1, pipSize: 1, pointSize: 0.01, lotStep: 0.01,
    quoteCurrency: 'USD', exampleEntry: 97000, exampleStopLoss: 96000, exampleTakeProfit: 99000,
    note: '1 lot = 1 BTC (broker-dependent). Pip/point step 1.00 → $1 per pip per lot; a $1,000 move = $1,000/lot.',
  },
  {
    symbol: 'US30', label: 'Dow · US30',
    contractSize: 1, pipSize: 1, pointSize: 0.01, lotStep: 0.01,
    quoteCurrency: 'USD', exampleEntry: 44000, exampleStopLoss: 43950, exampleTakeProfit: 44100,
    note: 'Broker-dependent: commonly $1 per index point per lot. Check your broker contract size and edit it here if needed.',
  },
  {
    symbol: 'NAS100', label: 'Nasdaq · NAS100',
    contractSize: 1, pipSize: 1, pointSize: 0.01, lotStep: 0.01,
    quoteCurrency: 'USD', exampleEntry: 21000, exampleStopLoss: 20970, exampleTakeProfit: 21060,
    note: 'Broker-dependent: commonly $1 per index point per lot. Check your broker contract size and edit it here if needed.',
  },
];

export const presetFor = (symbol) =>
  INSTRUMENT_PRESETS.find((p) => p.symbol === String(symbol || '').toUpperCase()) || null;

/* ------------------------------------------------------------------ */
/* Pip value & margin                                                  */
/* ------------------------------------------------------------------ */

/**
 * Value of one pip. Accepts an options object or positional args:
 *   pipValue({ contractSize, pipSize, lots })
 *   pipValue(contractSize, pipSize, lots)
 * Returns { perLot, total } in the quote currency.
 */
export function pipValue(a, b, c) {
  const o = (a && typeof a === 'object') ? a : { contractSize: a, pipSize: b, lots: c };
  const perLot = clean(positive(o.contractSize) * positive(o.pipSize));
  const lots = o.lots === undefined ? 1 : Math.abs(num(o.lots));
  return { perLot, total: clean(perLot * lots), lots };
}

/**
 * Pip-move money values for the Tools card. move100 is derived as
 * exactly 2 x move50 from the same cleaned total, so the 50- and
 * 100-pip results can never disagree (live bug: 50-pip showed
 * 100 EUR while the 100-pip value rendered blank). String inputs
 * (persisted form state, decimal commas) are parsed, never blank.
 */
export function pipMoves(a, b, c) {
  const o = (a && typeof a === 'object') ? a : { contractSize: a, pipSize: b, lots: c };
  const { perLot, total, lots } = pipValue(o);
  const effectiveTotal = total > 0 ? total : perLot;
  const move50 = clean(effectiveTotal * 50, 2);
  return { perLot, total, lots, move50, move100: clean(move50 * 2, 2) };
}

/**
 * Margin estimate: notional / leverage, where
 * notional = entry price × lots × contract size (quote currency).
 * Accepts an options object or (entry, lots, contractSize, leverage).
 */
export function marginRequired(a, b, c, d) {
  const o = (a && typeof a === 'object')
    ? a : { entry: a, lots: b, contractSize: c, leverage: d };
  const entry = Math.abs(num(o.entry));
  const lots = Math.abs(num(o.lots));
  const contractSize = positive(o.contractSize);
  const leverage = positive(o.leverage) || 1;
  const notional = clean(entry * lots * contractSize, 2);
  return { notional, margin: clean(notional / leverage, 2), leverage };
}

/* ------------------------------------------------------------------ */
/* Position size                                                       */
/* ------------------------------------------------------------------ */

/**
 * Position size from account risk.
 *
 *   positionSize({ balance, riskPct | riskAmount, entry, stopLoss,
 *                  contractSize, pipSize, leverage, lotStep })
 *
 * Lots are rounded DOWN to lotStep so actual risk never exceeds the
 * target (before spread/slippage). Hand-check (XAUUSD): balance
 * 10,000, risk 1% = 100, entry 2650, SL 2645 → distance 5,
 * lots = 100 / (5 × 100) = 0.20.
 */
export function positionSize(input = {}) {
  const balance = positive(input.balance);
  const entry = num(input.entry, NaN);
  const stopLoss = num(input.stopLoss ?? input.sl, NaN);
  const contractSize = positive(input.contractSize);
  const pipSize = positive(input.pipSize);
  const lotStep = positive(input.lotStep) || 0.01;
  const leverage = positive(input.leverage) || 1;

  const riskAmountInput = positive(input.riskAmount);
  const riskPctInput = positive(input.riskPct);
  const riskAmount = riskAmountInput > 0
    ? riskAmountInput
    : clean(balance * riskPctInput / 100, 2);

  const distance = Number.isFinite(entry) && Number.isFinite(stopLoss)
    ? clean(Math.abs(entry - stopLoss)) : 0;
  const pips = pipSize > 0 ? clean(distance / pipSize, 2) : 0;
  const { perLot: pipValuePerLot } = pipValue({ contractSize, pipSize });

  const errors = [];
  if (!(balance > 0) && !(riskAmount > 0)) errors.push('Enter an account balance (or a fixed risk amount).');
  if (!(riskAmount > 0)) errors.push('Enter a risk percent or risk amount above zero.');
  if (!Number.isFinite(entry) || entry === 0) errors.push('Enter an entry price.');
  if (!Number.isFinite(stopLoss) || stopLoss === 0) errors.push('Enter a stop loss price.');
  if (distance === 0 && Number.isFinite(entry) && Number.isFinite(stopLoss)) {
    errors.push('Stop loss must differ from entry — distance is zero.');
  }
  if (!(contractSize > 0)) errors.push('Contract size must be above zero.');

  const lossPerLot = distance * contractSize;
  const exactLots = lossPerLot > 0 && riskAmount > 0 ? riskAmount / lossPerLot : 0;
  // Round DOWN to the lot step (tiny epsilon guards float dust such as
  // 0.1999999999 for an exact 0.20).
  const lots = exactLots > 0
    ? clean(Math.floor((exactLots + 1e-9) / lotStep) * lotStep, 8) : 0;
  const actualRisk = clean(lots * lossPerLot, 2);
  const { notional, margin } = marginRequired({ entry, lots, contractSize, leverage });

  const warnings = [];
  if (exactLots > 0 && lots === 0) {
    warnings.push(`Exact size is ${clean(exactLots, 4)} lots — below one ${lotStep} step. Reduce the stop distance or accept more risk; do not round up.`);
  }
  if (balance > 0 && riskAmount / balance > 0.02) {
    warnings.push('Risking more than 2% on one trade — a short losing streak will hurt. Consider 0.5–1%.');
  }
  if (balance > 0 && margin > balance) {
    warnings.push('Estimated margin exceeds the account balance at this leverage.');
  }

  return {
    valid: errors.length === 0 && lots > 0,
    errors, warnings,
    balance, riskAmount, riskPct: balance > 0 ? clean(riskAmount / balance * 100, 4) : riskPctInput,
    entry, stopLoss, direction: stopLoss < entry ? 'buy' : stopLoss > entry ? 'sell' : null,
    distance, pips, contractSize, pipSize, lotStep, leverage,
    pipValuePerLot, valuePerPip: clean(pipValuePerLot * lots, 2),
    exactLots: clean(exactLots, 6), lots,
    actualRisk, actualRiskPct: balance > 0 ? clean(actualRisk / balance * 100, 4) : 0,
    notional, margin,
  };
}

/* ------------------------------------------------------------------ */
/* Risk : reward + partial-close planner                               */
/* ------------------------------------------------------------------ */

/**
 * Risk-to-reward for one or more take-profits.
 *
 *   riskReward(entry, stopLoss, tps, lots, contractSize)
 *   riskReward({ entry, stopLoss, takeProfits, lots, contractSize })
 *
 * tps entries are prices or { price, closePct } for partial closes.
 * Direction is inferred from the stop (SL below entry = long), so a
 * target on the wrong side yields a negative RR and a warning.
 * breakEvenWinRate is a fraction (0.333 = 33.3%).
 */
export function riskReward(a, b, c, d, e) {
  const o = (a && typeof a === 'object' && !Array.isArray(a))
    ? a : { entry: a, stopLoss: b, takeProfits: c, lots: d, contractSize: e };
  const entry = num(o.entry, NaN);
  const stopLoss = num(o.stopLoss ?? o.sl, NaN);
  const lots = Math.abs(num(o.lots));
  const contractSize = positive(o.contractSize);
  const rawTps = o.takeProfits ?? o.tps ?? o.targets ?? [];
  const tpList = (Array.isArray(rawTps) ? rawTps : [rawTps])
    .map((t) => (t && typeof t === 'object'
      ? { price: num(t.price ?? t.tp, NaN), closePct: num(t.closePct ?? t.close_pct, NaN) }
      : { price: num(t, NaN), closePct: NaN }))
    .filter((t) => Number.isFinite(t.price) && t.price !== 0);

  const direction = stopLoss < entry ? 'buy' : stopLoss > entry ? 'sell' : null;
  const sign = direction === 'sell' ? -1 : 1;
  const riskDistance = Number.isFinite(entry) && Number.isFinite(stopLoss)
    ? clean(Math.abs(entry - stopLoss)) : 0;
  const lossAmount = clean(riskDistance * lots * contractSize, 2);

  const warnings = [];
  let closedPct = 0;
  let weightedProfit = 0;
  const targets = tpList.map((t, i) => {
    const signedDistance = clean((t.price - entry) * sign);
    const profit = clean(signedDistance * lots * contractSize, 2);
    const rr = riskDistance > 0 ? clean(signedDistance / riskDistance, 4) : 0;
    if (signedDistance <= 0) {
      warnings.push(`TP${i + 1} is on the wrong side of entry for a ${direction === 'sell' ? 'short' : 'long'} trade.`);
    }
    const closePct = Number.isFinite(t.closePct) ? Math.min(100, Math.max(0, t.closePct)) : null;
    const partialProfit = closePct === null ? null : clean(profit * closePct / 100, 2);
    if (closePct !== null) { closedPct += closePct; weightedProfit += partialProfit; }
    return {
      price: t.price, distance: clean(Math.abs(t.price - entry)), signedDistance,
      rr, profit, closePct, partialProfit,
      breakEvenWinRate: rr > 0 ? clean(1 / (1 + rr), 4) : null,
    };
  });
  if (closedPct > 100) warnings.push(`Partial closes add up to ${clean(closedPct, 1)}% — more than the whole position.`);
  const hasPartials = targets.some((t) => t.closePct !== null);
  const remainingPct = hasPartials ? clean(Math.max(0, 100 - closedPct), 2) : null;

  return {
    valid: riskDistance > 0 && targets.length > 0,
    warnings, direction, entry, stopLoss, lots, contractSize,
    riskDistance, lossAmount, targets,
    // First target is the headline RR / break-even win rate.
    rr: targets[0]?.rr ?? 0,
    breakEvenWinRate: targets[0]?.breakEvenWinRate ?? null,
    partialPlan: hasPartials ? {
      closedPct: clean(closedPct, 2), remainingPct,
      weightedProfit: clean(weightedProfit, 2),
      weightedRR: lossAmount > 0 ? clean(weightedProfit / lossAmount, 4) : 0,
      note: remainingPct > 0
        ? `${remainingPct}% stays open after the planned partials (runner / move SL to break-even).`
        : 'Partials close the full position.',
    } : null,
  };
}

/** Standalone partial-close plan (same maths as riskReward's partialPlan). */
export function partialClosePlan(input = {}) {
  const r = riskReward(input);
  return { targets: r.targets, ...(r.partialPlan || { closedPct: 0, remainingPct: 100, weightedProfit: 0, weightedRR: 0 }), warnings: r.warnings };
}

/* ------------------------------------------------------------------ */
/* Drawdown recovery + losing-streak simulation                        */
/* ------------------------------------------------------------------ */

/**
 * Gain needed to recover from a loss: losing L% needs L/(100−L)%.
 *   drawdownRecovery(10)            -> needs +11.11%
 *   drawdownRecovery(10, { balance, riskPct, losses })
 *     also simulates `losses` consecutive losses of riskPct each
 *     (compounding on the shrinking balance).
 */
export function drawdownRecovery(lossPct, options = {}) {
  const o = (lossPct && typeof lossPct === 'object') ? lossPct : { ...options, lossPct };
  const loss = Math.min(99.999, Math.max(0, num(o.lossPct)));
  const gainNeededPct = loss > 0 ? clean(loss / (100 - loss) * 100, 4) : 0;
  const result = {
    lossPct: loss,
    remainingPct: clean(100 - loss, 4),
    gainNeededPct,
    // e.g. after a 50% loss you must double (+100%) just to break even.
    multiplierNeeded: loss > 0 ? clean(100 / (100 - loss), 4) : 1,
  };
  if (o.riskPct !== undefined || o.losses !== undefined) {
    result.streak = consecutiveLosses(o);
  }
  return result;
}

/**
 * Simulate consecutive losses risking riskPct of the current balance
 * each time. Returns the balance path plus total drawdown and the
 * gain then needed to recover.
 */
export function consecutiveLosses(input = {}) {
  const startBalance = positive(input.balance) || 10000;
  const riskPct = Math.min(100, Math.max(0, num(input.riskPct, 1)));
  const losses = Math.max(0, Math.min(100, Math.round(num(input.losses, 5))));
  const series = [{ trade: 0, balance: clean(startBalance, 2), drawdownPct: 0 }];
  let balance = startBalance;
  for (let i = 1; i <= losses; i += 1) {
    balance *= (1 - riskPct / 100);
    series.push({
      trade: i, balance: clean(balance, 2),
      drawdownPct: clean((1 - balance / startBalance) * 100, 4),
    });
  }
  const totalDrawdownPct = series[series.length - 1].drawdownPct;
  return {
    startBalance, riskPct, losses, series,
    endBalance: clean(balance, 2),
    totalDrawdownPct,
    gainNeededPct: drawdownRecovery(totalDrawdownPct).gainNeededPct,
  };
}
export const lossStreakSimulation = consecutiveLosses;

/* ------------------------------------------------------------------ */
/* Expectancy, profit factor, Kelly                                    */
/* ------------------------------------------------------------------ */

const asFraction = (winRate) => {
  const n = num(winRate, NaN);
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, Math.abs(n) > 1 ? n / 100 : n));
};

/**
 * Kelly fraction f = W − (1−W)/R, capped at 25% of account.
 * Full Kelly is famously aggressive; the cap + warning are deliberate.
 */
export function kellyCriterion(input = {}) {
  const winRate = asFraction(input.winRate);
  const payoffRatio = positive(input.payoffRatio)
    || (positive(input.avgLoss) > 0 ? positive(input.avgWin) / positive(input.avgLoss) : 0);
  const raw = payoffRatio > 0 ? winRate - (1 - winRate) / payoffRatio : 0;
  const cap = 0.25;
  const capped = Math.min(cap, Math.max(0, raw));
  let warning = null;
  if (raw <= 0) warning = 'Kelly is zero or negative: this win rate / payoff combination has no edge. Do not increase size.';
  else if (raw > cap) warning = `Full Kelly (${clean(raw * 100, 1)}%) is capped at 25%. Even capped Kelly is aggressive — most traders use half or quarter Kelly.`;
  else warning = 'Kelly assumes your win rate and payoff stay constant. Half Kelly is the usual practical choice.';
  return {
    winRate, payoffRatio: clean(payoffRatio, 4),
    kelly: clean(raw, 4), kellyPct: clean(raw * 100, 2),
    kellyCapped: clean(capped, 4), kellyCappedPct: clean(capped * 100, 2),
    halfKellyPct: clean(capped * 50, 2), quarterKellyPct: clean(capped * 25, 2),
    cap, warning,
  };
}

/** Profit factor = gross profit / gross loss (Infinity if no losses). */
export function profitFactor(input = {}) {
  let grossProfit = positive(input.grossProfit);
  let grossLoss = Math.abs(num(input.grossLoss));
  if (!(grossProfit > 0) && !(grossLoss > 0)) {
    const winRate = asFraction(input.winRate);
    grossProfit = winRate * positive(input.avgWin);
    grossLoss = (1 - winRate) * Math.abs(num(input.avgLoss));
  }
  if (!(grossLoss > 0)) return grossProfit > 0 ? Infinity : 0;
  return clean(grossProfit / grossLoss, 4);
}

/**
 * Expectancy per trade = W×avgWin − (1−W)×avgLoss, plus profit
 * factor, break-even win rate and (capped) Kelly in one result.
 */
export function expectancy(input = {}) {
  const winRate = asFraction(input.winRate);
  const avgWin = positive(input.avgWin);
  const avgLoss = Math.abs(num(input.avgLoss));
  const perTrade = clean(winRate * avgWin - (1 - winRate) * avgLoss, 2);
  const payoffRatio = avgLoss > 0 ? clean(avgWin / avgLoss, 4) : 0;
  const kelly = kellyCriterion({ winRate, payoffRatio });
  return {
    winRate, avgWin, avgLoss, payoffRatio,
    expectancy: perTrade,
    expectancyR: avgLoss > 0 ? clean(perTrade / avgLoss, 4) : 0,
    profitFactor: profitFactor({ winRate, avgWin, avgLoss }),
    breakEvenWinRate: (avgWin + avgLoss) > 0 ? clean(avgLoss / (avgWin + avgLoss), 4) : null,
    kelly: kelly.kelly, kellyCapped: kelly.kellyCapped,
    kellyCappedPct: kelly.kellyCappedPct, halfKellyPct: kelly.halfKellyPct,
    warning: kelly.warning,
    verdict: perTrade > 0 ? 'Positive expectancy — the edge is real if these inputs hold.'
      : perTrade < 0 ? 'Negative expectancy — this combination loses money over time.'
        : 'Zero expectancy — break-even before spread, commission and slippage.',
  };
}

/* ------------------------------------------------------------------ */
/* Compound growth (hypothetical projection)                           */
/* ------------------------------------------------------------------ */

/**
 * Monthly compounding with an end-of-month deposit:
 *   balance = balance × (1 + monthlyPct/100) + monthlyDeposit
 * Accepts (balance, monthlyPct, months, monthlyDeposit) or an object.
 * Series includes month 0 (starting balance) for charting.
 */
export function compoundGrowth(a, b, c, d) {
  const o = (a && typeof a === 'object')
    ? a : { balance: a, monthlyPct: b, months: c, monthlyDeposit: d };
  const startBalance = Math.max(0, num(o.balance));
  const monthlyPct = num(o.monthlyPct);
  const months = Math.max(0, Math.min(600, Math.round(num(o.months, 12))));
  const monthlyDeposit = Math.max(0, num(o.monthlyDeposit));
  const series = [{ month: 0, balance: clean(startBalance, 2), deposits: 0, growth: 0 }];
  let balance = startBalance;
  for (let m = 1; m <= months; m += 1) {
    balance = balance * (1 + monthlyPct / 100) + monthlyDeposit;
    const deposits = monthlyDeposit * m;
    series.push({
      month: m, balance: clean(balance, 2),
      deposits: clean(deposits, 2),
      growth: clean(balance - startBalance - deposits, 2),
    });
  }
  const end = series[series.length - 1];
  return {
    startBalance, monthlyPct, months, monthlyDeposit, series,
    endBalance: end.balance, totalDeposits: end.deposits, totalGrowth: end.growth,
  };
}

/* ------------------------------------------------------------------ */
/* SMC checklist (trade planner)                                       */
/* ------------------------------------------------------------------ */

export const SMC_CHECKLIST = [
  { id: 'htf-bias', label: 'HTF bias aligned', hint: 'Higher-timeframe direction agrees with the trade' },
  { id: 'liquidity-sweep', label: 'Liquidity sweep', hint: 'Stops / equal highs-lows taken before entry' },
  { id: 'bos-choch', label: 'BOS / CHoCH', hint: 'Break of structure or change of character confirmed' },
  { id: 'fvg', label: 'FVG / imbalance', hint: 'Fair value gap or imbalance supports the entry' },
  { id: 'order-block', label: 'Order block', hint: 'Entry at a valid order block / mitigation zone' },
  { id: 'premium-discount', label: 'Premium / discount', hint: 'Longs in discount, shorts in premium' },
  { id: 'session-killzone', label: 'Session / killzone', hint: 'Trading inside London / New York killzone' },
  { id: 'news-check', label: 'News check', hint: 'No high-impact news about to hit the pair' },
];

export function checklistScore(checked) {
  const set = new Set(Array.isArray(checked) ? checked : Object.keys(checked || {}).filter((k) => checked[k]));
  const done = SMC_CHECKLIST.filter((item) => set.has(item.id));
  const missing = SMC_CHECKLIST.filter((item) => !set.has(item.id));
  return {
    score: done.length, total: SMC_CHECKLIST.length,
    pct: clean(done.length / SMC_CHECKLIST.length * 100, 1),
    done: done.map((i) => i.label), missing: missing.map((i) => i.label),
    grade: done.length >= 7 ? 'A — high-confluence setup'
      : done.length >= 5 ? 'B — solid setup'
        : done.length >= 3 ? 'C — weak confluence, consider waiting'
          : 'D — low confluence, skip or reduce risk',
  };
}
