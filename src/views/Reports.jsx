import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api, apiBlob, asList, describeError, saveBlob } from '../api.js';
import { directionLabel, normalizeDirection, typeKeyOf } from '../financeTypes.js';
import {
  countLabel, currentMonth, debtMagnitude, debtMovement, debtSplitLabel, downloadCsv,
  fmtDate, fmtDebtNet, fmtHours,
  fmtMoney, fmtPct, fmtSignedMoney, fxExcludedNote, fxMissingOf, humanLabel, monthLabel,
  accountBaseBalance, normalizeDebtRows, payloadNetPnlBase, reportSectionTotals,
  reportTradeStatus,
  statusChipClass, today, tradeFxMissing, tradePnlBase, tradeStatusCounts, TRADE_STATUS_LABELS,
} from '../utils.js';
import { Empty, ErrorBox, Field, Icon, Loading, MonthPicker, SectionHead, Stat, toneOf, NumericInput, useNotice } from '../components/ui.jsx';
import { CashFlowChart, DonutChart, MonthlyBars, BreakdownChart } from '../components/charts.jsx';

const SCOPES = [
  { id: 'finance', label: 'Finance', module: 'finance' },
  { id: 'trading', label: 'Trading', module: 'trading' },
  { id: 'combined', label: 'Combined', module: null },
];
const PERIODS = [
  { id: 'month', label: 'Month' },
  { id: 'year', label: 'Year' },
  { id: 'custom', label: 'Custom range' },
];
const firstDefined = (...vals) => vals.find((v) => v !== undefined && v !== null);

/** Normalise a breakdown (array or object map) into display rows. */
function breakdownRows(input, nameKeys) {
  if (!input) return [];
  const toRow = (r, fallbackName) => ({
    name: nameKeys.map((k) => r?.[k]).find((v) => v) || fallbackName || '—',
    amount: Number(firstDefined(r?.amount, r?.value, r?.total, r?.net, 0)),
    received: firstDefined(r?.received, r?.receive, r?.inflow),
    paid: firstDefined(r?.paid, r?.payment, r?.outflow),
    count: firstDefined(r?.count, r?.transactions_count, r?.transactions),
    direction: normalizeDirection(r?.direction),
  });
  if (Array.isArray(input)) return input.map((r) => toRow(r));
  if (typeof input === 'object') {
    return Object.entries(input).map(([name, v]) =>
      (v && typeof v === 'object' ? toRow(v, name) : { name, amount: Number(v || 0) }));
  }
  return [];
}

/** Derive a breakdown from by_category rows when the backend didn't send one. */
function deriveBreakdown(byCategory, keyFn) {
  const map = new Map();
  for (const c of byCategory || []) {
    const name = keyFn(c);
    if (!name) continue;
    const row = map.get(name) || { name, amount: 0, count: 0 };
    row.amount += Number(c.amount ?? c.value ?? 0);
    row.count += Number(c.count ?? c.transactions_count ?? 0);
    map.set(name, row);
  }
  return [...map.values()].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
}

function BreakdownTable({ title, rows, base, signed = false }) {
  if (!rows.length) return null;
  const hasSplit = rows.some((r) => r.received !== undefined || r.paid !== undefined);
  const hasCount = rows.some((r) => r.count);
  return (
    <div className="card print-block">
      <h3>{title}</h3>
      <div className="table-wrap table-plain"><table className="table-compact">
        <thead><tr>
          <th>{title.replace(/^By /, '')}</th>
          {hasSplit && <><th>Received (+)</th><th>Paid (−)</th></>}
          <th>Amount</th>
          {hasCount && <th>Transactions</th>}
        </tr></thead>
        <tbody>{rows.map((r, i) => (
          <tr key={`${r.name}-${i}`}>
            <td><strong>{r.direction ? directionLabel(r.direction) : r.name}</strong></td>
            {hasSplit && <>
              <td className="pos">{r.received !== undefined ? fmtSignedMoney(r.received, base, 'receive') : '—'}</td>
              <td className="neg">{r.paid !== undefined ? fmtSignedMoney(r.paid, base, 'payment') : '—'}</td>
            </>}
            <td className={signed || r.direction ? (r.direction === 'receive' || r.amount > 0 ? 'pos' : r.amount < 0 ? 'neg' : '') : ''}>
              <strong>{r.direction
                ? fmtSignedMoney(r.amount, base, r.direction)
                : fmtMoney(/debt|saving/i.test(String(r.name)) ? Math.abs(r.amount) : r.amount, base)}</strong>
            </td>
            {hasCount && <td>{r.count || '—'}</td>}
          </tr>
        ))}</tbody>
      </table></div>
    </div>
  );
}

