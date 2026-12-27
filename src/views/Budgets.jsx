import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { isTargetKind, targetBarTone } from '../lib/planTone.js';
import { api, asList, describeError } from '../api.js';
import {
  adherenceDisplay, adherenceItems, convertedToBase, currentMonth, differenceLabel,
  fmtDate, fmtMoney, humanLabel, monthLabel, optionalId, optionalText,
  overallTotals, parseNumber, positiveAmountError, subtypeOptions,
} from '../utils.js';
import {
  CategorySelect, ConfirmDelete, CurrencySelect, Empty, ErrorBox, Field, Icon, Loading, Modal, MonthPicker, DateInput, Progress, Scrollable, SectionHead, Stat, useQuickAdd, NumericInput, useNotice } from '../components/ui.jsx';
import { BudgetBars, ProgressRing, TrendArea } from '../components/charts.jsx';
import { presetText, userText } from '../lib/userText.js';

export const BUDGET_KINDS = [
  { id: 'expense', label: 'Expense', icon: 'wallet', color: '#f26d85', hint: 'A spending limit to stay under.' },
  { id: 'income', label: 'Income', icon: 'budget', color: '#34c795', hint: 'Expected income to reach.' },
  { id: 'saving', label: 'Saving', icon: 'target', color: '#00cdc6', hint: 'Money to set aside.' },
  { id: 'investment', label: 'Investment', icon: 'analytics', color: '#a78bfa', hint: 'Money to invest.' },
  { id: 'debt_repayment', label: 'Debt repayment', icon: 'refresh', color: '#df8f20', hint: 'Repayments to make — shown as a positive amount.' },
  { id: 'trading', label: 'Trading', icon: 'trading', color: '#8ea3c0', hint: 'Trading capital with risk limits.' },
  { id: 'category', label: 'Category', icon: 'finance', color: '#38b2a5', hint: 'A limit for one category.' },
  { id: 'monthly', label: 'Monthly', icon: 'calendar', color: '#00cdc6', hint: 'An overall monthly budget.' },
  { id: 'yearly', label: 'Yearly', icon: 'reports', color: '#cbd5e1', hint: 'An overall yearly budget.' },
];
const kindOf = (id) => BUDGET_KINDS.find((k) => k.id === id) || { id, label: humanLabel(id, 'Budget'), icon: 'budget', color: '#94a3b8' };
const STATUS = {
  on_track: { label: 'On track', cls: 'status-on-track' },
  near_limit: { label: 'Near limit', cls: 'status-near' },
  exceeded: { label: 'Exceeded', cls: 'status-exceeded' },
  target_reached: { label: 'Target reached', cls: 'status-done' },
};
const statusOf = (b) => STATUS[b.status] || (Number(b.progress_percent) > 100
  ? STATUS.exceeded : Number(b.progress_percent) >= 85 ? STATUS.near_limit : STATUS.on_track);

