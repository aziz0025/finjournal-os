import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api, asList, describeError } from '../api.js';
import {
  adherenceDisplay, adherenceItems, convertedToBase, countLabel, currentMonth,
  differenceLabel, fmtDate, fmtMoney, fmtSignedMoney, humanLabel, monthLabel,
  optionalId, optionalText, overallTotals, parseNumber, positiveAmountError,
  subtypeOptions,
} from '../utils.js';
import {
  CategorySelect, ConfirmDelete, CurrencySelect, Empty, ErrorBox, Field, Icon, Loading, Modal, MonthPicker, DateInput, Progress, Scrollable, SectionHead, Stat, useQuickAdd, NumericInput, useNotice } from '../components/ui.jsx';
import { PlannedActualChart, ProgressRing, TrendArea, VarianceChart } from '../components/charts.jsx';
import { typeColor } from '../financeTypes.js';
import { descriptionText, presetText, userText } from '../lib/userText.js';

export const PLAN_KINDS = [
  { id: 'income', label: 'Income', icon: 'budget', color: '#34c795', hint: 'Income you expect to receive.' },
  { id: 'expense', label: 'Expense', icon: 'wallet', color: '#f26d85', hint: 'Spending you plan for.' },
  { id: 'saving', label: 'Saving', icon: 'target', color: '#00cdc6', hint: 'Money you will set aside.' },
  { id: 'investment', label: 'Investment', icon: 'analytics', color: '#94a3b8', hint: 'Money you will invest.' },
  { id: 'debt', label: 'Debt', icon: 'refresh', color: '#df8f20', hint: 'Debt paid or received — always a positive amount.' },
  { id: 'trading', label: 'Trading', icon: 'trading', color: '#8ea3c0', hint: 'Trading result you aim for.' },
  { id: 'monthly', label: 'Monthly', icon: 'calendar', color: '#00cdc6', hint: 'An overall monthly plan.' },
  { id: 'yearly', label: 'Yearly', icon: 'reports', color: '#cbd5e1', hint: 'An overall yearly plan.' },
];
const kindOf = (id) => PLAN_KINDS.find((k) => k.id === id) || { id, label: humanLabel(id, 'Plan'), icon: 'planning', color: '#94a3b8' };
const STATUS = {
  planned: { label: 'Planned', cls: 'status-planned' },
  in_progress: { label: 'In progress', cls: 'status-progress' },
  achieved: { label: 'Achieved', cls: 'status-done' },
  exceeded: { label: 'Exceeded', cls: 'status-exceeded' },
  missed: { label: 'Missed', cls: 'status-missed' },
};
const statusOf = (p) => STATUS[p.status] || STATUS.planned;