export default function Reports({ user, modules }) {
  const userBase = user?.base_currency || 'EUR';
  let base = userBase; // refined from the report payload once loaded (see below)
  const scopes = SCOPES.filter((s) =>
    s.id === 'combined' ? modules.finance && modules.trading : modules[s.module]);
  const [scope, setScope] = useState(() => (modules.finance && modules.trading ? 'combined' : modules.finance ? 'finance' : 'trading'));
  const [period, setPeriod] = useState('month');
  const [month, setMonth] = useState(currentMonth());
  const [year, setYear] = useState(new Date().getFullYear());
  const [start, setStart] = useState(`${new Date().getFullYear()}-01-01`);
  const [end, setEnd] = useState(today());
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useNotice();
  const [busy, setBusy] = useState(''); // pdf | email | csv-*
  const [includeAttachments, setIncludeAttachments] = useState(false);

  const params = useMemo(() => {
    const p = { scope, period };
    if (period === 'month') p.month = month;
    if (period === 'year') p.year = year;
    if (period === 'custom') { p.start = start; p.end = end; }
    return p;
  }, [scope, period, month, year, start, end]);
  const query = useMemo(() => new URLSearchParams(
    Object.entries(params).filter(([, v]) => v !== '' && v != null)).toString(), [params]);
  // Trade-photo appendix: query param only (the email body schema accepts
  // no extra fields). The JSON report then carries print thumbnails.
  const appendixQuery = includeAttachments ? '&include_attachments=true' : '';

  const periodValid = period === 'month' ? /^\d{4}-\d{2}$/.test(month)
    : period === 'year' ? Number(year) >= 2000 && Number(year) <= 2100
    : Boolean(start && end && start <= end);
  const periodHint = period === 'custom' && start && end && start > end
    ? 'The start date must be before the end date.'
    : 'Choose a complete period above to build the report.';

  const load = useCallback(async () => {
    if (!periodValid) { setLoading(false); setReport(null); return; }
    setLoading(true); setError('');
    try { setReport(await api(`/reports?${query}${appendixQuery}`)); }
    catch (e) { setError(describeError(e)); setReport(null); }
    finally { setLoading(false); }
  }, [query, appendixQuery, periodValid]);
  useEffect(() => { load(); }, [load]);

  const periodLabel = report?.period?.label
    || (period === 'month' ? monthLabel(month) : period === 'year' ? String(year) : `${fmtDate(start)} – ${fmtDate(end)}`);
  const fileSlug = `finjournal-${scope}-report-${period === 'month' ? month : period === 'year' ? year : `${start}-to-${end}`}`;
  // CSV button names the period it will actually export (v11.1).
  const csvPeriodLabel = period === 'month' ? monthLabel(month)
    : period === 'year' ? String(year) : `${fmtDate(start)} – ${fmtDate(end)}`;

  async function downloadPdf() {
    setBusy('pdf'); setError(''); setNotice('');
    try {
      const { blob, filename } = await apiBlob(`/reports/pdf?${query}${appendixQuery}`, `${fileSlug}.pdf`, { timeoutMs: 90000 });
      saveBlob(blob, filename);
      setNotice(`PDF downloaded: ${filename}`);
    } catch (e) { setError(describeError(e)); } finally { setBusy(''); }
  }

  async function emailPdf() {
    setBusy('email'); setError(''); setNotice('');
    try {
      // No recipient is ever sent: the server emails the signed-in account address.
      const res = await api(`/reports/email${includeAttachments ? '?include_attachments=true' : ''}`, { method: 'POST', body: params, timeoutMs: 120000 });
      let text = res?.message || `Report sent to ${res?.sent_to || user?.email}.`;
      if (res?.sent_to && !text.includes(res.sent_to)) text += ` Sent to ${res.sent_to}.`;
      setNotice(text);
    } catch (e) {
      // Precise server message + error_code + hint — never a generic failure.
      setError(`Could not email the report: ${describeError(e)}`);
    } finally { setBusy(''); }
  }

  async function exportCsv(kind) {
    setBusy(`csv-${kind}`); setError(''); setNotice('');
    try {
      if (kind === 'transactions') {
        // The CSV covers the SAME period the button names (v11.1):
        // the chosen month, the chosen year, or the custom range —
        // never silently the current month in Year/Custom mode.
        const range = period === 'month'
          ? { start: `${month}-01`, end: `${month}-31`, slug: month, label: monthLabel(month) }
          : period === 'year'
            ? { start: `${year}-01-01`, end: `${year}-12-31`, slug: String(year), label: String(year) }
            : { start, end, slug: `${start}-to-${end}`, label: `${fmtDate(start)} – ${fmtDate(end)}` };
        const fetched = period === 'month'
          ? asList(await api(`/transactions?month=${month}&limit=2000`))
          : asList(await api('/transactions?limit=2000'));
        const inRange = fetched.filter((t) => {
          const d = String(t.date || '').slice(0, 10);
          return d >= range.start && d <= range.end;
        });
        const rows = inRange.map((t) => ({
          date: t.date, description: t.description || '',
          type: t.type_name || t.type || '', subtype: t.subtype_name || '',
          category: t.category_name || t.category_id || '',
          direction: normalizeDirection(t.direction) || (t.type === 'income' ? 'receive' : 'payment'),
          amount: t.amount, currency: t.currency || base,
          account: t.account_name || t.account_id, notes: t.notes || '',
        }));
        const capped = fetched.length >= 2000
          ? ' Note: only the newest 2,000 transactions could be checked, so older rows in this period may be missing.' : '';
        setNotice(downloadCsv(`transactions-${range.slug}.csv`, rows)
          ? `Exported ${countLabel(rows.length, 'transaction')} for ${range.label}.${capped}`
          : `No transactions to export for ${range.label}.`);
      } else {
        const rows = asList(await api('/trades?limit=2000')).map((t) => ({
          instrument: t.instrument, direction: t.direction, entry_price: t.entry_price ?? '', exit_price: t.exit_price ?? '',
          stop_loss: t.stop_loss ?? '', take_profit: t.take_profit ?? '', lot_size: t.lot_size ?? '', risk_amount: t.risk_amount ?? '',
          profit_loss: t.profit_loss ?? '', currency: t.currency || base, risk_reward: t.risk_reward ?? '',
          strategy: t.strategy || '', session: t.session || '', opened_at: t.opened_at || '', closed_at: t.closed_at || '',
          emotions: t.emotions || '', notes: t.notes || '',
        }));
        setNotice(downloadCsv('trades.csv', rows) ? `Exported ${countLabel(rows.length, 'trade')}.` : 'No trades to export yet.');
      }
    } catch (e) { setError(describeError(e)); } finally { setBusy(''); }
  }

  const fin = report?.finance;
  const trd = report?.trading;
  base = report?.base_currency || fin?.base_currency || trd?.base_currency || userBase;
  const fxMissing = fxMissingOf(report, fin, trd);
  const budgetsSection = report?.budgets;
  const planningSection = report?.planning;
  const workSection = report?.work;

  // --- Finance derived data -------------------------------------------------
  const finSaving = fin ? firstDefined(fin.saving, fin.savings, fin.saving_net, fin.by_type?.saving) : undefined;
  const finDebt = fin ? debtMagnitude(fin) : undefined;
  const finReceived = fin ? firstDefined(fin.received, fin.by_direction?.receive, fin.direction?.receive) : undefined;
  const finPaid = fin ? firstDefined(fin.paid, fin.by_direction?.payment, fin.direction?.payment) : undefined;
  const finHasActivity = Boolean(fin && (fin.transactions_count
    || Number(fin.income) || Number(fin.expense) || Number(finSaving) || Number(finDebt)));
  const byCategory = fin?.by_category || [];
  const byType = fin ? (breakdownRows(fin.by_type, ['type_name', 'type', 'name', 'label']).length
    ? breakdownRows(fin.by_type, ['type_name', 'type', 'name', 'label'])
    : deriveBreakdown(byCategory, (c) => c.type_name || (c.type ? c.type[0].toUpperCase() + c.type.slice(1) : null))) : [];
  const bySubtype = fin ? (breakdownRows(fin.by_subtype, ['subtype_name', 'subtype', 'name', 'label']).length
    ? breakdownRows(fin.by_subtype, ['subtype_name', 'subtype', 'name', 'label'])
    : deriveBreakdown(byCategory, (c) => c.subtype_name || c.subtype || null)) : [];
  const byDirection = fin ? (breakdownRows(fin.by_direction, ['direction', 'name', 'label']).length
    ? breakdownRows(fin.by_direction, ['direction', 'name', 'label'])
      .map((r) => ({ ...r, direction: r.direction || normalizeDirection(r.name) }))
    : (finReceived !== undefined || finPaid !== undefined
      ? [
        { name: 'Receive', direction: 'receive', amount: Number(finReceived || 0) },
        { name: 'Payment', direction: 'payment', amount: Number(finPaid || 0) },
      ]
      : deriveBreakdown(byCategory, (c) => (c.direction ? directionLabel(c.direction) : null)))) : [];
  const expenseCategories = byCategory.filter((c) => {
    const key = typeKeyOf(c.type_name || c.type);
    return !key || key === 'expenses';
  });
  const monthlyHasSaving = (fin?.monthly || []).some((m) => Number(firstDefined(m.saving, m.savings, 0)) !== 0);
  const monthlyHasDebt = (fin?.monthly || []).some((m) => Number(m.debt ?? m.debt_paid ?? m.debt_received ?? 0) !== 0);
  const monthlyHasDebtSplit = (fin?.monthly || []).some((m) => m.debt_paid != null || m.debt_received != null);

  // Balanced KPI cards: always a multiple of three (3 across, no orphan card).
  const finKpis = fin ? [
    { label: 'Income', value: fmtMoney(fin.income, base), tone: 'pos' },
    { label: 'Expenses', value: fmtMoney(fin.expense, base), tone: 'neg' },
    { label: 'Net', value: fmtMoney(fin.net, base), tone: toneOf(fin.net), sub: 'Income minus expenses' },
    ...(finSaving !== undefined ? [{
      label: 'Saving movement', value: fmtMoney(finSaving, base), tone: toneOf(finSaving),
      sub: 'Set aside — not an expense',
    }] : []),
    ...(finDebt !== undefined ? [{
      label: 'Debt movement', value: fmtMoney(finDebt, base),
      sub: debtSplitLabel(fin, base) || 'Received + paid movement, shown positive — separate from income',
    }] : []),
    ...(finReceived !== undefined && finPaid !== undefined ? [{
      label: 'Received (+) / Paid (−)',
      value: `${fmtSignedMoney(finReceived, base, 'receive')} / ${fmtSignedMoney(finPaid, base, 'payment')}`,
      sub: 'All directions, transfers excluded',
    }] : []),
  ] : [];
  if (fin && finKpis.length % 3 !== 0) {
    finKpis.push({
      label: 'Transactions', value: fin.transactions_count ?? 0,
      sub: `in ${periodLabel}`,
    });
    if (finKpis.length % 3 !== 0) {
      finKpis.push(firstDefined(fin.transfers_count, fin.transfers) !== undefined
        ? { label: 'Transfers', value: firstDefined(fin.transfers_count, fin.transfers), sub: 'Between your accounts — not counted above' }
        : { label: 'Categories used', value: byCategory.length, sub: `in ${periodLabel}` });
    }
  }

  return (
    <div>
      <div className="page-head row no-print">
        <div><h2>Reports</h2><p>Finance and trading reports by month, year or custom range — preview, print, PDF or email.</p></div>
      </div>

      <div className="card report-controls no-print">
        <div className="report-control-row">
          <Field label="Scope">
            <div className="segmented" role="group" aria-label="Report scope">
              {scopes.map((s) => (
                <button key={s.id} className={scope === s.id ? 'active' : ''} onClick={() => setScope(s.id)}>{s.label}</button>
              ))}
            </div>
          </Field>
          <Field label="Period">
            <div className="segmented" role="group" aria-label="Report period">
              {PERIODS.map((p) => (
                <button key={p.id} className={period === p.id ? 'active' : ''} onClick={() => setPeriod(p.id)}>{p.label}</button>
              ))}
            </div>
          </Field>
          {period === 'month' && (
            <Field label="Month"><MonthPicker value={month} onChange={(v) => setMonth(v)} ariaLabel="Report month" /></Field>
          )}
          {period === 'year' && (
            <Field label="Year">
              <NumericInput integer min="2000" max="2100" value={year}
                onChange={(v) => setYear(v === '' ? '' : Number(v))} />
            </Field>
          )}
          {period === 'custom' && (
            <>
              <Field label="From"><input type="date" value={start} max={end || undefined} onChange={(e) => setStart(e.target.value)} /></Field>
              <Field label="To"><input type="date" value={end} min={start || undefined} onChange={(e) => setEnd(e.target.value)} /></Field>
            </>
          )}
        </div>

        <div className="report-actions">
          <button className="btn btn-gold" disabled={Boolean(busy) || loading || !periodValid} onClick={downloadPdf}>
            <Icon name="download" size={16} />{busy === 'pdf' ? 'Preparing PDF…' : 'Download PDF'}
          </button>
          <button className="btn" disabled={loading} onClick={() => window.print()}>
            <Icon name="print" size={16} />Print
          </button>
          <button className="btn" disabled={Boolean(busy) || loading || !periodValid} onClick={emailPdf}>
            <Icon name="mail" size={16} />{busy === 'email' ? 'Sending…' : 'Email PDF'}
          </button>
          {modules.finance && (
            <button className="btn" disabled={Boolean(busy)} onClick={() => exportCsv('transactions')}>
              <Icon name="download" size={16} />
              {busy === 'csv-transactions' ? 'Exporting…' : `Transactions CSV (${csvPeriodLabel})`}
            </button>
          )}
          {modules.trading && (
            <button className="btn" disabled={Boolean(busy)} onClick={() => exportCsv('trades')}>
              <Icon name="download" size={16} />
              {busy === 'csv-trades' ? 'Exporting…' : 'Trades CSV'}
            </button>
          )}
        </div>
        <label className="fj-attach-toggle">
          <input type="checkbox" checked={includeAttachments}
            onChange={(e) => setIncludeAttachments(e.target.checked)} />
          <span><strong>Include trade photos appendix</strong>
            <span className="muted"> — adds trade screenshots (up to 24) as a captioned
            appendix to the PDF, the emailed PDF and the printed report.</span></span>
        </label>
        <p className="muted small" style={{ lineHeight: 1.55 }}>
          The emailed PDF is always sent to your account email
          {user?.email ? <> (<strong style={{ color: 'var(--text)' }}>{user.email}</strong>)</> : ''} — reports are never sent to any other address.
          <br />
          Printing tip: if the printed page shows the web address (URL) at the top or bottom,
          untick <strong style={{ color: 'var(--text)' }}>“Headers and footers”</strong> in your
          browser’s print dialog (under “More settings”) and print again.
        </p>
      </div>

      <div className="no-print" style={{ marginTop: 16 }}>
        <ErrorBox message={error} onRetry={load} />
        {notice && <div className="alert alert-ok" role="status">{notice}</div>}
      </div>

      {!periodValid ? (
        <div className="card"><Empty title="Choose a period" hint={periodHint} /></div>
      ) : loading ? <Loading label="Building your report…" /> : !report ? (
        <div className="card"><Empty title="No report to show" hint="Check the period above, then try again." /></div>
      ) : (
        <div className="report-preview fj-doc">
          <style>{FJ_REPORT_CSS}</style>
          <div className="fj-print-head" aria-hidden="true">
            <div className="fj-print-brand">
              <div>
                <div className="fj-print-wordmark">FinJournal OS</div>
                <div className="fj-print-brandsub">PERSONAL FINANCE &amp; TRADING JOURNAL</div>
              </div>
              <div className="fj-print-doclabel">
                <div>FINANCIAL REPORT</div>
                <div className="fj-print-docperiod">{periodLabel}</div>
              </div>
            </div>
            <h1 className="fj-print-title">
              {scope === 'combined' ? 'Combined' : scope === 'finance' ? 'Finance' : 'Trading'} Report
            </h1>
            <p className="fj-print-subtitle">
              {periodLabel}
              {report.period?.start && report.period?.end
                ? ` · ${fmtDate(report.period.start)} – ${fmtDate(report.period.end)}` : ''}
            </p>
            <table className="fj-print-meta"><tbody>
              <tr>
                <th>PREPARED FOR</th>
                <td>{report.prepared_for?.name || report.generated_for?.name || user?.full_name || '—'}
                  {(report.prepared_for?.email || report.generated_for?.email || user?.email)
                    ? ` (${report.prepared_for?.email || report.generated_for?.email || user.email})` : ''}</td>
                <th>BASE CURRENCY</th><td>{base}</td>
              </tr>
              <tr>
                <th>PERIOD</th>
                <td>{report.period?.start && report.period?.end
                  ? `${fmtDate(report.period.start)} – ${fmtDate(report.period.end)}` : periodLabel}</td>
                <th>GENERATED</th>
                <td>{report.generated_at_label || fmtDate(today())}</td>
              </tr>
            </tbody></table>
          </div>
          <div className="report-preview-head print-block no-print">
            <div>
              <h2>{scope === 'combined' ? 'Combined' : scope === 'finance' ? 'Finance' : 'Trading'} report — {periodLabel}</h2>
              <p className="muted" style={{ marginTop: 5 }}>
                {report.period?.start && report.period?.end
                  ? `${fmtDate(report.period.start)} – ${fmtDate(report.period.end)} · ` : ''}
                Prepared for {report.generated_for?.name || user?.full_name || 'you'}
                {report.generated_for?.email || user?.email ? ` (${report.generated_for?.email || user.email})` : ''}
              </p>
            </div>
            <span className="badge badge-transfer">{humanLabel(scope)}</span>
          </div>
          <p className="muted small no-print">All amounts in {base} (your base currency); foreign-currency accounts are converted with your dated exchange rates.</p>
          {fxMissing.length > 0 && (
            <div className="alert alert-info fx-warning print-block" role="alert" style={{ marginTop: 12 }}>
              <span><strong>Exchange rate missing for {fxMissing.join(', ')}.</strong>{' '}
                Those amounts could not be converted into {base} and are excluded from {base} totals (trade PnL is shown in its own currency) — never converted 1:1,
                so this report may be incomplete.
                Add a dated rate in Settings → Exchange rates (1 {base} = ? {fxMissing[0]}).</span>
            </div>
          )}

          {fin && (
            <>
              <SectionHead title="Finance" sub={`${countLabel(fin.transactions_count ?? 0, 'transaction')} in this period. Saving and debt movements are shown separately; transfers are never double-counted.`} />
              <div className="report-kpis print-block">
                {finKpis.map((k) => <Stat key={k.label} label={k.label} value={k.value} tone={k.tone} sub={k.sub} />)}
              </div>

              {!finHasActivity ? (
                <div className="card print-block" style={{ marginTop: 16 }}>
                  <div className="empty empty-compact">
                    <p className="empty-title">No finance activity in this period</p>
                    <p className="muted">Record income, expenses, saving or debt movements in this period and they will be summarised here.</p>
                  </div>
                </div>
              ) : (
                <>
                  <div className="grid grid-2 report-charts" style={{ marginTop: 16 }}>
                    <CashFlowChart rows={normalizeDebtRows(fin.monthly || [])} base={base} />
                    <DonutChart
                      rows={expenseCategories}
                      base={base} title="Spending by category" sub="Expense categories in this period."
                      emptyTitle="No categorised spending" emptyHint="Categorised expenses in this period will appear here." />
                  </div>

                  {(byType.length > 0 || bySubtype.length > 0 || byDirection.length > 0) && (
                    <div className="grid grid-3" style={{ marginTop: 16, alignItems: 'start' }}>
                      <BreakdownTable title="By type" rows={byType} base={base} />
                      <BreakdownTable title="By subtype" rows={bySubtype} base={base} />
                      <BreakdownTable title="By direction" rows={byDirection} base={base} signed />
                    </div>
                  )}

                  {byCategory.length > 0 && (
                    <div className="card print-block" style={{ marginTop: 16 }}>
                      <h3>By category</h3>
                      <div className="table-wrap table-plain"><table className="table-compact">
                        <thead><tr><th>Category</th><th>Type</th><th>Subtype</th><th>Direction</th><th>Amount</th></tr></thead>
                        <tbody>{byCategory.map((c, i) => {
                          const dir = normalizeDirection(c.direction);
                          const typeName = c.type_name || c.type || '—';
                          return (
                            <tr key={`${c.category}-${typeName}-${i}`}>
                              <td><strong>{c.category || c.category_name || c.name || 'Uncategorised'}</strong></td>
                              <td><span className={`badge badge-${typeKeyOf(typeName)}`}>{typeName}</span></td>
                              <td>{c.subtype_name || c.subtype || '—'}</td>
                              <td>{dir ? <span className={`badge ${dir === 'receive' ? 'badge-receive' : 'badge-payment'}`}>{directionLabel(dir)}</span> : '—'}</td>
                              <td className={dir === 'receive' || typeKeyOf(typeName) === 'income' ? 'pos' : typeKeyOf(typeName) === 'expenses' || dir === 'payment' ? 'neg' : ''}>
                                {dir ? fmtSignedMoney(c.amount, base, dir) : fmtMoney(c.amount, base)}
                              </td>
                            </tr>
                          );
                        })}</tbody>
                      </table></div>
                    </div>
                  )}

                  {(fin.monthly || []).length > 0 && (
                    <div className="table-wrap print-block" style={{ marginTop: 16 }}><table>
                      <thead><tr>
                        <th>Month</th><th>Income</th><th>Expenses</th>
                        {monthlyHasSaving && <th>Saving</th>}
                        {monthlyHasDebt && <th>Debt movement</th>}
                        {monthlyHasDebtSplit && <><th>Debt received</th><th>Debt paid</th><th>Debt net</th></>}
                        <th>Net</th>
                      </tr></thead>
                      <tbody>{fin.monthly.map((m) => (
                        <tr key={m.month}>
                          <td><strong>{monthLabel(m.month)}</strong></td>
                          <td className="pos">{fmtMoney(m.income, base)}</td>
                          <td className="neg">{fmtMoney(m.expense, base)}</td>
                          {monthlyHasSaving && <td>{fmtMoney(Math.abs(Number(firstDefined(m.saving, m.savings, 0))), base)}</td>}
                          {monthlyHasDebt && <td>{fmtMoney(debtMovement(m).gross ?? debtMagnitude(m) ?? 0, base)}</td>}
                          {monthlyHasDebtSplit && <>
                            <td>{fmtMoney(debtMovement(m).received || 0, base)}</td>
                            <td>{fmtMoney(debtMovement(m).paid || 0, base)}</td>
                            <td>{fmtDebtNet(debtMovement(m).net, base)}</td>
                          </>}
                          <td className={toneOf(m.net)}><strong>{fmtMoney(m.net, base)}</strong></td>
                        </tr>
                      ))}</tbody>
                    </table></div>
                  )}

                  {(fin.accounts || []).length > 0 && (
                    <div className="card print-block" style={{ marginTop: 16 }}>
                      <h3>Account balances</h3>
                      <p className="muted small">Current balances in each account's own currency and converted to {base}.</p>
                      <div className="table-wrap table-plain"><table className="table-compact">
                        <thead><tr><th>Account</th><th>Type</th><th>Currency</th><th>Balance (native)</th><th>Balance ({base})</th></tr></thead>
                        <tbody>
                          {fin.accounts.map((a) => (
                            <tr key={a.id || a.name}>
                              <td><strong>{a.name}</strong></td>
                              <td>{a.type || '—'}</td>
                              <td>{a.currency || '—'}</td>
                              <td>{fmtMoney(a.balance, a.currency || base)}</td>
                              <td>{(() => {
                                const conv = accountBaseBalance(a, base, { missingCurrencies: fxMissing });
                                return conv !== null
                                  ? <strong>{fmtMoney(conv, base)}</strong>
                                  : <span className="badge badge-pending fx-warning">no {a.currency} rate — excluded</span>;
                              })()}</td>
                            </tr>
                          ))}
                          <tr>
                            <td><strong>Total</strong></td><td /><td /><td />
                            <td><strong>{fmtMoney(fin.accounts_total_base
                              ?? fin.accounts.reduce((sum, a) => sum
                                + (accountBaseBalance(a, base, { missingCurrencies: fxMissing }) ?? 0), 0), base)}</strong>
                              {fxMissing.length > 0 && <div className="muted small">excludes unconverted {fxMissing.join(', ')}</div>}</td>
                          </tr>
                        </tbody>
                      </table></div>
                    </div>
                  )}
                </>
              )}
            </>
          )}

          {trd && (
            <>
              <SectionHead title="Trading"
                sub={`${countLabel(trd.total_trades ?? 0, 'trade')} · ${countLabel(trd.closed_trades ?? 0, 'closed trade')} in this period.`} />
              <div className="grid grid-4 print-block">
                {(() => {
                  const pnl = payloadNetPnlBase(trd);
                  return (
                    <Stat accent="trading" label={`Net PnL · ${base}`}
                      value={pnl.value === null ? '—' : fmtMoney(pnl.value, base)}
                      tone={toneOf(pnl.value)}
                      sub={fxExcludedNote(pnl.fxMissing.length ? pnl.fxMissing : fxMissing, pnl.excluded, base) || undefined} />
                  );
                })()}
                <Stat accent="saving" label="Win rate" value={fmtPct(trd.win_rate)} sub={countLabel(trd.closed_trades ?? 0, 'closed trade')} />
                <Stat accent="income" label="Profit factor" value={trd.profit_factor == null ? '—' : Number(trd.profit_factor).toFixed(2)} />
                <Stat accent="trading" label="Average RR" value={trd.average_rr == null ? '—' : `${Number(trd.average_rr).toFixed(2)}R`} />
                <Stat accent="expense" label="Max drawdown" value={trd.max_drawdown == null ? '—' : fmtMoney(-Math.abs(Number(trd.max_drawdown) || 0), base)} tone={Number(trd.max_drawdown) > 0 ? 'neg' : ''} />
                <Stat accent="trading" label="Total trades" value={trd.total_trades ?? 0} />
                <Stat accent="saving" label="Closed trades" value={trd.closed_trades ?? 0} />
                {(() => {
                  const sc = tradeStatusCounts(trd);
                  return (<>
                    <Stat accent="trading" label="Open trades" value={sc.open} />
                    <Stat accent="trading" label="Pending trades" value={sc.pending} />
                    <Stat accent="expense" label="Cancelled trades" value={sc.cancelled}
                      sub="Cancelled is not open — excluded from win rate and PnL" />
                  </>);
                })()}
              </div>
              {!trd.total_trades ? (
                <div className="card print-block" style={{ marginTop: 16 }}>
                  <div className="empty empty-compact">
                    <p className="empty-title">No trades in this period</p>
                    <p className="muted">Trades opened or closed in this period will be summarised here.</p>
                  </div>
                </div>
              ) : (
                <>
                  <div style={{ marginTop: 16 }} className="print-block">
                    <MonthlyBars rows={trd.monthly || []} base={base} title="Monthly PnL" sub="Net trading result per month in this period." />
                  </div>
                  <div className="grid grid-3" style={{ marginTop: 16, alignItems: 'start' }}>
                    <BreakdownChart title="By instrument" base={base}
                      rows={(trd.by_instrument || []).map((r) => ({ name: r.name, value: r.net_pnl, trades: r.trades, win_rate: r.win_rate }))} />
                    <BreakdownChart title="By strategy" base={base}
                      rows={(trd.by_strategy || []).map((r) => ({ name: r.name, value: r.net_pnl, trades: r.trades, win_rate: r.win_rate }))} />
                    <BreakdownChart title="By session" base={base}
                      rows={(trd.by_session || []).map((r) => ({ name: r.name, value: r.net_pnl, trades: r.trades, win_rate: r.win_rate }))} />
                  </div>
                  {(trd.monthly || []).length > 0 && (
                    <div className="table-wrap print-block" style={{ marginTop: 16 }}><table>
                      <thead><tr><th>Month</th><th>Trades</th><th>Net PnL</th></tr></thead>
                      <tbody>{trd.monthly.map((m) => (
                        <tr key={m.month}>
                          <td><strong>{monthLabel(m.month)}</strong></td>
                          <td>{m.trades ?? '—'}</td>
                          <td className={toneOf(m.net_pnl)}><strong>{fmtMoney(m.net_pnl, base)}</strong></td>
                        </tr>
                      ))}</tbody>
                    </table></div>
                  )}

                  {(trd.trades || []).length > 0 && (
                    <div className="card print-block" style={{ marginTop: 16 }}>
                      <h3>Trade register</h3>
                      <div className="table-wrap table-plain"><table className="table-compact">
                        <thead><tr>
                          <th>Date</th><th>Instrument</th><th>Dir.</th><th>Entry</th><th>Exit</th>
                          <th>Lot</th><th>PnL</th><th>Strategy · Session</th>
                        </tr></thead>
                        <tbody>
                          {trd.trades.slice(0, 100).map((t) => (
                            <tr key={t.id}>
                              <td className="date-cell">{fmtDate(t.date)}</td>
                              <td><strong>{t.instrument}</strong></td>
                              <td>{t.direction === 'sell' ? 'Sell' : 'Buy'}</td>
                              <td>{t.entry_price ?? '—'}</td>
                              <td>{t.exit_price ?? '—'}</td>
                              <td>{t.lot_size ?? '—'}</td>
                              <td className={reportTradeStatus(t) === 'closed' ? toneOf(t.profit_loss ?? t.pnl) : ''}>
                                {reportTradeStatus(t) !== 'closed'
                                  ? TRADE_STATUS_LABELS[reportTradeStatus(t)] : (
                                  <>
                                    {fmtMoney(t.profit_loss ?? t.pnl, t.currency || base)}
                                    {(t.currency || base) !== base && (
                                      tradeFxMissing(t, base, fxMissing)
                                        ? <div><span className="badge badge-pending fx-warning">FX rate missing — excluded from {base} total</span></div>
                                        : tradePnlBase(t, base, fxMissing) !== null
                                          ? <div className="muted small">≈ {fmtMoney(tradePnlBase(t, base, fxMissing), base)}</div>
                                          : null
                                    )}
                                  </>
                                )}
                              </td>
                              <td>{[t.strategy, t.session].filter(Boolean).join(' · ') || '—'}</td>
                            </tr>
                          ))}
                          <tr>
                            <td><strong>Total</strong></td><td /><td /><td /><td /><td />
                            <td className={toneOf(payloadNetPnlBase(trd).value)}>
                              <strong>{payloadNetPnlBase(trd).value === null ? '—' : fmtMoney(payloadNetPnlBase(trd).value, base)}</strong>
                              {fxExcludedNote(fxMissing, payloadNetPnlBase(trd).excluded, base) && (
                                <div className="muted small">{fxExcludedNote(fxMissing, payloadNetPnlBase(trd).excluded, base)}</div>
                              )}
                            </td>
                            <td />
                          </tr>
                        </tbody>
                      </table></div>
                      {trd.trades.length > 100 && (
                        <p className="muted small">Showing the first 100 trades; the PDF register lists up to 300.</p>
                      )}
                    </div>
                  )}
                </>
              )}
            </>
          )}

          {budgetsSection && (
            <ModuleSection title="Budgets" section={budgetsSection} base={base}
              rowsKey={['budgets', 'items', 'rows']}
              sub="Planned vs actual per budget in this period." />
          )}
          {planningSection && (
            <ModuleSection title="Planning" section={planningSection} base={base}
              rowsKey={['plans', 'items', 'rows']}
              sub="Planned vs actual, difference and status per plan." />
          )}
          {workSection && (
            <ModuleSection title="Work hours" section={workSection} base={base}
              rowsKey={['shifts', 'entries', 'items', 'rows']} work
              sub="Worked and paid hours, overtime, and every entry in this period — shifts are work entries only; leave and holidays are listed as entries, unpaid leave as unpaid." />
          )}

          {!fin && !trd && !budgetsSection && !planningSection && !workSection && (
            <div className="card"><Empty title="Nothing in this report"
              hint="This scope returned no finance or trading section for the selected period." /></div>
          )}

          {includeAttachments && (
            <section className={`fj-appendix${(report.attachments || []).length ? '' : ' fj-appendix-empty'}`}>
              <SectionHead title="Appendix — Trade Photos"
                sub={(report.attachments || []).length
                  ? `${countLabel(report.attachments.length, 'photo')} from trades in this period, in chronological order.`
                  : 'No trade photos were recorded for trades in this period.'} />
              {(report.attachments || []).length > 0 && (
                <div className="fj-appendix-grid">
                  {report.attachments.map((item, i) => (
                    <figure key={`${item.trade_id}-${item.filename}-${i}`}>
                      {item.data_uri
                        ? <img src={item.data_uri} alt={`${item.instrument || 'Trade'} screenshot`} loading="lazy" decoding="async" />
                        : <div className="fj-appendix-missing">Photo could not be loaded</div>}
                      <figcaption>
                        {item.instrument || 'Trade'}
                        {item.date ? ` · ${fmtDate(item.date)}` : ''}
                        {item.caption ? ` — ${item.caption}` : ''}
                      </figcaption>
                    </figure>
                  ))}
                </div>
              )}
            </section>
          )}

          <div className="fj-doc-footer">
            <span>FinJournal OS — {scope === 'combined' ? 'Combined' : scope === 'finance' ? 'Finance' : 'Trading'} Report — {periodLabel}</span>
            <span>Generated {report.generated_at_label || fmtDate(today())}</span>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Formal print document styles, scoped to .fj-doc inside this view only
 * (styles.css is owned by the design workstream). On paper the preview
 * becomes an official document matching the server PDF: wordmark header
 * block with a turquoise rule, meta ledger, section rules, shaded table
 * headers, zebra rows, right-aligned amounts, formal KPI boxes and a
 * footer line. Screen rendering is unchanged apart from the appendix.
 */
const FJ_REPORT_CSS = `
.fj-print-head{display:none}
.fj-attach-toggle{display:flex;gap:10px;align-items:flex-start;cursor:pointer;font-size:.92rem;line-height:1.5}
.fj-attach-toggle input{margin-top:3px;width:16px;height:16px;accent-color:#0e7c86;flex:none}
.fj-appendix{margin-top:22px}
.fj-appendix-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(280px,100%),1fr));gap:14px}
.fj-appendix figure{margin:0;border:1px solid var(--border,#d7e3e3);border-radius:4px;padding:8px}
.fj-appendix img{width:100%;height:auto;display:block;border-radius:2px}
.fj-appendix figcaption{text-align:center;font-size:.82rem;color:var(--muted,#5b6b76);margin-top:7px}
.fj-appendix-missing{padding:32px 12px;text-align:center;color:var(--muted,#5b6b76);font-size:.88rem}
.fj-doc-footer{display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-top:22px;padding-top:8px;border-top:1px solid var(--border,#d7e3e3);font-size:.82rem;color:var(--muted,#5b6b76)}
@media print{
  .fj-doc{color:#16232c;font-size:10.5pt;line-height:1.45}
  .fj-print-head{display:block;margin-bottom:16px}
  .fj-print-brand{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:1.4px solid #0e7c86;padding-bottom:7px}
  .fj-print-wordmark{font-size:14pt;font-weight:700;color:#0b5563;line-height:1.15}
  .fj-print-brandsub{font-size:7pt;letter-spacing:.14em;color:#8a99a3;margin-top:2px}
  .fj-print-doclabel{text-align:right;font-size:8pt;font-weight:700;letter-spacing:.12em;color:#5b6b76}
  .fj-print-docperiod{font-size:10pt;font-weight:400;letter-spacing:0;color:#16232c;margin-top:2px}
  .fj-print-title{font-size:21pt;line-height:1.2;color:#16232c;margin:12px 0 2px}
  .fj-print-subtitle{color:#5b6b76;font-size:10pt;margin:0 0 10px}
  .fj-print-meta{width:100%;border-collapse:collapse;font-size:9pt}
  .fj-print-meta th{text-align:left;font-size:7.5pt;letter-spacing:.08em;color:#8a99a3;background:none;padding:5px 8px 5px 0;border-top:.5px solid #d7e3e3;border-bottom:.5px solid #d7e3e3;white-space:nowrap}
  .fj-print-meta td{padding:5px 16px 5px 0;border-top:.5px solid #d7e3e3;border-bottom:.5px solid #d7e3e3;color:#16232c}
  .fj-doc .section-head{border-bottom:1.2px solid #0e7c86;padding-bottom:5px;margin:20px 0 11px;break-after:avoid;page-break-after:avoid}
  .fj-doc .section-head h2{font-size:13pt;color:#16232c;margin:0}
  .fj-doc .section-head p{color:#5b6b76;font-size:9pt;margin:3px 0 0}
  .fj-doc h3{color:#0b5563;font-size:11pt;margin:14px 0 6px;break-after:avoid;page-break-after:avoid}
  .fj-doc .card{border:none!important;padding:0!important;background:#fff!important;box-shadow:none!important;break-inside:auto;page-break-inside:auto}
  .fj-doc .table-wrap{border:none!important;box-shadow:none!important;break-inside:auto;page-break-inside:auto;overflow:visible}
  .fj-doc table{width:100%;border-collapse:collapse;font-size:9.5pt}
  .fj-doc thead{display:table-header-group}
  .fj-doc th{background:#0f4c4c!important;color:#fff!important;text-align:left;font-size:9pt;padding:6px 8px;border:.5px solid #d7e3e3;print-color-adjust:exact;-webkit-print-color-adjust:exact}
  .fj-doc td{padding:5px 8px;border:.5px solid #d7e3e3;color:#16232c;font-variant-numeric:tabular-nums}
  .fj-doc th:not(:first-child),.fj-doc td:not(:first-child){text-align:right}
  .fj-doc tbody tr:nth-child(even){background:#f2f7f7!important;print-color-adjust:exact;-webkit-print-color-adjust:exact}
  .fj-doc tr{break-inside:avoid;page-break-inside:avoid}
  .fj-doc .stat{border:1px solid #d7e3e3!important;border-radius:2px!important;background:#fff!important;padding:10px 12px;break-inside:avoid;page-break-inside:avoid}
  .fj-doc .stat-label{text-transform:uppercase;letter-spacing:.07em;font-size:7.5pt;color:#5b6b76}
  .fj-doc .stat-value{color:#16232c;font-size:14pt;font-variant-numeric:tabular-nums}
  .fj-doc .stat-sub{color:#5b6b76;font-size:8.5pt}
  .fj-doc .badge{border-radius:2px}
  .fj-doc .chart-box,.fj-doc .chart-box-sm,.fj-doc .chart-box-lg{break-inside:avoid;page-break-inside:avoid}
  .fj-appendix{break-before:page;page-break-before:always;margin-top:0}
  .fj-appendix-empty{break-before:auto;page-break-before:auto;margin-top:20px}
  .fj-appendix-grid{grid-template-columns:1fr 1fr;gap:12px}
  .fj-appendix figure{border:1px solid #d7e3e3;border-radius:0;padding:8px;break-inside:avoid;page-break-inside:avoid}
  .fj-appendix figcaption{color:#5b6b76;font-size:8.5pt}
  .fj-doc-footer{border-top:.5px solid #d7e3e3;color:#5b6b76;font-size:8.5pt;margin-top:20px}
}
`;

const MONEY_KEYS = ['planned_amount', 'planned', 'actual_amount', 'actual', 'amount', 'difference', 'remaining', 'target_amount'];
const HOUR_KEYS = ['hours', 'total_hours', 'overtime_hours', 'overtime', 'contract_hours', 'break_minutes'];
const COLUMN_LABELS = {
  name: 'Name', title: 'Name', kind: 'Kind', category_name: 'Category', category: 'Category',
  month: 'Month', period: 'Period', date: 'Date', status: 'Status',
  planned_amount: 'Planned', planned: 'Planned', actual_amount: 'Actual', actual: 'Actual',
  amount: 'Amount', difference: 'Difference', remaining: 'Remaining',
  progress: 'Progress', progress_percent: 'Progress', progress_pct: 'Progress', percent_used: 'Used',
  hours: 'Hours', total_hours: 'Total hours', overtime_hours: 'Overtime', overtime: 'Overtime',
  contract_hours: 'Contract hours', shifts: 'Shifts', start: 'Start', end: 'End',
  entry_type: 'Type', paid: 'Paid', linked_state: 'Actual from',
};

/** Budgets / Planning / Work section of a report, rendered defensively from
 *  whatever shape the payload carries (array, or {rows|items|…, totals}). */
function ModuleSection({ title, section, base, rowsKey, sub, work = false }) {
  const rows = Array.isArray(section) ? section
    : (rowsKey.map((k) => section?.[k]).find((v) => Array.isArray(v)) || []);
  const totals = (!Array.isArray(section) && section?.totals) || {};
  // Summary cards wire from totals/section/grouped summary/detail
  // rows (v11.1) — the grouped summary alone left them showing "—".
  const { planned, actual, difference } = reportSectionTotals(section, rows);
  const sumRows = (keys) => rows.reduce((s, r) => s
    + (Number(keys.map((k) => r?.[k]).find((v) => v != null)) || 0), 0);
  const workedHours = firstDefined(totals.worked_hours, totals.hours, totals.total_hours)
    ?? (rows.length ? sumRows(['worked_hours']) : undefined);
  const paidHours = firstDefined(totals.paid_hours)
    ?? (rows.length ? sumRows(['paid_hours', 'total_hours']) : undefined);
  const overtime = firstDefined(totals.overtime_hours, totals.overtime)
    ?? (rows.length ? sumRows(['overtime_hours']) : undefined);
  // Shifts are worked entries only; leave/holiday rows are entries,
  // not shifts — the header count and the rows must say so (v11.1).
  const shiftCount = firstDefined(totals.shifts, totals.shift_count)
    ?? rows.filter((r) => r?.is_shift || r?.entry_type === 'work').length;
  const entryCount = firstDefined(totals.entries, rows.length);
  const unpaidCount = firstDefined(totals.unpaid_days)
    ?? rows.filter((r) => r?.entry_type === 'absence_unpaid').length;
  const hasLinked = rows.some((r) => Array.isArray(r?.linked_transaction_ids));
  const columns = work
    ? ['date', 'entry_type', 'paid', 'total_hours', 'overtime_hours']
      .filter((k) => rows.some((r) => r && r[k] != null && r[k] !== ''))
    : ['name', 'title', 'kind', 'category_name', 'month', 'period', 'date',
      'planned_amount', 'planned', 'actual_amount', 'actual', 'amount', 'difference',
      'remaining', 'progress_percent', 'progress', 'progress_pct', 'percent_used',
      ...(hasLinked ? ['linked_state'] : []), 'status']
      .filter((k) => k === 'linked_state'
        || rows.some((r) => r && r[k] != null && r[k] !== ''))
      // planned_amount/planned (etc.) are aliases — keep only the first present.
      .filter((k, i, arr) => {
        const alias = { planned: 'planned_amount', actual: 'actual_amount', title: 'name', progress: 'progress_percent', progress_pct: 'progress_percent', percent_used: 'progress_percent' }[k];
        return !alias || !arr.slice(0, i).includes(alias);
      })
      .slice(0, 8);

  const cell = (row, key) => {
    if (key === 'linked_state') {
      const n = (row.linked_transaction_ids || []).length;
      return n
        ? <span className="badge badge-transfer">Linked · {countLabel(n, 'transaction')}</span>
        : <span className="muted">Auto-matched</span>;
    }
    if (key === 'entry_type') return humanLabel(row.entry_type);
    if (key === 'paid') {
      // Unpaid leave is unpaid, whatever a stale paid flag says.
      const paid = row.entry_type === 'absence_unpaid' ? false : Boolean(row.paid);
      return paid
        ? <span className="badge badge-income">Paid</span>
        : <span className="badge">Unpaid</span>;
    }
    const v = row[key];
    if (v == null || v === '') return '—';
    if (key === 'status') return <span className={`status-chip ${statusChipClass(v)}`}>{humanLabel(v)}</span>;
    if (key === 'kind') return humanLabel(v);
    if (key === 'month') return monthLabel(v);
    if (key === 'date') return fmtDate(v);
    if (['progress', 'progress_percent', 'progress_pct', 'percent_used'].includes(key)) {
      const n = Number(v);
      if (!Number.isFinite(n)) return '—';
      // progress_percent is already a percent; bare progress may be a fraction.
      return `${Math.round(key === 'progress_percent' || Math.abs(n) > 1 ? n : n * 100)}%`;
    }
    if (HOUR_KEYS.includes(key)) return fmtHours(v);
    if (MONEY_KEYS.includes(key)) return fmtMoney(v, row.currency || base);
    return String(v);
  };

  return (
    <>
      <SectionHead title={title} sub={sub} />
      {(planned !== undefined || workedHours !== undefined || rows.length > 0) && (
        <div className="report-kpis print-block">
          {work ? (
            <>
              <Stat accent="saving" label="Worked hours"
                value={workedHours !== undefined ? fmtHours(workedHours) : '—'}
                sub={paidHours !== undefined ? `${fmtHours(paidHours)} paid hours (incl. paid leave)` : undefined} />
              <Stat accent="debt" label="Overtime" value={overtime !== undefined ? fmtHours(overtime) : '—'} />
              <Stat accent="trading" label="Shifts (work only)" value={shiftCount}
                sub={`${countLabel(entryCount, 'entry', 'entries')} in total, incl. leave and holidays${unpaidCount ? ` · ${countLabel(unpaidCount, 'unpaid day')}` : ''}`} />
            </>
          ) : (
            <>
              <Stat accent="trading" label="Planned" value={planned !== undefined ? fmtMoney(planned, base) : '—'}
                sub={rows.length ? `Across ${countLabel(rows.length, title === 'Budgets' ? 'budget' : 'plan')}` : undefined} />
              <Stat accent="saving" label="Actual" value={actual !== undefined ? fmtMoney(actual, base) : '—'} />
              <Stat accent="debt" label="Difference (actual − planned)"
                value={difference !== undefined ? fmtMoney(difference, base) : '—'}
                tone={difference !== undefined ? toneOf(difference) : ''} />
            </>
          )}
        </div>
      )}
      {rows.length ? (
        <div className="card print-block" style={{ marginTop: 16 }}>
          <div className="table-wrap table-plain"><table className="table-compact">
            <thead><tr>{columns.map((k) => <th key={k}>{COLUMN_LABELS[k] || k}</th>)}</tr></thead>
            <tbody>{rows.map((row, i) => (
              <tr key={row.id || i}>
                {columns.map((k) => (
                  <td key={k}>{k === 'name' || k === 'title' ? <strong>{cell(row, k)}</strong> : cell(row, k)}</td>
                ))}
              </tr>
            ))}</tbody>
          </table></div>
        </div>
      ) : (
        <div className="card print-block" style={{ marginTop: 16 }}>
          <div className="empty empty-compact">
            <p className="empty-title">No {title.toLowerCase()} in this period</p>
            <p className="muted">Nothing was recorded for this section in the selected period.</p>
          </div>
        </div>
      )}
    </>
  );
}
