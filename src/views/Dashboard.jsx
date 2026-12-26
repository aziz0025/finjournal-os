/* FinJournal OS v13.18.2 — staged Home load, lazy charts. */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CashFlowChart, DonutChart, NetAreaChart, TrendArea,
} from '../components/lazyCharts.jsx';
import { ProgressRing } from '../components/progressRing.jsx';
import { whenIdle } from '../lib/prefetch.js';
import { directionLabel } from '../financeTypes.js';
import { api, describeError, peekCached } from '../api.js';
import {
  selectFinanceHomeAnalytics, selectTradingHomeAnalytics,
} from '../lib/homeAnalytics.js';
import {
  clampPercent, convertToBase, countLabel, currentMonth, debtMagnitude, debtSplitLabel,
  equityChartRows, fmtHours, fmtMoney, fmtPct, fxExcludedNote, fxMissingOf, humanLabel,
  monthLabel, normalizeBreakdown, normalizeDebtRows, overallTotals,
  payloadNetPnlBase, statusChipClass, today,
} from '../utils.js';
import { Empty, ErrorBox, Icon, Loading, MonthPicker, Progress, SectionHead, Stat, toneOf } from '../components/ui.jsx';
import { SessionStrip } from './MarketClock.jsx';
import BrandLogo from '../components/BrandLogo.jsx';
import { presetText, userText } from '../lib/userText.js';

const firstDefined = (...vals) => vals.find((v) => v !== undefined && v !== null);
const num = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));

const asRows = (v) => (Array.isArray(v)
  ? v.filter((r) => r && typeof r === 'object') : []);

/** Where this month's income went: expenses, saving, debt paid and
 *  what is left, as one proportional bar. Uses the summary figures
 *  as they are; nothing is recalculated except the remainder. */
function IncomeFlow({ income, expense, saving, debtPaid, base }) {
  const inflow = Math.max(0, Number(income) || 0);
  const parts = [
    { key: 'expense', label: 'Expenses', value: Math.max(0, Number(expense) || 0) },
    { key: 'saving', label: 'Saving', value: Math.max(0, Number(saving) || 0) },
    { key: 'debt', label: 'Debt paid', value: Math.max(0, Number(debtPaid) || 0) },
  ].filter((part) => part.key === 'expense' || part.value > 0);
  const used = parts.reduce((sum, part) => sum + part.value, 0);
  const left = inflow - used;
  const scale = Math.max(inflow, used);
  return (
    <div className="income-flow">
      <p className="income-flow-head">
        <span>Income</span><strong>{fmtMoney(income, base)}</strong>
      </p>
      <div className="income-flow-bar" aria-hidden="true">
        {scale > 0 && parts.map((part) => (part.value > 0 ? (
          <span key={part.key} className={`flow-${part.key}`}
            style={{ width: `${(part.value / scale) * 100}%` }} />
        ) : null))}
      </div>
      <dl className="income-flow-legend">
        {parts.map((part) => (
          <div key={part.key} className={`flow-${part.key}`}>
            <dt>{part.label}</dt><dd>{fmtMoney(part.value, base)}</dd>
          </div>
        ))}
        <div className={left < 0 ? 'flow-over' : 'flow-left'}>
          <dt>{left < 0 ? 'Over income' : 'Left over'}</dt>
          <dd>{fmtMoney(Math.abs(left), base)}</dd>
        </div>
      </dl>
    </div>
  );
}

/** Secondary figures: open on computers, one tap away on phone/iPad. */
function HomeDetails({ id, children }) {
  const [open, setOpen] = useState(
    () => !globalThis.matchMedia?.('(max-width: 1279px)')?.matches);
  return (
    <>
      <button type="button" className="btn btn-ghost home-details-toggle"
        aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}>
        <span>{open ? 'Hide details' : 'Show details'}</span>
        <Icon name={open ? 'chevronUp' : 'chevronDown'} size={16} />
      </button>
      <div id={id} className="home-details" hidden={!open}>{open ? children : null}</div>
    </>
  );
}

