import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { api, describeError } from '../api.js';
import {
  browserTimezone, fmtMoney, fmtNum, fxMissingOf, numOrNull, parseNumber, tradeFxMissing,
  tradePnlBase,
} from '../utils.js';
import { sessionsAt, toWallInput, wallTimeToDate } from '../sessions.js';
import { selectableSymbols } from '../symbols.js';
import { CurrencySelect, DateTimeInput, ErrorBox, Field, Icon, NumericInput, Progress, SectionHead } from './ui.jsx';
import {
  CLOSE_REASONS, ORDER_TYPE_GROUPS, accountLabel, directionOfOrderType,
  fmtLeverage, orderTypeLabel, tradeStatusOf,
} from '../tradingMeta.js';
import {
  INSTRUMENT_PRESETS, SMC_CHECKLIST, checklistScore, compoundGrowth,
  consecutiveLosses, drawdownRecovery, expectancy, marginRequired,
  pipMoves, pipValue, positionSize, presetFor, riskReward,
} from '../tradingTools.js';
import { createLazyView } from './lazyView.jsx';
import { userText } from '../lib/userText.js';
import { convertAmount } from '../lib/tradeFx.js';
import { formatMarketDateTime } from '../lib/market.js';
import { toolRate, tradeRate } from '../lib/marketRates.js';
import { plannedExit, plannedPnl, plannedTradeError } from '../lib/plannedTrade.js';
import { useMarketSnapshot } from '../lib/useMarketSnapshot.js';

/**
 * Trading -> Tools (v9). Manual-journal companion calculators:
 * position size, risk:reward with partial closes, pip value & margin,
 * drawdown recovery, expectancy / Kelly, compound growth and an SMC
 * trade planner that can save a planned trade to the journal.
 * Lazy-loaded from Trading.jsx so none of this weighs down first paint.
 * Inputs + per-instrument contract/pip overrides persist in
 * localStorage, keyed by the signed-in user's email.
 */

const loadAttachments = () => import('./Attachments.jsx');
const AttachmentsPanel = createLazyView(loadAttachments, { exportName: 'AttachmentsPanel' }).Component;
const NEW_ORDER = {
  status: 'pending', openedAt: '', closedAt: '', reason: 'take_profit',
  exit: null, pnl: null, // null = calculated
};
const SESSIONS = ['Sydney', 'Tokyo', 'London', 'New York', 'Overlap', 'Other'];
const n = (v) => {
  const x = parseNumber(v);
  return Number.isFinite(x) ? x : 0;
};

/**
 * Instrument list for the calculators: the user's Settings symbols
 * when available, otherwise the built-in presets. A symbol's pip
 * value is authoritative for money maths, so the calculator's
 * contract size is the effective one (pip_value / pip_size) — for
 * standard specs that equals the contract size exactly.
 */
function instrumentList(symbols) {
  const apiSymbols = selectableSymbols(symbols || []);
  if (!apiSymbols.length) return INSTRUMENT_PRESETS;
  return apiSymbols.map((sym) => {
    const base = presetFor(sym.name);
    const pipSize = Number(sym.pip_size) > 0 ? Number(sym.pip_size) : (base?.pipSize ?? 0.0001);
    const effectiveContract = Number(sym.pip_value) > 0 && Number(sym.pip_size) > 0
      ? Number(sym.pip_value) / Number(sym.pip_size)
      : (Number(sym.contract_size) > 0 ? Number(sym.contract_size) : (base?.contractSize ?? 1));
    return {
      id: sym.id,
      symbol: sym.name,
      label: base?.label || sym.name,
      contractSize: effectiveContract,
      rawContractSize: sym.contract_size,
      pipSize,
      pipValue: sym.pip_value,
      pointSize: sym.digits != null ? 10 ** -sym.digits : (base?.pointSize ?? pipSize),
      lotStep: base?.lotStep || 0.01,
      quoteCurrency: sym.currency || base?.quoteCurrency || 'USD',
      exampleEntry: base?.exampleEntry, exampleStopLoss: base?.exampleStopLoss,
      exampleTakeProfit: base?.exampleTakeProfit,
      note: `From Settings → Trading symbols: contract ${sym.contract_size}, pip ${sym.pip_size}, `
        + `${sym.pip_value} ${sym.currency} per pip per lot.`
        + (Math.abs(effectiveContract - sym.contract_size) > 1e-9
          ? ' Calculator contract size is adjusted so risk matches that pip value.'
          : ''),
    };
  });
}
const money = (v, ccy) => fmtMoney(Number.isFinite(Number(v)) ? Number(v) : 0, ccy || 'USD');
/** Blank/0 override falls back to the preset value. */
const positiveOr = (v, fallback) => { const x = parseNumber(v); return Number.isFinite(x) && x > 0 ? x : fallback; };
const pct = (fraction, digits = 1) => (fraction == null ? '—' : `${(fraction * 100).toFixed(digits)}%`);

function defaults(baseCurrency) {
  const xau = presetFor('XAUUSD');
  return {
    symbol: 'XAUUSD', overrides: {},
    contractSize: String(xau.contractSize), pipSize: String(xau.pipSize),
    balance: '10000', riskMode: 'pct', riskPct: '1', riskAmount: '100',
    entry: String(xau.exampleEntry), stopLoss: String(xau.exampleStopLoss),
    leverage: '100', lotStep: '0.01',
    tp1: String(xau.exampleTakeProfit), tp2: '', tp3: '',
    close1: '50', close2: '30', close3: '20', rrLots: '', pipLots: '',
    ddLossPct: '10', streakRiskPct: '1', streakLosses: '5',
    expWinRate: '55', expAvgWin: '200', expAvgLoss: '100',
    growthBalance: '10000', growthMonthlyPct: '5', growthMonths: '12', growthDeposit: '0',
    planSymbol: 'XAUUSD', planBias: 'Bullish', planDirection: 'buy', planOrderType: 'buy_limit',
    calcAccountId: '', planAccountId: '',
    planEntry: String(xau.exampleEntry), planStopLoss: String(xau.exampleStopLoss),
    planTakeProfit: String(xau.exampleTakeProfit), planSession: '', planSessionAuto: true,
    planStrategy: 'SMC', planNotes: '', checklist: {},
    baseCurrency,
  };
}

function Result({ label, value, sub, tone, hero }) {
  return (
    <div className={`tool-result ${hero ? 'tool-result-hero' : ''}`}>
      <span className="tool-result-label">{label}</span>
      <strong className={`tool-result-value kpi-value-wrap ${tone || ''}`}>{value}</strong>
      {sub && <span className="tool-result-sub">{sub}</span>}
    </div>
  );
}

function NumField({ label, value, onChange, min, max, hint, signed = false, integer = false }) {
  return (
    <Field label={label}>
      <NumericInput value={value} onChange={onChange} min={min} max={max}
        signed={signed} integer={integer} />
      {hint && <span className="muted small">{hint}</span>}
    </Field>
  );
}

