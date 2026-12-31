import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api, apiBlob, asList, describeError, saveBlob } from '../api.js';
import { LOGO_REPORT_DATA_URI } from '../lib/logo-data.js';
import { directionLabel, normalizeDirection, typeColor, typeKeyOf } from '../financeTypes.js';
import {
  countLabel, currentMonth, debtMagnitude, debtMovement, debtSplitLabel, downloadCsv,
  fmtDate, fmtDebtNet, fmtHours,
  fmtMoney, fmtPct, fmtSignedMoney, fxExcludedNote, fxMissingOf, humanLabel, monthLabel,
  accountBaseBalance, normalizeDebtRows, payloadNetPnlBase, reportSectionTotals,
  reportTradeStatus,
  statusChipClass, today, tradeFxMissing, tradePnlBase, tradeStatusCounts, TRADE_STATUS_LABELS,
} from '../utils.js';
import { DateInput, Empty, ErrorBox, Field, Icon, Loading, MonthPicker, SectionHead, Stat, toneOf, NumericInput, useNotice } from '../components/ui.jsx';
import { CashFlowChart, DonutChart, MonthlyBars, BreakdownChart } from '../components/charts.jsx';
import { presetText, userText } from '../lib/userText.js';
import { planGroups, planGroupText } from '../lib/planSummary.js';
import { tradeEffectiveDate } from '../lib/compute.js';
import { getLanguage, getNumberLocale, translateText } from '../lib/i18n.js';

