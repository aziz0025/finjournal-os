import React, { useCallback, useEffect, useState } from 'react';
import { CashFlowChart, CompositionChart, DonutChart, NetAreaChart, ProgressRing, TrendArea } from '../components/charts.jsx';
import { directionLabel } from '../financeTypes.js';
import { api, describeError } from '../api.js';
import {
  clampPercent, convertToBase, countLabel, currentMonth, debtMagnitude, debtSplitLabel,
  equityChartRows, fmtHours, fmtMoney, fmtPct, fxExcludedNote, fxMissingOf, humanLabel,
  monthLabel, normalizeBreakdown, normalizeDebtRows, overallTotals,
  payloadNetPnlBase, statusChipClass, today,
} from '../utils.js';
import { Empty, ErrorBox, Icon, Loading, MonthPicker, Progress, SectionHead, Stat, toneOf } from '../components/ui.jsx';
import { SessionStrip } from './MarketClock.jsx';

const firstDefined = (...vals) => vals.find((v) => v !== undefined && v !== null);
const num = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));

export default function Dashboard({ user, modules, go }) {
  const [month, setMonth] = useState(currentMonth());
  const [summary, setSummary] = useState(null);
  const [analytics, setAnalytics] = useState(null);
  const [budgetOverview, setBudgetOverview] = useState(null);
  const [planOverview, setPlanOverview] = useState(null);
  const [workSummary, setWorkSummary] = useState(null);
  const [shoppingOverview, setShoppingOverview] = useState(null);
  const [rates, setRates] = useState([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const base = summary?.base_currency || user?.base_currency || 'EUR';

  const load = useCallback(async () => {
    setLoading(true); setError('');
    const jobs = [];
    if (modules.finance) {
      jobs.push(api(`/finance/summary?month=${month}`).then(setSummary).catch((e) => setError(describeError(e))));
      jobs.push(api('/exchange-rates').then((r) => setRates(Array.isArray(r) ? r : (r?.rates || []))).catch(() => setRates([])));
    }
    if (modules.trading) jobs.push(api('/trades/analytics').then(setAnalytics).catch((e) => setError((p) => p || describeError(e))));
    // v4 mini-widgets are best-effort: a missing/empty overview never breaks the dashboard.
    if (modules.budget) jobs.push(api(`/budgets/overview?month=${month}`).then(setBudgetOverview).catch(() => setBudgetOverview(null)));
    if (modules.planning) jobs.push(api(`/planning/overview?month=${month}`).then(setPlanOverview).catch(() => setPlanOverview(null)));
    if (modules.work) jobs.push(api(`/work/summary?month=${month}`).then(setWorkSummary).catch(() => setWorkSummary(null)));
    if (modules.shopping) jobs.push(api('/shopping/overview').then(setShoppingOverview).catch(() => setShoppingOverview(null)));
    try { await Promise.all(jobs); } finally { setLoading(false); }
  }, [month, modules.finance, modules.trading, modules.budget, modules.planning, modules.work, modules.shopping]);
  useEffect(() => { load(); }, [load]);

  // Dashboard is not Finance-filtered: it always shows overall
  // balances (opening included) from the explicit overall_* fields.
  const balances = summary?.overall_total_balance_by_currency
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
  const fxMissing = summary?.dashboard_fx_missing_currencies
    || fxMissingOf(summary);
  const debtTotal = summary ? debtMagnitude(summary) : undefined;
  const equity = equityChartRows(analytics?.equity_curve || []);
  // Composition shares only make sense in one currency: convert to base first,
  // dropping currencies with no rate (they are flagged in the warning above).
  const compositionRows = convertedBalances
    .filter((b) => b.baseAmount !== null)
    .map((b) => ({ name: b.currency, value: Math.abs(b.baseAmount), amount: Math.abs(b.baseAmount) }))
    .filter((r) => r.value > 0);
  // Prefer backend-converted composition when provided (values already in base).
  const compositionBase = (summary?.balance_composition || summary?.composition || [])
    .filter((r) => !fxMissing.includes(r.currency || r.name))
    .map((r) => ({ name: r.currency || r.name || '—', value: Math.abs(Number(r.amount_base ?? r.value ?? r.amount ?? 0)), amount: Math.abs(Number(r.amount_base ?? r.value ?? r.amount ?? 0)) }))
    .filter((r) => r.value > 0);

  const budgetRows = budgetOverview?.budgets || budgetOverview?.items || budgetOverview?.rows || [];
  // Overall (monthly/yearly) rows kept separate — never double-counted.
  const sumRows = (rows, plannedKeys, actualKeys) => rows.length
    ? overallTotals(rows.map((r) => ({
      kind: r.kind,
      planned: Number(firstDefined(...plannedKeys.map((k) => r[k]), 0)),
      actual: Number(firstDefined(...actualKeys.map((k) => r[k]), 0)),
    }))) : null;
  const budgetSums = sumRows(budgetOverview?.by_kind?.length ? budgetOverview.by_kind : budgetRows.filter((b) => !b.archived),
    ['planned', 'planned_base', 'planned_amount'], ['actual', 'actual_amount']);
  const budgetPlanned = num(firstDefined(budgetOverview?.total_planned, budgetOverview?.planned, budgetOverview?.totals?.planned)) ?? budgetSums?.planned ?? null;
  const budgetActual = num(firstDefined(budgetOverview?.total_actual, budgetOverview?.actual, budgetOverview?.totals?.actual)) ?? budgetSums?.actual ?? null;
  const planRows = planOverview?.plans || planOverview?.items || planOverview?.rows || [];
  const planSums = sumRows(planOverview?.by_kind?.length ? planOverview.by_kind : planRows.filter((pl) => !pl.archived),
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

  return (
    <div>
      <div className="page-head row">
        <div><h2>Dashboard</h2><p>{`Your money and trading at a glance — totals in ${base}.`}</p></div>
        <span className="spacer" />
        {modules.finance && <MonthPicker value={month} onChange={(v) => v && setMonth(v)} style={{ width: 'min(210px, 100%)' }} ariaLabel="Dashboard month" />}
      </div>

      <SessionStrip timezone={user?.timezone} />
      <div style={{ height: 16 }} />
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

      {!modules.finance && !modules.trading && !hasWidgets && !loading && (
        <div className="card"><Empty title="No modules enabled" hint="An administrator has not enabled finance or trading for your account yet." /></div>
      )}

      {modules.finance && summary && (
        <>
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
                    <polygon points={`0,${zeroY} ${pts} 150,${zeroY}`} fill="rgba(53,162,245,.14)" />
                    <line x1="0" x2="150" y1={zeroY} y2={zeroY} stroke="rgba(127,146,171,.4)" strokeDasharray="3 4" />
                    <polyline points={pts} fill="none" stroke="#35a2f5" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
                    <circle cx="150" cy={50 - ((vals[vals.length - 1] - min) / span) * 44} r="3" fill="#35a2f5" />
                  </svg>
                );
              })()}
            </div>
            <div className="hero-chips">
              <span className="hero-chip income"><i />Income {fmtMoney(summary.income, base)}</span>
              <span className="hero-chip expense"><i />Expenses {fmtMoney(summary.expense, base)}</span>
              <span className="hero-chip net"><i />Net {fmtMoney(summary.net, base)}</span>
              {(summary.saving ?? summary.savings ?? summary.saving_net) != null && (
                <span className="hero-chip saving"><i />Saving {fmtMoney(summary.saving ?? summary.savings ?? summary.saving_net, base)}</span>
              )}
            </div>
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
          </div>
          <SectionHead title={`Balances — total in ${base}`} sub="Each account keeps its own currency; the total converts everything into your base currency."
            action={<button className="btn btn-ghost btn-sm" onClick={() => go('finance')}>Open Finance</button>} />
          {balances.length || totalBase !== null ? (
            <>
              <div className="kpi-grid">
                {totalBase !== null && (
                  <Stat accent="saving" label={`Total balance · ${base}`} value={fmtMoney(totalBase, base)} tone={toneOf(totalBase)}
                    sub={fxMissing.length ? `Excludes unconverted ${fxMissing.join(', ')}` : 'All accounts converted to base currency'} />
                )}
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
                <div style={{ marginTop: 16 }}>
                  <DonutChart
                    rows={compositionBase.length ? compositionBase : compositionRows}
                    base={base}
                    title="Balance composition"
                    sub={`Share of your total balance by account currency, converted to ${base}.`}
                    emptyTitle="No balances to chart yet" />
                </div>
              )}
            </>
          ) : <div className="card"><Empty title="No accounts yet" hint="Add your first account, wallet or cash balance in Finance to see balances here." /></div>}

          <SectionHead title={`Cash flow — ${monthLabel(month)}`} sub={`All amounts in ${base}.`} />
          <div className="kpi-grid">
            <Stat accent="income" label="Income" value={fmtMoney(summary.income, base)} tone="pos" />
            <Stat accent="expense" label="Expenses" value={fmtMoney(summary.expense, base)} tone="neg" />
            <Stat accent="trading" label="Net" value={fmtMoney(summary.net, base)} tone={toneOf(summary.net)} />
            {(summary.saving ?? summary.savings ?? summary.saving_net) != null && (
              <Stat accent="saving" label="Saving movement" value={fmtMoney(summary.saving ?? summary.savings ?? summary.saving_net, base)}
                sub="Set aside — not an expense" />
            )}
            {debtTotal !== undefined && (
              <Stat accent="debt" label="Debt movement" value={fmtMoney(debtTotal, base)}
                sub={debtSplitLabel(summary, base) || 'Received + paid movement, shown positive'} />
            )}
          </div>
          <div className="dash-main-grid" style={{ marginTop: 16 }}>
            <CashFlowChart rows={normalizeDebtRows(summary.cashflow || [])} base={base} title="Income vs expenses" />
            <CompositionChart rows={normalizeDebtRows(summary.cashflow || [])} base={base}
              title="Money composition"
              sub="How each month is made up — saving and debt are positive movements, separate from income and expenses." />
          </div>
          {normalizeBreakdown(summary.spending_by_category || summary.category_spending || []).length > 0 && (
            <div className="card" style={{ marginTop: 16 }}>
              <h3>Spending by category — {monthLabel(month)}</h3>
              {normalizeBreakdown(summary.spending_by_category || summary.category_spending || []).slice(0, 8).map((c) => {
                const path = [c.raw?.type_name || c.type, c.raw?.subtype_name,
                  c.raw?.direction ? directionLabel(c.raw.direction) : null].filter(Boolean).join(' · ');
                return (
                  <div className="list-item" key={`${c.name}-${path}`}>
                    <span>{c.name}{path ? <span className="muted small"> · {path}</span> : null}</span>
                    <strong>{fmtMoney(Math.abs(c.value), base)}</strong>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {hasWidgets && (
        <>
          <SectionHead title="Budgets, planning, work & shopping" sub="This period at a glance." />
          <div className="dash-widgets">
            {modules.budget && budgetOverview && (
              <div className="card budget-card">
                <div className="row"><h3 style={{ margin: 0 }}>Budgets</h3><span className="spacer" />
                  <button className="btn btn-ghost btn-sm" onClick={() => go('budgets')}>Open</button></div>
                {budgetPlanned !== null ? (
                  <>
                    <div className="progress-ring-wrap" style={{ marginTop: 12 }}>
                      <ProgressRing value={budgetActual ?? 0} max={budgetPlanned} label="used" />
                    </div>
                    <p style={{ marginTop: 12 }}><strong>{fmtMoney(budgetActual ?? 0, base)}</strong>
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
                    <span>{b.name || b.category_name || humanLabel(b.kind, 'Budget')}
                      {b.status && <span className={`status-chip ${statusChipClass(b.status)}`} style={{ marginLeft: 8 }}>{humanLabel(b.status)}</span>}</span>
                    <strong>{fmtMoney(firstDefined(b.actual_amount, b.actual, 0), b.currency || base)}</strong>
                  </div>
                ))}
              </div>
            )}
            {modules.planning && planOverview && (
              <div className="card plan-card">
                <div className="row"><h3 style={{ margin: 0 }}>Planning</h3><span className="spacer" />
                  <button className="btn btn-ghost btn-sm" onClick={() => go('planning')}>Open</button></div>
                {planPlanned !== null ? (
                  <>
                    <p style={{ marginTop: 12 }}><strong>{fmtMoney(planActual ?? 0, base)}</strong>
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
                    <span>{pl.title || pl.name || humanLabel(pl.kind, 'Plan')}
                      {pl.status && <span className={`status-chip ${statusChipClass(pl.status)}`} style={{ marginLeft: 8 }}>{humanLabel(pl.status)}</span>}</span>
                    <strong>{fmtMoney(firstDefined(pl.planned_amount, pl.planned, 0), pl.currency || base)}</strong>
                  </div>
                ))}
              </div>
            )}
            {modules.work && workSummary && (
              <div className="card">
                <div className="row"><h3 style={{ margin: 0 }}>Work hours</h3><span className="spacer" />
                  <button className="btn btn-ghost btn-sm" onClick={() => go('work')}>Open</button></div>
                <p className="stat-value" style={{ marginTop: 12 }}>{workHours !== null ? fmtHours(workHours) : '—'}</p>
                <p className="muted small">
                  This month{workOvertime !== null ? ` · ${fmtHours(workOvertime)} overtime` : ''}
                  {(workSummary.month_totals?.work_days ?? workSummary.shifts_this_month) != null ? ` · ${countLabel(workSummary.month_totals?.work_days ?? workSummary.shifts_this_month, 'work day')}` : ''}
                </p>
              </div>
            )}
            {modules.shopping && shoppingOverview && (
              <div className="card">
                <div className="row"><h3 style={{ margin: 0 }}>Shopping</h3><span className="spacer" />
                  <button className="btn btn-ghost btn-sm" onClick={() => go('shopping')}>Open</button></div>
                <p className="stat-value" style={{ marginTop: 12 }}>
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
                {(shoppingOverview.open_lists || []).slice(0, 3).map((list) => (
                  <div className="list-item" key={list.id}>
                    <span>{list.name}</span>
                    <strong>{list.remaining_items} left</strong>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}

      {(() => {
        const trendRows = planOverview?.monthly || planOverview?.trend
          || budgetOverview?.monthly || budgetOverview?.trend || [];
        return trendRows.length > 1 ? (
          <div style={{ marginTop: 16 }}>
            <TrendArea rows={trendRows} base={base}
              title="Planned vs actual trend" sub="Your plan against reality, month by month." />
          </div>
        ) : null;
      })()}

      {modules.trading && analytics && (
        <>
          <SectionHead title="Trading performance" sub={`PnL in ${analytics.base_currency || base}.`}
            action={<button className="btn btn-ghost btn-sm" onClick={() => go('trading')}>Open Trading</button>} />
          {(() => {
            const pnl = payloadNetPnlBase(analytics);
            const pnlBase = analytics.base_currency || base;
            const note = fxExcludedNote(pnl.fxMissing, pnl.excluded, pnlBase);
            return (
          <div className="dash-trading-stats">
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
        </>
      )}
    </div>
  );
}