/** Where the exchange rate of the amounts comes from, or that there is none. */
function RateNote({ info, from, to, loading, timeZone }) {
  if (from === to) return null;
  if (info.rate === null) {
    return (
      <div className="alert alert-info tool-rate" role="status">
        <span>
          {loading ? 'Loading the exchange rate…'
            : `No exchange rate from ${from} to ${to}. Add one in Settings → Exchange rates to see the amounts.`}
        </span>
      </div>
    );
  }
  return (
    <p className="muted small tool-rate">
      <strong dir="ltr" data-no-translate>1 {to} = {fmtNum(1 / info.rate, 5)} {from}</strong>
      <span>
        {info.source === 'market' ? 'Live rate from Market'
          : info.source === 'settings' ? 'Your rate from Settings → Exchange rates'
            : 'Rate from the entry price'}
      </span>
      {info.at && <span data-no-translate>{formatMarketDateTime(info.at, timeZone)}</span>}
    </p>
  );
}

/** Tiny inline SVG area chart — deliberately not a chart library. */
const gid = (id, part) => `${id}-${part}`;
function GrowthSparkline({ series, currency }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const w = 640; const h = 180; const pad = 10;
  const values = series.map((p) => p.balance);
  const min = Math.min(...values); const max = Math.max(...values);
  const span = max - min || 1;
  const x = (i) => pad + (series.length <= 1 ? 0 : (i / (series.length - 1)) * (w - pad * 2));
  const y = (v) => h - pad - ((v - min) / span) * (h - pad * 2);
  const line = series.map((p, i) => `${x(i).toFixed(1)},${y(p.balance).toFixed(1)}`).join(' ');
  const area = `${pad},${h - pad} ${line} ${x(series.length - 1).toFixed(1)},${h - pad}`;
  return (
    <figure className="tool-spark">
      <svg viewBox={`0 0 ${w} ${h}`} role="img" preserveAspectRatio="none"
        aria-label={`Projected balance from ${money(min, currency)} to ${money(max, currency)}`}>
        <defs>
          <linearGradient id={gid(id, 'line')} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stopColor="#00cdc6" /><stop offset=".55" stopColor="#5b8def" /><stop offset="1" stopColor="#a78bfa" />
          </linearGradient>
          <linearGradient id={gid(id, 'area')} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#2fa8d8" stopOpacity=".38" /><stop offset="1" stopColor="#2fa8d8" stopOpacity=".02" />
          </linearGradient>
        </defs>
        <polygon points={area} fill={`url(#${id}-area)`} />
        <polyline points={line} fill="none" stroke={`url(#${id}-line)`} strokeWidth="2.4"
          strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
      <figcaption className="muted small">
        Month 0: {money(series[0]?.balance, currency)} → month {series[series.length - 1]?.month}:{' '}
        {money(series[series.length - 1]?.balance, currency)}
      </figcaption>
    </figure>
  );
}