export default function Dashboard({ user, modules: modulesProp, go }) {
  const modules = modulesProp || {};
  const [month, setMonth] = useState(currentMonth());
  // v13.17.9 Home-first: paint instantly from the shared cache when
  // a previous visit / background prefetch already loaded this data;
  // the load below then refreshes silently (skeleton first time only).
  const [summary, setSummary] = useState(
    () => peekCached(`/finance/summary?month=${currentMonth()}`) ?? null);
  const [analytics, setAnalytics] = useState(
    () => peekCached('/trades/analytics') ?? null);
  const [financeAnalytics, setFinanceAnalytics] = useState(
    () => peekCached('/finance/analytics?range=12') ?? null);
  const [budgetOverview, setBudgetOverview] = useState(
    () => peekCached(`/budgets/overview?month=${currentMonth()}`) ?? null);
  const [planOverview, setPlanOverview] = useState(
    () => peekCached(`/planning/overview?month=${currentMonth()}`) ?? null);
  const [workSummary, setWorkSummary] = useState(
    () => peekCached(`/work/summary?month=${currentMonth()}`) ?? null);
  const [shoppingOverview, setShoppingOverview] = useState(
    () => peekCached('/shopping/overview') ?? null);
  const [rates, setRates] = useState(() => {
    const cached = peekCached('/exchange-rates');
    return Array.isArray(cached) ? cached : (cached?.rates || []);
  });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(() => !summary && !analytics);
  const base = summary?.base_currency || user?.base_currency || 'EUR';

  const loadSeq = useRef(0);
  const load = useCallback(async (silent = false) => {
    // v13.18.2 staged Home load (same endpoints, same values):
    // critical finance summary + exchange rates paint first;
    // secondary analytics/overviews follow on idle so they never
    // compete with first paint. Cached values stay visible while
    // refreshing (silent semantics unchanged); a sequence guard
    // stops a slower older load overwriting a newer month.
    const seq = ++loadSeq.current;
    const fresh = () => loadSeq.current === seq;
    if (!silent) setLoading(true);
    setError('');
    const critical = [];
    const secondary = [];
    if (modules.finance) {
      critical.push(api(`/finance/summary?month=${month}`).then((v) => { if (fresh()) setSummary(v); }).catch((e) => { if (fresh()) setError(describeError(e)); }));
      critical.push(api('/exchange-rates').then((r) => { if (fresh()) setRates(Array.isArray(r) ? r : (r?.rates || [])); }).catch(() => { if (fresh()) setRates([]); }));
      // Selected Finance analytics (12 months, unfiltered): the same
      // payload/calculation as Finance → Analytics. Best-effort: a
      // failure hides the panel, never breaks Home.
      secondary.push(() => api('/finance/analytics?range=12')
        .then((r) => { if (fresh()) setFinanceAnalytics(r && typeof r === 'object' ? r : null); })
        .catch(() => { if (fresh()) setFinanceAnalytics(null); }));
    }
    if (modules.trading) secondary.push(() => api('/trades/analytics').then((v) => { if (fresh()) setAnalytics(v); }).catch((e) => { if (fresh()) setError((p) => p || describeError(e)); }));
    // v4 mini-widgets are best-effort: a missing/empty overview never breaks the dashboard.
    if (modules.budget) secondary.push(() => api(`/budgets/overview?month=${month}`).then((v) => { if (fresh()) setBudgetOverview(v); }).catch(() => { if (fresh()) setBudgetOverview(null); }));
    if (modules.planning) secondary.push(() => api(`/planning/overview?month=${month}`).then((v) => { if (fresh()) setPlanOverview(v); }).catch(() => { if (fresh()) setPlanOverview(null); }));
    if (modules.work) secondary.push(() => api(`/work/summary?month=${month}`).then((v) => { if (fresh()) setWorkSummary(v); }).catch(() => { if (fresh()) setWorkSummary(null); }));
    if (modules.shopping) secondary.push(() => api('/shopping/overview').then((v) => { if (fresh()) setShoppingOverview(v); }).catch(() => { if (fresh()) setShoppingOverview(null); }));
    try { await Promise.all(critical); } finally { if (fresh()) setLoading(false); }
    if (secondary.length && fresh()) {
      whenIdle(() => {
        if (fresh()) secondary.forEach((job) => { job(); });
      }, 1500);
    }
  }, [month, modules.finance, modules.trading, modules.budget, modules.planning, modules.work, modules.shopping]);
  useEffect(() => { load(Boolean(summary || analytics)); }, [load]); // eslint-disable-line react-hooks/exhaustive-deps
  // Background revalidation landed fresh data in the shared cache:
  // refresh silently so Home never sits on a stale copy.
  useEffect(() => {
    const fn = () => load(true);
    window.addEventListener('finjournal:cache-updated', fn);
    return () => window.removeEventListener('finjournal:cache-updated', fn);
  }, [load]);

  // Dashboard is not Finance-filtered: it always shows overall
  // balances (opening included) from the explicit overall_* fields.
  const balances = (summary?.overall_total_balance_by_currency
    && typeof summary.overall_total_balance_by_currency === 'object'
    && !Array.isArray(summary.overall_total_balance_by_currency))
    ? Object.entries(summary.overall_total_balance_by_currency)
    : [];
  const convertedBalances = balances.map(([cur, amt]) => ({
    currency: cur, native: Number(amt) || 0,
    baseAmount: convertToBase(amt, cur, base, rates, today()),
  }));
  const totalBase = num(firstDefined(
    summary?.overall_total_balance_base, summary?.total_balance_all_base,
  )) ?? (convertedBalances.length && convertedBalances.every((b) => b.baseAmount !== null)
    ? convertedBalances.reduce((sum, b) => sum + b.baseAmount, 0) : null);
  const fxMissing = Array.isArray(summary?.dashboard_fx_missing_currencies)
    ? summary.dashboard_fx_missing_currencies.filter(Boolean)
    : fxMissingOf(summary);
  const debtTotal = summary ? debtMagnitude(summary) : undefined;
  const equity = equityChartRows(analytics?.equity_curve || []);
  // Composition shares only make sense in one currency: convert to base first,
  // dropping currencies with no rate (they are flagged in the warning above).
  const compositionRows = convertedBalances
    .filter((b) => b.baseAmount !== null)
    .map((b) => ({ name: b.currency, value: Math.abs(b.baseAmount), amount: Math.abs(b.baseAmount) }))
    .filter((r) => r.value > 0);
  // Prefer backend-converted composition when provided (values already in base).
  const compositionBase = asRows(summary?.balance_composition || summary?.composition)
    .filter((r) => !fxMissing.includes(r.currency || r.name))
    .map((r) => ({ name: r.currency || r.name || '—', value: Math.abs(Number(r.amount_base ?? r.value ?? r.amount ?? 0)), amount: Math.abs(Number(r.amount_base ?? r.value ?? r.amount ?? 0)) }))
    .filter((r) => r.value > 0);

  const budgetRows = asRows(budgetOverview?.budgets || budgetOverview?.items || budgetOverview?.rows);
  // Overall (monthly/yearly) rows kept separate — never double-counted.
  const sumRows = (rows, plannedKeys, actualKeys) => rows.length
    ? overallTotals(rows.map((r) => ({
      kind: r.kind,
      planned: Number(firstDefined(...plannedKeys.map((k) => r[k]), 0)),
      actual: Number(firstDefined(...actualKeys.map((k) => r[k]), 0)),
    }))) : null;
  const budgetSums = sumRows(asRows(budgetOverview?.by_kind).length ? asRows(budgetOverview.by_kind) : budgetRows.filter((b) => !b.archived),
    ['planned', 'planned_base', 'planned_amount'], ['actual', 'actual_amount']);
  const budgetPlanned = num(firstDefined(budgetOverview?.total_planned, budgetOverview?.planned, budgetOverview?.totals?.planned)) ?? budgetSums?.planned ?? null;
  const budgetActual = num(firstDefined(budgetOverview?.total_actual, budgetOverview?.actual, budgetOverview?.totals?.actual)) ?? budgetSums?.actual ?? null;
  const planRows = asRows(planOverview?.plans || planOverview?.items || planOverview?.rows);
  const planSums = sumRows(asRows(planOverview?.by_kind).length ? asRows(planOverview.by_kind) : planRows.filter((pl) => !pl.archived),
    ['planned', 'planned_base', 'planned_amount'], ['actual', 'actual_amount']);
  const planPlanned = num(firstDefined(planOverview?.total_planned, planOverview?.planned, planOverview?.totals?.planned)) ?? planSums?.planned ?? null;
  const planActual = num(firstDefined(planOverview?.total_actual, planOverview?.actual, planOverview?.totals?.actual)) ?? planSums?.actual ?? null;
  const workHours = num(firstDefined(
    workSummary?.month_totals?.hours, workSummary?.month_hours, workSummary?.hours_this_month,
    workSummary?.total_hours, workSummary?.totals?.hours, workSummary?.hours,
  ));
  const workOvertime = num(firstDefined(
    workSummary?.month_totals?.overtime_hours, workSummary?.overtime_hours,
    workSummary?.overtime, workSummary?.totals?.overtime_hours,
  ));
  const hasWidgets = (modules.budget && budgetOverview) || (modules.planning && planOverview) || (modules.work && workSummary) || (modules.shopping && shoppingOverview);
  // Selected Home analytics: exact selections from the Finance
  // Analytics (12 months, unfiltered) and Trading Journal analytics
  // payloads — no figure is re-derived or invented here.
  const homeFinance = modules.finance
    ? selectFinanceHomeAnalytics(financeAnalytics) : null;
  const homeTrading = modules.trading
    ? selectTradingHomeAnalytics(analytics) : null;
  const streakText = (v) => (v == null ? '—'
    : v > 0 ? `${v} win${v === 1 ? '' : 's'} in a row`
      : v < 0 ? `${Math.abs(v)} loss${v === -1 ? '' : 'es'} in a row` : '—');

  return (
    <div>
      <div className="page-head row home-head">
        <BrandLogo className="home-logo" />
        <div><h2>Dashboard</h2><p className="page-intro intro-text">{`Your money and trading at a glance — totals in ${base}.`}</p></div>
        <span className="spacer" />
        {modules.finance && <MonthPicker value={month} onChange={(v) => v && setMonth(v)} style={{ width: 'min(210px, 100%)' }} ariaLabel="Dashboard month" />}
      </div>

      <ErrorBox message={error} onRetry={load} />
      {fxMissing.length > 0 && (
        <div className="alert alert-info fx-warning" role="alert" style={{ marginBottom: 16 }}>
          <span>
            <strong>Exchange rate missing for {fxMissing.join(', ')}.</strong>{' '}
            Amounts in {fxMissing.join(' and ')} cannot be converted into {base} yet, so {base} totals
            may be incomplete. Add a dated rate in{' '}
            <button type="button" className="link-btn" onClick={() => go('settings', 'exchange-rates')}>Settings → Exchange rates</button>{' '}
            (1 {base} = ? {fxMissing[0]}).
          </span>
        </div>
      )}
      {loading && <Loading />}
      {!(modules.finance && summary) && !loading && <SessionStrip timezone={user?.timezone} />}

      {!modules.finance && !modules.trading && !hasWidgets && !loading && (
        <div className="card"><Empty icon="info" title="No modules enabled" hint="An administrator has not enabled finance or trading for your account yet." /></div>
      )}

      {modules.finance && summary && (
        <>
          <section className="section-box home-section-box home-hero-box" aria-label="Total balance and quick actions">
          <div className="hero">
            <div className="hero-grid">
              <div>
                <p className="hero-label">Total balance · {base}</p>
                <p className="hero-balance">{totalBase !== null ? fmtMoney(totalBase, base) : '—'}</p>
                <p className="hero-sub">{monthLabel(month)} · net {fmtMoney(summary.net, base)}
                  {fxMissing.length ? ` · excludes unconverted ${fxMissing.join(', ')}` : ' · all accounts converted to base currency'}</p>
              </div>
              {(() => {
                const rows = normalizeDebtRows(summary.cashflow || []);
                const vals = rows.map((r) => Number(r.net ?? ((r.income || 0) - (r.expense || 0))));
                if (vals.length < 2) return null;
                const min = Math.min(...vals, 0); const max = Math.max(...vals, 0);
                const span = (max - min) || 1;
                const pts = vals.map((v, i) => `${(i / (vals.length - 1)) * 150},${50 - ((v - min) / span) * 44}`).join(' ');
                const zeroY = 50 - ((0 - min) / span) * 44;
                return (
                  <svg className="hero-spark" viewBox="0 0 150 56" preserveAspectRatio="none" role="img" aria-label="Monthly net cash-flow trend">
                    <polygon points={`0,${zeroY} ${pts} 150,${zeroY}`} fill="rgba(0,205,198,.14)" />
                    <line x1="0" x2="150" y1={zeroY} y2={zeroY} stroke="rgba(127,146,171,.4)" strokeDasharray="3 4" />
                    <polyline points={pts} fill="none" stroke="#00cdc6" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
                    <circle cx="150" cy={50 - ((vals[vals.length - 1] - min) / span) * 44} r="3" fill="#00cdc6" />
                  </svg>
                );
              })()}
            </div>
            <IncomeFlow income={summary.income} expense={summary.expense}
              saving={summary.saving ?? summary.savings ?? summary.saving_net}
              debtPaid={summary.debt_paid} base={base} />
          </div>
          <div className="quick-actions">
            <button className="quick-action" onClick={() => go('finance')}>
              <span className="qa-icon"><Icon name="finance" size={18} /></span>Finance</button>
            {modules.trading && (
              <button className="quick-action" onClick={() => go('trading')}>
                <span className="qa-icon"><Icon name="trading" size={18} /></span>Trading</button>
            )}
            {modules.budget && (
              <button className="quick-action" onClick={() => go('budgets')}>
                <span className="qa-icon"><Icon name="budget" size={18} /></span>Budgets</button>
            )}
            {modules.work && (
              <button className="quick-action" onClick={() => go('work')}>
                <span className="qa-icon"><Icon name="work" size={18} /></span>Work hours</button>
            )}
            {modules.shopping && (
              <button className="quick-action" onClick={() => go('shopping')}>
                <span className="qa-icon"><Icon name="shopping" size={18} /></span>Shopping</button>
            )}
            <button className="quick-action" onClick={() => go('guide')}>
              <span className="qa-icon"><Icon name="guide" size={18} /></span>Guide</button>
          </div>
          </section>
          <SessionStrip timezone={user?.timezone} />
          <section className="section-box home-section-box" aria-label="Balances">
          <SectionHead title={`Balances — total in ${base}`} sub="Each account keeps its own currency; the total converts everything into your base currency."
            action={<button className="btn btn-ghost btn-sm" onClick={() => go('finance')}>Open Finance</button>} />
          {balances.length || totalBase !== null ? (
            <div className="home-balance-grid">
              <div className="kpi-grid kpi-cards">
                {balances.map(([cur, amt]) => {
                  const converted = cur === base ? null : convertToBase(amt, cur, base, rates, today());
                  const excluded = cur !== base && (fxMissing.includes(cur) || converted === null);
                  return (
                    <Stat key={cur} label={cur === base ? `${cur} (base)` : cur} value={fmtMoney(amt, cur)} tone={toneOf(amt)}
                      sub={excluded ? `No exchange rate — excluded from ${base} total`
                        : converted !== null ? `≈ ${fmtMoney(converted, base)}` : undefined} />
                  );
                })}
              </div>
              {(compositionBase.length > 1 || compositionRows.length > 1) && (
                <div>
                  <DonutChart
                    rows={compositionBase.length ? compositionBase : compositionRows}
                    base={base}
                    title="Balance composition"
                    sub={`Share of your total balance by account currency, converted to ${base}.`}
                    emptyTitle="No balances to chart yet" />
                </div>
              )}
            </div>
          ) : <div className="card"><Empty icon="wallet" title="No accounts yet" hint="Add your first account, wallet or cash balance in Finance to see balances here." /></div>}
          </section>

          <section className="section-box home-section-box" aria-label="Cash flow">
          <SectionHead title={`Cash flow — ${monthLabel(month)}`} sub={`All amounts in ${base}.`} />
          <div className="dash-main-grid home-cash-grid">
            <CashFlowChart rows={normalizeDebtRows(summary.cashflow || [])} base={base} title="Income vs expenses" />
          {normalizeBreakdown(summary.spending_by_category || summary.category_spending || []).length > 0 && (
            <div className="card">
              <h3>Spending by category — {monthLabel(month)}</h3>
              {normalizeBreakdown(summary.spending_by_category || summary.category_spending || []).slice(0, 8).map((c) => {
                const path = [presetText(c.raw?.type_name || c.type), presetText(c.raw?.subtype_name),
                  c.raw?.direction ? directionLabel(c.raw.direction) : null].filter(Boolean).join(' · ');
                return (
                  <div className="list-item" key={`${c.name}-${path}`}>
                    <span>{presetText(c.name)}{path ? <span className="muted small"> · {path}</span> : null}</span>
                    <strong>{fmtMoney(Math.abs(c.value), base)}</strong>
                  </div>
                );
              })}
            </div>
          )}
          </div>
          </section>

          {homeFinance && (
            <section className="section-box home-section-box" aria-label="Finance analytics">
              <SectionHead title="Finance analytics — last 12 months"
                sub={`Selected from Finance → Analytics (unfiltered, overall balance with opening included) — all amounts in ${homeFinance.baseCurrency || base}. Debt is a positive movement; transfers are never income or expenses.${homeFinance.fxMissing.length ? ` Excludes unconverted ${homeFinance.fxMissing.join(', ')} (no dated exchange rate).` : ''}`}
                action={<button className="btn btn-ghost btn-sm" onClick={() => go('finance', 'analytics')}>Open Analytics</button>} />
              <div className="kpi-grid kpi-cards">
                <Stat accent="income" label="Income · 12 months"
                  value={homeFinance.income === null ? '—' : fmtMoney(homeFinance.income, homeFinance.baseCurrency || base)} tone="pos" />
                <Stat accent="expense" label="Expenses · 12 months"
                  value={homeFinance.expense === null ? '—' : fmtMoney(homeFinance.expense, homeFinance.baseCurrency || base)} tone="neg" />
                <Stat accent="trading" label="Net · 12 months"
                  value={homeFinance.net === null ? '—' : fmtMoney(homeFinance.net, homeFinance.baseCurrency || base)}
                  tone={toneOf(homeFinance.net)} sub="Income minus expenses" />
                {homeFinance.saving !== null && (
                  <Stat accent="saving" label="Saving movement · 12 months"
                    value={fmtMoney(Math.abs(homeFinance.saving), homeFinance.baseCurrency || base)}
                    sub="Set aside — not an expense" />
                )}
                {homeFinance.debtMovement !== null && (
                  <Stat accent="debt" label="Debt movement · 12 months"
                    value={fmtMoney(homeFinance.debtMovement, homeFinance.baseCurrency || base)}
                    sub={(homeFinance.debtReceived !== null || homeFinance.debtPaid !== null)
                      ? `Received ${fmtMoney(Math.abs(homeFinance.debtReceived || 0), homeFinance.baseCurrency || base)} · Paid ${fmtMoney(Math.abs(homeFinance.debtPaid || 0), homeFinance.baseCurrency || base)}`
                      : 'Received + paid movement, shown positive'} />
                )}
                {homeFinance.transfersCount !== null && (
                  <Stat label="Transfers · 12 months"
                    value={countLabel(homeFinance.transfersCount, 'transfer')}
                    sub={homeFinance.transferNet === null ? 'Between your own accounts'
                      : `Net ${fmtMoney(homeFinance.transferNet, homeFinance.baseCurrency || base)} · between your own accounts`} />
                )}
              </div>
              <HomeDetails id="home-finance-details">
              {(homeFinance.spending.length > 0 || homeFinance.balanceTrend.length > 1) && (
                <div className="dash-main-grid" style={{ marginTop: 16 }}>
                  {homeFinance.spending.length > 0 && (
                    <div className="card">
                      <h3>Top spending categories — 12 months</h3>
                      {homeFinance.spending.map((c) => (
                        <div className="list-item" key={c.name}>
                          <span>{presetText(c.name)}</span>
                          <strong>{fmtMoney(c.amount, homeFinance.baseCurrency || base)}</strong>
                        </div>
                      ))}
                    </div>
                  )}
                  {homeFinance.balanceTrend.length > 1 && (
                    <NetAreaChart
                      rows={homeFinance.balanceTrend.map((p) => ({
                        date: p.date, net: p.value,
                      }))}
                      base={homeFinance.baseCurrency || base}
                      title="Balance trend — 12 months"
                      sub="Overall balance over time, opening balances included."
                      emptyTitle="No balance history yet" minPoints={2}
                      valueName="Balance" />
                  )}
                </div>
              )}
              </HomeDetails>
            </section>
          )}
        </>
      )}

      {hasWidgets && (
        <section className="section-box home-section-box" aria-label="Budgets, planning, work and shopping">
          <SectionHead title="Budgets, planning, work & shopping" sub="This period at a glance." />
          <div className="dash-widgets dash-widgets-balanced">
            {modules.budget && budgetOverview && (
              <div className="card budget-card app-card">
                <div className="row"><h3 style={{ margin: 0 }}>Budgets</h3><span className="spacer" />
                  <button className="btn btn-ghost btn-sm" onClick={() => go('budgets')}>Open</button></div>
                {budgetPlanned !== null ? (
                  <>
                    <div className="progress-ring-wrap" style={{ marginTop: 12 }}>
                      <ProgressRing value={budgetActual ?? 0} max={budgetPlanned} sub="used" />
                    </div>
                    <p className="app-card-figure kpi-value-wrap" style={{ marginTop: 12 }}><strong>{fmtMoney(budgetActual ?? 0, base)}</strong>
                      <span className="muted"> of {fmtMoney(budgetPlanned, base)} planned</span></p>
                    <Progress value={budgetActual ?? 0} max={budgetPlanned} />
                    <p className="muted small" style={{ marginTop: 8 }}>
                      {budgetPlanned > 0 ? `${Math.round(clampPercent(((budgetActual ?? 0) / budgetPlanned) * 100))}% used` : ''}
                      {budgetRows.length ? ` · ${countLabel(budgetRows.length, 'budget')}` : ''}
                    </p>
                  </>
                ) : <p className="muted small" style={{ marginTop: 12 }}>{budgetRows.length ? countLabel(budgetRows.length, 'active budget') : 'No budgets yet — set one up to track planned vs actual.'}</p>}
                {budgetRows.slice(0, 3).map((b, i) => (
                  <div className="list-item" key={b.id || i}>
                    <span>{userText(b.name) || presetText(b.category_name) || humanLabel(b.kind, 'Budget')}
                      {b.status && <span className={`status-chip ${statusChipClass(b.status)}`} style={{ marginInlineStart: 8 }}>{humanLabel(b.status)}</span>}</span>
                    <strong>{fmtMoney(firstDefined(b.actual_amount, b.actual, 0), b.currency || base)}</strong>
                  </div>
                ))}
              </div>
            )}
            {modules.planning && planOverview && (
              <div className="card plan-card app-card">
                <div className="row"><h3 style={{ margin: 0 }}>Planning</h3><span className="spacer" />
                  <button className="btn btn-ghost btn-sm" onClick={() => go('planning')}>Open</button></div>
                {planPlanned !== null ? (
                  <>
                    <p className="app-card-figure kpi-value-wrap" style={{ marginTop: 12 }}><strong>{fmtMoney(planActual ?? 0, base)}</strong>
                      <span className="muted"> actual of {fmtMoney(planPlanned, base)} planned</span></p>
                    <Progress value={planActual ?? 0} max={planPlanned} />
                    <p className="muted small" style={{ marginTop: 8 }}>
                      Difference {fmtMoney((planActual ?? 0) - planPlanned, base)}
                      {planRows.length ? ` · ${countLabel(planRows.length, 'plan')}` : ''}
                    </p>
                  </>
                ) : <p className="muted small" style={{ marginTop: 12 }}>{planRows.length ? countLabel(planRows.length, 'active plan') : 'No plans yet — plan income, expenses and saving ahead.'}</p>}
                {planRows.slice(0, 3).map((pl, i) => (
                  <div className="list-item" key={pl.id || i}>
                    <span>{userText(pl.title || pl.name) || humanLabel(pl.kind, 'Plan')}
                      {pl.status && <span className={`status-chip ${statusChipClass(pl.status)}`} style={{ marginInlineStart: 8 }}>{humanLabel(pl.status)}</span>}</span>
                    <strong>{fmtMoney(firstDefined(pl.planned_amount, pl.planned, 0), pl.currency || base)}</strong>
                  </div>
                ))}
              </div>
            )}
            {modules.work && workSummary && (
              <div className="card app-card">
                <div className="row"><h3 style={{ margin: 0 }}>Work hours</h3><span className="spacer" />
                  <button className="btn btn-ghost btn-sm" onClick={() => go('work')}>Open</button></div>
                <p className="stat-value app-card-figure kpi-value-wrap" style={{ marginTop: 12 }}>{workHours !== null ? fmtHours(workHours) : '—'}</p>
                <p className="muted small app-card-sub">
                  This month{workOvertime !== null ? ` · ${fmtHours(workOvertime)} overtime` : ''}
                  {(workSummary.month_totals?.work_days ?? workSummary.shifts_this_month) != null ? ` · ${countLabel(workSummary.month_totals?.work_days ?? workSummary.shifts_this_month, 'work day')}` : ''}
                </p>
              </div>
            )}
            {modules.shopping && shoppingOverview && (
              <div className="card app-card">
                <div className="row"><h3 style={{ margin: 0 }}>Shopping</h3><span className="spacer" />
                  <button className="btn btn-ghost btn-sm" onClick={() => go('shopping')}>Open</button></div>
                <p className="stat-value app-card-figure kpi-value-wrap" style={{ marginTop: 12 }}>
                  {shoppingOverview.remaining_items ?? 0} remaining
                </p>
                <Progress value={shoppingOverview.checked_items ?? 0}
                  max={Math.max(shoppingOverview.total_items ?? 0, 1)}
                  label="Shopping progress" />
                <p className="muted small" style={{ marginTop: 8 }}>
                  {shoppingOverview.total_items
                    ? `${shoppingOverview.checked_items} of ${shoppingOverview.total_items} items checked · ${shoppingOverview.progress_percent}%`
                    : 'No shopping items yet — start a list for your next shop.'}
                  {shoppingOverview.lists_count
                    ? ` · ${countLabel(shoppingOverview.lists_count, 'list')}` : ''}
                  {shoppingOverview.templates_count
                    ? ` · ${countLabel(shoppingOverview.templates_count, 'template')}` : ''}
                </p>
                {asRows(shoppingOverview.open_lists).slice(0, 3).map((list) => (
                  <div className="list-item" key={list.id}>
                    <span>{userText(list.name)}</span>
                    <strong>{list.remaining_items} left</strong>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {(() => {
        const trendRows = planOverview?.monthly || planOverview?.trend
          || budgetOverview?.monthly || budgetOverview?.trend || [];
        return trendRows.length > 1
          && trendRows.some((r) => Number(r?.planned) || Number(r?.actual)) ? (
          <section className="section-box home-section-box trend-section-box" aria-label="Planned vs actual trend">
            <TrendArea rows={trendRows} base={base}
              title="Planned vs actual trend" sub="Your plan against reality, month by month." />
          </section>
        ) : null;
      })()}

      {modules.trading && analytics && (
        <section className="section-box home-section-box" aria-label="Trading Journal analytics">
          <SectionHead title="Trading Journal analytics"
            sub={`Selected from Trading → Analytics — PnL in ${analytics.base_currency || base}, closed trades only for quality figures.`}
            action={<button className="btn btn-ghost btn-sm" onClick={() => go('trading', 'analytics')}>Open Analytics</button>} />
          {(() => {
            const pnl = payloadNetPnlBase(analytics);
            const pnlBase = analytics.base_currency || base;
            const note = fxExcludedNote(pnl.fxMissing, pnl.excluded, pnlBase);
            return (
          <div className="dash-trading-stats kpi-cards">
            <Stat accent="trading" label={`Net PnL · ${pnlBase}`}
              value={pnl.value === null ? '—' : fmtMoney(pnl.value, pnlBase)}
              tone={toneOf(pnl.value)}
              sub={`${countLabel(analytics.closed_trades ?? 0, 'closed trade')} · ${analytics.open_trades ?? 0} open${note ? ` · ${note}` : ''}`} />
            <Stat accent="saving" label="Win rate" value={fmtPct(analytics.win_rate)} sub={`${countLabel(analytics.wins ?? 0, 'win')} · ${countLabel(analytics.losses ?? 0, 'loss', 'losses')}`} />
            <Stat accent="income" label="Profit factor" value={analytics.profit_factor == null ? '—' : Number(analytics.profit_factor).toFixed(2)} />
            <Stat accent="expense" label="Max drawdown"
              value={analytics.max_drawdown == null ? '—' : fmtMoney(-Math.abs(Number(analytics.max_drawdown) || 0), pnlBase)}
              tone={Number(analytics.max_drawdown) > 0 ? 'neg' : ''} />
          </div>
            );
          })()}
          {fxMissingOf(analytics).length > 0 && (
            <div className="alert alert-info fx-warning" role="alert" style={{ marginTop: 16 }}>
              <span><strong>Exchange rate missing for {fxMissingOf(analytics).join(', ')}.</strong>{' '}
                Trade PnL in those currencies is shown in its own currency in the journal and
                excluded from {analytics.base_currency || base} totals — never converted 1:1.
                Add a dated rate in Settings → Exchange rates.</span>
            </div>
          )}
          <HomeDetails id="home-trading-details">
          {homeTrading && (
            <>
              <div className="kpi-grid kpi-cards" style={{ marginTop: 16 }}>
                <Stat accent="trading" label="Average risk-to-reward"
                  value={homeTrading.averageRiskReward === null ? '—'
                    : `${homeTrading.averageRiskReward.toFixed(2)}R`}
                  sub="Planned RR of closed trades" />
                <Stat accent="saving" label="Expectancy per trade"
                  value={homeTrading.expectancy === null ? '—'
                    : fmtMoney(homeTrading.expectancy, homeTrading.baseCurrency || base)}
                  tone={toneOf(homeTrading.expectancy)}
                  sub="Net PnL divided by included closed trades" />
                <Stat accent="income" label="Average win"
                  value={homeTrading.averageWin === null ? '—'
                    : fmtMoney(homeTrading.averageWin, homeTrading.baseCurrency || base)}
                  tone="pos"
                  sub={homeTrading.grossProfit === null ? undefined
                    : `Gross profit ${fmtMoney(homeTrading.grossProfit, homeTrading.baseCurrency || base)}`} />
                <Stat accent="expense" label="Average loss"
                  value={homeTrading.averageLoss === null ? '—'
                    : fmtMoney(homeTrading.averageLoss, homeTrading.baseCurrency || base)}
                  tone="neg"
                  sub={homeTrading.grossLoss === null ? undefined
                    : `Gross loss ${fmtMoney(homeTrading.grossLoss, homeTrading.baseCurrency || base)}`} />
                {homeTrading.bestTrade && homeTrading.bestTrade.pnlBase !== null && (
                  <Stat accent="income" label="Best trade"
                    value={fmtMoney(homeTrading.bestTrade.pnlBase, homeTrading.baseCurrency || base)}
                    tone="pos" sub={homeTrading.bestTrade.instrument} />
                )}
                {homeTrading.worstTrade && homeTrading.worstTrade.pnlBase !== null && (
                  <Stat accent="expense" label="Worst trade"
                    value={fmtMoney(homeTrading.worstTrade.pnlBase, homeTrading.baseCurrency || base)}
                    tone="neg" sub={homeTrading.worstTrade.instrument} />
                )}
                <Stat label="Current streak" value={streakText(homeTrading.currentStreak)}
                  sub={(homeTrading.longestWinStreak !== null || homeTrading.longestLossStreak !== null)
                    ? `Longest win ${homeTrading.longestWinStreak ?? '—'} · longest loss ${homeTrading.longestLossStreak ?? '—'}`
                    : undefined} />
                {homeTrading.latestMonth && (
                  <Stat accent="trading" label={`Latest month · ${monthLabel(homeTrading.latestMonth.month)}`}
                    value={fmtMoney(homeTrading.latestMonth.netPnl, homeTrading.baseCurrency || base)}
                    tone={toneOf(homeTrading.latestMonth.netPnl)}
                    sub={homeTrading.latestMonth.trades === null ? 'Closed trades'
                      : countLabel(homeTrading.latestMonth.trades, 'closed trade')} />
                )}
              </div>
              {(homeTrading.byStrategy.length > 0 || homeTrading.byInstrument.length > 0
                || homeTrading.bySession.length > 0) && (
                <div className="dash-widgets home-breakdowns" style={{ marginTop: 16 }}>
                  {[['By strategy', homeTrading.byStrategy],
                    ['By instrument', homeTrading.byInstrument],
                    ['By session', homeTrading.bySession]]
                    .filter(([, rows]) => rows.length > 0)
                    .map(([title, rows]) => (
                      <div className="card" key={title}>
                        <h3>{title}</h3>
                        {rows.map((r) => (
                          <div className="list-item" key={r.name}>
                            <span>{title === 'By strategy' ? userText(r.name) : r.name}
                              {r.trades !== null && <span className="muted small"> · {countLabel(r.trades, 'trade')}</span>}
                              {r.winRate !== null && <span className="muted small"> · {fmtPct(r.winRate)} wins</span>}
                            </span>
                            <strong className={toneOf(r.netPnl)}>
                              {fmtMoney(r.netPnl, homeTrading.baseCurrency || base)}
                            </strong>
                          </div>
                        ))}
                      </div>
                    ))}
                </div>
              )}
            </>
          )}
          <div style={{ marginTop: 16 }}>
            <NetAreaChart
              rows={equity}
              base={analytics.base_currency || base}
              title="Equity curve (cumulative PnL)"
              sub="Cumulative profit and loss from closed trades."
              emptyTitle="No closed trades yet"
              emptyHint="Close a trade and your cumulative PnL curve will draw itself here."
              minPoints={1} valueName="Cumulative PnL" />
          </div>
          </HomeDetails>
        </section>
      )}
    </div>
  );
}