const shiftMonth = (month, delta) => {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
const idOrNull = optionalId;
const numOrNull = (v) => (v === '' || v === null || v === undefined ? null : parseNumber(v));

function periodLabel(b) {
  if (b.period_type === 'year') return `Year ${b.year || ''}`.trim();
  if (b.period_type === 'custom') return `${fmtDate(b.start_date)} – ${fmtDate(b.end_date)}`;
  return monthLabel(b.month);
}

/** Only contract fields — never echo computed values back to the API. */
function budgetPayload(src) {
  return {
    kind: src.kind, name: optionalText(src.name).trim(), period_type: src.period_type || 'month',
    month: src.period_type === 'month' ? (src.month || null) : null,
    year: src.period_type === 'year' ? numOrNull(src.year) : null,
    start_date: src.period_type === 'custom' ? (src.start_date || null) : null,
    end_date: src.period_type === 'custom' ? (src.end_date || null) : null,
    planned_amount: parseNumber(src.planned_amount, 0), currency: src.currency,
    category_id: idOrNull(src.category_id), type_id: idOrNull(src.type_id),
    subtype_id: idOrNull(src.subtype_id), account_id: idOrNull(src.account_id),
    goal_id: idOrNull(src.goal_id), debt_id: idOrNull(src.debt_id),
    archived: !!src.archived, notes: optionalText(src.notes),
    capital_amount: src.kind === 'trading' ? numOrNull(src.capital_amount) : null,
    max_risk_percent: src.kind === 'trading' ? numOrNull(src.max_risk_percent) : null,
    daily_loss_limit: src.kind === 'trading' ? numOrNull(src.daily_loss_limit) : null,
    weekly_loss_limit: src.kind === 'trading' ? numOrNull(src.weekly_loss_limit) : null,
  };
}

async function loadPickers() {
  const get = async (paths) => {
    for (const p of paths) {
      try { return asList(await api(p)); } catch { /* try next */ }
    }
    return [];
  };
  const [categories, types, subtypes, accounts, goals, debts] = await Promise.all([
    get(['/categories']), get(['/finance/types', '/types']), get(['/finance/subtypes', '/subtypes']),
    get(['/accounts']), get(['/goals']), get(['/debts']),
  ]);
  return { categories, types, subtypes, accounts, goals, debts };
}

export default function Budgets({ user }) {
  const base = user?.base_currency || 'EUR';
  const [month, setMonth] = useState(currentMonth());
  const [overview, setOverview] = useState(null);
  const [pickers, setPickers] = useState({ categories: [], types: [], subtypes: [], accounts: [], goals: [], debts: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useNotice();
  const [editing, setEditing] = useState(undefined); // undefined=closed, null=new, object=edit
  useQuickAdd('budget', () => setEditing(null));
  const [deleting, setDeleting] = useState(null);
  const [busy, setBusy] = useState(false);
  const [kindFilter, setKindFilter] = useState('all');
  const [showArchived, setShowArchived] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      setOverview(await api(`/budgets/overview?month=${month}`));
    } catch (e) {
      try {
        const list = asList(await api(`/budgets?month=${month}`));
        setOverview({ month, base_currency: base, budgets: list, by_kind: [], trend: [], alerts: [] });
      } catch { setError(describeError(e)); setOverview(null); }
    } finally { setLoading(false); }
  }, [month, base]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { loadPickers().then(setPickers); }, []);

  const budgets = overview?.budgets || [];
  const byKind = overview?.by_kind || [];
  const visible = budgets.filter((b) => (showArchived || !b.archived)
    && (kindFilter === 'all' || b.kind === kindFilter));
  const kindsPresent = BUDGET_KINDS.filter((k) => budgets.some((b) => b.kind === k.id && (showArchived || !b.archived)));

  // Overall (monthly/yearly) budgets already cover the detail budgets:
  // totals exclude them (no double-count) and they are shown apart.
  const totals = useMemo(() => overallTotals(
    byKind.length ? byKind : budgets.filter((b) => !b.archived).map((b) => ({
      kind: b.kind,
      planned: Number(b.planned_base ?? b.planned_amount ?? 0),
      actual: Number(b.actual_amount ?? 0),
    }))), [byKind, budgets]);
  const adherence = adherenceItems(overview?.adherence, budgets);

  const alerts = useMemo(() => {
    const seen = new Set(); const out = [];
    const push = (a, fallbackLevel) => {
      const message = typeof a === 'string' ? a : a?.message;
      if (!message || seen.has(message)) return;
      seen.add(message);
      out.push({ message, level: (typeof a === 'object' && a?.level) || fallbackLevel || 'info' });
    };
    (overview?.alerts || []).forEach((a) => push(a));
    budgets.forEach((b) => (b.alerts || []).forEach((a) => push(a, b.status === 'exceeded' ? 'danger' : 'warning')));
    return out;
  }, [overview, budgets]);

  const fxMissing = overview?.fx_missing_currencies || [];
  const exceededCount = budgets.filter((b) => !b.archived && statusOf(b).cls === 'status-exceeded').length;

  async function act(fn, okMessage, { rethrow = false } = {}) {
    setBusy(true); setError('');
    try { const r = await fn(); if (okMessage) setNotice(typeof okMessage === 'function' ? okMessage(r) : okMessage); await load(); }
    catch (e) { if (rethrow) throw e; setError(describeError(e)); } finally { setBusy(false); }
    }
  const copyPrevious = () => {
    const from = shiftMonth(month, -1);
    act(() => api('/budgets/copy', { method: 'POST', body: { from_month: from, to_month: month } }),
      (r) => {
        const n = r?.copied ?? r?.created ?? r?.count;
        return n != null ? `Copied ${n} budget${Number(n) === 1 ? '' : 's'} from ${monthLabel(from)}.` : `Budgets copied from ${monthLabel(from)}.`;
      });
  };
  const toggleArchive = (b) => act(
    () => api(`/budgets/${b.id}`, { method: 'PUT', body: budgetPayload({ ...b, archived: !b.archived }) }),
    b.archived ? `“${userText(b.name)}” restored.` : `“${userText(b.name)}” archived.`,
  );

  const nameOf = (list, id) => list.find((x) => String(x.id) === String(id))?.name;

  return (
    <div>
      <div className="page-head row">
        <div>
          <h2>Budgets</h2>
          <p>Expense, income, saving, investment, debt, trading, category, monthly and yearly budgets — planned against actual, in {base}.</p>
        </div>
        <span className="spacer" />
        <div className="month-nav no-print" title={monthLabel(month)}>
          <button className="icon-btn" aria-label="Previous month" onClick={() => setMonth(shiftMonth(month, -1))}><Icon name="chevronLeft" size={18} /></button>
          <MonthPicker value={month} onChange={(v) => v && setMonth(v)} ariaLabel="Budget month" className="month-picker-wide" />
          <button className="icon-btn" aria-label="Next month" onClick={() => setMonth(shiftMonth(month, 1))}><Icon name="chevronRight" size={18} /></button>
          {month !== currentMonth() && <button className="btn btn-ghost btn-sm" onClick={() => setMonth(currentMonth())}>This month</button>}
        </div>
      </div>

      <ErrorBox message={error} onRetry={load} />
      {notice && (
        <div className="alert alert-ok" role="status"><span>{notice}</span>
          <button className="btn btn-ghost btn-sm" onClick={() => setNotice('')}>Dismiss</button></div>
      )}
      {fxMissing.length > 0 && (
        <div className="alert alert-warn alert-borderless" role="alert">
          <span><strong>Exchange rate missing</strong> for {fxMissing.join(', ')} — those budgets cannot be converted to {base} yet.
            Add a dated exchange rate in Settings so totals are exact.</span>
        </div>
      )}
      {alerts.length > 0 && (
        <div className="alert-stack" role="alert">
          {alerts.slice(0, 5).map((a, i) => (
            <div key={i} className={`alert ${a.level === 'danger' || a.level === 'error' ? 'alert-error' : a.level === 'warning' ? 'alert-warn alert-borderless' : 'alert-info'}`}>
              <span>{a.message}</span>
            </div>
          ))}
          {alerts.length > 5 && <p className="muted small">…and {alerts.length - 5} more alert{alerts.length - 5 === 1 ? '' : 's'} on the budget cards below.</p>}
        </div>
      )}

      <div className="row no-print" style={{ marginBottom: 20 }}>
        <button className="btn btn-gold" onClick={() => setEditing(null)}><Icon name="plus" size={16} />New budget</button>
        <button className="btn" disabled={busy} onClick={copyPrevious}>
          <Icon name="refresh" size={16} />Copy from {monthLabel(shiftMonth(month, -1))}
        </button>
        <span className="spacer" />
        <label className="check-row">
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Show archived
        </label>
      </div>

      {loading ? <Loading label="Loading budgets…" /> : !overview ? null : (
        <section className="section-box page-section-box" aria-label="Budgets">
          <div className="kpi-grid kpi-cards">
            <div className="card stat kpi-card kpi-ring-card">
              <div className="kpi-ring-text">
                <p className="stat-label">Overall progress · {monthLabel(month)}</p>
                <p className="stat-value">{`${Math.round(totals.progress)}%`}</p>
                <p className="muted small stat-sub">{fmtMoney(totals.actual, base)} of {fmtMoney(totals.planned, base)} planned</p>
              </div>
              <div className="kpi-ring-side">
                <ProgressRing percent={totals.progress} size={82} sub="of plan" />
                <span className="kpi-ring-caption">of plan</span>
              </div>
            </div>
            <Stat label="Total planned" value={fmtMoney(totals.planned, base)}
              sub={totals.overall ? 'Detail budgets only — overall budget shown separately below' : 'Across all active budgets shown'} />
            <Stat label="Total actual" value={fmtMoney(totals.actual, base)}
              tone={totals.actual > totals.planned && totals.planned > 0 ? 'neg' : ''}
              sub={`${exceededCount ? `${exceededCount} budget${exceededCount === 1 ? '' : 's'} exceeded` : 'No budget exceeded'}${totals.overall ? ` · overall budget actual ${fmtMoney(totals.overall.actual, base)} of ${fmtMoney(totals.overall.planned, base)} (separate, not added)` : ''}`} />
            <Stat label="Remaining" value={fmtMoney(totals.remaining, base)}
              tone={totals.remaining < 0 ? 'neg' : 'pos'}
              sub={differenceLabel(-totals.remaining, { ahead: 'Over plan overall', behind: 'Still available against plan', exact: 'Exactly on plan' })} />
          </div>

          {!(adherence.best || adherence.worst) && budgets.length > 0 && (
            <div className="card adherence-empty-panel" style={{ marginTop: 16 }}>
              <h3>Adherence</h3>
              <Empty icon="budget" title="No adherence data yet"
                hint="Record activity against your budgets and adherence will appear here." />
            </div>
          )}
          {(adherence.best || adherence.worst) && (
            <div className="card" style={{ marginTop: 16 }}>
              <h3>Adherence</h3>
              {[['Best', adherence.best, 'status-done'],
                ['Needs attention', adherence.worst, 'status-exceeded']]
                .filter(([, item]) => item).map(([label, item, tone]) => {
                  const d = adherenceDisplay(item, base);
                  return (
                    <div className="adherence-row" key={label}>
                      <span className={`status-chip ${tone}`}>{label}</span>
                      <div className="adherence-main">
                        <strong>{userText(d.name)}</strong>
                        <span className="muted small">{[d.kind, d.amountsLabel].filter(Boolean).join(' · ')}</span>
                      </div>
                      <strong>{d.percentLabel}</strong>
                    </div>
                  );
                })}
            </div>
          )}
          <div className="grid grid-2" style={{ marginTop: 16 }}>
            <BudgetBars base={base} title={`By budget kind · ${monthLabel(month)}`}
              rows={byKind.map((r) => ({ ...r, label: kindOf(r.kind).label }))}
              emptyHint="Create a budget for this month and progress by kind will chart here." />
            <TrendArea base={base} rows={overview.trend || []} title="Budget trend"
              sub="Planned against actual, one kind at a time." />
          </div>

          {kindsPresent.length > 1 && (
            <Scrollable className="no-print" innerClassName="tabs" role="tablist" label="Filter by kind" style={{ marginTop: 24 }}>
              <button role="tab" aria-selected={kindFilter === 'all'} className={kindFilter === 'all' ? 'active' : ''} onClick={() => setKindFilter('all')}>All kinds</button>
              {kindsPresent.map((k) => (
                <button key={k.id} role="tab" aria-selected={kindFilter === k.id}
                  className={kindFilter === k.id ? 'active' : ''} onClick={() => setKindFilter(k.id)}>{k.label}</button>
              ))}
            </Scrollable>
          )}

          {!visible.length ? (
            <div className="card" style={{ marginTop: 20 }}>
              <Empty icon="budget" title={budgets.length ? 'No budgets match this filter' : `No budgets for ${monthLabel(month)} yet`}
                hint={budgets.length ? 'Try another kind, or show archived budgets.' : 'Create your first budget, or copy last month’s budgets with one click.'} />
              {!budgets.length && (
                <div className="row" style={{ justifyContent: 'center' }}>
                  <button className="btn btn-gold" onClick={() => setEditing(null)}><Icon name="plus" size={16} />New budget</button>
                  <button className="btn" disabled={busy} onClick={copyPrevious}>Copy from {monthLabel(shiftMonth(month, -1))}</button>
                </div>
              )}
            </div>
          ) : BUDGET_KINDS.filter((k) => visible.some((b) => b.kind === k.id)).map((kind) => (
            <React.Fragment key={kind.id}>
              <SectionHead title={`${kind.label} budgets`} sub={kind.hint} />
              <div className="grid grid-3 plan-card-grid plan-card-grid-equal">
                {visible.filter((b) => b.kind === kind.id).map((b) => {
                  const st = statusOf(b);
                  const pct = Number(b.progress_percent ?? (Number(b.planned_base || b.planned_amount) > 0
                    ? (Number(b.actual_amount || 0) / Number(b.planned_base || b.planned_amount)) * 100 : 0));
                  const remaining = b.remaining !== undefined && b.remaining !== null
                    ? Number(b.remaining) : Number(b.planned_base ?? b.planned_amount ?? 0) - Number(b.actual_amount || 0);
                  const meta = [
                    periodLabel(b),
                    b.category_name || nameOf(pickers.categories, b.category_id),
                    nameOf(pickers.accounts, b.account_id),
                    b.goal_id ? `Goal: ${nameOf(pickers.goals, b.goal_id) || 'linked'}` : null,
                    b.debt_id ? `Debt: ${nameOf(pickers.debts, b.debt_id) || 'linked'}` : null,
                  ].filter(Boolean).join(' · ');
                  return (
                    <article className={`card budget-card plan-card-equal ${b.archived ? 'is-archived' : ''}`} key={b.id}>
                      <div className="archived-content plan-card-content">
                      <div className="plan-card-top">
                        <span className="plan-kind-icon plan-kind-icon-colored" style={{ '--kind-color': kind.color }}><Icon name={kind.icon} size={18} /></span>
                        <div className="plan-card-title">
                          <strong>{userText(b.name)}</strong>
                          <span className="muted small">{meta}</span>
                        </div>
                        <ProgressRing percent={pct} size={68} stroke={8}
                          tone={st.cls === 'status-exceeded' ? 'over' : st.cls === 'status-near' ? 'near' : st.cls === 'status-done' ? 'done' : undefined} />
                      </div>
                      <div className="row" style={{ gap: 8 }}>
                        <span className={`status-chip ${st.cls}`}>{st.label}</span>
                        <span className="badge kind-badge" style={{ '--kind-color': kind.color }}>{kind.label}</span>
                        {b.archived && <span className="badge badge-archived">Archived</span>}
                      </div>
                      <div className="plan-figures kpi-cards">
                        <div><span>Planned</span><strong>{fmtMoney(b.planned_amount, b.currency || base)}</strong>
                          {b.currency && b.currency !== base && (() => {
                            const conv = convertedToBase({
                              amount: b.planned_amount, currency: b.currency, base,
                              provided: b.planned_base, missingCurrencies: fxMissing,
                            });
                            return conv !== null
                              ? <small className="muted">≈ {fmtMoney(conv, base)}</small>
                              : <small><span className="badge badge-pending fx-warning">no {b.currency} rate — excluded from {base} totals</span></small>;
                          })()}</div>
                        <div><span>Actual</span><strong>{fmtMoney(b.actual_amount, base)}</strong></div>
                        <div><span>{remaining < 0 ? 'Over by' : 'Remaining'}</span>
                          <strong className={isTargetKind(b.kind) ? (remaining <= 0 ? 'pos' : '') : remaining < 0 ? 'neg' : 'pos'}>{fmtMoney(Math.abs(remaining), base)}</strong></div>
                      </div>
                      <Progress value={pct} max={100} tone={targetBarTone(b.kind, pct)} />
                      {b.kind === 'trading' && (b.capital_amount != null || b.max_risk_percent != null
                        || b.daily_loss_limit != null || b.weekly_loss_limit != null) && (
                        <div className="risk-grid kpi-cards">
                          {b.capital_amount != null && <span>Capital<strong>{fmtMoney(b.capital_amount, b.currency || base)}</strong></span>}
                          {b.max_risk_percent != null && <span>Max risk<strong>{Number(b.max_risk_percent)}%</strong></span>}
                          {b.daily_loss_limit != null && <span>Daily loss limit<strong>{fmtMoney(b.daily_loss_limit, b.currency || base)}</strong></span>}
                          {b.weekly_loss_limit != null && <span>Weekly loss limit<strong>{fmtMoney(b.weekly_loss_limit, b.currency || base)}</strong></span>}
                        </div>
                      )}
                      {(b.alerts || []).map((a, i) => (
                        <p key={i} className="plan-alert plan-alert-borderless">{typeof a === 'string' ? a : a.message}</p>
                      ))}
                      {b.notes && <p className="muted small plan-notes">{userText(b.notes)}</p>}
                      </div>
                      <div className="plan-card-actions no-print">
                        <button className="btn btn-ghost btn-sm" onClick={() => setEditing(b)}>Edit</button>
                        <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => toggleArchive(b)}>
                          {b.archived ? 'Restore' : 'Archive'}
                        </button>
                        <span className="spacer" />
                        <button className="btn btn-ghost btn-sm danger-text" onClick={() => setDeleting(b)}>Delete</button>
                      </div>
                    </article>
                  );
                })}
              </div>
            </React.Fragment>
          ))}
        </section>
      )}

      {editing !== undefined && (
        <BudgetForm item={editing} month={month} base={base} pickers={pickers}
          onClose={() => setEditing(undefined)}
          onSaved={() => { setEditing(undefined); setNotice(editing ? 'Budget saved.' : 'Budget created.'); load(); }} />
      )}
      {deleting && (
        <ConfirmDelete name={userText(deleting.name)} busy={busy}
          onCancel={() => setDeleting(null)}
          onConfirm={() => act(() => api(`/budgets/${deleting.id}`, { method: 'DELETE' }), `“${userText(deleting.name)}” deleted.`, { rethrow: true })
            .then(() => setDeleting(null))} />
      )}
    </div>
  );
}

