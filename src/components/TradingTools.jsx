import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, describeError } from '../api.js';
import {
  browserTimezone, fmtMoney, fmtNum, fxMissingOf, parseNumber, tradeFxMissing,
  tradePnlBase,
} from '../utils.js';
import { sessionsAt } from '../sessions.js';
import { selectableSymbols } from '../symbols.js';
import { CurrencySelect, ErrorBox, Field, Icon, NumericInput, Progress, SectionHead } from './ui.jsx';
import {
  ORDER_TYPE_GROUPS, accountLabel, directionOfOrderType,
  fmtLeverage, orderTypeLabel, tradeStatusOf,
} from '../tradingMeta.js';
import {
  INSTRUMENT_PRESETS, SMC_CHECKLIST, checklistScore, compoundGrowth,
  consecutiveLosses, drawdownRecovery, expectancy, marginRequired,
  pipMoves, pipValue, positionSize, presetFor, riskReward,
} from '../tradingTools.js';
import { userText } from '../lib/userText.js';
import { convertAmount, symbolCurrencyRate } from '../lib/tradeFx.js';

/**
 * Trading -> Tools (v9). Manual-journal companion calculators:
 * position size, risk:reward with partial closes, pip value & margin,
 * drawdown recovery, expectancy / Kelly, compound growth and an SMC
 * trade planner that can save a planned trade to the journal.
 * Lazy-loaded from Trading.jsx so none of this weighs down first paint.
 * Inputs + per-instrument contract/pip overrides persist in
 * localStorage, keyed by the signed-in user's email.
 */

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
    planStrategy: 'SMC', planCurrency: 'USD', planNotes: '', checklist: {},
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