export default function TradingTools({ user, analytics, trades, accounts = [], symbols = [], rates = null, baseCurrency = 'EUR', onPlannedSaved }) {
  const storageKey = `finjournal-os:trading-tools:${user?.email || 'default'}`;
  const [form, setForm] = useState(() => {
    const base = defaults(baseCurrency);
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
      return saved && typeof saved === 'object' ? { ...base, ...saved } : base;
    } catch { return base; }
  });
  const [planBusy, setPlanBusy] = useState(false);
  const [planError, setPlanError] = useState('');
  const [planNotice, setPlanNotice] = useState('');
  /* v14.13.0: status of the planned order. Not remembered on the device:
     an old "closed" must never slip into the next plan. */
  const [planOrder, setPlanOrder] = useState(NEW_ORDER);
  /* v14.14.0: chart screenshots and files, uploaded once the order is
     saved. planFilesFor is the saved trade when an upload failed: the
     files can be retried and the order cannot be saved twice. */
  const [planFiles, setPlanFiles] = useState([]);
  const [planFilesFor, setPlanFilesFor] = useState(null);
  const setOrder = (key) => (value) => setPlanOrder((o) => ({ ...o, [key]: value }));

  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(form)); } catch { /* private mode */ }
  }, [form, storageKey]);

  const set = (key) => (value) => setForm((f) => ({ ...f, [key]: value }));
  const instruments = useMemo(() => instrumentList(symbols), [symbols]);
  const presetForSymbol = (name) => instruments.find((p) => p.symbol === name) || null;
  const preset = presetForSymbol(form.symbol) || instruments[0];
  const quote = preset.quoteCurrency;
  const activeAccounts = accounts.filter((a) => !a.archived);
  const explicitDefault = activeAccounts.find((a) => a.is_default) || null;
  const calcAccount = accounts.find((a) => String(a.id) === String(form.calcAccountId)) || null;
  const planAccount = accounts.find((a) => String(a.id) === String(form.planAccountId)) || null;

  /* v14.10.0: every amount is in the trading account's currency. */
  const currencyOf = (acc) => acc?.currency || baseCurrency;
  const calcCurrency = calcAccount ? currencyOf(calcAccount) : form.calcCurrency || baseCurrency;
  const planCurrency = planAccount ? currencyOf(planAccount) : calcCurrency;
  const planPreset = presetForSymbol(form.planSymbol) || preset;
  const needsRate = new Set([quote, planPreset.quoteCurrency, calcCurrency, planCurrency, baseCurrency]).size > 1;
  const market = useMarketSnapshot(needsRate);
  const rateInfo = (from, to, symbol, price) => toolRate({
    snapshot: market.snapshot, fx: rates, from, to, symbol, price,
  });
  const calcRate = rateInfo(quote, calcCurrency, preset.symbol, n(form.entry));
  /** A calculator amount, or a dash when no rate is known. */
  const cash = (value) => (calcRate.rate === null ? '—' : money(value, calcCurrency));

  /** The form with an account's balance and leverage pulled in. */
  function withAccount(f, acc) {
    const balance = acc.balance ?? acc.equity ?? acc.initial_balance ?? null;
    const text = balance === null ? f.balance : String(convertAmount(Number(balance), 1));
    return {
      ...f, calcAccountId: String(acc.id), planAccountId: String(acc.id),
      balance: text, pulledBalance: text,
      leverage: String(acc.leverage ?? f.leverage),
    };
  }
  // Once accounts load: the default account (or the only one) is chosen
  // the first time; later the remembered choice stays, with a fresh
  // balance unless the user typed another one.
  const accountInit = useRef(false);
  useEffect(() => {
    if (accountInit.current || !accounts.length) return;
    accountInit.current = true;
    setForm((f) => {
      const remembered = accounts.find((a) => String(a.id) === String(f.calcAccountId)) || null;
      const target = remembered || (f.accountChosen ? null
        : explicitDefault || (activeAccounts.length === 1 ? activeAccounts[0] : null));
      const next = { ...f, accountChosen: true };
      if (!target) {
        return {
          ...next, calcAccountId: '',
          planAccountId: f.planAccountId || (explicitDefault ? String(explicitDefault.id) : ''),
        };
      }
      return f.accountChosen && f.balance !== f.pulledBalance ? next : withAccount(next, target);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accounts]);
  // Session auto from the current time in the Settings timezone.
  const planTimezone = user?.timezone || browserTimezone();
  const planStatus = planOrder.status;
  const planOpenedAt = planStatus === 'pending' ? null : wallTimeToDate(planOrder.openedAt, planTimezone);
  const planClosedAt = planStatus === 'closed' ? wallTimeToDate(planOrder.closedAt, planTimezone) : null;
  const autoPlanSession = sessionsAt(planOpenedAt || new Date()).primary;
  const effectivePlanSession = form.planSessionAuto === false && form.planSession
    ? form.planSession : autoPlanSession;
  const symbolsSynced = useRef(false);
  useEffect(() => {
    if (symbolsSynced.current || !symbols?.length) return;
    symbolsSynced.current = true;
    const list = instrumentList(symbols);
    setForm((f) => {
      const current = list.find((p) => p.symbol === f.symbol);
      const plan = list.find((p) => p.symbol === f.planSymbol);
      if (current && plan) {
        // Refresh contract/pip from Settings unless the user overrode them.
        const override = f.overrides?.[f.symbol] || {};
        return {
          ...f,
          contractSize: String(positiveOr(override.contractSize, current.contractSize)),
          pipSize: String(positiveOr(override.pipSize, current.pipSize)),
        };
      }
      const first = list[0];
      return {
        ...f,
        ...(current ? {} : {
          symbol: first.symbol,
          contractSize: String(first.contractSize), pipSize: String(first.pipSize),
        }),
        ...(plan ? {} : { planSymbol: first.symbol }),
      };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbols]);
  /** Choose the account of the calculator and the planner. Amounts already
      typed keep their value in the new account's currency. */
  function chooseCalcAccount(value) {
    const acc = accounts.find((a) => String(a.id) === String(value));
    if (!acc) {
      setForm((f) => ({ ...f, calcAccountId: '', calcCurrency }));
      return;
    }
    const { rate } = rateInfo(calcCurrency, currencyOf(acc));
    setForm((f) => {
      const next = withAccount(f, acc);
      if (rate !== null && rate !== 1) {
        for (const key of ['riskAmount', 'expAvgWin', 'expAvgLoss', 'growthBalance', 'growthDeposit']) {
          next[key] = String(convertAmount(n(f[key]), rate));
        }
      }
      return next;
    });
  }
  function refreshFromAccount() {
    if (calcAccount) chooseCalcAccount(String(calcAccount.id));
  }

  function chooseInstrument(symbol) {
    const p = presetForSymbol(symbol);
    if (!p) return;
    setForm((f) => {
      const override = f.overrides?.[symbol] || {};
      return {
        ...f, symbol,
        contractSize: String(positiveOr(override.contractSize, p.contractSize)),
        pipSize: String(positiveOr(override.pipSize, p.pipSize)),
        lotStep: String(p.lotStep),
        // Example prices only when the symbol has a known preset;
        // a custom Settings symbol keeps the prices already typed.
        ...(p.exampleEntry != null ? {
          entry: String(p.exampleEntry), stopLoss: String(p.exampleStopLoss),
          tp1: String(p.exampleTakeProfit), tp2: '', tp3: '',
        } : {}),
      };
    });
  }
  function setContractField(key, value) {
    setForm((f) => {
      const override = { ...f.overrides?.[f.symbol] };
      // Blank/0 is not an override — calculations fall back to preset.
      if (Number(value) > 0) override[key] = value; else delete override[key];
      return { ...f, [key]: value, overrides: { ...f.overrides, [f.symbol]: override } };
    });
  }
  function resetPreset() {
    setForm((f) => {
      const overrides = { ...f.overrides };
      delete overrides[f.symbol];
      return { ...f, overrides, contractSize: String(preset.contractSize), pipSize: String(preset.pipSize) };
    });
  }

  /* Blank/0 contract/pip fields fall back to the instrument preset. */
  const effContractSize = positiveOr(form.contractSize, preset.contractSize);
  const effPipSize = positiveOr(form.pipSize, preset.pipSize);

  // Money per price unit and lot, in the account's currency.
  const moneyContract = effContractSize * (calcRate.rate ?? 0);

  /* ---------------- calculations (instant, on every keystroke) ---------------- */
  const sizing = useMemo(() => positionSize({
    balance: n(form.balance),
    riskPct: form.riskMode === 'pct' ? n(form.riskPct) : 0,
    riskAmount: form.riskMode === 'amount' ? n(form.riskAmount) : 0,
    entry: n(form.entry), stopLoss: n(form.stopLoss),
    contractSize: moneyContract, pipSize: effPipSize,
    leverage: n(form.leverage), lotStep: n(form.lotStep),
  }), [form, moneyContract, effPipSize]);

  const rrLots = form.rrLots === '' ? sizing.lots : n(form.rrLots);
  const rr = useMemo(() => riskReward({
    entry: n(form.entry), stopLoss: n(form.stopLoss), lots: rrLots,
    contractSize: moneyContract,
    takeProfits: [
      { price: n(form.tp1), closePct: n(form.close1) },
      { price: n(form.tp2), closePct: n(form.close2) },
      { price: n(form.tp3), closePct: n(form.close3) },
    ].filter((t) => t.price > 0),
  }), [form, rrLots, moneyContract]);

  const pipLotsInput = form.pipLots === '' ? sizing.lots : n(form.pipLots);
  // No calculated size yet (entry/stop blank): show per-1-lot values
  // instead of a blank/zero 50- and 100-pip move.
  const pipLots = pipLotsInput > 0 ? pipLotsInput : 1;
  const pipLotsIsFallback = !(pipLotsInput > 0);
  // pipMoves derives move100 as exactly 2 x move50 from one cleaned
  // total (per-lot fallback when lots scale to zero), so neither
  // value can render blank while the other shows a number.
  const pip = pipMoves({ contractSize: moneyContract, pipSize: effPipSize, lots: pipLots });
  const pipMove50 = pip.move50;
  const pipMove100 = pip.move100;
  const margin = marginRequired({
    entry: n(form.entry), lots: pipLots,
    contractSize: moneyContract, leverage: n(form.leverage),
  });

  const recovery = drawdownRecovery(n(form.ddLossPct));
  const streak = useMemo(() => consecutiveLosses({
    balance: n(form.balance) || 10000,
    riskPct: n(form.streakRiskPct), losses: n(form.streakLosses),
  }), [form.balance, form.streakRiskPct, form.streakLosses]);

  const exp = useMemo(() => expectancy({
    winRate: n(form.expWinRate), avgWin: n(form.expAvgWin), avgLoss: n(form.expAvgLoss),
  }), [form.expWinRate, form.expAvgWin, form.expAvgLoss]);

  const growth = useMemo(() => compoundGrowth({
    balance: n(form.growthBalance), monthlyPct: n(form.growthMonthlyPct),
    months: n(form.growthMonths), monthlyDeposit: n(form.growthDeposit),
  }), [form.growthBalance, form.growthMonthlyPct, form.growthMonths, form.growthDeposit]);

  /* Expectancy inputs from the journal, when analytics/trades allow. */
  const journalStats = useMemo(() => {
    const missing = fxMissingOf(analytics);
    const closed = (trades || []).filter((t) => tradeStatusOf(t) === 'closed'
      && !tradeFxMissing(t, baseCurrency, missing)
      && tradePnlBase(t, baseCurrency, missing) !== null);
    const pnls = closed.map((t) => tradePnlBase(t, baseCurrency, missing));
    const wins = pnls.filter((p) => p > 0); const losses = pnls.filter((p) => p < 0);
    if (wins.length && losses.length) {
      return {
        winRate: wins.length / (wins.length + losses.length) * 100,
        avgWin: wins.reduce((s, p) => s + p, 0) / wins.length,
        avgLoss: Math.abs(losses.reduce((s, p) => s + p, 0) / losses.length),
        trades: pnls.length,
      };
    }
    const a = analytics || {};
    const avgWin = a.avg_win ?? a.average_win ?? a.avgWin;
    const avgLoss = a.avg_loss ?? a.average_loss ?? a.avgLoss;
    if (a.win_rate != null && avgWin != null && avgLoss != null) {
      return {
        winRate: Math.abs(Number(a.win_rate)) <= 1 ? Number(a.win_rate) * 100 : Number(a.win_rate),
        avgWin: Number(avgWin), avgLoss: Math.abs(Number(avgLoss)),
        trades: a.closed_trades ?? a.total_trades ?? null,
      };
    }
    return null;
  }, [analytics, trades, baseCurrency]);

  /* ---------------- trade planner ---------------- */
  const planOverride = form.overrides?.[form.planSymbol] || {};
  const planRate = rateInfo(planPreset.quoteCurrency, planCurrency, form.planSymbol, n(form.planEntry));
  // Differs only with a manual balance in another currency than the account's.
  const planBalanceRate = rateInfo(calcCurrency, planCurrency).rate;
  const planReady = planRate.rate !== null && planBalanceRate !== null;
  const planRateFrom = planRate.rate === null || planReady ? planPreset.quoteCurrency : calcCurrency;
  const planCash = (value) => (planReady ? money(value, planCurrency) : '—');
  const planContract = planReady
    ? positiveOr(planOverride.contractSize, planPreset.contractSize) * planRate.rate : 0;
  const planSizing = useMemo(() => positionSize({
    balance: convertAmount(n(form.balance), planBalanceRate ?? 1),
    riskPct: form.riskMode === 'pct' ? n(form.riskPct) : 0,
    riskAmount: form.riskMode === 'amount' ? convertAmount(n(form.riskAmount), planBalanceRate ?? 1) : 0,
    entry: n(form.planEntry), stopLoss: n(form.planStopLoss),
    contractSize: planContract,
    pipSize: positiveOr(planOverride.pipSize, planPreset.pipSize),
    leverage: n(form.leverage), lotStep: planPreset.lotStep,
  }), [form, planPreset, planContract, planBalanceRate, planOverride.pipSize]);
  const planRr = riskReward({
    entry: n(form.planEntry), stopLoss: n(form.planStopLoss),
    takeProfits: [n(form.planTakeProfit)].filter((p) => p > 0),
    lots: planSizing.lots,
    contractSize: planContract,
  });
  const score = checklistScore(form.checklist);
  // A closed order: the exit follows Take Profit / Stop Loss and the
  // result follows the exit until the user types another value.
  const planExit = planOrder.exit ?? plannedExit(planOrder.reason, {
    takeProfit: form.planTakeProfit, stopLoss: form.planStopLoss });
  const planPnlRate = tradeRate({
    symbol: { name: form.planSymbol, currency: planPreset.quoteCurrency }, target: planCurrency,
    price: n(planExit), date: planOrder.closedAt.slice(0, 10),
    today: toWallInput(new Date(), planTimezone).slice(0, 10), fx: rates, snapshot: market.snapshot,
  }).rate;
  const autoPlanPnl = convertAmount(plannedPnl({
    entry: form.planEntry, exit: planExit, lots: planSizing.lots,
    contractSize: positiveOr(planOverride.contractSize, planPreset.contractSize),
    direction: directionOfOrderType(form.planOrderType || 'buy_limit'),
  }), planPnlRate);
  const planPnl = planOrder.pnl ?? (autoPlanPnl === null ? '' : String(autoPlanPnl));

  function choosePlanStatus(status) {
    const now = toWallInput(new Date(), planTimezone);
    setPlanOrder((o) => ({ ...o, status, openedAt: o.openedAt || now, closedAt: o.closedAt || now }));
  }

  function useCalculatorValues() {
    setForm((f) => ({
      ...f, planSymbol: f.symbol, planEntry: f.entry, planStopLoss: f.stopLoss,
      planTakeProfit: f.tp1,
      planDirection: sizing.direction || f.planDirection,
      planOrderType: sizing.direction && directionOfOrderType(f.planOrderType) !== sizing.direction
        ? (sizing.direction === 'sell' ? 'sell_limit' : 'buy_limit') : f.planOrderType,
    }));
  }

  function finishPlanFiles() {
    setPlanFiles([]); setPlanFilesFor(null); setPlanError('');
  }

  async function savePlanned() {
    if (planBusy) return;
    setPlanError(''); setPlanNotice('');
    if (!(n(form.planEntry) > 0) || !(n(form.planStopLoss) > 0)) {
      setPlanError('Enter an entry and a stop loss before saving the plan.');
      return;
    }
    if (!planReady) {
      setPlanError(`No exchange rate from ${planRateFrom} to ${planCurrency}. Add one in Settings → Exchange rates to see the amounts.`);
      return;
    }
    if (!(planSizing.lots > 0)) {
      setPlanError('Calculated lot size is zero — check balance, risk and stop distance first.');
      return;
    }
    const orderError = plannedTradeError({
      status: planStatus, openedAt: planOpenedAt, closedAt: planClosedAt, exit: planExit, pnl: planPnl });
    if (orderError) { setPlanError(orderError); return; }
    if (planFiles.some((file) => file.error)) {
      setPlanError('Remove the files that cannot be attached, then save again.');
      return;
    }
    const notes = [
      `Planned trade · Bias: ${form.planBias} · Session: ${effectivePlanSession}`,
      `SMC checklist ${score.score}/${score.total} (${score.grade})`,
      score.done.length ? `Confirmed: ${score.done.join(', ')}` : 'Confirmed: none yet',
      score.missing.length ? `Missing: ${score.missing.join(', ')}` : 'Missing: none',
      `Risk ${money(planSizing.actualRisk, planCurrency)} (${planSizing.actualRiskPct.toFixed(2)}%) · `
        + `${planSizing.lots} lots · RR ${planRr.rr ? `${planRr.rr.toFixed(2)}R` : '—'}`,
      form.planNotes.trim(),
    ].filter(Boolean).join('\n');
    setPlanBusy(true);
    try {
      const saved = await api('/trades', {
        method: 'POST',
        body: {
          trading_account_id: planAccount ? planAccount.id : null,
          symbol_id: planPreset.id ?? null,
          risk_auto: true,
          session_auto: false,
          instrument: form.planSymbol,
          order_type: form.planOrderType || 'buy_limit',
          direction: directionOfOrderType(form.planOrderType || 'buy_limit'),
          status: planStatus, result: null, open_profit_loss: null,
          entry_price: n(form.planEntry), stop_loss: n(form.planStopLoss),
          take_profit: n(form.planTakeProfit) || null,
          lot_size: planSizing.lots, risk_amount: planSizing.actualRisk,
          currency: planCurrency, strategy: form.planStrategy,
          session: effectivePlanSession, notes, emotions: '',
          opened_at: (planOpenedAt || new Date()).toISOString(),
          closed_at: planClosedAt ? planClosedAt.toISOString() : null,
          close_session: planClosedAt ? sessionsAt(planClosedAt).primary : null,
          close_reason: planStatus === 'closed' ? planOrder.reason : null,
          exit_price: planStatus === 'closed' ? numOrNull(planExit) : null,
          profit_loss: planStatus === 'closed' ? numOrNull(planPnl) : null,
        },
      });
      let failed = 0;
      if (planFiles.length) {
        try {
          const { uploadQueue } = await loadAttachments();
          failed = await uploadQueue(saved.id, planFiles, setPlanFiles);
        } catch { failed = planFiles.length; }
      }
      await onPlannedSaved?.(); // journal refresh before the success notice
      const where = planAccount ? ` (${userText(accountLabel(planAccount))})` : '';
      const type = orderTypeLabel(form.planOrderType || 'buy_limit');
      setPlanNotice(planStatus === 'pending'
        ? `Pending ${type} order on ${form.planSymbol} saved to your journal${where}. Activate it there when the order fills.`
        : planStatus === 'open' ? `Open ${type} trade on ${form.planSymbol} saved to your journal${where}. Close it there when it is done.`
          : `Closed ${type} trade on ${form.planSymbol} saved to your journal${where}.`);
      setPlanOrder(NEW_ORDER);
      if (failed) {
        setPlanFilesFor(saved.id);
        setPlanError(`The order is saved, but ${failed} of ${planFiles.length} files could not be uploaded. Retry or remove them below.`);
      }
    } catch (e) {
      // Graceful: the plan stays on screen, nothing is lost.
      setPlanError(`Could not save the order: ${describeError(e)} `
        + 'Your plan is still here — check the connection/server and try again.');
    } finally { setPlanBusy(false); }
  }

  const journalRate = rateInfo(baseCurrency, calcCurrency).rate;
  const specNote = quote === calcCurrency ? preset.note
    : `Contract size ${effContractSize}, pip ${effPipSize}. Prices are in ${quote}, amounts in ${calcCurrency}.`;

  return (
    <div className="tools section-box tools-section-box">
      <div className="card tools-hero tools-hero-flat">
        <div>
          <h3>Trading tools</h3>
          <p className="card-sub" style={{ marginBottom: 0 }}>
            Fast, private calculators for your manual journal — position size, risk:reward,
            drawdown, expectancy and a confluence-checked trade planner. Everything updates
            as you type and your inputs are remembered on this device.
          </p>
        </div>
        <span className="badge badge-planned">Manual journal · no account connection</span>
      </div>

      <RateNote info={calcRate} from={quote} to={calcCurrency}
        loading={market.loading} timeZone={planTimezone} />

      {/* ---------- instrument + position size ---------- */}
      <div className="grid grid-2 tools-grid">
        <section className="card tool-card tool-card-flat">
          <SectionHead title="Position size calculator"
            sub="Size from account risk. Lots round down so risk never exceeds your target." />
          <div className="tool-chips" role="group" aria-label="Instrument preset">
            {instruments.map((p) => (
              <button key={p.symbol} type="button"
                className={`tool-chip ${form.symbol === p.symbol ? 'active is-selected' : ''}`}
                aria-pressed={form.symbol === p.symbol}
                onClick={() => chooseInstrument(p.symbol)}>{p.symbol}</button>
            ))}
          </div>
          <p className="muted small tool-note">{preset.label} — {specNote}</p>
          <div className="form-grid">
            <Field label="Trading account">
              <select value={form.calcAccountId} onChange={(e) => chooseCalcAccount(e.target.value)}>
                <option value="">Manual balance / leverage</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {userText(accountLabel(a))} · {fmtLeverage(a.leverage)}{a.is_default ? ' (default account)' : ''}{a.archived ? ' (archived)' : ''}
                  </option>
                ))}
              </select>
              {calcAccount && (
                <span className="muted small">
                  Balance {money(calcAccount.balance ?? calcAccount.initial_balance ?? 0, calcCurrency)}
                  {' '}· equity {money(calcAccount.equity ?? calcAccount.balance ?? 0, calcCurrency)}
                  {' '}· leverage {fmtLeverage(calcAccount.leverage)} pulled into the calculator.
                  {' '}<button type="button" className="btn btn-ghost btn-sm" onClick={refreshFromAccount}>Refresh</button>
                </span>
              )}
              {!accounts.length && (
                <span className="muted small">Add an account in Trading → Accounts to pull its balance and leverage in automatically.</span>
              )}
            </Field>
            {!calcAccount && (
              <Field label="Currency">
                <CurrencySelect value={calcCurrency} onChange={set('calcCurrency')} />
              </Field>
            )}
            <NumField label={`Account balance (${calcCurrency})`} value={form.balance} onChange={set('balance')} min="0" />
            <Field label="Risk — how much of the balance">
              <div className="segmented" role="group" aria-label="Risk mode">
                <button type="button" aria-pressed={form.riskMode === 'pct'} className={`segmented-btn${form.riskMode === 'pct' ? ' active is-selected' : ''}`}
                  onClick={() => set('riskMode')('pct')}>% of balance</button>
                <button type="button" aria-pressed={form.riskMode === 'amount'} className={`segmented-btn${form.riskMode === 'amount' ? ' active is-selected' : ''}`}
                  onClick={() => set('riskMode')('amount')}>Fixed amount</button>
              </div>
            </Field>
            {form.riskMode === 'pct'
              ? <NumField label="Risk % per trade" value={form.riskPct} onChange={set('riskPct')} min="0" hint="Percent of the account balance risked if the stop is hit." />
              : <NumField label={`Risk amount (${calcCurrency})`} value={form.riskAmount} onChange={set('riskAmount')} min="0" />}
            <NumField label="Leverage (1 : x)" value={form.leverage} onChange={set('leverage')} min="1" integer />
            <NumField label="Entry price" value={form.entry} onChange={set('entry')} />
            <NumField label="Stop loss" value={form.stopLoss} onChange={set('stopLoss')} />
            <NumField label="Contract size (per lot)" value={form.contractSize}
              onChange={(v) => setContractField('contractSize', v)} min="0"
              hint="Editable — brokers differ. Saved per instrument." />
            <NumField label="Pip size" value={form.pipSize}
              onChange={(v) => setContractField('pipSize', v)} min="0"
              hint={`Point ${preset.pointSize} · pip ${preset.pipSize} by default.`} />
            <Field label="Lot step">
              <select value={form.lotStep} onChange={(e) => set('lotStep')(e.target.value)}>
                <option value="0.01">0.01 (micro)</option>
                <option value="0.1">0.10 (mini)</option>
                <option value="1">1.00 (standard)</option>
              </select>
            </Field>
            <div className="field"><span>Preset</span>
              <button type="button" className="btn btn-ghost" onClick={resetPreset}>
                Reset {preset.symbol} contract / pip
              </button>
            </div>
          </div>
          {calcRate.rate !== null && sizing.errors.length > 0 && (
            <div className="alert alert-info" role="status" style={{ marginTop: 16, marginBottom: 0 }}>
              <span>{sizing.errors[0]}</span>
            </div>
          )}
          {sizing.warnings.map((w) => (
            <div key={w} className="alert alert-info" role="status" style={{ marginTop: 12, marginBottom: 0 }}>
              <span>{w}</span>
            </div>
          ))}
        </section>

        <section className="card tool-card tool-card-flat" aria-live="polite">
          <SectionHead title="Your position"
            sub={`${preset.symbol} · ${sizing.direction === 'sell' ? 'Short' : sizing.direction === 'buy' ? 'Long' : 'Direction from stop'} · amounts in ${calcCurrency}`} />
          <div className="tool-results kpi-cards">
            <Result hero label="Lot size" value={calcRate.rate === null ? '—' : sizing.lots ? fmtNum(sizing.lots, 2) : '0.00'}
              sub={sizing.exactLots ? `exact ${fmtNum(sizing.exactLots, 4)} → rounded down` : calcRate.rate === null ? undefined : 'enter entry & stop'} />
            <Result label="Risk if stopped" value={cash(sizing.actualRisk)}
              sub={`target ${cash(sizing.riskAmount)} · ${sizing.actualRiskPct.toFixed(2)}% of balance`} tone="neg" />
            <Result label="Stop distance" value={`${fmtNum(sizing.distance, 5)}`}
              sub={`${fmtNum(sizing.pips, 1)} pips`} />
            <Result label="Value per pip" value={cash(sizing.valuePerPip)}
              sub={`${cash(sizing.pipValuePerLot)} per pip per lot`} />
            <Result label="Margin estimate" value={cash(sizing.margin)}
              sub={`notional ${cash(sizing.notional)} at 1:${form.leverage || 1}`} />
            <Result label="Units / ounces" value={fmtNum(sizing.lots * effContractSize, 2)}
              sub={`${fmtNum(effContractSize, 2)} per lot`} />
          </div>
          <p className="muted small" style={{ marginTop: 12 }}>
            {calcCurrency === 'USD' && (
              <>
                Example check — XAUUSD, balance 10,000, risk 1%, entry 2650, SL 2645:
                distance 5 → 100 ÷ (5 × 100) = <strong>0.20 lots</strong>.{' '}
              </>
            )}
            Spread, commission and slippage add to real risk.
          </p>
        </section>
      </div>

      {/* ---------- RR + pip/margin ---------- */}
      <div className="grid grid-2 tools-grid" style={{ marginTop: 16 }}>
        <section className="card tool-card tool-card-flat">
          <SectionHead title="Risk : reward & partial closes"
            sub="Up to three targets. Close % plans scale-outs; the rest can run." />
          <div className="form-grid">
            <NumField label="Take profit 1" value={form.tp1} onChange={set('tp1')} />
            <NumField label="Close at TP1 (%)" value={form.close1} onChange={set('close1')} min="0" />
            <NumField label="Take profit 2 (optional)" value={form.tp2} onChange={set('tp2')} />
            <NumField label="Close at TP2 (%)" value={form.close2} onChange={set('close2')} min="0" />
            <NumField label="Take profit 3 (optional)" value={form.tp3} onChange={set('tp3')} />
            <NumField label="Close at TP3 (%)" value={form.close3} onChange={set('close3')} min="0" />
            <NumField label="Lots (blank = calculated)" value={form.rrLots} onChange={set('rrLots')} min="0" />
            <Result label="Loss at stop" value={cash(rr.lossAmount)} tone="neg"
              sub={`${fmtNum(rrLots, 2)} lots`} />
          </div>
          {rr.warnings.map((w) => (
            <div key={w} className="alert alert-info" role="status" style={{ marginTop: 12, marginBottom: 0 }}>
              <span>{w}</span>
            </div>
          ))}
          {rr.targets.length > 0 ? (
            <div className="table-wrap" style={{ marginTop: 16 }}>
              <table className="fit-table rr-table">
                <thead><tr><th>Target</th><th>RR</th><th>Profit (full)</th><th>Break-even win rate</th><th>Partial</th></tr></thead>
                <tbody>
                  {rr.targets.map((t, i) => (
                    <tr key={`${t.price}-${i}`}>
                      <td><strong>TP{i + 1}</strong> · {fmtNum(t.price, 5)}</td>
                      <td className={t.rr > 0 ? 'pos' : 'neg'}><strong>{t.rr.toFixed(2)}R</strong></td>
                      <td className={t.profit >= 0 ? 'pos' : 'neg'}>{cash(t.profit)}</td>
                      <td>{pct(t.breakEvenWinRate)}</td>
                      <td>{t.closePct == null ? '—' : `${t.closePct}% → ${cash(t.partialProfit)}`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="muted small" style={{ marginTop: 12 }}>Enter a take profit to see RR.</p>}
          {rr.partialPlan && (
            <p className="muted small" style={{ marginTop: 12 }}>
              Partial plan locks in <strong className="pos">{cash(rr.partialPlan.weightedProfit)}</strong>{' '}
              ({rr.partialPlan.weightedRR.toFixed(2)}R) across {rr.partialPlan.closedPct}% closed. {rr.partialPlan.note}
            </p>
          )}
        </section>

        <section className="card tool-card tool-card-flat">
          <SectionHead title="Pip value & margin"
            sub={`Quick check for ${preset.symbol} at your entry price.`} />
          <div className="form-grid">
            <NumField label="Lots (blank = calculated)" value={form.pipLots} onChange={set('pipLots')} min="0" />
            <NumField label="Leverage (1 : x)" value={form.leverage} onChange={set('leverage')} min="1" integer />
          </div>
          <div className="tool-results kpi-cards" style={{ marginTop: 16 }}>
            <Result label="Pip value / lot" value={cash(pip.perLot)} sub={`pip size ${effPipSize}`} />
            <Result label={`Pip value · ${fmtNum(pipLots, 2)} lots`} value={cash(pip.total)} tone="pos"
              sub={pipLotsIsFallback ? 'per 1 lot — enter lots or size a position above' : undefined} />
            <Result label="50-pip move" value={cash(pipMove50)}
              sub={pipLotsIsFallback ? 'profit or loss · per 1 lot' : 'profit or loss'} />
            <Result label="100-pip move" value={cash(pipMove100)}
              sub={pipLotsIsFallback ? 'profit or loss · per 1 lot' : 'profit or loss'} />
            <Result label="Notional value" value={cash(margin.notional)} sub={`entry ${form.entry || '—'}`} />
            <Result label="Margin required" value={cash(margin.margin)} sub={`at 1:${form.leverage || 1} leverage`} />
          </div>
          <p className="muted small" style={{ marginTop: 12 }}>{specNote}</p>
        </section>
      </div>

      {/* ---------- drawdown + expectancy ---------- */}
      <div className="grid grid-2 tools-grid" style={{ marginTop: 16 }}>
        <section className="card tool-card tool-card-flat">
          <SectionHead title="Drawdown recovery"
            sub="Losses are asymmetric: the deeper the hole, the bigger the climb." />
          <div className="form-grid">
            <NumField label="Drawdown (%)" value={form.ddLossPct} onChange={set('ddLossPct')} min="0" />
            <Result hero label="Gain needed to recover" value={`+${recovery.gainNeededPct.toFixed(2)}%`}
              sub={`${recovery.remainingPct.toFixed(1)}% of capital remains`} tone="neg" />
          </div>
          <input type="range" min="1" max="90" value={Math.min(90, Math.max(1, n(form.ddLossPct) || 1))}
            aria-label="Drawdown percent slider"
            onChange={(e) => set('ddLossPct')(e.target.value)} className="tool-range" />
          <div className="form-grid" style={{ marginTop: 8 }}>
            <NumField label="Risk % per trade" value={form.streakRiskPct} onChange={set('streakRiskPct')} min="0" hint="Percent of the balance risked on each trade in the streak." />
            <NumField label="Consecutive losses" value={form.streakLosses} onChange={set('streakLosses')} min="0" integer />
          </div>
          <div className="tool-bars" aria-label="Balance after each consecutive loss">
            {streak.series.slice(1).map((p) => (
              <div key={p.trade} className="tool-bar-col" title={`After ${p.trade} losses: ${cash(p.balance)}`}>
                <div className="tool-bar" style={{
                  height: `${Math.max(4, streak.startBalance ? p.balance / streak.startBalance * 100 : 0)}%`,
                }} />
                <span>{p.trade}</span>
              </div>
            ))}
          </div>
          <p className="muted small">
            {streak.losses} losses at {form.streakRiskPct}% risk: {cash(streak.startBalance)} →{' '}
            <strong className="neg">{cash(streak.endBalance)}</strong>{' '}
            (−{streak.totalDrawdownPct.toFixed(2)}%), needing +{streak.gainNeededPct.toFixed(2)}% to recover.
          </p>
        </section>

        <section className="card tool-card tool-card-flat">
          <SectionHead title="Expectancy & Kelly"
            sub="Does your edge survive its win rate? Kelly is capped at 25%." />
          {journalStats && journalRate !== null && (
            <button type="button" className="btn btn-ghost btn-sm" style={{ marginBottom: 12 }}
              onClick={() => setForm((f) => ({
                ...f,
                expWinRate: journalStats.winRate.toFixed(1),
                expAvgWin: (journalStats.avgWin * journalRate).toFixed(2),
                expAvgLoss: (journalStats.avgLoss * journalRate).toFixed(2),
              }))}>
              <Icon name="analytics" size={16} />
              Use my journal{journalStats.trades ? ` (${journalStats.trades} closed trades)` : ''}
            </button>
          )}
          <div className="form-grid">
            <NumField label="Win rate (%)" value={form.expWinRate} onChange={set('expWinRate')} min="0" />
            <NumField label={`Average win (${calcCurrency})`} value={form.expAvgWin} onChange={set('expAvgWin')} min="0" />
            <NumField label={`Average loss (${calcCurrency})`} value={form.expAvgLoss} onChange={set('expAvgLoss')} min="0" />
            <Result label="Payoff ratio" value={exp.payoffRatio ? `${exp.payoffRatio.toFixed(2)} : 1` : '—'}
              sub={`break-even win rate ${pct(exp.breakEvenWinRate)}`} />
          </div>
          <div className="tool-results kpi-cards" style={{ marginTop: 16 }}>
            <Result hero label="Expectancy / trade" value={money(exp.expectancy, calcCurrency)}
              tone={exp.expectancy > 0 ? 'pos' : exp.expectancy < 0 ? 'neg' : ''}
              sub={`${exp.expectancyR.toFixed(3)}R per trade`} />
            <Result label="Profit factor"
              value={exp.profitFactor === Infinity ? '∞' : exp.profitFactor.toFixed(2)} />
            <Result label="Kelly (capped 25%)" value={`${exp.kellyCappedPct.toFixed(1)}%`}
              sub={`half Kelly ${exp.halfKellyPct.toFixed(1)}%`} />
            <Result label="100 trades ≈" value={money(exp.expectancy * 100, calcCurrency)}
              tone={exp.expectancy > 0 ? 'pos' : exp.expectancy < 0 ? 'neg' : ''} sub="at this expectancy" />
          </div>
          <p className="muted small" style={{ marginTop: 12 }}>{exp.verdict} {exp.warning}</p>
        </section>
      </div>

      {/* ---------- compound growth ---------- */}
      <section className="card tool-card tool-card-flat" style={{ marginTop: 16 }}>
        <SectionHead title="Compound growth projector"
          sub="Hypothetical monthly compounding with deposits — a planning sketch, not a promise." />
        <div className="grid grid-2 tools-grid">
          <div>
            <div className="form-grid">
              <NumField label={`Starting balance (${calcCurrency})`} value={form.growthBalance} onChange={set('growthBalance')} min="0" />
              <NumField label="Monthly return (%)" value={form.growthMonthlyPct} onChange={set('growthMonthlyPct')} signed />
              <NumField label="Months" value={form.growthMonths} onChange={set('growthMonths')} min="0" integer />
              <NumField label={`Monthly deposit (${calcCurrency})`} value={form.growthDeposit} onChange={set('growthDeposit')} min="0" />
            </div>
            <div className="tool-results kpi-cards" style={{ marginTop: 16 }}>
              <Result hero label="Projected balance" value={money(growth.endBalance, calcCurrency)} tone="pos" />
              <Result label="You put in" value={money(growth.startBalance + growth.totalDeposits, calcCurrency)}
                sub={`deposits ${money(growth.totalDeposits, calcCurrency)}`} />
              <Result label="Growth" value={money(growth.totalGrowth, calcCurrency)}
                tone={growth.totalGrowth >= 0 ? 'pos' : 'neg'} />
            </div>
          </div>
          <GrowthSparkline series={growth.series} currency={calcCurrency} />
        </div>
        <p className="muted small">
          Real trading returns are uneven and drawdowns happen. Use this to set deposit and
          risk habits — never to justify oversizing to “catch up” to a projection.
        </p>
      </section>

      {/* ---------- trade planner ---------- */}
      <section className="card tool-card tool-card-flat tools-planner" style={{ marginTop: 16 }}>
        <SectionHead title="Trade planner"
          sub="Plan before you click: bias, levels, size and an SMC confluence check. Save it to your journal as a pending, open or closed order." />
        <ErrorBox message={planError} />
        {planNotice && (
          <div className="alert alert-ok" role="status">
            <span>{planNotice}</span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPlanNotice('')}>Dismiss</button>
          </div>
        )}
        <div className="grid grid-2 tools-grid">
          <div>
            <div className="form-grid">
              <Field label="Instrument">
                <select value={form.planSymbol}
                  onChange={(e) => set('planSymbol')(e.target.value)}>
                  {instruments.map((p) => <option key={p.symbol} value={p.symbol}>{p.label}</option>)}
                </select>
              </Field>
              <Field label="Bias">
                <select value={form.planBias} onChange={(e) => set('planBias')(e.target.value)}>
                  <option>Bullish</option><option>Bearish</option><option>Neutral</option>
                </select>
              </Field>
              <div className="plan-order">
              <Field label="Order type">
                <select value={form.planOrderType || 'buy_limit'}
                  onChange={(e) => setForm((f) => ({
                    ...f, planOrderType: e.target.value,
                    planDirection: directionOfOrderType(e.target.value),
                  }))}>
                  {ORDER_TYPE_GROUPS.map(([group, options]) => (
                    <optgroup key={group} label={group}>
                      {options.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                    </optgroup>
                  ))}
                </select>
              </Field>
              <Field label="Order status">
                <select value={planStatus} onChange={(e) => choosePlanStatus(e.target.value)}>
                  <option value="pending">Pending</option>
                  <option value="open">Open</option>
                  <option value="closed">Closed</option>
                </select>
              </Field>
              </div>
              <Field label="Trading account">
                <select value={form.planAccountId}
                  onChange={(e) => (e.target.value
                    ? chooseCalcAccount(e.target.value) : set('planAccountId')(''))}>
                  <option value="">No account</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {userText(accountLabel(a))}{a.is_default ? ' (default account)' : ''}{a.archived ? ' (archived)' : ''}
                    </option>
                  ))}
                </select>
                <span className="muted small">
                  {planAccount
                    ? (planAccount.is_default
                      ? 'Your default account is preselected — change it if this plan belongs elsewhere.'
                      : 'This plan will be saved to the account selected above.')
                    : explicitDefault
                      ? `No account selected. Your default account is ${userText(accountLabel(explicitDefault))}.`
                      : 'No account selected, and no default account is set in Trading → Accounts.'}
                </span>
              </Field>
              {planStatus !== 'pending' && (
                <div className="field-span form-grid plan-status">
                  <Field label="Opened at" span>
                    <DateTimeInput value={planOrder.openedAt} ariaLabel="Opened at" onChange={setOrder('openedAt')} />
                  </Field>
                  {planStatus === 'closed' && (<>
                    <Field label="Closed at" span>
                      <DateTimeInput value={planOrder.closedAt} ariaLabel="Closed at" onChange={setOrder('closedAt')} />
                    </Field>
                    <Field label="How did it close?">
                      <select value={planOrder.reason}
                        onChange={(e) => setPlanOrder((o) => ({ ...o, reason: e.target.value, exit: null, pnl: null }))}>
                        {CLOSE_REASONS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                      </select>
                    </Field>
                    <NumField label="Exit price" value={planExit} onChange={setOrder('exit')} />
                    <Field label={`Profit / loss (${planCurrency})`}>
                      <NumericInput signed value={planPnl} onChange={setOrder('pnl')} placeholder="e.g. 120 or -45" />
                      <span className="muted small">
                        {autoPlanPnl !== null
                          ? `Calculated from entry, exit and lot size: ${money(autoPlanPnl, planCurrency)}`
                          : planPnlRate === null && !market.loading
                            ? `No exchange rate from ${planPreset.quoteCurrency} to ${planCurrency} for this date: add one in Settings → Exchange rates, or type the amount yourself.`
                            : 'Enter the exit price to calculate the profit or loss.'}
                      </span>
                    </Field>
                  </>)}
                </div>
              )}
              <Field label="Session">
                <select value={effectivePlanSession}
                  onChange={(e) => setForm((f) => ({
                    ...f, planSession: e.target.value, planSessionAuto: false,
                  }))}>
                  {[...new Set([effectivePlanSession, ...SESSIONS,
                    'Sydney–Tokyo overlap', 'Tokyo–London overlap',
                    'London–New York overlap', 'Sydney–New York overlap', 'Off-hours'])].map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
                <span className="muted small">
                  {form.planSessionAuto === false
                    ? <>Manual session.{' '}
                        <button type="button" className="link-btn"
                          onClick={() => setForm((f) => ({ ...f, planSessionAuto: true, planSession: '' }))}>
                          Use auto ({autoPlanSession})
                        </button></>
                    : planOpenedAt ? `Auto from the opening time in ${planTimezone} (Settings timezone).`
                      : `Auto from the current time in ${planTimezone} (Settings timezone).`}
                </span>
              </Field>
              <NumField label="Entry / trigger price" value={form.planEntry} onChange={set('planEntry')} />
              <NumField label="Stop loss" value={form.planStopLoss} onChange={set('planStopLoss')} />
              <NumField label="Take profit" value={form.planTakeProfit} onChange={set('planTakeProfit')} />
              <Field label="Strategy">
                <input value={form.planStrategy} onChange={(e) => set('planStrategy')(e.target.value)}
                  placeholder="SMC, breakout, pullback…" />
              </Field>
              <div className="field"><span>Calculator</span>
                <button type="button" className="btn btn-ghost" onClick={useCalculatorValues}>
                  Use calculator values
                </button>
              </div>
              <Field label="Plan notes" span>
                <textarea value={form.planNotes} onChange={(e) => set('planNotes')(e.target.value)}
                  placeholder="Invalidation and skip reasons" />
              </Field>
            </div>
            <div className="tool-results kpi-cards" style={{ marginTop: 16 }} aria-live="polite">
              <Result hero label="Planned lot size" value={!planReady ? '—' : planSizing.lots ? fmtNum(planSizing.lots, 2) : '0.00'}
                sub={`risk ${planCash(planSizing.actualRisk)} · ${planSizing.actualRiskPct.toFixed(2)}%`} />
              <Result label="Risk : reward" value={planRr.rr ? `${planRr.rr.toFixed(2)}R` : '—'}
                sub={planRr.targets[0] ? `profit ${planCash(planRr.targets[0].profit)} · break-even ${pct(planRr.breakEvenWinRate)}` : 'add a take profit'} />
              <Result label="Stop distance" value={`${fmtNum(planSizing.pips, 1)} pips`}
                sub={fmtNum(planSizing.distance, 5)} />
              <Result label="Margin estimate" value={planCash(planSizing.margin)}
                sub={`at 1:${form.leverage || 1}`} />
            </div>
            <RateNote info={planReady ? planRate : { rate: null }} from={planRateFrom} to={planCurrency}
              loading={market.loading} timeZone={planTimezone} />
            {planSizing.warnings.map((w) => (
              <div key={w} className="alert alert-info" role="status" style={{ marginTop: 12, marginBottom: 0 }}>
                <span>{w}</span>
              </div>
            ))}
          </div>

          <div>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
              <h3 style={{ marginBottom: 4 }}>SMC checklist</h3>
              <strong className="tool-score">{score.score}/{score.total}</strong>
            </div>
            <Progress value={score.score} max={score.total} />
            <p className="muted small" style={{ margin: '8px 0 12px' }}>{score.grade}</p>
            <div className="tool-checklist">
              {SMC_CHECKLIST.map((item) => {
                const checked = Boolean(form.checklist?.[item.id]);
                return (
                  <label key={item.id} className={`tool-check ${checked ? 'active' : ''}`}>
                    <input type="checkbox" checked={checked}
                      onChange={(e) => setForm((f) => ({
                        ...f, checklist: { ...f.checklist, [item.id]: e.target.checked },
                      }))} />
                    <span><strong>{item.label}</strong><small>{item.hint}</small></span>
                  </label>
                );
              })}
            </div>
            <div className="plan-files">
              <AttachmentsPanel tradeId={planFilesFor} queue={planFiles}
                setQueue={setPlanFiles} onChanged={onPlannedSaved} />
            </div>
            {planFilesFor ? (
              <button type="button" className="btn btn-gold tool-save" onClick={finishPlanFiles}>
                Done — start the next plan
              </button>
            ) : (<>
            <button type="button" className="btn btn-gold tool-save" disabled={planBusy} onClick={savePlanned}>
              <Icon name="plus" size={16} />
              {planBusy ? 'Saving…' : planStatus === 'pending' ? 'Save as pending order'
                : planStatus === 'open' ? 'Save as open trade' : 'Save as closed trade'}
            </button>
            <p className="muted small" style={{ marginTop: 12 }}>
              {planStatus === 'pending'
                ? 'Saved to the Trade journal as a pending order with your lot size, risk amount and this checklist in the notes. Activate it there when it fills. Nothing is placed with any broker.'
                : planStatus === 'open'
                  ? 'Saved to the Trade journal as an open trade with your lot size, risk amount and this checklist in the notes. Close it there when it is done. Nothing is placed with any broker.'
                  : 'Saved to the Trade journal as a closed trade with its profit or loss and this checklist in the notes. It counts in your statistics and account balance.'}
            </p>
            </>)}
          </div>
        </div>
      </section>
    </div>
  );
}