const shiftMonth = (month, delta) => {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
const idOrNull = optionalId;
const signed = (v, base) => `${Number(v) > 0 ? '+' : Number(v) < 0 ? '−' : ''}${fmtMoney(Math.abs(Number(v || 0)), base)}`;

function periodLabel(p) {
  if (p.period_type === 'year') return `Year ${p.year || ''}`.trim();
  if (p.period_type === 'custom') return `${fmtDate(p.start_date)} – ${fmtDate(p.end_date)}`;
  return monthLabel(p.month);
}
function planPayload(src) {
  return {
    kind: src.kind, title: optionalText(src.title).trim(), period_type: src.period_type || 'month',
    month: src.period_type === 'month' ? (src.month || null) : null,
    year: src.period_type === 'year' ? (src.year === '' || src.year == null ? null : Number(src.year)) : null,
    start_date: src.period_type === 'custom' ? (src.start_date || null) : null,
    end_date: src.period_type === 'custom' ? (src.end_date || null) : null,
    planned_amount: parseNumber(src.planned_amount, 0), currency: src.currency,
    type_id: idOrNull(src.type_id), subtype_id: idOrNull(src.subtype_id),
    category_id: idOrNull(src.category_id), account_id: idOrNull(src.account_id),
    notes: optionalText(src.notes), archived: !!src.archived,
  };
}
async function loadPickers() {
  const get = async (paths) => {
    for (const p of paths) {
      try { return asList(await api(p)); } catch { /* try next */ }
    }
    return [];
  };
  const [categories, types, subtypes, accounts] = await Promise.all([
    get(['/categories']), get(['/finance/types', '/types']),
    get(['/finance/subtypes', '/subtypes']), get(['/accounts']),
  ]);
  return { categories, types, subtypes, accounts };
}

export default function Planning({ user }) {
  const base = user?.base_currency || 'EUR';
  const [month, setMonth] = useState(currentMonth());
  const [overview, setOverview] = useState(null);
  const [pickers, setPickers] = useState({ categories: [], types: [], subtypes: [], accounts: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useNotice();
  const [editing, setEditing] = useState(undefined);
  useQuickAdd('plan', () => setEditing(null));
  const [deleting, setDeleting] = useState(null);
  const [linking, setLinking] = useState(null);
  const [busy, setBusy] = useState(false);
  const [kindFilter, setKindFilter] = useState('all');
  const [showArchived, setShowArchived] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      setOverview(await api(`/planning/overview?month=${month}`));
    } catch (e) {
      try {
        const list = asList(await api(`/planning/plans?month=${month}`));
        setOverview({ month, base_currency: base, plans: list, by_kind: [], trend: [], adherence: {} });
      } catch { setError(describeError(e)); setOverview(null); }
    } finally { setLoading(false); }
  }, [month, base]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { loadPickers().then(setPickers); }, []);

  const plans = overview?.plans || [];
  const byKind = overview?.by_kind || [];
  const visible = plans.filter((p) => (showArchived || !p.archived)
    && (kindFilter === 'all' || p.kind === kindFilter));
  const kindsPresent = PLAN_KINDS.filter((k) => plans.some((p) => p.kind === k.id && (showArchived || !p.archived)));

  // Overall (monthly/yearly) plans already cover the detail plans:
  // totals exclude them (no double-count) and they are shown apart.
  const totals = useMemo(() => overallTotals(
    byKind.length ? byKind : plans.filter((p) => !p.archived).map((p) => ({
      kind: p.kind,
      planned: Number(p.planned_base ?? p.planned_amount ?? 0),
      actual: Number(p.actual_amount || 0),
    }))), [byKind, plans]);

  const adherence = adherenceItems(overview?.adherence, plans);
  const fxMissing = overview?.fx_missing_currencies || [];
  const achievedCount = plans.filter((p) => !p.archived && ['achieved', 'exceeded'].includes(p.status)).length;

  async function act(fn, okMessage, { rethrow = false } = {}) {
    setBusy(true); setError('');
    try { const r = await fn(); if (okMessage) setNotice(typeof okMessage === 'function' ? okMessage(r) : okMessage); await load(); }
    catch (e) { if (rethrow) throw e; setError(describeError(e)); } finally { setBusy(false); }
    }
  const copyNext = () => {
    const to = shiftMonth(month, 1);
    act(() => api('/planning/plans/copy', { method: 'POST', body: { from_month: month, to_month: to } }),
      (r) => {
        const n = r?.copied ?? r?.created ?? r?.count;
        return n != null
          ? `Copied ${n} plan${Number(n) === 1 ? '' : 's'} to ${monthLabel(to)}. Use the month selector to view them.`
          : `Plans copied to ${monthLabel(to)}. Use the month selector to view them.`;
      });
  };
  const toggleArchive = (p) => act(
    () => api(`/planning/plans/${p.id}`, { method: 'PUT', body: planPayload({ ...p, archived: !p.archived }) }),
    p.archived ? `“${userText(p.title)}” restored.` : `“${userText(p.title)}” archived.`,
  );
  const nameOf = (list, id) => list.find((x) => String(x.id) === String(id))?.name;
  const adherenceCard = (label, item, tone) => {
    const d = adherenceDisplay(item, base);
    if (!d) return null;
    return (
      <div className="adherence-row">
        <span className={`status-chip ${tone}`}>{label}</span>
        <div className="adherence-main">
          <strong>{userText(d.name)}</strong>
          <span className="muted small">
            {[d.kind, d.amountsLabel].filter(Boolean).join(' · ')}
          </span>
        </div>
        <strong className={tone === 'status-done' ? 'pos' : 'neg'}>{d.percentLabel}</strong>
      </div>
    );
  };

  return (
    <div>
      <div className="page-head row">
        <div>
          <h2>Planning</h2>
          <p>Plan income, expenses, saving, investment, debt and trading — then see planned against actual, in {base}.</p>
        </div>
        <span className="spacer" />
        <div className="month-nav no-print" title={monthLabel(month)}>
          <button className="icon-btn" aria-label="Previous month" onClick={() => setMonth(shiftMonth(month, -1))}><Icon name="chevronLeft" size={18} /></button>
          <MonthPicker value={month} onChange={(v) => v && setMonth(v)} ariaLabel="Planning month" className="month-picker-wide" />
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
          <span><strong>Exchange rate missing</strong> for {fxMissing.join(', ')} — those plans cannot be converted to {base} yet.
            Add a dated exchange rate in Settings so totals are exact.</span>
        </div>
      )}

      <div className="row no-print" style={{ marginBottom: 20 }}>
        <button className="btn btn-gold" onClick={() => setEditing(null)}><Icon name="plus" size={16} />New plan</button>
        <button className="btn" disabled={busy} onClick={copyNext}>
          <Icon name="refresh" size={16} />Copy to {monthLabel(shiftMonth(month, 1))}
        </button>
        <span className="spacer" />
        <label className="check-row">
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Show archived
        </label>
      </div>

      {loading ? <Loading label="Loading plans…" /> : !overview ? null : (
        <section className="section-box page-section-box" aria-label="Planning">
          <div className="kpi-grid kpi-cards">
            <div className="card stat kpi-card kpi-ring-card">
              <div className="kpi-ring-text">
                <p className="stat-label">Plan adherence · {monthLabel(month)}</p>
                <p className="stat-value">{Math.round(totals.progress)}%</p>
                <p className="muted small stat-sub">{fmtMoney(totals.actual, base)} of {fmtMoney(totals.planned, base)} planned</p>
              </div>
              <div className="kpi-ring-side">
                <ProgressRing percent={totals.progress} size={82} sub="of plan" label={`${Math.round(totals.progress)}%`} />
                <span className="kpi-ring-caption">of plan</span>
              </div>
            </div>
            <Stat label="Total planned" value={fmtMoney(totals.planned, base)}
              sub={totals.overall ? 'Detail plans only — overall plan shown separately below' : 'Across all active plans shown'} />
            <Stat label="Total actual" value={fmtMoney(totals.actual, base)}
              sub={`${achievedCount} plan${achievedCount === 1 ? '' : 's'} achieved or exceeded${totals.overall ? ` · overall plan actual ${fmtMoney(totals.overall.actual, base)} of ${fmtMoney(totals.overall.planned, base)} (separate, not added)` : ''}`} />
            <Stat accent="debt" label="Difference" value={signed(totals.difference, base)}
              tone={totals.difference > 0 ? 'pos' : totals.difference < 0 ? 'neg' : ''}
              sub={differenceLabel(totals.difference)} />
          </div>

          <div className="grid grid-2" style={{ marginTop: 16 }}>
            <PlannedActualChart base={base} title={`Planned vs actual by kind · ${monthLabel(month)}`}
              rows={byKind.map((r) => ({ ...r, label: kindOf(r.kind).label }))}
              emptyHint="Create a plan for this month and planned vs actual will chart here." />
            <VarianceChart base={base} title="Variance by kind"
              rows={byKind.map((r) => ({ ...r, label: kindOf(r.kind).label }))}
              emptyHint="Once plans have activity, their variance will chart here." />
          </div>

          <div className="grid grid-2" style={{ marginTop: 16 }}>
            <TrendArea base={base} rows={overview.trend || []} title="Planning trend"
              sub="Total planned against total actual over recent months." />
            <div className="card">
              <h3>Adherence</h3>
              <p className="card-sub">The plan you are following most closely — and the one furthest from its target.</p>
              {adherence.best || adherence.worst ? (<>
                {adherenceCard('Best', adherence.best, 'status-done')}
                {adherenceCard('Needs attention', adherence.worst, 'status-exceeded')}
              </>) : (
                <div className="adherence-empty-panel">
                  <Empty icon="planning" title="No adherence data yet" hint="Link transactions to plans, or record activity in planned categories, and adherence will appear here." />
                </div>
              )}
              {byKind.length > 0 && (
                <div className="table-wrap table-plain adherence-table-scroll" style={{ marginTop: 16 }}>
                  <table className="table-compact plan-kind-table fit-table adherence-table">
                    <thead><tr><th>Kind</th><th>Planned</th><th>Actual</th><th>Difference</th><th>Progress</th></tr></thead>
                    <tbody>
                      {byKind.map((r) => {
                        const diff = Number(r.difference ?? (Number(r.actual || 0) - Number(r.planned || 0)));
                        const pct = r.progress_percent != null ? Number(r.progress_percent)
                          : Number(r.planned) > 0 ? (Number(r.actual || 0) / Number(r.planned)) * 100 : 0;
                        return (
                          <tr key={r.kind}>
                            <td data-label="Kind"><strong>{kindOf(r.kind).label}</strong></td>
                            <td className="amount-cell adherence-amount" data-label="Planned">{fmtMoney(r.planned, base)}</td>
                            <td className="amount-cell adherence-amount" data-label="Actual">{fmtMoney(r.actual, base)}</td>
                            <td className={`amount-cell adherence-amount ${diff > 0 ? 'pos' : diff < 0 ? 'neg' : ''}`} data-label="Difference">{signed(diff, base)}</td>
                            <td className="amount-cell adherence-amount" data-label="Progress">{Math.round(pct)}%</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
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
              <Empty icon="planning" title={plans.length ? 'No plans match this filter' : `No plans for ${monthLabel(month)} yet`}
                hint={plans.length ? 'Try another kind, or show archived plans.' : 'Plan what should happen this month, then link real transactions to watch actual catch up with planned.'} />
              {!plans.length && (
                <div className="row" style={{ justifyContent: 'center' }}>
                  <button className="btn btn-gold" onClick={() => setEditing(null)}><Icon name="plus" size={16} />New plan</button>
                </div>
              )}
            </div>
          ) : PLAN_KINDS.filter((k) => visible.some((p) => p.kind === k.id)).map((kind) => (
            <React.Fragment key={kind.id}>
              <SectionHead title={`${kind.label} plans`} sub={kind.hint} />
              <div className="grid grid-3 plan-card-grid plan-card-grid-equal">
                {visible.filter((p) => p.kind === kind.id).map((p) => {
                  const st = statusOf(p);
                  const pct = Number(p.progress_percent ?? (Number(p.planned_amount) > 0
                    ? (Number(p.actual_amount || 0) / Number(p.planned_amount)) * 100 : 0));
                  const diff = p.difference !== undefined && p.difference !== null
                    ? Number(p.difference) : Number(p.actual_amount || 0) - Number(p.planned_amount || 0);
                  const linked = (p.linked_transaction_ids || []).length;
                  const meta = [
                    periodLabel(p),
                    nameOf(pickers.categories, p.category_id),
                    nameOf(pickers.accounts, p.account_id),
                  ].filter(Boolean).join(' · ');
                  return (
                    <article className={`card budget-card plan-card-equal ${p.archived ? 'is-archived' : ''}`} key={p.id}>
                      <div className="archived-content plan-card-content">
                      <div className="plan-card-top">
                        <span className="plan-kind-icon plan-kind-icon-colored" style={{ '--kind-color': kind.color }}><Icon name={kind.icon} size={18} /></span>
                        <div className="plan-card-title">
                          <strong>{userText(p.title)}</strong>
                          <span className="muted small">{meta}</span>
                        </div>
                        <ProgressRing percent={pct} size={68} stroke={8} label={`${Math.round(pct)}%`}
                          tone={st.cls === 'status-exceeded' || st.cls === 'status-missed' ? 'over' : st.cls === 'status-done' ? 'done' : undefined} />
                      </div>
                      <div className="row" style={{ gap: 8 }}>
                        <span className={`status-chip ${st.cls}`}>{st.label}</span>
                        <span className="badge kind-badge" style={{ '--kind-color': kind.color }}>{kind.label}</span>
                        {linked > 0
                          ? <span className="badge badge-transfer">Linked actual · {countLabel(linked, 'transaction')}</span>
                          : <span className="badge">Auto-matched actual</span>}
                        {p.archived && <span className="badge badge-archived">Archived</span>}
                      </div>
                      <div className="plan-figures kpi-cards">
                        <div><span>Planned</span><strong>{fmtMoney(p.planned_amount, p.currency || base)}</strong>
                          {p.currency && p.currency !== base && (() => {
                            const conv = convertedToBase({
                              amount: p.planned_amount, currency: p.currency, base,
                              provided: p.planned_base, missingCurrencies: fxMissing,
                            });
                            return conv !== null
                              ? <small className="muted">≈ {fmtMoney(conv, base)}</small>
                              : <small><span className="badge badge-pending fx-warning">no {p.currency} rate — excluded from {base} totals</span></small>;
                          })()}</div>
                        <div><span>Actual</span><strong>{fmtMoney(p.actual_amount, base)}</strong></div>
                        <div><span>{diff === 0 ? 'Difference · on plan' : 'Difference'}</span>
                          <strong className={diff > 0 ? 'pos' : diff < 0 ? 'neg' : ''}>{signed(diff, base)}</strong></div>
                      </div>
                      <Progress value={pct} max={100} />
                      <p className="muted small plan-notes">
                        {linked > 0
                          ? `Actual is the total of the ${countLabel(linked, 'linked transaction')} (${fmtMoney(p.linked_actual ?? p.actual_amount, base)}) — auto-matched activity is not added on top.`
                          : 'Actual is auto-matched from activity in this plan’s period. Link transactions to set the actual yourself.'}
                      </p>
                      {p.notes && <p className="muted small plan-notes">{userText(p.notes)}</p>}
                      </div>
                      <div className="plan-card-actions no-print">
                        <button className="btn btn-ghost btn-sm" onClick={() => setLinking(p)}>
                          <Icon name="planning" size={16} />Link transactions
                        </button>
                        <button className="btn btn-ghost btn-sm" onClick={() => setEditing(p)}>Edit</button>
                        <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => toggleArchive(p)}>
                          {p.archived ? 'Restore' : 'Archive'}
                        </button>
                        <span className="spacer" />
                        <button className="btn btn-ghost btn-sm danger-text" onClick={() => setDeleting(p)}>Delete</button>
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
        <PlanForm item={editing} month={month} base={base} pickers={pickers}
          onClose={() => setEditing(undefined)}
          onSaved={() => { setEditing(undefined); setNotice(editing ? 'Plan saved.' : 'Plan created.'); load(); }} />
      )}
      {linking && (
        <LinkTransactions plan={linking} month={month} base={base}
          onClose={() => setLinking(null)}
          onSaved={(n) => { setLinking(null); setNotice(`${n} transaction${n === 1 ? '' : 's'} linked to “${userText(linking.title)}”.`); load(); }} />
      )}
      {deleting && (
        <ConfirmDelete name={userText(deleting.title)} busy={busy}
          onCancel={() => setDeleting(null)}
          onConfirm={() => act(() => api(`/planning/plans/${deleting.id}`, { method: 'DELETE' }), `“${userText(deleting.title)}” deleted.`, { rethrow: true })
            .then(() => setDeleting(null))} />
      )}
    </div>
  );
}

function PlanForm({ item, month, base, pickers, onClose, onSaved }) {
  const [form, setForm] = useState(() => ({
    kind: 'expense', title: '', period_type: 'month', month, year: Number(month.slice(0, 4)),
    start_date: '', end_date: '', planned_amount: '', currency: base,
    type_id: '', subtype_id: '', category_id: '', account_id: '', notes: '', archived: false,
    ...(item || {}),
  }));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e?.target ? (e.target.type === 'checkbox' ? e.target.checked : e.target.value) : e });
  // Deduped, type-qualified labels: Fixed/Variable exist under
  // both Income and Saving and must not appear as bare duplicates.
  const subtypes = subtypeOptions(
    pickers.subtypes.filter((s) => !form.type_id || String(s.type_id) === String(form.type_id)),
    pickers.types);

  async function submit(e) {
    e.preventDefault(); setError('');
    if (!form.title.trim()) return setError('Give the plan a title.');
    if (form.period_type === 'custom' && (!form.start_date || !form.end_date)) return setError('Choose a start and end date for the custom period.');
    if (form.period_type === 'custom' && form.start_date > form.end_date) return setError('The start date must be before the end date.');
    const amountError = positiveAmountError(form.planned_amount, 'planned amount');
    if (amountError) return setError(amountError);
    setBusy(true);
    try {
      await api(item ? `/planning/plans/${item.id}` : '/planning/plans',
        { method: item ? 'PUT' : 'POST', body: planPayload(form) });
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
    <Modal wide title={item ? `Edit plan — ${userText(item.title)}` : 'New plan'} onClose={onClose} dismissible={!busy}>
      <form onSubmit={submit}>
        <ErrorBox message={error} />
        <div className="form-grid planning-form-grid">
          <Field label="Title" span>
            <input required value={form.title} onChange={set('title')} placeholder="e.g. Salary, Rent & bills, Save for holiday" />
          </Field>
          <Field label="Plan kind">
            <select value={form.kind} onChange={set('kind')}>
              {PLAN_KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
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
          <Field label="Planned amount">
            <NumericInput required min="0" value={form.planned_amount} onChange={set('planned_amount')} placeholder="0.00" />
          </Field>
          <Field label="Currency">
            <CurrencySelect value={form.currency || base} onChange={(v) => setForm({ ...form, currency: v })} />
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
          <Field label="Category (optional)">
            <CategorySelect value={form.category_id} categories={pickers.categories}
              types={pickers.types} subtypes={pickers.subtypes}
              placeholder="Any category"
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
          {picker('Account (optional)', 'account_id', pickers.accounts, 'Any account')}
          <Field label="Notes" span>
            <textarea value={form.notes || ''} onChange={set('notes')} placeholder={kindOf(form.kind).hint} />
          </Field>
          {item && (
            <label className="check-row field-span archived-check-row">
              <input type="checkbox" checked={!!form.archived} onChange={set('archived')} /> Archived (hidden from active plans)
            </label>
          )}
        </div>
        <div className="form-actions">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>Cancel</button>
          <button className="btn btn-gold" disabled={busy}>{busy ? 'Saving…' : item ? 'Save plan' : 'Create plan'}</button>
        </div>
      </form>
    </Modal>
  );
}

function LinkTransactions({ plan, month, base, onClose, onSaved }) {
  const [transactions, setTransactions] = useState(null);
  const [selected, setSelected] = useState(() => new Set((plan.linked_transaction_ids || []).map(String)));
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        let list = asList(await api(`/transactions?month=${month}`));
        if (!list.length) {
          const all = asList(await api('/transactions'));
          list = all.filter((t) => String(t.date || '').startsWith(month));
          if (!list.length) list = all;
        }
        if (!cancelled) setTransactions(list);
      } catch (e) { if (!cancelled) { setError(describeError(e)); setTransactions([]); } }
    })();
    return () => { cancelled = true; };
  }, [month]);

  const visible = (transactions || []).filter((t) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return [t.description, t.category_name, t.type_name, t.notes, t.date]
      .some((v) => String(v || '').toLowerCase().includes(q));
  });
  const toggle = (id) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(String(id))) next.delete(String(id)); else next.add(String(id));
    return next;
  });
  const selectedTxs = (transactions || []).filter((t) => selected.has(String(t.id)));
  // Only base-currency amounts can be summed honestly here; foreign
  // amounts are converted by the server when the actual is computed.
  const selectedBaseTotal = selectedTxs
    .filter((t) => (t.currency || base) === base)
    .reduce((s, t) => s + Math.abs(Number(t.amount_base ?? t.amount ?? 0)), 0);
  const selectedForeign = selectedTxs.filter((t) => (t.currency || base) !== base).length;

  async function save() {
    setBusy(true); setError('');
    try {
      const ids = [...selected].map((id) => Number(id) || id);
      await api(`/planning/plans/${plan.id}/links`, { method: 'POST', body: { transaction_ids: ids } });
      onSaved(ids.length);
    } catch (e) { setError(describeError(e)); } finally { setBusy(false); }
  }

  return (
    <Modal wide title={`Link transactions — ${userText(plan.title)}`} onClose={onClose} dismissible={!busy}>
      <p className="muted" style={{ marginBottom: 16, lineHeight: 1.55 }}>
        Choose the real transactions that count toward this plan. While any transaction is
        linked, the plan’s actual amount is exactly the linked total — auto-matched activity
        is not added on top. Clear every link to return to the auto-matched actual.
        Saving replaces the current selection ({countLabel(selected.size, 'transaction')} selected
        {selected.size ? ` · ${fmtMoney(selectedBaseTotal, base)} in ${base}${selectedForeign ? ` + ${countLabel(selectedForeign, 'foreign-currency transaction')} (converted automatically)` : ''}` : ''}).
      </p>
      <ErrorBox message={error} />
      <div className="row" style={{ marginBottom: 12 }}>
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)}
          placeholder="Search" aria-label="Search transactions" style={{ flex: '1 1 200px', minWidth: 'min(200px, 100%)' }} />
        <button type="button" className="btn btn-ghost btn-sm"
          onClick={() => setSelected(new Set([...selected, ...visible.map((t) => String(t.id))]))}>Select visible</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSelected(new Set())}>Clear</button>
      </div>
      {transactions === null ? <Loading label="Loading transactions…" />
        : !visible.length ? (
          <Empty icon="planning" title={transactions.length ? 'No transactions match your search' : `No transactions in ${monthLabel(month)}`}
            hint="Record transactions in Finance first, then link them to this plan." />
        ) : (
          <div className="link-list">
            {visible.map((t) => {
              const direction = t.direction || (Number(t.amount) < 0 ? 'payment' : 'receive');
              return (
                <label key={t.id} className={`link-row ${selected.has(String(t.id)) ? 'is-selected link-row-selected' : ''}`}>
                  <input type="checkbox" checked={selected.has(String(t.id))} onChange={() => toggle(t.id)} />
                  <span className="link-main">
                    <strong>{descriptionText(t) || presetText(t.category_name) || 'Transaction'}</strong>
                    <span className="muted small">
                      {fmtDate(t.date)}{t.category_name ? ` · ${presetText(t.category_name)}` : ''}{t.account_name ? ` · ${userText(t.account_name)}` : ''}
                    </span>
                  </span>
                  <strong className="amount-nowrap"
                    style={{ color: (t.type_name || t.type) ? typeColor(t.type_name || t.type) : undefined }}>
                    {fmtSignedMoney(t.amount, t.currency || base, direction)}
                  </strong>
                </label>
              );
            })}
          </div>
        )}
      <div className="form-actions">
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn-gold" disabled={busy || transactions === null} onClick={save}>
          {busy ? 'Saving…' : `Save ${selected.size} link${selected.size === 1 ? '' : 's'}`}
        </button>
      </div>
    </Modal>
  );
}