/** Tiny inline SVG area chart — deliberately not a chart library. */
function GrowthSparkline({ series, currency }) {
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
        <polygon points={area} fill="rgba(0,205,198,.16)" />
        <polyline points={line} fill="none" stroke="#00cdc6" strokeWidth="2"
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

  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(form)); } catch { /* private mode */ }
  }, [form, storageKey]);

  const set = (key) => (value) => setForm((f) => ({ ...f, [key]: value }));
  const instruments = useMemo(() => instrumentList(symbols), [symbols]);
  const presetForSymbol = (name) => instruments.find((p) => p.symbol === name) || null;
  const preset = presetForSymbol(form.symbol) || instruments[0];
  const quote = preset.quoteCurrency;
  const currencyRate = (from, to) => (from ? symbolCurrencyRate({
    symbol: { currency: from }, target: to, fx: rates,
  }) : null);
  const calcAccount = accounts.find((a) => String(a.id) === String(form.calcAccountId)) || null;
  const planAccount = accounts.find((a) => String(a.id) === String(form.planAccountId)) || null;
  // Preselect the default account for the planner once accounts load
  // (only once, so choosing "No account" afterwards sticks).
  const planAccountInit = useRef(false);
  const explicitDefault = accounts.find((a) => a.is_default && !a.archived) || null;
  useEffect(() => {
    if (planAccountInit.current || !accounts.length) return;
    planAccountInit.current = true;
    if (!form.planAccountId && explicitDefault) {
      // Only an account the user marked Default is preselected — never
      // silently the first/real account. The field label says so.
      setForm((f) => (f.planAccountId ? f : {
        ...f, planAccountId: String(explicitDefault.id),
        planCurrency: explicitDefault.currency || f.planCurrency,
      }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accounts]);
  // Session auto from the current time in the Settings timezone.
  const planTimezone = user?.timezone || browserTimezone();
  const autoPlanSession = sessionsAt(new Date()).primary;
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
        ...(plan ? {} : { planSymbol: first.symbol, planCurrency: first.quoteCurrency }),
      };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbols]);
  /** Pull an account's balance + leverage into the sizing calculator. */
  /* v14.8.0: the calculator works in the symbol's currency, so the
     account balance is converted into it (unchanged without a rate). */
  function balanceIn(acc, currency) {
    const balance = acc.balance ?? acc.equity ?? acc.initial_balance ?? null;
    const rate = currencyRate(acc.currency, currency);
    return balance === null ? null : convertAmount(Number(balance), rate ?? 1);
  }
  function chooseCalcAccount(value) {
    const acc = accounts.find((a) => String(a.id) === String(value));
    setForm((f) => ({
      ...f, calcAccountId: value,
      ...(acc ? {
        balance: String(balanceIn(acc, quote) ?? f.balance),
        leverage: String(acc.leverage ?? f.leverage),
        planAccountId: f.planAccountId || String(acc.id),
      } : {}),
    }));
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
        ...(calcAccount && p.quoteCurrency !== quote
          ? { balance: String(balanceIn(calcAccount, p.quoteCurrency) ?? f.balance) } : {}),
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

  /* ---------------- calculations (instant, on every keystroke) ---------------- */
  const sizing = useMemo(() => positionSize({
    balance: n(form.balance),
    riskPct: form.riskMode === 'pct' ? n(form.riskPct) : 0,
    riskAmount: form.riskMode === 'amount' ? n(form.riskAmount) : 0,
    entry: n(form.entry), stopLoss: n(form.stopLoss),
    contractSize: effContractSize, pipSize: effPipSize,
    leverage: n(form.leverage), lotStep: n(form.lotStep),
  }), [form]);

  const rrLots = form.rrLots === '' ? sizing.lots : n(form.rrLots);
  const rr = useMemo(() => riskReward({
    entry: n(form.entry), stopLoss: n(form.stopLoss), lots: rrLots,
    contractSize: effContractSize,
    takeProfits: [
      { price: n(form.tp1), closePct: n(form.close1) },
      { price: n(form.tp2), closePct: n(form.close2) },
      { price: n(form.tp3), closePct: n(form.close3) },
    ].filter((t) => t.price > 0),
  }), [form, rrLots]);

  const pipLotsInput = form.pipLots === '' ? sizing.lots : n(form.pipLots);
  // No calculated size yet (entry/stop blank): show per-1-lot values
  // instead of a blank/zero 50- and 100-pip move.
  const pipLots = pipLotsInput > 0 ? pipLotsInput : 1;
  const pipLotsIsFallback = !(pipLotsInput > 0);
  // pipMoves derives move100 as exactly 2 x move50 from one cleaned
  // total (per-lot fallback when lots scale to zero), so neither
  // value can render blank while the other shows a number.
  const pip = pipMoves({ contractSize: effContractSize, pipSize: effPipSize, lots: pipLots });
  const pipMove50 = pip.move50;
  const pipMove100 = pip.move100;
  const margin = marginRequired({
    entry: n(form.entry), lots: pipLots,
    contractSize: effContractSize, leverage: n(form.leverage),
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
  // v14.8.0: calculator amounts (symbol currency) -> plan currency.
  // Without a rate the plan stays in the symbol's currency.
  const planPreset = presetForSymbol(form.planSymbol) || preset;
  const planOverride = form.overrides?.[form.planSymbol] || {};
  const planRate = symbolCurrencyRate({
    symbol: { name: form.planSymbol, currency: planPreset.quoteCurrency },
    target: form.planCurrency, price: n(form.planStopLoss), fx: rates,
  });
  const planCurrency = planRate === null ? planPreset.quoteCurrency : form.planCurrency;
  const planBalanceRate = currencyRate(quote, planCurrency) ?? 1;
  const planContract = positiveOr(planOverride.contractSize, planPreset.contractSize) * (planRate ?? 1);
  const planSizing = useMemo(() => positionSize({
    balance: convertAmount(n(form.balance), planBalanceRate),
    riskPct: form.riskMode === 'pct' ? n(form.riskPct) : 0,
    riskAmount: form.riskMode === 'amount' ? convertAmount(n(form.riskAmount), planBalanceRate) : 0,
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

  function useCalculatorValues() {
    setForm((f) => ({
      ...f, planSymbol: f.symbol, planEntry: f.entry, planStopLoss: f.stopLoss,
      planTakeProfit: f.tp1, planCurrency: quote,
      planDirection: sizing.direction || f.planDirection,
      planOrderType: sizing.direction && directionOfOrderType(f.planOrderType) !== sizing.direction
        ? (sizing.direction === 'sell' ? 'sell_limit' : 'buy_limit') : f.planOrderType,
    }));
  }

  async function savePlanned() {
    if (planBusy) return;
    setPlanError(''); setPlanNotice('');
    if (!(n(form.planEntry) > 0) || !(n(form.planStopLoss) > 0)) {
      setPlanError('Enter an entry and a stop loss before saving the plan.');
      return;
    }
    if (!(planSizing.lots > 0)) {
      setPlanError('Calculated lot size is zero — check balance, risk and stop distance first.');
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
      await api('/trades', {
        method: 'POST',
        body: {
          trading_account_id: planAccount ? planAccount.id : null,
          symbol_id: planPreset.id ?? null,
          risk_auto: true, session_auto: false,
          instrument: form.planSymbol,
          order_type: form.planOrderType || 'buy_limit',
          direction: directionOfOrderType(form.planOrderType || 'buy_limit'),
          status: 'pending', result: null, open_profit_loss: null,
          entry_price: n(form.planEntry), stop_loss: n(form.planStopLoss),
          take_profit: n(form.planTakeProfit) || null,
          lot_size: planSizing.lots, risk_amount: planSizing.actualRisk,
          currency: planCurrency, strategy: form.planStrategy,
          session: effectivePlanSession, notes, emotions: '',
          opened_at: new Date().toISOString(), closed_at: null,
          exit_price: null, profit_loss: null,
        },
      });
      await onPlannedSaved?.(); // journal refresh before the success notice
      setPlanNotice(`Pending ${orderTypeLabel(form.planOrderType || 'buy_limit')} order on `
        + `${form.planSymbol} saved to your journal${planAccount ? ` (${userText(accountLabel(planAccount))})` : ''}. `
        + 'Activate it there when the order fills.');
    } catch (e) {
      // Graceful: the plan stays on screen, nothing is lost.
      setPlanError(`Could not save the pending order: ${describeError(e)} `
        + 'Your plan is still here — check the connection/server and try again.');
    } finally { setPlanBusy(false); }
  }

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
          <p className="muted small tool-note">{preset.label} — {preset.note}</p>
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
                  Balance {money(calcAccount.balance ?? calcAccount.initial_balance ?? 0, calcAccount.currency || quote)}
                  {' '}· equity {money(calcAccount.equity ?? calcAccount.balance ?? 0, calcAccount.currency || quote)}
                  {' '}· leverage {fmtLeverage(calcAccount.leverage)} pulled into the calculator.
                  {' '}<button type="button" className="btn btn-ghost btn-sm" onClick={refreshFromAccount}>Refresh</button>
                  {calcAccount.currency && calcAccount.currency !== quote
                    ? (currencyRate(calcAccount.currency, quote) === null
                      ? ` No exchange rate from ${calcAccount.currency} to ${quote}: add one in Settings → Exchange rates, or convert the balance yourself.`
                      : ` The balance is converted to ${quote} with your exchange rate.`)
                    : ''}
                </span>
              )}
              {!accounts.length && (
                <span className="muted small">Add an account in Trading → Accounts to pull its balance and leverage in automatically.</span>
              )}
            </Field>
            <NumField label={`Account balance (${quote})`} value={form.balance} onChange={set('balance')} min="0" />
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
              : <NumField label={`Risk amount (${quote})`} value={form.riskAmount} onChange={set('riskAmount')} min="0" />}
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
          {sizing.errors.length > 0 && (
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
            sub={`${preset.symbol} · ${sizing.direction === 'sell' ? 'Short' : sizing.direction === 'buy' ? 'Long' : 'Direction from stop'} · amounts in ${quote}`} />
          <div className="tool-results kpi-cards">
            <Result hero label="Lot size" value={sizing.lots ? fmtNum(sizing.lots, 2) : '0.00'}
              sub={sizing.exactLots ? `exact ${fmtNum(sizing.exactLots, 4)} → rounded down` : 'enter entry & stop'} />
            <Result label="Risk if stopped" value={money(sizing.actualRisk, quote)}
              sub={`target ${money(sizing.riskAmount, quote)} · ${sizing.actualRiskPct.toFixed(2)}% of balance`} tone="neg" />
            <Result label="Stop distance" value={`${fmtNum(sizing.distance, 5)}`}
              sub={`${fmtNum(sizing.pips, 1)} pips`} />
            <Result label="Value per pip" value={money(sizing.valuePerPip, quote)}
              sub={`${money(sizing.pipValuePerLot, quote)} per pip per lot`} />
            <Result label="Margin estimate" value={money(sizing.margin, quote)}
              sub={`notional ${money(sizing.notional, quote)} at 1:${form.leverage || 1}`} />
            <Result label="Units / ounces" value={fmtNum(sizing.lots * effContractSize, 2)}
              sub={`${fmtNum(effContractSize, 2)} per lot`} />
          </div>
          <p className="muted small" style={{ marginTop: 12 }}>
            Example check — XAUUSD, balance 10,000, risk 1%, entry 2650, SL 2645:
            distance 5 → 100 ÷ (5 × 100) = <strong>0.20 lots</strong>.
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
            <Result label="Loss at stop" value={money(rr.lossAmount, quote)} tone="neg"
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
                      <td className={t.profit >= 0 ? 'pos' : 'neg'}>{money(t.profit, quote)}</td>
                      <td>{pct(t.breakEvenWinRate)}</td>
                      <td>{t.closePct == null ? '—' : `${t.closePct}% → ${money(t.partialProfit, quote)}`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="muted small" style={{ marginTop: 12 }}>Enter a take profit to see RR.</p>}
          {rr.partialPlan && (
            <p className="muted small" style={{ marginTop: 12 }}>
              Partial plan locks in <strong className="pos">{money(rr.partialPlan.weightedProfit, quote)}</strong>{' '}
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
            <Result label="Pip value / lot" value={money(pip.perLot, quote)} sub={`pip size ${effPipSize}`} />
            <Result label={`Pip value · ${fmtNum(pipLots, 2)} lots`} value={money(pip.total, quote)} tone="pos"
              sub={pipLotsIsFallback ? 'per 1 lot — enter lots or size a position above' : undefined} />
            <Result label="50-pip move" value={money(pipMove50, quote)}
              sub={pipLotsIsFallback ? 'profit or loss · per 1 lot' : 'profit or loss'} />
            <Result label="100-pip move" value={money(pipMove100, quote)}
              sub={pipLotsIsFallback ? 'profit or loss · per 1 lot' : 'profit or loss'} />
            <Result label="Notional value" value={money(margin.notional, quote)} sub={`entry ${form.entry || '—'}`} />
            <Result label="Margin required" value={money(margin.margin, quote)} sub={`at 1:${form.leverage || 1} leverage`} />
          </div>
          <p className="muted small" style={{ marginTop: 12 }}>{preset.note}</p>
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
              <div key={p.trade} className="tool-bar-col" title={`After ${p.trade} losses: ${money(p.balance, quote)}`}>
                <div className="tool-bar" style={{
                  height: `${Math.max(4, streak.startBalance ? p.balance / streak.startBalance * 100 : 0)}%`,
                }} />
                <span>{p.trade}</span>
              </div>
            ))}
          </div>
          <p className="muted small">
            {streak.losses} losses at {form.streakRiskPct}% risk: {money(streak.startBalance, quote)} →{' '}
            <strong className="neg">{money(streak.endBalance, quote)}</strong>{' '}
            (−{streak.totalDrawdownPct.toFixed(2)}%), needing +{streak.gainNeededPct.toFixed(2)}% to recover.
          </p>
        </section>

        <section className="card tool-card tool-card-flat">
          <SectionHead title="Expectancy & Kelly"
            sub="Does your edge survive its win rate? Kelly is capped at 25%." />
          {journalStats && (
            <button type="button" className="btn btn-ghost btn-sm" style={{ marginBottom: 12 }}
              onClick={() => setForm((f) => ({
                ...f,
                expWinRate: journalStats.winRate.toFixed(1),
                expAvgWin: journalStats.avgWin.toFixed(2),
                expAvgLoss: journalStats.avgLoss.toFixed(2),
              }))}>
              <Icon name="analytics" size={16} />
              Use my journal{journalStats.trades ? ` (${journalStats.trades} closed trades)` : ''}
            </button>
          )}
          <div className="form-grid">
            <NumField label="Win rate (%)" value={form.expWinRate} onChange={set('expWinRate')} min="0" />
            <NumField label={`Average win (${baseCurrency})`} value={form.expAvgWin} onChange={set('expAvgWin')} min="0" />
            <NumField label={`Average loss (${baseCurrency})`} value={form.expAvgLoss} onChange={set('expAvgLoss')} min="0" />
            <Result label="Payoff ratio" value={exp.payoffRatio ? `${exp.payoffRatio.toFixed(2)} : 1` : '—'}
              sub={`break-even win rate ${pct(exp.breakEvenWinRate)}`} />
          </div>
          <div className="tool-results kpi-cards" style={{ marginTop: 16 }}>
            <Result hero label="Expectancy / trade" value={money(exp.expectancy, baseCurrency)}
              tone={exp.expectancy > 0 ? 'pos' : exp.expectancy < 0 ? 'neg' : ''}
              sub={`${exp.expectancyR.toFixed(3)}R per trade`} />
            <Result label="Profit factor"
              value={exp.profitFactor === Infinity ? '∞' : exp.profitFactor.toFixed(2)} />
            <Result label="Kelly (capped 25%)" value={`${exp.kellyCappedPct.toFixed(1)}%`}
              sub={`half Kelly ${exp.halfKellyPct.toFixed(1)}%`} />
            <Result label="100 trades ≈" value={money(exp.expectancy * 100, baseCurrency)}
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
              <NumField label={`Starting balance (${baseCurrency})`} value={form.growthBalance} onChange={set('growthBalance')} min="0" />
              <NumField label="Monthly return (%)" value={form.growthMonthlyPct} onChange={set('growthMonthlyPct')} signed />
              <NumField label="Months" value={form.growthMonths} onChange={set('growthMonths')} min="0" integer />
              <NumField label={`Monthly deposit (${baseCurrency})`} value={form.growthDeposit} onChange={set('growthDeposit')} min="0" />
            </div>
            <div className="tool-results kpi-cards" style={{ marginTop: 16 }}>
              <Result hero label="Projected balance" value={money(growth.endBalance, baseCurrency)} tone="pos" />
              <Result label="You put in" value={money(growth.startBalance + growth.totalDeposits, baseCurrency)}
                sub={`deposits ${money(growth.totalDeposits, baseCurrency)}`} />
              <Result label="Growth" value={money(growth.totalGrowth, baseCurrency)}
                tone={growth.totalGrowth >= 0 ? 'pos' : 'neg'} />
            </div>
          </div>
          <GrowthSparkline series={growth.series} currency={baseCurrency} />
        </div>
        <p className="muted small">
          Real trading returns are uneven and drawdowns happen. Use this to set deposit and
          risk habits — never to justify oversizing to “catch up” to a projection.
        </p>
      </section>

      {/* ---------- trade planner ---------- */}
      <section className="card tool-card tool-card-flat tools-planner" style={{ marginTop: 16 }}>
        <SectionHead title="Trade planner"
          sub="Plan before you click: bias, levels, size and an SMC confluence check. Save it as a pending order in your journal." />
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
                  onChange={(e) => {
                    const p = presetForSymbol(e.target.value);
                    setForm((f) => ({
                      ...f, planSymbol: e.target.value,
                      planCurrency: p?.quoteCurrency || f.planCurrency,
                    }));
                  }}>
                  {instruments.map((p) => <option key={p.symbol} value={p.symbol}>{p.label}</option>)}
                </select>
              </Field>
              <Field label="Bias">
                <select value={form.planBias} onChange={(e) => set('planBias')(e.target.value)}>
                  <option>Bullish</option><option>Bearish</option><option>Neutral</option>
                </select>
              </Field>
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
              <Field label="Trading account">
                <select value={form.planAccountId}
                  onChange={(e) => {
                    const acc = accounts.find((a) => String(a.id) === e.target.value);
                    setForm((f) => ({
                      ...f, planAccountId: e.target.value,
                      planCurrency: acc?.currency || f.planCurrency,
                    }));
                  }}>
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
              <Field label="Session">
                <select value={effectivePlanSession}
                  onChange={(e) => setForm((f) => ({
                    ...f, planSession: e.target.value, planSessionAuto: false,
                  }))}>
                  {[...new Set([effectivePlanSession, ...SESSIONS,
                    'Sydney–Tokyo overlap', 'Tokyo–London overlap',
                    'London–New York overlap', 'Off-hours'])].map((s) => (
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
              <Field label="Currency">
                <CurrencySelect value={form.planCurrency}
                  onChange={(v) => set('planCurrency')(v)} />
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
              <Result hero label="Planned lot size" value={planSizing.lots ? fmtNum(planSizing.lots, 2) : '0.00'}
                sub={`risk ${money(planSizing.actualRisk, planCurrency)} · ${planSizing.actualRiskPct.toFixed(2)}%`} />
              <Result label="Risk : reward" value={planRr.rr ? `${planRr.rr.toFixed(2)}R` : '—'}
                sub={planRr.targets[0] ? `profit ${money(planRr.targets[0].profit, planCurrency)} · break-even ${pct(planRr.breakEvenWinRate)}` : 'add a take profit'} />
              <Result label="Stop distance" value={`${fmtNum(planSizing.pips, 1)} pips`}
                sub={fmtNum(planSizing.distance, 5)} />
              <Result label="Margin estimate" value={money(planSizing.margin, planCurrency)}
                sub={`at 1:${form.leverage || 1}`} />
            </div>
            {planRate === null && (
              <p className="muted small" style={{ marginTop: 12 }}>
                {`No exchange rate from ${planCurrency} to ${form.planCurrency}, so this plan is calculated and saved in ${planCurrency}.`}
              </p>
            )}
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
            <button type="button" className="btn btn-gold tool-save" disabled={planBusy} onClick={savePlanned}>
              <Icon name="plus" size={16} />
              {planBusy ? 'Saving pending order…' : 'Save as pending order'}
            </button>
            <p className="muted small" style={{ marginTop: 12 }}>
              Saved to the Trade journal as a pending {orderTypeLabel(form.planOrderType || 'buy_limit')}
              {' '}order with your lot size, risk amount and this checklist in the notes.
              Activate it there when it fills. Nothing is placed with any broker.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