function BudgetForm({ item, month, base, pickers, onClose, onSaved }) {
  const [form, setForm] = useState(() => ({
    kind: 'expense', name: '', period_type: 'month', month, year: Number(month.slice(0, 4)),
    start_date: '', end_date: '', planned_amount: '', currency: base,
    category_id: '', type_id: '', subtype_id: '', account_id: '', goal_id: '', debt_id: '',
    archived: false, notes: '', capital_amount: '', max_risk_percent: '',
    daily_loss_limit: '', weekly_loss_limit: '', ...(item || {}),
  }));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e?.target ? (e.target.type === 'checkbox' ? e.target.checked : e.target.value) : e });
  const kind = kindOf(form.kind);
  // Deduped, type-qualified labels: Fixed/Variable exist under
  // both Income and Saving and must not appear as bare duplicates.
  const subtypes = subtypeOptions(
    pickers.subtypes.filter((s) => !form.type_id || String(s.type_id) === String(form.type_id)),
    pickers.types);

  async function submit(e) {
    e.preventDefault(); setError('');
    if (!form.name.trim()) return setError('Give the budget a name.');
    if (form.kind === 'category' && !form.category_id) return setError('Choose the category this budget covers.');
    if (form.period_type === 'custom' && (!form.start_date || !form.end_date)) return setError('Choose a start and end date for the custom period.');
    if (form.period_type === 'custom' && form.start_date > form.end_date) return setError('The start date must be before the end date.');
    const amountError = positiveAmountError(form.planned_amount, 'planned amount');
    if (amountError) return setError(amountError);
    setBusy(true);
    try {
      const body = budgetPayload(form);
      await api(item ? `/budgets/${item.id}` : '/budgets', { method: item ? 'PUT' : 'POST', body });
      onSaved();
    } catch (err) { setError(describeError(err)); } finally { setBusy(false); }
  }

  const picker = (label, key, list, placeholder, required, onChange) => (
    <Field label={label}>
      <select value={form[key] ?? ''} onChange={onChange || set(key)} required={required}>
        <option value="">{placeholder}</option>
        {list.filter((x) => !x.archived || String(x.id) === String(form[key]))
          .map((x) => <option key={x.id} value={x.id}>{/account|goal|debt/.test(key) ? userText(x.name) : presetText(x.label || x.name)}{x.currency ? ` (${x.currency})` : ''}</option>)}
      </select>
    </Field>
  );

  return (
    <Modal wide title={item ? `Edit budget — ${userText(item.name)}` : 'New budget'} onClose={onClose} dismissible={!busy}>
      <form onSubmit={submit}>
        <ErrorBox message={error} />
        <div className="form-grid budget-form-grid">
          <Field label="Name" span>
            <input required value={form.name} onChange={set('name')} placeholder="e.g. Groceries, Salary, Emergency saving" />
          </Field>
          <Field label="Budget kind">
            <select value={form.kind} onChange={set('kind')}>
              {BUDGET_KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
            </select>
          </Field>
          <Field label="Period">
            <div className="segmented period-segmented" role="group" aria-label="Period type">
              {[['month', 'Month'], ['year', 'Year'], ['custom', 'Custom']].map(([id, label]) => (
                <button type="button" key={id} className={form.period_type === id ? 'active' : ''}
                  onClick={() => setForm({ ...form, period_type: id })}>{label}</button>
              ))}
            </div>
          </Field>
          {form.period_type === 'month' && (
            <Field label="Month"><MonthPicker required value={form.month || ''} onChange={(v) => set('month')(v)} ariaLabel="Month" /></Field>
          )}
          {form.period_type === 'year' && (
            <Field label="Year"><NumericInput integer required min="2000" max="2100" value={form.year || ''} onChange={set('year')} /></Field>
          )}
          {form.period_type === 'custom' && (<>
            <Field label="Start date"><DateInput required value={form.start_date || ''} max={form.end_date || undefined} ariaLabel="Start date" onChange={set('start_date')} /></Field>
            <Field label="End date"><DateInput required value={form.end_date || ''} min={form.start_date || undefined} ariaLabel="End date" onChange={set('end_date')} /></Field>
          </>)}
          <Field label={form.kind === 'trading' ? 'Planned amount (target / limit)' : 'Planned amount'}>
            <NumericInput required min="0" value={form.planned_amount} onChange={set('planned_amount')} placeholder="0.00" />
          </Field>
          <Field label="Currency">
            <CurrencySelect value={form.currency || base} onChange={(v) => setForm({ ...form, currency: v })} />
          </Field>
          <Field label={form.kind === 'category' ? 'Category (required)' : 'Category (optional)'}>
            <CategorySelect value={form.category_id} categories={pickers.categories}
              types={pickers.types} subtypes={pickers.subtypes}
              placeholder="Any category" required={form.kind === 'category'}
              onChange={(v) => {
                const cat = pickers.categories.find((c) => String(c.id) === String(v));
                const sub = pickers.subtypes.find((x) => String(x.id) === String(cat?.subtype_id));
                setForm({
                  ...form, category_id: v,
                  ...(cat ? {
                    subtype_id: cat.subtype_id ?? form.subtype_id,
                    type_id: cat.type_id ?? sub?.type_id ?? form.type_id,
                  } : {}),
                });
              }} />
          </Field>
          {picker('Type (optional)', 'type_id', pickers.types, 'Any type', false, (e) => setForm({ ...form, type_id: e.target.value, subtype_id: '', category_id: '' }))}
          {picker('Subtype (optional)', 'subtype_id', subtypes, 'Any subtype', false, (e) => {
            const cat = pickers.categories.find((c) => String(c.id) === String(form.category_id));
            setForm({
              ...form, subtype_id: e.target.value,
              category_id: cat && cat.subtype_id != null
                && String(cat.subtype_id) !== String(e.target.value) ? '' : form.category_id,
            });
          })}
          {picker('Account (optional)', 'account_id', pickers.accounts, 'Any account')}
          {(form.kind === 'saving' || form.kind === 'investment') && picker('Savings goal (optional)', 'goal_id', pickers.goals, 'No goal linked')}
          {form.kind === 'debt_repayment' && picker('Debt (optional)', 'debt_id', pickers.debts, 'No debt linked')}
          {form.kind === 'trading' && (<>
            <Field label="Trading capital"><NumericInput min="0" value={form.capital_amount ?? ''} onChange={set('capital_amount')} placeholder="0.00" /></Field>
            <Field label="Max risk per trade (%)"><NumericInput min="0" max="100" value={form.max_risk_percent ?? ''} onChange={set('max_risk_percent')} placeholder="e.g. 1" /></Field>
            <Field label="Daily loss limit"><NumericInput min="0" value={form.daily_loss_limit ?? ''} onChange={set('daily_loss_limit')} placeholder="0.00" /></Field>
            <Field label="Weekly loss limit"><NumericInput min="0" value={form.weekly_loss_limit ?? ''} onChange={set('weekly_loss_limit')} placeholder="0.00" /></Field>
          </>)}
          <Field label="Notes" span>
            <textarea value={form.notes || ''} onChange={set('notes')} placeholder={kind.hint} />
          </Field>
          {item && (
            <label className="check-row field-span archived-check-row">
              <input type="checkbox" checked={!!form.archived} onChange={set('archived')} /> Archived (hidden from active budgets)
            </label>
          )}
        </div>
        <div className="form-actions">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>Cancel</button>
          <button className="btn btn-gold" disabled={busy}>{busy ? 'Saving…' : item ? 'Save budget' : 'Create budget'}</button>
        </div>
      </form>
    </Modal>
  );
}