const SCOPES = [
  { id: 'finance', label: 'Finance', module: 'finance' },
  { id: 'trading', label: 'Trading', module: 'trading' },
  { id: 'combined', label: 'Combined', module: null },
];
const PERIODS = [
  { id: 'month', label: 'Month' },
  { id: 'year', label: 'Year' },
  { id: 'custom', label: 'Custom range' },
  { id: 'all', label: 'All time' },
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
      <div className="table-wrap table-plain fj-table-breakdown"><table className="table-compact fit-table report-cards">
        <thead><tr>
          <th>{title.replace(/^By (.)/, (all, first) => first.toUpperCase())}</th>
          {hasSplit && <><th>Received (+)</th><th>Paid (−)</th></>}
          <th>Amount</th>
          {hasCount && <th>Transactions</th>}
        </tr></thead>
        <tbody>{rows.map((r, i) => (
          <tr key={`${r.name}-${i}`}>
            <td><strong>{r.direction ? directionLabel(r.direction) : presetText(r.name)}</strong></td>
            {hasSplit && <>
              <td data-label="Received (+)" className="pos">{r.received !== undefined ? fmtSignedMoney(r.received, base, 'receive') : '—'}</td>
              <td data-label="Paid (−)" className="neg">{r.paid !== undefined ? fmtSignedMoney(r.paid, base, 'payment') : '—'}</td>
            </>}
            <td data-label="Amount" className={title === 'By type' ? '' : r.direction ? (r.direction === 'receive' ? 'pos' : 'neg')
              : signed ? (r.amount > 0 ? 'pos' : r.amount < 0 ? 'neg' : '') : ''}
              style={title === 'By type' ? { color: typeColor(r.name) } : undefined}>
              <strong>{r.direction
                ? fmtSignedMoney(r.amount, base, r.direction)
                : fmtMoney(/debt|saving/i.test(String(r.name)) ? Math.abs(r.amount) : r.amount, base)}</strong>
            </td>
            {hasCount && <td data-label="Transactions">{r.count || '—'}</td>}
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
  const [printing, setPrinting] = useState(false);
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

  const periodValid = period === 'all' ? true
    : period === 'month' ? /^\d{4}-\d{2}$/.test(month)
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

  // The API labels a custom range with raw ISO dates ("2024-01-01 to
  // 2026-12-18"); never show that, and never repeat the range twice.
  // Display dates are always dd/mmm/yyyy, and All time stays "All time".
  const rangeLabel = report?.period?.start && report?.period?.end
    ? `${fmtDate(report.period.start)} – ${fmtDate(report.period.end)}` : null;
  const apiLabel = report?.period?.label;
  const apiLabelIsIsoRange = /^\d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}$/.test(apiLabel || '');
  const periodLabel = period === 'all' ? 'All time'
    : apiLabelIsIsoRange && rangeLabel ? rangeLabel
    : apiLabel || (period === 'month' ? monthLabel(month)
      : period === 'year' ? String(year) : `${fmtDate(start)} – ${fmtDate(end)}`);
  const metaPeriod = period === 'all' && rangeLabel ? `All time · ${rangeLabel}` : rangeLabel || periodLabel;
  const fileSlug = `finjournal-${scope}-report-${period === 'month' ? month : period === 'year' ? year : period === 'all' ? 'all-time' : `${start}-to-${end}`}`;
  // CSV button names the period it will actually export (v11.1).
  const csvPeriodLabel = period === 'all' ? 'All time'
    : period === 'month' ? monthLabel(month)
    : period === 'year' ? String(year) : `${fmtDate(start)} – ${fmtDate(end)}`;

  async function downloadPdf() {
    setBusy('pdf'); setError(''); setNotice('');
    try {
      const { blob, filename } = await apiBlob(`/reports/pdf?${query}${appendixQuery}`, `${fileSlug}.pdf`, { timeoutMs: 90000 });
      saveBlob(blob, filename);
      setNotice(`PDF downloaded: ${filename}`);
    } catch (e) { setError(describeError(e)); } finally { setBusy(''); }
  }

  // v13.0.1 — Print must never be blank on iPhone/iPad. iOS Safari
  // paginates the app shell + break-inside:avoid blocks as blank
  // pages, so on iOS/touch devices Print generates the SAME formal
  // PDF as Download/Email and opens it in the PDF viewer, where the
  // share sheet offers Print. Desktop keeps window.print().
  async function printReport() {
    const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent)
      || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (!isIOS) {
      // The charts take their paper size first, then the page prints.
      setPrinting(true);
      window.addEventListener('afterprint', () => setPrinting(false), { once: true });
      await new Promise((resolve) => { setTimeout(resolve, 700); });
      window.print();
      return;
    }
    // Open the viewer tab synchronously (inside the tap) so Safari
    // does not block it after the PDF request finishes.
    const viewer = window.open('', '_blank');
    setBusy('print'); setError(''); setNotice('');
    try {
      const { blob, filename } = await apiBlob(`/reports/pdf?${query}${appendixQuery}`, `${fileSlug}.pdf`, { timeoutMs: 90000 });
      const pdfBlob = blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' });
      const file = new File([pdfBlob], filename, { type: 'application/pdf' });
      if (!viewer && navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: filename });
        setNotice('Choose Print in the share sheet to print the report.');
      } else if (viewer) {
        const url = URL.createObjectURL(pdfBlob);
        viewer.location.href = url;
        setTimeout(() => URL.revokeObjectURL(url), 120000);
        setNotice('Report opened as PDF — tap Share, then Print.');
      } else {
        saveBlob(pdfBlob, filename);
        setNotice(`PDF downloaded: ${filename} — open it and tap Share, then Print.`);
      }
    } catch (e) {
      if (viewer) viewer.close();
      if (e?.name !== 'AbortError') setError(describeError(e));
    } finally { setBusy(''); }
  }

  async function emailPdf() {
    setBusy('email'); setError(''); setNotice('');
    try {
      // No recipient is ever sent: the server emails the signed-in account address.
      const res = await api(`/reports/email${includeAttachments ? '?include_attachments=true' : ''}`, { method: 'POST', body: params, timeoutMs: 120000 });
      setNotice(`Report sent to ${res?.sent_to || user?.email}.`);
    } catch (e) {
      // Precise server message + error_code + hint — never a generic failure.
      setError(`Could not email the report: ${describeError(e)}`);
    } finally { setBusy(''); }
  }

  async function exportCsv(kind) {
    setBusy(`csv-${kind}`); setError(''); setNotice('');
    try {
      // Every CSV covers the SAME period its button names (v11.1).
      const range = period === 'all'
        ? { start: '0000-01-01', end: '9999-12-31', slug: 'all-time' }
        : period === 'month' ? { start: `${month}-01`, end: `${month}-31`, slug: month }
        : period === 'year' ? { start: `${year}-01-01`, end: `${year}-12-31`, slug: String(year) }
        : { start, end, slug: `${start}-to-${end}` };
      const inRange = (date) => {
        const d = String(date || '').slice(0, 10);
        return d && d >= range.start && d <= range.end;
      };
      if (kind === 'transactions') {
        // The rows carry ids; the file must show the names.
        const [transactions, accounts, categories] = (await Promise.all([
          api(period === 'month' ? `/transactions?month=${month}&limit=all` : '/transactions?limit=all'),
          api('/accounts'), api('/categories?include_archived=true'),
        ])).map(asList);
        const nameIn = (list, id) => list.find((x) => String(x.id) === String(id))?.name || '';
        const rows = transactions.filter((t) => inRange(t.date)).map((t) => ({
          date: t.date, description: t.description || '',
          type: t.type_name || t.type || '', subtype: t.subtype_name || '',
          category: nameIn(categories, t.category_id),
          direction: normalizeDirection(t.direction) || (t.type === 'income' ? 'receive' : 'payment'),
          amount: t.amount, currency: t.currency || base,
          account: nameIn(accounts, t.account_id), notes: t.notes || '',
        }));
        setNotice(downloadCsv(`FinJournal-OS-Transactions-${range.slug}.csv`, rows)
          ? `Exported ${countLabel(rows.length, 'transaction')} for ${csvPeriodLabel}.`
          : `No transactions to export for ${csvPeriodLabel}.`);
      } else if (kind === 'shopping') {
        // Lists dated in the chosen period, one row per item with its
        // quantity and unit — a checklist export, no prices.
        const rows = asList(await api('/shopping/lists'))
          // Templates are reusable starting points, not shopping in
          // the period, so they stay out of the export.
          .filter((list) => !list.is_template && inRange(list.date || list.created_at))
          .flatMap((list) => (list.items || []).map((item) => ({
            list: list.name, date: list.date || '', store: list.store || '',
            item: item.name, quantity: item.quantity, unit: item.unit || '',
            type: item.type || '', subtype: item.subtype || '',
            category: item.category || '', checked: item.checked ? 'Yes' : 'No',
            note: item.note || '',
          })));
        setNotice(downloadCsv(`FinJournal-OS-Shopping-${range.slug}.csv`, rows)
          ? `Exported ${countLabel(rows.length, 'shopping item')} for ${csvPeriodLabel}.`
          : `No shopping items to export for ${csvPeriodLabel}.`);
      } else {
        // The same trades as the report: by close date, open ones by open date.
        const rows = asList(await api('/trades?limit=all')).filter((t) => inRange(tradeEffectiveDate(t))).map((t) => ({
          instrument: t.instrument, direction: t.direction, entry_price: t.entry_price ?? '', exit_price: t.exit_price ?? '',
          stop_loss: t.stop_loss ?? '', take_profit: t.take_profit ?? '', lot_size: t.lot_size ?? '', risk_amount: t.risk_amount ?? '',
          gross_profit_loss: t.gross_profit_loss ?? '', commission: t.commission ?? '', swap: t.swap ?? '',
          profit_loss: t.profit_loss ?? '',
          currency: t.currency || base, status: t.status, order_type: t.order_type, risk_reward: t.risk_reward ?? '',
          strategy: t.strategy || '', session: t.session || '', opened_at: t.opened_at || '', closed_at: t.closed_at || '',
          emotions: t.emotions || '', notes: t.notes || '',
        }));
        setNotice(downloadCsv(`FinJournal-OS-Trades-${range.slug}.csv`, rows)
          ? `Exported ${countLabel(rows.length, 'trade')} for ${csvPeriodLabel}.`
          : `No trades to export for ${csvPeriodLabel}.`);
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
  const shoppingSection = report?.shopping;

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
    { label: 'Income', value: fmtMoney(fin.income, base), tone: 'pos', semantic: 'income' },
    { label: 'Expenses', value: fmtMoney(fin.expense, base), tone: 'neg', semantic: 'expenses' },
    { label: 'Net', value: fmtMoney(fin.net, base), tone: toneOf(fin.net), sub: 'Income minus expenses' },
    ...(finSaving !== undefined ? [{
      label: 'Saving movement', value: fmtMoney(finSaving, base), tone: toneOf(finSaving),
      sub: 'Set aside — not an expense', semantic: 'saving',
    }] : []),
    ...(finDebt !== undefined ? [{
      label: 'Debt movement', value: fmtMoney(finDebt, base), semantic: 'debt',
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
        <div><h2>Reports</h2><p className="page-intro intro-text">Finance and trading reports by month, year, custom range or all time — preview, print, PDF or email.</p></div>
      </div>

      <div className="card report-controls report-controls-box no-print">
        <div className="report-control-row">
          <Field label="Scope">
            <div className="segmented" role="group" aria-label="Report scope">
              {scopes.map((s) => (
                <button key={s.id} type="button" aria-pressed={scope === s.id} className={`segmented-btn${scope === s.id ? ' active' : ''}`} onClick={() => setScope(s.id)}>{s.label}</button>
              ))}
            </div>
          </Field>
          <Field label="Period">
            <div className="segmented" role="group" aria-label="Report period">
              {PERIODS.map((p) => (
                <button key={p.id} type="button" aria-pressed={period === p.id} className={`segmented-btn${period === p.id ? ' active' : ''}`} onClick={() => setPeriod(p.id)}>{p.label}</button>
              ))}
            </div>
          </Field>
          {period === 'month' && (
            <Field label="Month"><MonthPicker required value={month} onChange={(v) => v && setMonth(v)} ariaLabel="Report month" /></Field>
          )}
          {period === 'year' && (
            <Field label="Year">
              <NumericInput integer min="2000" max="2100" value={year}
                onChange={(v) => setYear(v === '' ? '' : Number(v))} />
            </Field>
          )}
          {period === 'custom' && (
            <>
              <Field label="From"><DateInput value={start} max={end || undefined} ariaLabel="Report from date" onChange={setStart} /></Field>
              <Field label="To"><DateInput value={end} min={start || undefined} ariaLabel="Report to date" onChange={setEnd} /></Field>
            </>
          )}
          {period === 'all' && (
            <Field label="Range">
              <p className="muted small" style={{ lineHeight: 1.55, margin: 0 }}>
                From your first to your last record{rangeLabel && <><br /><strong>{rangeLabel}</strong></>}
              </p>
            </Field>
          )}
        </div>

        <div className="report-actions report-actions-group">
          <button className="btn btn-gold" disabled={Boolean(busy) || loading || !periodValid} onClick={downloadPdf}>
            <Icon name="download" size={16} />{busy === 'pdf' ? 'Preparing PDF…' : 'Download PDF'}
          </button>
          <button className="btn" disabled={Boolean(busy) || loading || !periodValid} onClick={printReport}>
            <Icon name="print" size={16} />{busy === 'print' ? 'Preparing print…' : 'Print'}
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
              {busy === 'csv-trades' ? 'Exporting…' : `Trades CSV (${csvPeriodLabel})`}
            </button>
          )}
          {modules.shopping && (
            <button className="btn" disabled={Boolean(busy)} onClick={() => exportCsv('shopping')}>
              <Icon name="download" size={16} />
              {busy === 'csv-shopping' ? 'Exporting…' : `Shopping CSV (${csvPeriodLabel})`}
            </button>
          )}
        </div>
        <label className={`fj-attach-toggle report-attach-toggle${includeAttachments ? ' is-on' : ' is-off'}`}>
          <input type="checkbox" role="switch" aria-checked={includeAttachments} checked={includeAttachments}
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
        <div className="card"><Empty icon="calendar" title="Choose a period" hint={periodHint} /></div>
      ) : loading ? <Loading label="Building your report…" /> : !report ? (
        <div className="card"><Empty icon="reports" title="No report to show" hint="Check the period above, then try again." /></div>
      ) : (
        <div className={`report-preview fj-doc${printing ? ' is-printing' : ''}`}>
          <style>{FJ_REPORT_CSS + pageFooterCss()}</style>
          <div className="fj-print-head" aria-hidden="true">
            <div className="fj-print-brand">
              <div className="fj-print-brandleft">
                <img className="fj-print-logo" src={LOGO_REPORT_DATA_URI} alt=""
                  aria-hidden="true" width="256" height="256" />
                <div>
                <div className="fj-print-wordmark">FinJournal OS</div>
                <div className="fj-print-brandsub">Personal finance &amp; trading journal</div>
                </div>
              </div>
              <div className="fj-print-doclabel">
                <div>Financial report</div>
                <div className="fj-print-docperiod">{periodLabel}</div>
              </div>
            </div>
            <h1 className="fj-print-title">
              {`${scope === 'combined' ? 'Combined' : scope === 'finance' ? 'Finance' : 'Trading'} Report`}
            </h1>
            <p className="fj-print-subtitle">{periodLabel}</p>
            <div className="fj-print-meta">
              <div className="fj-meta-item">
                <span className="fj-meta-label">Prepared for</span>
                <span className="fj-meta-value">{userText(report.prepared_for?.name || report.generated_for?.name || user?.full_name) || '—'}
                  {(report.prepared_for?.email || report.generated_for?.email || user?.email)
                    ? <> ({String(report.prepared_for?.email || report.generated_for?.email || user.email)
                      .split('@').map((part, i, arr) => (
                        <React.Fragment key={i}>{part}{i < arr.length - 1 ? <>@<wbr /></> : ''}</React.Fragment>
                      ))})</> : ''}</span>
              </div>
              <div className="fj-meta-item">
                <span className="fj-meta-label">Base currency</span>
                <span className="fj-meta-value">{base}</span>
              </div>
              <div className="fj-meta-item">
                <span className="fj-meta-label">Period</span>
                <span className="fj-meta-value">{metaPeriod}</span>
              </div>
              <div className="fj-meta-item">
                <span className="fj-meta-label">Generated</span>
                <span className="fj-meta-value">{report.generated_at_label || fmtDate(today())}</span>
              </div>
            </div>
          </div>
          <div className="report-preview-head print-block no-print">
            <div>
              <h2>{scope === 'combined' ? 'Combined' : scope === 'finance' ? 'Finance' : 'Trading'} report — {periodLabel}</h2>
              <p className="muted" style={{ marginTop: 4 }}>
                {report.period?.start && report.period?.end
                  ? `${fmtDate(report.period.start)} – ${fmtDate(report.period.end)} · ` : ''}
                Prepared for {userText(report.generated_for?.name || user?.full_name) || 'you'}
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
            <section className="section-box report-section-box" aria-label="Finance">
              <SectionHead title="Finance" sub={`${countLabel(fin.transactions_count ?? 0, 'transaction')} in this period. Saving and debt movements are shown separately; transfers are never double-counted.`} />
              <div className="report-kpis print-block kpi-cards kpi-caption-reserve">
                {finKpis.map((k) => <Stat key={k.label} label={k.label} value={k.value} tone={k.tone} sub={k.sub} semantic={k.semantic} />)}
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
                    <CashFlowChart rows={normalizeDebtRows(fin.daily || fin.monthly || [])} base={base} />
                    <DonutChart
                      rows={expenseCategories.map((c) => ({
                        ...c, name: presetText(c.name ?? c.category ?? c.category_name),
                      }))}
                      base={base} title="Spending by category" sub="Expense categories in this period."
                      emptyTitle="No categorised spending" emptyHint="Categorised expenses in this period will appear here." />
                  </div>

                  {(byType.length > 0 || bySubtype.length > 0 || byDirection.length > 0) && (
                    <div className="grid grid-3 report-breakdowns" style={{ marginTop: 16 }}>
                      <BreakdownTable title="By type" rows={byType} base={base} />
                      <BreakdownTable title="By subtype" rows={bySubtype} base={base} />
                      <BreakdownTable title="By direction" rows={byDirection} base={base} signed />
                    </div>
                  )}

                  {byCategory.length > 0 && (
                    <div className="card print-block" style={{ marginTop: 16 }}>
                      <h3>By category</h3>
                      <div className="table-wrap table-plain fj-table-category"><table className="table-compact fit-table report-cards">
                        <thead><tr><th>Category</th><th>Type</th><th>Subtype</th><th>Direction</th><th>Amount</th></tr></thead>
                        <tbody>{byCategory.map((c, i) => {
                          const dir = normalizeDirection(c.direction);
                          const typeName = c.type_name || c.type || '—';
                          return (
                            <tr key={`${c.category}-${typeName}-${i}`}>
                              <td><strong>{presetText(c.category || c.category_name || c.name) || 'Uncategorised'}</strong></td>
                              <td data-label="Type"><span className={`badge badge-${typeKeyOf(typeName)}`}>{presetText(typeName)}</span></td>
                              <td data-label="Subtype">{presetText(c.subtype_name || c.subtype || '—')}</td>
                              <td data-label="Direction">{dir ? <span className={`badge ${dir === 'receive' ? 'badge-receive' : 'badge-payment'}`}>{directionLabel(dir)}</span> : '—'}</td>
                              <td data-label="Amount" style={{ color: typeColor(typeName) }}>
                                <strong>{dir ? fmtSignedMoney(c.amount, base, dir) : fmtMoney(c.amount, base)}</strong>
                              </td>
                            </tr>
                          );
                        })}</tbody>
                      </table></div>
                    </div>
                  )}

                  {(fin.monthly || []).length > 0 && (
                    <div className="table-wrap print-block fj-table-monthly" style={{ marginTop: 16 }}><table className="fit-table report-cards">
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
                          <td data-label="Income" className="pos">{fmtMoney(m.income, base)}</td>
                          <td data-label="Expenses" className="neg">{fmtMoney(m.expense, base)}</td>
                          {monthlyHasSaving && <td data-label="Saving" className="saving-text">{fmtMoney(Math.abs(Number(firstDefined(m.saving, m.savings, 0))), base)}</td>}
                          {monthlyHasDebt && <td data-label="Debt movement" className="debt-text">{fmtMoney(debtMovement(m).gross ?? debtMagnitude(m) ?? 0, base)}</td>}
                          {monthlyHasDebtSplit && <>
                            <td data-label="Debt received" className="debt-text">{fmtMoney(debtMovement(m).received || 0, base)}</td>
                            <td data-label="Debt paid" className="debt-text">{fmtMoney(debtMovement(m).paid || 0, base)}</td>
                            <td data-label="Debt net">{fmtDebtNet(debtMovement(m).net, base)}</td>
                          </>}
                          <td data-label="Net" className={toneOf(m.net)}><strong>{fmtMoney(m.net, base)}</strong></td>
                        </tr>
                      ))}</tbody>
                    </table></div>
                  )}

                  {(fin.accounts || []).length > 0 && (
                    <div className="card print-block" style={{ marginTop: 16 }}>
                      <h3>Account balances</h3>
                      <p className="muted small">Current balances in each account's own currency and converted to {base}.</p>
                      <div className="table-wrap table-plain fj-table-accounts"><table className="table-compact fit-table report-cards">
                        <thead><tr><th>Account</th><th>Type</th><th>Currency</th><th>Balance (native)</th><th>Balance ({base})</th></tr></thead>
                        <tbody>
                          {fin.accounts.map((a) => (
                            <tr key={a.id || a.name}>
                              <td><strong>{userText(a.name)}</strong></td>
                              <td data-label="Type">{a.type || '—'}</td>
                              <td data-label="Currency">{a.currency || '—'}</td>
                              <td data-label="Balance (native)">{fmtMoney(a.balance, a.currency || base)}</td>
                              <td data-label={`Balance (${base})`}>{(() => {
                                const conv = accountBaseBalance(a, base, { missingCurrencies: fxMissing });
                                return conv !== null
                                  ? <strong>{fmtMoney(conv, base)}</strong>
                                  : <span className="badge badge-pending fx-warning">no {a.currency} rate — excluded</span>;
                              })()}</td>
                            </tr>
                          ))}
                          <tr>
                            <td><strong>Total</strong></td><td /><td /><td />
                            <td data-label={`Balance (${base})`}><strong>{fmtMoney(fin.accounts_total_base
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
            </section>
          )}

          {trd && (
            <section className="section-box report-section-box" aria-label="Trading">
              <SectionHead title="Trading"
                sub={`${countLabel(trd.total_trades ?? 0, 'trade')} · ${countLabel(trd.closed_trades ?? 0, 'closed trade')} in this period.`} />
              <div className="grid grid-4 print-block report-kpis-trading kpi-cards kpi-caption-reserve">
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
                <Stat accent="income" label="Profit factor" value={trd.profit_factor == null ? '—' : fmtNumber(trd.profit_factor)} />
                <Stat accent="trading" label="Average RR" value={trd.average_rr == null ? '—' : `${fmtNumber(trd.average_rr)}R`} />
                <Stat accent="expense" label="Max drawdown" value={trd.max_drawdown == null ? '—' : fmtMoney(-Math.abs(Number(trd.max_drawdown) || 0), base)} tone={Number(trd.max_drawdown) > 0 ? 'neg' : ''} />
                <Stat accent="trading" label="Total trades" value={trd.total_trades ?? 0} />
                {Boolean(trd.commission_total || trd.swap_total) && (
                  <Stat accent="expense" label="Broker costs"
                    value={fmtMoney((trd.commission_total || 0) + (trd.swap_total || 0), base)}
                    tone={toneOf((trd.commission_total || 0) + (trd.swap_total || 0))}
                    sub="Commission and swap, already in the net PnL" />
                )}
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
                  <div className="grid grid-3 report-breakdown-charts" style={{ marginTop: 16 }}>
                    <BreakdownChart title="By instrument" base={base}
                      rows={(trd.by_instrument || []).map((r) => ({ name: r.name, value: r.net_pnl, trades: r.trades, win_rate: r.win_rate }))} />
                    <BreakdownChart title="By strategy" base={base}
                      rows={(trd.by_strategy || []).map((r) => ({ name: userText(r.name), value: r.net_pnl, trades: r.trades, win_rate: r.win_rate }))} />
                    <BreakdownChart title="By session" base={base}
                      rows={(trd.by_session || []).map((r) => ({ name: r.name, value: r.net_pnl, trades: r.trades, win_rate: r.win_rate }))} />
                  </div>
                  {(trd.monthly || []).length > 0 && (
                    <div className="table-wrap print-block fj-table-pnl" style={{ marginTop: 16 }}><table className="fit-table report-cards">
                      <thead><tr><th>Month</th><th>Trades</th><th>Net PnL</th></tr></thead>
                      <tbody>{trd.monthly.map((m) => (
                        <tr key={m.month}>
                          <td><strong>{monthLabel(m.month)}</strong></td>
                          <td data-label="Trades">{m.trades ?? '—'}</td>
                          <td data-label="Net PnL" className={toneOf(m.net_pnl)}><strong>{fmtMoney(m.net_pnl, base)}</strong></td>
                        </tr>
                      ))}</tbody>
                    </table></div>
                  )}

                  {(trd.trades || []).length > 0 && (
                    <div className="card print-block" style={{ marginTop: 16 }}>
                      <h3>Trade register</h3>
                      <div className="table-wrap table-plain fj-table-trades"><table className="table-compact fit-table report-cards">
                        <thead><tr>
                          <th>Date</th><th>Instrument</th><th>Dir.</th><th>Entry</th><th>Exit</th>
                          <th>Lot</th><th>PnL</th><th>Strategy · Session</th>
                        </tr></thead>
                        <tbody>
                          {trd.trades.slice(0, 100).map((t) => (
                            <tr key={t.id}>
                              <td className="date-cell">{fmtDate(t.date)}</td>
                              <td data-label="Instrument"><strong>{t.instrument}</strong></td>
                              <td data-label="Dir.">{t.direction === 'sell' ? 'Sell' : 'Buy'}</td>
                              <td data-label="Entry">{fmtPrice(t.entry_price)}</td>
                              <td data-label="Exit">{fmtPrice(t.exit_price)}</td>
                              <td data-label="Lot">{fmtPrice(t.lot_size)}</td>
                              <td data-label="PnL" className={reportTradeStatus(t) === 'closed' ? toneOf(t.profit_loss ?? t.pnl) : ''}>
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
                              <td data-label="Strategy · Session">{t.strategy && t.session
                                ? <>{userText(t.strategy)}{' · '}{t.session}</>
                                : userText(t.strategy) || t.session || '—'}</td>
                            </tr>
                          ))}
                          <tr>
                            <td><strong>Total</strong></td><td /><td /><td /><td /><td />
                            <td data-label="PnL" className={toneOf(payloadNetPnlBase(trd).value)}>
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
            </section>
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
          {shoppingSection && <ShoppingReportSection section={shoppingSection} />}

          {!fin && !trd && !budgetsSection && !planningSection && !workSection && !shoppingSection && (
            <div className="card"><Empty icon="reports" title="Nothing in this report"
              hint="This scope returned no finance or trading section for the selected period." /></div>
          )}

          {includeAttachments && (
            <section className={`fj-appendix section-box report-section-box report-appendix-box${(report.attachments || []).length ? '' : ' fj-appendix-empty'}`}
              aria-label="Appendix — Trade Photos">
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

          <footer className="fj-doc-footer section-box report-footer-box">
            <span>FinJournal OS | Confidential Financial Report |</span>
            <span>Generated {report.generated_at_label || fmtDate(today())}</span>
          </footer>
        </div>
      )}
    </div>
  );
}

/**
 * Formal print document styles (v13.3 colours; v13.0 layout),
 * scoped to .fj-doc inside this view; styles.css carries the @page
 * footer and generic print rules. On paper the preview becomes a
 * compact bank-statement document matching the generated/emailed
 * PDF: every report colour at 40% transparency -- main #00cdc6
 * (rgba(0,205,198,.4)) for the header band and table headers with
 * navy text/headings and light grey backgrounds/borders, meta
 * ledger, small equal-height KPI cards (semantic cards filled
 * with Income #4DE58C / Expenses #DF2020 / Saving #20dfcc /
 * Debt #DF8F20, each at 40%, navy text on each), charts in the
 * same 40% semantic fills (screen chart fills are recoloured by
 * fill-attribute selectors below, print only), zebra rows and
 * right-aligned tabular amounts. No top accent line on any
 * box/card and no heading underline accent segment. Semantic
 * small text uses darkened variants. Screen rendering is
 * unchanged apart from the appendix.
 */
/* The footer the browser prints on every page, in the app's language. */
function pageFooterCss() {
  const [before, between] = translateText('Page {0} of {1}').split(/\{\d\}/);
  const numbers = getLanguage() === 'fa' ? ', persian' : '';
  return `@media print{@page{
    @bottom-left{content:"${translateText('FinJournal OS | Confidential Financial Report')}"}
    @bottom-right{content:"${before}" counter(page${numbers}) "${between}" counter(pages${numbers})}}}`;
}
/** A price or lot size in the reader's own digits; "—" when missing. */
const fmtPrice = (value) => (value === null || value === undefined || value === ''
  ? '—' : Number(value).toLocaleString(getNumberLocale(), { maximumFractionDigits: 5 }));
const upperFirst = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const fmtNumber = (value) => Number(value).toLocaleString(getNumberLocale(),
  { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const FJ_REPORT_CSS = `
/* A4 between its margins: what the charts measure for the paper. */
.fj-doc.is-printing{width:710px;max-width:none}
.fj-doc.is-printing :is(.report-charts,.report-breakdown-charts){grid-template-columns:minmax(0,1fr)!important}
.fj-doc.is-printing :is(.chart-box,.chart-box-dynamic){height:148px!important;min-height:0!important;max-height:none!important}
.fj-doc.is-printing .chart-box-sm{height:128px!important;min-height:0!important;max-height:none!important}
.fj-doc.is-printing .chart-box-lg{height:160px!important;min-height:0!important;max-height:none!important}

.fj-print-head{display:none}
.fj-attach-toggle{display:flex;gap:12px;align-items:flex-start;cursor:pointer;font-size:.9375rem;line-height:1.5}
.fj-attach-toggle input{margin-top:4px;width:16px;height:16px;accent-color:#4A657F;flex:none}
.fj-appendix{margin-top:24px}
.fj-appendix-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(280px,100%),1fr));gap:12px}
.fj-appendix figure{margin:0;border:1px solid var(--border,#DCE5EC);border-radius:4px;padding:8px}
.fj-appendix img{width:100%;height:auto;display:block;border-radius:2px}
.fj-appendix figcaption{text-align:center;font-size:.8125rem;color:var(--muted,#64748B);margin-top:8px}
.fj-appendix-missing{padding:32px 12px;text-align:center;color:var(--muted,#64748B);font-size:.88rem}
.fj-doc-footer{display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-top:24px;padding-top:8px;border-top:1px solid var(--border,#DCE5EC);font-size:.8125rem;color:var(--muted,#64748B)}
@media print{
  /* v13.3 main-colour/semantic palette at 40% (colours only), compact type
     (title 14.5pt, sections 11pt, body 8.8pt, tables 8.2pt).
     Keep-together: every block (KPI group, chart + legend, each
     table with its heading, budgets/planning/work blocks) has
     break-inside:avoid, so it moves whole to the next page rather
     than splitting; only a table taller than a full page splits,
     at row boundaries with the header row repeated (thead). */
  .fj-doc{--text:#202C39;--muted:#5D6B7A;--faint:#5D6B7A;--border:#DCE5EC;
    --border-strong:#DCE5EC;--surface:#ffffff;--surface-2:#F0F4F7;--surface-3:#F0F4F7;
    --inset:#F0F4F7;color:#202C39;font-size:8.8pt;line-height:1.36;
    width:100%;max-width:none;font-variant-numeric:tabular-nums}
  .fj-print-head{display:block;margin-bottom:7px;break-inside:avoid;page-break-inside:avoid}
  .fj-print-brand{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;
    background:rgba(0,205,198,.4);color:#104641;border-bottom:1.5px solid rgba(0,205,198,.4);
    border-radius:3px;padding:6px 11px;print-color-adjust:exact;-webkit-print-color-adjust:exact}
  .fj-print-brand>div{min-width:0}
  .fj-print-wordmark{font-size:12pt;font-weight:700;color:#104641;line-height:1.15}
  .fj-print-brandsub{font-size:7pt;color:#145c55;margin-top:2px}
  .fj-print-brandleft{display:flex;align-items:center;gap:8px;min-width:0}
  .fj-print-logo{width:30px;height:30px;flex:0 0 30px;border-radius:6px;
    print-color-adjust:exact;-webkit-print-color-adjust:exact}
  .fj-print-doclabel{text-align:right;font-size:7pt;font-weight:700;letter-spacing:.06em;
    text-transform:uppercase;color:#015f56;flex:0 1 auto;overflow-wrap:anywhere}
  .fj-print-docperiod{font-size:9pt;font-weight:600;letter-spacing:0;text-transform:none;color:#104641;margin-top:3px}
  .fj-print-title{font-size:14.5pt;line-height:1.16;color:#104641;margin:7px 0 1px}
  .fj-print-subtitle{color:#5D6B7A;font-size:9pt;margin:0 0 6px}
  .fj-print-meta{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));column-gap:28px;
    background:#F0F4F7;border:1px solid #DCE5EC;border-radius:3px;padding:2px 10px;
    font-size:8.8pt;print-color-adjust:exact;-webkit-print-color-adjust:exact}
  .fj-meta-item{display:grid;grid-template-columns:25mm minmax(0,1fr);gap:9px;align-items:baseline;padding:2px 0}
  .fj-meta-item:nth-child(n+3){border-top:.5px solid #DCE5EC}
  .fj-meta-label{font-size:7pt;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:#5D6B7A;white-space:nowrap}
  .fj-meta-value{color:#202C39;font-weight:600;min-width:0;overflow-wrap:break-word}
  .fj-doc .section-head{border-bottom:1px solid #DCE5EC;padding-bottom:3px;margin:9px 0 6px;
    break-after:avoid;page-break-after:avoid;position:relative}
  /* No heading underline accent segment (v13.2). */
  .fj-doc .section-head::after{display:none}
  .fj-doc .section-head h2{font-size:11pt;color:#104641;margin:0}
  .fj-doc .section-head p{color:#5D6B7A;font-size:8.5pt;margin:2px 0 0}
  .fj-doc h3{color:#104641;font-size:9.5pt;margin:7px 0 4px;break-after:avoid;page-break-after:avoid}
  .fj-doc div.print-block[style],.fj-doc .grid[style]{margin-top:7px!important}
  .fj-doc .card{border:none!important;padding:0!important;background:#fff!important;box-shadow:none!important;
    break-inside:avoid;page-break-inside:avoid}
  .fj-doc .table-wrap{border:none!important;box-shadow:none!important;break-inside:avoid;
    page-break-inside:avoid;overflow:visible!important;max-width:100%}
  .fj-doc .report-charts,.fj-doc .report-breakdowns,.fj-doc .report-breakdown-charts{
    grid-template-columns:minmax(0,1fr)!important;gap:7px}
  .fj-doc .report-charts>*,.fj-doc .report-breakdowns>*,.fj-doc .report-breakdown-charts>*{min-width:0;width:100%}
  /* KPI cards: real padding (the generic .card reset above must not
     strip it), equal height per row, sub-labels wrap inside. */
  .fj-doc .report-kpis{grid-template-columns:repeat(3,minmax(0,1fr));gap:4.5px;align-items:stretch;
    break-inside:avoid;page-break-inside:avoid}
  .fj-doc .report-kpis-trading{grid-template-columns:repeat(4,minmax(0,1fr));gap:4.5px;align-items:stretch;
    break-inside:avoid;page-break-inside:avoid}
  .fj-doc .card.stat{border:1px solid #DCE5EC!important;border-top:1.5px solid #DCE5EC!important;
    border-radius:3px!important;background:#fff!important;
    padding:5px 7px!important;height:100%;min-height:0;overflow:visible;
    display:flex;flex-direction:column;break-inside:avoid;page-break-inside:avoid;
    print-color-adjust:exact;-webkit-print-color-adjust:exact}
  .fj-doc .card.stat::before{display:none}
  .fj-doc .stat-label{text-transform:uppercase;letter-spacing:.05em;font-size:7pt;font-weight:700;color:#5D6B7A}
  .fj-doc .stat-value{font-size:10.5pt;font-weight:700;font-variant-numeric:tabular-nums;
    margin:2px 0 1px;overflow-wrap:break-word}
  /* Neutral KPI values are navy. Semantic KPI cards are filled
     with the semantic colour at 40% (background and border), with
     navy text on every blend (>= 7.4:1 on each). */
  .fj-doc .card.stat .stat-value{color:#104641!important}
  .fj-doc .card.stat.stat-semantic-income{background:rgba(77,229,140,.4)!important;border-color:rgba(77,229,140,.4)!important}
  .fj-doc .card.stat.stat-semantic-expenses{background:rgba(223,32,32,.4)!important;border-color:rgba(223,32,32,.4)!important}
  .fj-doc .card.stat.stat-semantic-saving{background:rgba(32,223,204,.4)!important;border-color:rgba(32,223,204,.4)!important}
  .fj-doc .card.stat.stat-semantic-debt{background:rgba(223,143,32,.4)!important;border-color:rgba(223,143,32,.4)!important}
  .fj-doc .card.stat.stat-semantic-income .stat-label,
  .fj-doc .card.stat.stat-semantic-income .stat-value,
  .fj-doc .card.stat.stat-semantic-income .stat-sub,
  .fj-doc .card.stat.stat-semantic-debt .stat-label,
  .fj-doc .card.stat.stat-semantic-debt .stat-value,
  .fj-doc .card.stat.stat-semantic-debt .stat-sub{color:#104641!important}
  .fj-doc .card.stat.stat-semantic-expenses .stat-label,
  .fj-doc .card.stat.stat-semantic-expenses .stat-value,
  .fj-doc .card.stat.stat-semantic-expenses .stat-sub{color:#104641!important}
  .fj-doc .card.stat.stat-semantic-saving .stat-label,
  .fj-doc .card.stat.stat-semantic-saving .stat-value,
  .fj-doc .card.stat.stat-semantic-saving .stat-sub{color:#104641!important}
  .fj-doc .report-kpis-trading .stat-value{font-size:10pt}
  .fj-doc .stat-sub{color:#5D6B7A;font-size:7.5pt;line-height:1.32;overflow-wrap:break-word}
  .fj-doc .pos{color:#2A7E4D!important}.fj-doc .neg{color:#C91D1D!important}
  .fj-doc .saving-text{color:#0b6e66!important}.fj-doc .debt-text{color:#915D15!important}
  /* Charts: dark readable text on white, centred, never split. */
  .fj-doc .card.chart-card{border:1px solid #DCE5EC!important;border-radius:3px!important;
    padding:7px 10px!important;background:#fff!important}
  .fj-doc .chart-box-lg{height:160px!important}
  .fj-doc .chart-box-sm{height:128px!important}
  .fj-doc .chart-box:not([style]){height:148px!important}
  .fj-doc .report-charts .chart-card,.fj-doc .chart-box,.fj-doc .chart-box-sm,.fj-doc .chart-box-lg{
    break-inside:avoid;page-break-inside:avoid}
  .fj-doc .chart-card-head h3{margin-top:0}
  .fj-doc .card-sub{color:#5D6B7A;font-size:8.5pt}
  /* The chart on screen, scaled to the paper: drawing it anew when
     printing starts left it empty (v14.7.0). */
  .fj-doc .recharts-wrapper{margin:0 auto;width:100%!important;height:100%!important}
  .fj-doc .recharts-wrapper>.recharts-surface{width:100%!important;height:100%!important}
  .fj-doc .recharts-cartesian-axis-tick text,.fj-doc .recharts-text{
    fill:#5D6B7A!important;font-size:10px!important}
  .fj-doc .recharts-legend-item-text,.fj-doc .recharts-legend-item-text span{
    color:#202C39!important;font-size:10.5px!important}
  .fj-doc .chart-legend{color:#202C39}
  .fj-doc .chart-legend-name{color:#202C39;white-space:normal;overflow:visible;text-overflow:clip}
  .fj-doc .chart-legend-row .muted{color:#5D6B7A}
  .fj-doc .chart-legend-row strong{color:#104641}
  .fj-doc .legend-dot{print-color-adjust:exact;-webkit-print-color-adjust:exact}
  /* Cash flow (first chart card): semantic fills at 40%, as in
     the generated PDF -- Income #4DE58C, Expenses #DF2020, Saving
     #20dfcc, Debt paid/received/movement #DF8F20, each rgba .4;
     the net line is darkened main colour #017c70 (the main blend
     is 1.2:1 on white, unreadable as a line).
     Recharts legend icons are paths with the series fill, so they
     recolour with the bars. */
  .fj-doc .report-charts .chart-card:first-child path[fill="#34c795"]{fill:rgba(77,229,140,.4)!important}
  .fj-doc .report-charts .chart-card:first-child path[fill="#f26d85"]{fill:rgba(223,32,32,.4)!important}
  .fj-doc .report-charts .chart-card:first-child path[fill="#20dfcc"]{fill:rgba(32,223,204,.4)!important}
  .fj-doc .report-charts .chart-card:first-child path[fill="#3d8fe8"]{fill:rgba(32,223,204,.4)!important}
  .fj-doc .report-charts .chart-card:first-child path[fill="#df8f20"]{fill:rgba(223,143,32,.4)!important}
  .fj-doc .report-charts .chart-card:first-child path[fill="#a78bfa"]{fill:rgba(223,143,32,.4)!important}
  .fj-doc .report-charts .chart-card:first-child path[stroke="#e6edf5"],
  .fj-doc .report-charts .chart-card:first-child circle[stroke="#e6edf5"],
  .fj-doc .report-charts .chart-card:first-child path[stroke="#00cdc6"],
  .fj-doc .report-charts .chart-card:first-child circle[stroke="#00cdc6"]{stroke:#017c70!important}
  /* Spending donut (second chart card): same series palette as the
     PDF donut, by slice/legend position -- main colour at 40%,
     then the semantic fills at 40%, then navy/grey steps. */
  .fj-doc .report-charts .chart-card:nth-child(2) .recharts-pie-sector:nth-child(1) path{fill:rgba(0,205,198,.4)!important}
  .fj-doc .report-charts .chart-card:nth-child(2) .recharts-pie-sector:nth-child(2) path{fill:rgba(223,32,32,.4)!important}
  .fj-doc .report-charts .chart-card:nth-child(2) .recharts-pie-sector:nth-child(3) path{fill:rgba(32,223,204,.4)!important}
  .fj-doc .report-charts .chart-card:nth-child(2) .recharts-pie-sector:nth-child(4) path{fill:rgba(223,143,32,.4)!important}
  .fj-doc .report-charts .chart-card:nth-child(2) .recharts-pie-sector:nth-child(5) path{fill:rgba(77,229,140,.4)!important}
  .fj-doc .report-charts .chart-card:nth-child(2) .recharts-pie-sector:nth-child(6) path{fill:#104641!important}
  .fj-doc .report-charts .chart-card:nth-child(2) .recharts-pie-sector:nth-child(7) path{fill:#5D6B7A!important}
  .fj-doc .report-charts .chart-card:nth-child(2) .recharts-pie-sector:nth-child(8) path{fill:#A9B8C6!important}
  .fj-doc .report-charts .chart-card:nth-child(2) .chart-legend-row:nth-child(1) .legend-dot{background:rgba(0,205,198,.4)!important}
  .fj-doc .report-charts .chart-card:nth-child(2) .chart-legend-row:nth-child(2) .legend-dot{background:rgba(223,32,32,.4)!important}
  .fj-doc .report-charts .chart-card:nth-child(2) .chart-legend-row:nth-child(3) .legend-dot{background:rgba(32,223,204,.4)!important}
  .fj-doc .report-charts .chart-card:nth-child(2) .chart-legend-row:nth-child(4) .legend-dot{background:rgba(223,143,32,.4)!important}
  .fj-doc .report-charts .chart-card:nth-child(2) .chart-legend-row:nth-child(5) .legend-dot{background:rgba(77,229,140,.4)!important}
  .fj-doc .report-charts .chart-card:nth-child(2) .chart-legend-row:nth-child(6) .legend-dot{background:#104641!important}
  .fj-doc .report-charts .chart-card:nth-child(2) .chart-legend-row:nth-child(7) .legend-dot{background:#5D6B7A!important}
  .fj-doc .report-charts .chart-card:nth-child(2) .chart-legend-row:nth-child(8) .legend-dot{background:#A9B8C6!important}
  .fj-doc .list-item{border-bottom:1px solid #DCE5EC;color:#202C39;padding:4px 0}
  .fj-doc .list-item .muted{color:#5D6B7A}
  /* Donut: fixed-width wrap so the centre total sits in the ring. */
  .fj-doc .chart-donut-wrap{width:min(224px,100%);margin:0 auto}
  .fj-doc .chart-donut-center span{color:#5D6B7A}
  .fj-doc .chart-donut-center strong{color:#104641}
  .fj-doc .chart-legend-rows{margin-top:6px}
  /* Tables: pale slate headers, zebra, fixed layout so wide tables fit. */
  .fj-doc table{width:100%!important;min-width:0!important;border-collapse:collapse;
    table-layout:fixed;font-size:8.2pt}
  .fj-doc thead{display:table-header-group}
  .fj-doc tfoot{display:table-footer-group}
  .fj-doc th{background:rgba(0,205,198,.4)!important;color:#104641!important;text-align:left;font-size:8pt;
    font-weight:700;line-height:1.28;white-space:normal;padding:2.5px 5px;
    border-bottom:1px solid #DCE5EC;
    overflow-wrap:break-word;print-color-adjust:exact;-webkit-print-color-adjust:exact}
  .fj-doc td{padding:2.5px 5px;border-bottom:.5px solid #DCE5EC;color:#202C39;
    font-variant-numeric:tabular-nums;vertical-align:top;overflow-wrap:break-word}
  .fj-doc th:not(:first-child),.fj-doc td:not(:first-child){text-align:right}
  .fj-doc td:not(:first-child){white-space:nowrap}
  .fj-doc td .muted{white-space:normal}
  .fj-doc tbody tr:nth-child(even){background:#F0F4F7!important;
    print-color-adjust:exact;-webkit-print-color-adjust:exact}
  .fj-doc tr{break-inside:avoid;page-break-inside:avoid}
  .fj-doc .badge{white-space:nowrap;border-radius:3px;background:#F0F4F7!important;
    color:#145c55!important;border:1px solid #DCE5EC!important;
    print-color-adjust:exact;-webkit-print-color-adjust:exact}
  .fj-doc .badge-income{background:rgba(77,229,140,.4)!important;color:#104641!important;border-color:rgba(77,229,140,.4)!important}
  .fj-doc .badge-expenses,.fj-doc .badge-expense{background:rgba(223,32,32,.4)!important;color:#104641!important;border-color:rgba(223,32,32,.4)!important}
  .fj-doc .badge-saving{background:rgba(32,223,204,.4)!important;color:#104641!important;border-color:rgba(32,223,204,.4)!important}
  .fj-doc .badge-debt{background:rgba(223,143,32,.4)!important;color:#104641!important;border-color:rgba(223,143,32,.4)!important}
  .fj-doc .status-chip.status-on-track,.fj-doc .status-chip.status-done{color:#2A7E4D!important}
  .fj-doc .status-chip.status-exceeded,.fj-doc .status-chip.status-missed{color:#C91D1D!important}
  .fj-doc .status-chip.status-near{color:#915D15!important}
  .fj-doc .fj-table-breakdown th:nth-child(1),.fj-doc .fj-table-breakdown td:nth-child(1){width:28%}
  .fj-doc .fj-table-breakdown th:nth-child(5),.fj-doc .fj-table-breakdown td:nth-child(5){width:15%}
  .fj-doc .fj-table-category th:nth-child(1),.fj-doc .fj-table-category td:nth-child(1){width:30%}
  .fj-doc .fj-table-category th:nth-child(2),.fj-doc .fj-table-category td:nth-child(2){width:15%;text-align:left}
  .fj-doc .fj-table-category th:nth-child(3),.fj-doc .fj-table-category td:nth-child(3){width:17%;text-align:left;white-space:normal}
  .fj-doc .fj-table-category th:nth-child(4),.fj-doc .fj-table-category td:nth-child(4){width:14%;text-align:left}
  .fj-doc .fj-table-category th:nth-child(5),.fj-doc .fj-table-category td:nth-child(5){width:24%}
  .fj-doc .fj-table-monthly :is(th,td){font-size:6.3pt!important;letter-spacing:0!important;padding-left:3px!important;padding-right:3px!important;overflow-wrap:normal!important;word-break:normal!important}
  .fj-doc .fj-table-module :is(th,td){font-size:7pt!important;padding-left:4px!important;padding-right:4px!important;overflow-wrap:normal!important;word-break:normal!important}
  .fj-doc .fj-table-module :is(th,td):first-child{overflow-wrap:anywhere!important}
  .fj-doc .fj-table-monthly th:nth-child(1),.fj-doc .fj-table-monthly td:nth-child(1){width:15%;white-space:normal}
  .fj-doc .fj-table-accounts th:nth-child(1),.fj-doc .fj-table-accounts td:nth-child(1){width:29%;white-space:normal}
  .fj-doc .fj-table-accounts th:nth-child(2),.fj-doc .fj-table-accounts td:nth-child(2){width:13%;text-align:left}
  .fj-doc .fj-table-accounts th:nth-child(3),.fj-doc .fj-table-accounts td:nth-child(3){width:13%;text-align:left}
  .fj-doc .fj-table-pnl th:nth-child(1),.fj-doc .fj-table-pnl td:nth-child(1){width:44%}
  .fj-doc .fj-table-trades table{font-size:8pt}
  .fj-doc .fj-table-trades th:nth-child(1),.fj-doc .fj-table-trades td:nth-child(1){width:13%}
  .fj-doc .fj-table-trades th:nth-child(2),.fj-doc .fj-table-trades td:nth-child(2){width:12.5%;text-align:left}
  .fj-doc .fj-table-trades th:nth-child(3),.fj-doc .fj-table-trades td:nth-child(3){width:7%;text-align:left}
  .fj-doc .fj-table-trades th:nth-child(4),.fj-doc .fj-table-trades td:nth-child(4){width:10%}
  .fj-doc .fj-table-trades th:nth-child(5),.fj-doc .fj-table-trades td:nth-child(5){width:10%}
  .fj-doc .fj-table-trades th:nth-child(6),.fj-doc .fj-table-trades td:nth-child(6){width:6%}
  .fj-doc .fj-table-trades th:nth-child(7),.fj-doc .fj-table-trades td:nth-child(7){width:11%}
  .fj-doc .fj-table-trades th:nth-child(8),.fj-doc .fj-table-trades td:nth-child(8){width:30.5%;text-align:left;white-space:normal}
  .fj-doc .fj-table-work th:nth-child(1),.fj-doc .fj-table-work td:nth-child(1){width:20%}
  .fj-doc .fj-table-work th:nth-child(2),.fj-doc .fj-table-work td:nth-child(2){width:28%;text-align:left;white-space:normal}
  .fj-doc .fj-table-work th:nth-child(3),.fj-doc .fj-table-work td:nth-child(3){width:14%;text-align:left}
  .fj-doc .fj-table-module th:first-child,.fj-doc .fj-table-module td:first-child{width:23%;white-space:normal}
  .fj-doc .fj-table-module td{white-space:normal}
  .fj-doc .empty{padding:7px;color:#5D6B7A}
  .fj-doc .empty-title{color:#104641}
  .fj-doc img{max-width:100%;height:auto}
  .fj-doc p{orphans:3;widows:3}
  /* Keep-together (v13.0): section containers flow, but every
     content block inside them is kept whole on one page; a table
     taller than a page splits only at row boundaries with the
     header repeated and totals kept with the last rows. */
  .fj-doc section{break-inside:auto;page-break-inside:auto}
  .fj-doc .print-block,.fj-doc .report-charts>*,.fj-doc .report-breakdowns>*,
  .fj-doc .report-breakdown-charts>*{break-inside:avoid;page-break-inside:avoid}
  .fj-doc tbody tr:last-child,.fj-doc tfoot tr{break-before:avoid;page-break-before:avoid}
  .fj-doc>*:last-child{margin-bottom:0!important}
  /* Appendix flows on: never a sparse appendix-only final page. */
  .fj-appendix{break-before:auto;page-break-before:auto;margin-top:9px}
  .fj-appendix-empty{break-before:auto;page-break-before:auto;margin-top:9px;
    break-inside:avoid;page-break-inside:avoid}
  .fj-appendix-grid{grid-template-columns:1fr 1fr;gap:7px}
  .fj-appendix figure{border:1px solid #DCE5EC;border-radius:0;padding:5px;break-inside:avoid;page-break-inside:avoid}
  .fj-appendix figcaption{color:#5D6B7A;font-size:8pt;margin-top:4px}
  /* The @page margin boxes carry the footer; the in-document footer
     would otherwise strand alone on a final page. */
  .fj-doc-footer{display:none!important}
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
  const groups = work ? [] : planGroups(asList(section?.by_kind).length ? asList(section.by_kind) : rows);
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
    if (key === 'entry_type') return upperFirst(humanLabel(row.entry_type));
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
    if (key === 'kind') return upperFirst(humanLabel(v));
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
    <section className="section-box report-section-box" aria-label={title}>
      <SectionHead title={title} sub={sub} />
      {(planned !== undefined || workedHours !== undefined || rows.length > 0) && (
        <div className="report-kpis print-block kpi-cards">
          {work ? (
            <>
              <Stat accent="saving" label="Worked hours"
                value={workedHours !== undefined ? fmtHours(workedHours) : '—'}
                sub={paidHours !== undefined ? `${fmtHours(paidHours)} paid hours (incl. paid leave)` : undefined} />
              <Stat accent="debt" label="Overtime" value={overtime !== undefined ? fmtHours(overtime) : '—'} />
              <Stat accent="trading" label="Shifts (work only)" value={shiftCount}
                sub={`${countLabel(entryCount, 'entry', 'entries')} in total, incl. leave and holidays${unpaidCount ? ` · ${countLabel(unpaidCount, 'unpaid day')}` : ''}`} />
            </>
          ) : groups.length ? groups.map((g) => (
            <Stat key={g.id} label={g.label} value={fmtMoney(g.actual, base)} tone={g.tone}
              sub={planGroupText(g, base)} />
          )) : (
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
          <div className={`table-wrap table-plain ${work ? 'fj-table-work' : 'fj-table-module'}`}><table className="table-compact fit-table report-cards">
            <thead><tr>{columns.map((k) => <th key={k}>{COLUMN_LABELS[k] || k}</th>)}</tr></thead>
            <tbody>{rows.map((row, i) => (
              <tr key={row.id || i}>
                {columns.map((k, n) => (
                  <td key={k} data-label={n ? COLUMN_LABELS[k] || k : undefined}>{k === 'name' || k === 'title' ? <strong>{cell(row, k)}</strong> : cell(row, k)}</td>
                ))}
              </tr>
            ))}</tbody>
          </table></div>
        </div>
      ) : (
        <div className="card print-block" style={{ marginTop: 16 }}>
          <div className="empty empty-compact">
            <p className="empty-title">{`No ${title.toLowerCase()} in this period`}</p>
            <p className="muted">Nothing was recorded for this section in the selected period.</p>
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * Shopping section: lists in the period (templates excluded) with
 * item-count progress and every item's quantity, unit, shopping
 * type and category — no prices, no money.
 */
function ShoppingReportSection({ section }) {
  const lists = section?.lists || section?.shopping_lists || [];
  const totals = section?.totals || section || {};
  const totalItems = totals.total_items ?? lists.reduce(
    (sum, list) => sum + (list.total_items ?? list.items?.length ?? 0), 0);
  const checkedItems = totals.checked_items ?? lists.reduce(
    (sum, list) => sum + (list.checked_items ?? 0), 0);
  const remainingItems = totals.remaining_items ?? (totalItems - checkedItems);
  const progress = totals.progress_percent
    ?? (totalItems ? Math.round((checkedItems / totalItems) * 1000) / 10 : 0);
  return (
    <section className="section-box report-section-box" aria-label="Shopping">
      <SectionHead title="Shopping"
        sub="Shopping lists dated in this period, with quantity, unit, shopping type and category for every item — checked items are the ones already bought. Templates are not counted." />
      <div className="report-kpis print-block kpi-cards">
        <Stat accent="finance" label="Shopping lists" value={lists.length} />
        <Stat accent="income" label="Items checked" value={checkedItems} tone="pos"
          sub={`of ${countLabel(totalItems, 'item')}`} />
        <Stat accent="debt" label="Items remaining" value={remainingItems}
          sub={`${progress}% checked`} />
      </div>
      {lists.length ? lists.map((list) => (
        <div className="card print-block" style={{ marginTop: 16 }} key={list.id}>
          <h3>{userText(list.name)}</h3>
          <p className="muted small" style={{ marginTop: 4 }}>
            {[list.date ? fmtDate(list.date) : null, userText(list.store) || null]
              .filter(Boolean).join(' · ') || 'No date or store'}
            {` · ${list.checked_items ?? 0} of ${list.total_items ?? list.items?.length ?? 0} checked`}
            {` · ${list.remaining_items ?? 0} remaining`}
          </p>
          {(list.items || []).length ? (
            <div className="table-wrap table-plain fj-table-module"><table className="table-compact fit-table report-cards">
              <thead><tr>
                <th>Item</th><th>Quantity</th><th>Unit</th><th>Type</th>
                <th>Category</th><th>Checked</th>
              </tr></thead>
              <tbody>{list.items.map((item) => (
                <tr key={item.id}>
                  <td><strong>{item.name}</strong>
                    {item.note ? <div className="muted small">{userText(item.note)}</div> : null}</td>
                  <td data-label="Quantity">{item.quantity}</td>
                  <td data-label="Unit">{item.unit || '—'}</td>
                  <td data-label="Type">{item.type || '—'}</td>
                  <td data-label="Category">{item.category || '—'}</td>
                  <td data-label="Checked">{item.checked
                    ? <span className="badge badge-income">Checked</span>
                    : <span className="badge badge-pending">Remaining</span>}</td>
                </tr>
              ))}</tbody>
            </table></div>
          ) : (
            <p className="muted small" style={{ marginTop: 8 }}>No items on this list.</p>
          )}
        </div>
      )) : (
        <div className="card print-block" style={{ marginTop: 16 }}>
          <div className="empty empty-compact">
            <p className="empty-title">No shopping lists in this period</p>
            <p className="muted">Lists dated in the selected period will be summarised here.</p>
          </div>
        </div>
      )}
      {[['by_type', 'Shopping by type', 'Type'],
        ['by_category', 'Shopping by category', 'Category']]
        .filter(([key]) => (section?.[key] || []).length > 0)
        .map(([key, title, label]) => (
          <div className="card print-block" style={{ marginTop: 16 }} key={key}>
            <h3>{title}</h3>
            <div className="table-wrap table-plain fj-table-module"><table className="table-compact fit-table report-cards">
              <thead><tr><th>{label}</th><th>Items</th><th>Checked</th><th>Remaining</th></tr></thead>
              <tbody>{section[key].map((row) => (
                <tr key={row.name}>
                  <td><strong>{row.name}</strong></td>
                  <td data-label="Items">{row.total_items}</td>
                  <td data-label="Checked">{row.checked_items}</td>
                  <td data-label="Remaining">{row.remaining_items}</td>
                </tr>
              ))}</tbody>
            </table></div>
          </div>
        ))}
    </section>
  );
}
