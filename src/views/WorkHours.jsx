import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api, apiBlob, asList, describeError, saveBlob } from '../api.js';
import { currentMonth, fmtDate, fmtMoney, monthLabel, parseNumber, today } from '../utils.js';
import {
  ConfirmDelete, CurrencySelect, Empty, ErrorBox, Field, Icon, Loading, Modal, MonthPicker, DateInput, TimeInput, Progress, RowMore, SectionHead, Stat, useQuickAdd, NumericInput, useNotice } from '../components/ui.jsx';
import { ProgressRing, WorkHoursChart } from '../components/charts.jsx';
import { getLanguage, getNumberLocale } from '../lib/i18n.js';
import { userText } from '../lib/userText.js';

/* Legend dot colours ARE the calendar-chip colours: each cls in
   styles.css must use the same hue (see stage-2 CSS layer), so a
   legend dot connects to its chip by eye. All distinct. */
export const ENTRY_TYPES = [
  { id: 'work', label: 'Work', color: '#00cdc6', cls: 'entry-work' },
  { id: 'holiday_public', label: 'Public holiday', color: '#a78bfa', cls: 'entry-holiday-public' },
  { id: 'holiday_personal', label: 'Personal holiday', color: '#38b2a5', cls: 'entry-holiday-personal' },
  { id: 'absence_sick', label: 'Sick leave', color: '#f26d85', cls: 'entry-sick' },
  { id: 'absence_vacation', label: 'Vacation', color: '#34c795', cls: 'entry-vacation' },
  { id: 'absence_unpaid', label: 'Unpaid leave', color: '#e8ba57', cls: 'entry-unpaid' },
  { id: 'absence_other', label: 'Other absence', color: '#94a3b8', cls: 'entry-other' },
];
export const OVERTIME_COLOR = '#e8ba57';
const typeOf = (id) => ENTRY_TYPES.find((t) => t.id === id) || ENTRY_TYPES[0];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const shiftMonth = (month, delta) => {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
const monthBounds = (month) => {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return { start: `${month}-01`, end: `${month}-${String(last).padStart(2, '0')}` };
};
/* Phone/tablet calendar cells: the number alone, the legend and the
   opened day carry the unit. */
const fmtHoursShort = (h) => Number(h || 0).toLocaleString(getNumberLocale(), { maximumFractionDigits: 1 });
export const fmtHours = (h) => {
  const n = Number(h || 0);
  const whole = Math.floor(Math.abs(n));
  const mins = Math.round((Math.abs(n) - whole) * 60);
  const sign = n < 0 ? '−' : '';
  if (getLanguage() === 'fa') {
    // Persian: its own digits, h:mm with the unit written out.
    const total = mins === 60 ? whole + 1 : whole;
    const hh = total.toLocaleString('fa-IR', { useGrouping: false });
    const mm = (mins % 60).toLocaleString('fa-IR', { minimumIntegerDigits: 2 });
    return mins % 60 ? `${sign}${hh}:${mm} ساعت` : `${sign}${hh} ساعت`;
  }
  if (mins === 60) return `${sign}${whole + 1}h`;
  return mins ? `${sign}${whole}h ${String(mins).padStart(2, '0')}m` : `${sign}${whole}h`;
};
const fmtHoursDec = (h) => `${Number(h || 0).toLocaleString(getNumberLocale(), { maximumFractionDigits: 2 })} ${getLanguage() === 'fa' ? 'ساعت' : 'h'}`;
const timeOf = (v) => (v ? String(v).slice(0, 5) : '');

/** Worked minutes for a shift, honouring overnight (end ≤ start = next day). */
function shiftMinutes(start, end, breakMinutes) {
  if (!start || !end) return null;
  const [sh, sm] = start.split(':').map(Number);
  const [eh, em] = end.split(':').map(Number);
  if ([sh, sm, eh, em].some(Number.isNaN)) return null;
  let mins = (eh * 60 + em) - (sh * 60 + sm);
  if (mins <= 0) mins += 24 * 60;
  return Math.max(0, mins - Number(breakMinutes || 0));
}

export default function WorkHours({ user }) {
  const base = user?.base_currency || 'EUR';
  const [month, setMonth] = useState(currentMonth());
  const [entries, setEntries] = useState([]);
  const [summary, setSummary] = useState(null);
  const [settings, setSettings] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useNotice();
  const [editing, setEditing] = useState(undefined); // undefined closed | {date,item|null}
  useQuickAdd('work', () => setEditing({ date: today(), item: null }));
  const [dayChoice, setDayChoice] = useState(null); // {date, entries}
  const [deleting, setDeleting] = useState(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [chartMode, setChartMode] = useState('weekly');
  const [reportRange, setReportRange] = useState(() => monthBounds(currentMonth()));
  const [report, setReport] = useState(null);
  const [reportBusy, setReportBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    const [entriesRes, summaryRes, settingsRes] = await Promise.allSettled([
      api(`/work/entries?month=${month}`),
      api(`/work/summary?month=${month}`),
      api('/work/settings'),
    ]);
    if (entriesRes.status === 'fulfilled') setEntries(asList(entriesRes.value));
    else { setEntries([]); setError(describeError(entriesRes.reason)); }
    setSummary(summaryRes.status === 'fulfilled' ? summaryRes.value : null);
    if (settingsRes.status === 'fulfilled') setSettings(settingsRes.value);
    setLoading(false);
  }, [month]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { setReportRange(monthBounds(month)); setReport(null); }, [month]);

  const byDate = useMemo(() => {
    const map = new Map();
    entries.forEach((e) => {
      const key = String(e.date || '').slice(0, 10);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(e);
    });
    return map;
  }, [entries]);

  const calendar = useMemo(() => {
    const [y, m] = month.split('-').map(Number);
    const first = new Date(y, m - 1, 1);
    const daysInMonth = new Date(y, m, 0).getDate();
    const lead = (first.getDay() + 6) % 7; // Monday first
    const cells = Array.from({ length: lead }, () => null);
    for (let d = 1; d <= daysInMonth; d += 1) {
      cells.push(`${month}-${String(d).padStart(2, '0')}`);
    }
    while (cells.length % 7) cells.push(null);
    return cells;
  }, [month]);

  const week = summary?.week || {};
  const monthTotals = summary?.month_totals || {};
  const yearTotals = summary?.year_totals || {};
  const absence = summary?.absence || {};
  const holidays = summary?.holidays || {};
  const wageCurrency = summary?.earnings_currency || settings?.wage_currency || base;
  const contractWeek = Number(settings?.contract_hours_per_week ?? week.contract_hours ?? 0);
  const sortedEntries = [...entries].sort((a, b) => String(b.date).localeCompare(String(a.date))
    || String(b.start_time || '').localeCompare(String(a.start_time || '')));

  async function act(fn, okMessage, { rethrow = false } = {}) {
    setBusy(true); setError('');
    try { await fn(); if (okMessage) setNotice(okMessage); await load(); }
    catch (e) { if (rethrow) throw e; setError(describeError(e)); } finally { setBusy(false); }
  }
  function openDay(date) {
    const dayEntries = byDate.get(date) || [];
    if (dayEntries.length > 1) setDayChoice({ date, entries: dayEntries });
    else setEditing({ date, item: dayEntries[0] || null });
  }
  async function loadReport() {
    setReportBusy(true); setError('');
    try {
      setReport(await api(`/work/report?start=${reportRange.start}&end=${reportRange.end}`));
    } catch (e) { setError(describeError(e)); } finally { setReportBusy(false); }
  }
  async function downloadCsv() {
    setReportBusy(true); setError('');
    try {
      const { blob, filename } = await apiBlob(
        `/work/report.csv?start=${reportRange.start}&end=${reportRange.end}`,
        `work-hours-${reportRange.start}-to-${reportRange.end}.csv`,
      );
      saveBlob(blob, filename);
      setNotice('Work report CSV downloaded.');
    } catch (e) { setError(describeError(e)); } finally { setReportBusy(false); }
  }

  const reportEntries = report ? asList(report.entries ? report : report) : [];
  const reportTotals = report && !Array.isArray(report)
    ? (report.totals || report.summary || report.month_totals || null) : null;
  const reportTotalRows = reportTotals && typeof reportTotals === 'object'
    ? Object.entries(reportTotals).filter(([, v]) => typeof v === 'number' || (typeof v === 'string' && v !== ''))
    : [];
  const prettyKey = (k) => ({
    shifts: 'Shifts (work only)',
    entries: 'Entries (incl. leave & holidays)',
    hours: 'Worked hours', worked_hours: 'Worked hours',
    paid_hours: 'Paid hours (incl. paid leave)',
    unpaid_days: 'Unpaid leave days',
  }[k] || k.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()));

  const contractCard = (label, totals, contractHours) => {
    const hours = Number(totals.hours || 0);
    const contract = Number(contractHours ?? totals.contract_hours ?? 0);
    const pct = totals.progress_percent != null ? Number(totals.progress_percent)
      : contract > 0 ? (hours / contract) * 100 : 0;
    return (
      <div className="card stat kpi-card kpi-ring-card">
        <div className="kpi-ring-text">
          <p className="stat-label" title={label}>{label}</p>
          <p className="stat-value">{fmtHours(hours)}</p>
          <p className="muted small stat-sub">
            {contract > 0 ? `of ${fmtHours(contract)} contract · ` : ''}
            {Number(totals.overtime_hours || 0) > 0
              ? `${fmtHours(totals.overtime_hours)} overtime` : 'no overtime'}
          </p>
          {contract > 0 && <Progress value={Math.min(pct, 100)} max={100} />}
        </div>
        {contract > 0 && (
          <div className="kpi-ring-side">
            <ProgressRing percent={pct} size={80} sub="of contract" />
            <span className="kpi-ring-caption">of contract</span>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="work-view">
      <div className="page-head row no-print">
        <div>
          <h2>Work Hours</h2>
          <p>Shifts, overtime, holidays and absence — against your contract hours.</p>
        </div>
        <span className="spacer" />
        <div className="month-nav" title={monthLabel(month)}>
          <button className="icon-btn" aria-label="Previous month" onClick={() => setMonth(shiftMonth(month, -1))}><Icon name="chevronLeft" size={18} /></button>
          <MonthPicker value={month} onChange={(v) => v && setMonth(v)} ariaLabel="Work month" className="month-picker-wide" />
          <button className="icon-btn" aria-label="Next month" onClick={() => setMonth(shiftMonth(month, 1))}><Icon name="chevronRight" size={18} /></button>
          {month !== currentMonth() && <button className="btn btn-ghost btn-sm" onClick={() => setMonth(currentMonth())}>This month</button>}
        </div>
      </div>

      <ErrorBox message={error} onRetry={load} />
      {notice && (
        <div className="alert alert-ok no-print" role="status"><span>{notice}</span>
          <button className="btn btn-ghost btn-sm" onClick={() => setNotice('')}>Dismiss</button></div>
      )}

      <div className="row no-print" style={{ marginBottom: 20 }}>
        <button className="btn btn-gold" onClick={() => setEditing({ date: today(), item: null })}>
          <Icon name="plus" size={16} />Add entry
        </button>
        <button className="btn" onClick={() => setSettingsOpen(true)}>
          <Icon name="settings" size={16} />Contract &amp; wage settings
        </button>
        {settings && (
          <span className="muted small">
            Contract {`${fmtHoursDec(settings.contract_hours_per_week)}/week`}
            {settings.contract_hours_per_month ? ` · ${fmtHoursDec(settings.contract_hours_per_month)}/month` : ''}
            {settings.hourly_wage ? ` · ${fmtMoney(settings.hourly_wage, settings.wage_currency || base)}/hour` : ''}
          </span>
        )}
      </div>

      {loading ? <Loading label="Loading work hours…" /> : (
        <section className="section-box page-section-box" aria-label="Work hours">
          <div className="kpi-grid kpi-cards no-print">
            {contractCard('This week', week, contractWeek)}
            {contractCard(`Month · ${monthLabel(month)}`, monthTotals, settings?.contract_hours_per_month)}
            <Stat label="Year to date" value={fmtHours(yearTotals.hours)}
              sub={Number(yearTotals.overtime_hours || 0) > 0
                ? `including ${fmtHours(yearTotals.overtime_hours)} overtime` : 'No overtime this year'} />
            <Stat label="Work days this month" value={monthTotals.work_days ?? entries.filter((e) => e.entry_type === 'work').length}
              sub={`${fmtHoursDec(monthTotals.hours)} worked · ${fmtHours(monthTotals.overtime_hours)} overtime`} />
            {summary?.estimated_earnings != null && (
              <Stat className="work-earnings-stat" label="Estimated earnings" value={fmtMoney(summary.estimated_earnings, wageCurrency)}
                tone="pos" sub={`For ${monthLabel(month)}, from your hourly wage`} />
            )}
          </div>

          <div className="mini-stat-row kpi-cards no-print">
            <div className="mini-stat"><p className="stat-label">Sick days</p><p className="mini-stat-value">{Number(absence.sick_days ?? 0).toLocaleString(getNumberLocale())}</p></div>
            <div className="mini-stat"><p className="stat-label">Vacation days</p><p className="mini-stat-value">{Number(absence.vacation_days ?? 0).toLocaleString(getNumberLocale())}</p></div>
            <div className="mini-stat"><p className="stat-label">Unpaid days</p><p className="mini-stat-value">{Number(absence.unpaid_days ?? 0).toLocaleString(getNumberLocale())}</p></div>
            <div className="mini-stat"><p className="stat-label">Other absence</p><p className="mini-stat-value">{Number(absence.other_days ?? 0).toLocaleString(getNumberLocale())}</p></div>
            <div className="mini-stat"><p className="stat-label">Public holidays</p><p className="mini-stat-value">{Number(holidays.public_days ?? 0).toLocaleString(getNumberLocale())}</p></div>
            <div className="mini-stat"><p className="stat-label">Personal holidays</p><p className="mini-stat-value">{Number(holidays.personal_days ?? 0).toLocaleString(getNumberLocale())}</p></div>
          </div>

          <SectionHead title={`Calendar · ${monthLabel(month)}`}
            sub="Click any day to add or edit an entry. Overtime is marked on the day it was worked." />
          <div className="card work-calendar-card no-print">
            <div className="work-legend">
              {ENTRY_TYPES.map((t) => (
                <span key={t.id} className="work-legend-item"><i className="legend-dot" style={{ background: t.color }} />{t.label}</span>
              ))}
              <span className="work-legend-item work-legend-overtime">
                <i className="legend-dot" style={{ background: OVERTIME_COLOR }} />Overtime
              </span>
            </div>
            <div className="cal-grid work-cal-grid" role="grid" aria-label={`Work calendar for ${monthLabel(month)}`}>
              {WEEKDAYS.map((d) => <div key={d} className="cal-head">{d}</div>)}
              {calendar.map((date, i) => {
                if (!date) return <div key={`blank-${i}`} className="cal-day blank" aria-hidden="true" />;
                const dayEntries = byDate.get(date) || [];
                const dayNum = Number(date.slice(8, 10));
                const isWeekend = i % 7 >= 5;
                return (
                  <button type="button" key={date} onClick={() => openDay(date)}
                    className={`cal-day work-day ${date === today() ? 'today is-today' : ''} ${isWeekend ? 'is-weekend' : ''}`}
                    aria-label={`${fmtDate(date)}${dayEntries.length ? `, ${dayEntries.length} entr${dayEntries.length === 1 ? 'y' : 'ies'}` : ', no entries — click to add'}`}>
                    <span className="d">{dayNum.toLocaleString(getNumberLocale())}{date === today() && <span className="work-today-tag">Today</span>}</span>
                    {dayEntries.slice(0, 3).map((e) => {
                      const t = typeOf(e.entry_type);
                      return (
                        <span key={e.id} className={`work-chip work-day-chip ${t.cls}`} title={t.label}>
                          {e.entry_type === 'work'
                            ? <><b className="u-full">{fmtHours(e.total_hours)}</b><b className="u-short" aria-hidden="true">{fmtHoursShort(e.total_hours)}</b>{e.start_time ? <span className="work-chip-time">{` ${timeOf(e.start_time)}–${timeOf(e.end_time)}`}</span> : null}</>
                            : t.label}
                          {Number(e.overtime_minutes || 0) > 0 && (
                            <em className="work-overtime-tag"><span className="u-full">{`+${fmtHours(Number(e.overtime_minutes) / 60)} OT`}</span><span className="u-short" aria-hidden="true">{`+${fmtHoursShort(Number(e.overtime_minutes) / 60)}`}</span></em>
                          )}
                        </span>
                      );
                    })}
                    {dayEntries.length > 3 && <span className="muted small">+{dayEntries.length - 3} more</span>}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="no-print" style={{ marginTop: 16 }}>
            <div className="row" style={{ marginBottom: 12 }}>
              <span className="spacer" />
              <div className="segmented work-chart-toggle" role="group" aria-label="Chart grouping">
                {[['weekly', 'Weekly'], ['daily', 'Daily']].map(([id, label]) => (
                  <button key={id} type="button" aria-pressed={chartMode === id}
                    className={chartMode === id ? 'active' : ''} onClick={() => setChartMode(id)}>{label}</button>
                ))}
              </div>
            </div>
            {chartMode === 'weekly' ? (
              <WorkHoursChart rows={summary?.weekly || []} contractHours={contractWeek}
                title={`Hours per week · ${monthLabel(month)}`}
                sub="Regular hours with overtime beside them, against your weekly contract." />
            ) : (
              <WorkHoursChart rows={summary?.daily || []}
                title={`Hours per day · ${monthLabel(month)}`}
                sub="Regular hours with overtime beside them, day by day."
                emptyHint="Log a shift and your daily hours will chart here." />
            )}
          </div>

          <SectionHead title="Shift history" sub={`Every entry in ${monthLabel(month)}, newest first.`} />
          {sortedEntries.length ? (
            <div className="table-wrap card-table-wrap no-print"><table className="work-table card-table">
              <thead><tr>
                <th>Date</th><th>Type</th><th>Shift / workplace</th><th>Time</th>
                <th>Break</th><th>Total</th><th>Overtime</th><th>Paid</th><th aria-label="Actions" />
              </tr></thead>
              <tbody>
                {sortedEntries.map((e) => {
                  const t = typeOf(e.entry_type);
                  return (
                    <tr key={e.id}>
                      <td className="date-cell" data-label="Date"><strong>{fmtDate(e.date)}</strong>{e.notes && <div className="muted small">{userText(e.notes)}</div>}</td>
                      <td data-label="Type"><span className={`status-chip ${t.cls}`}>{t.label}</span></td>
                      <td data-label="Shift / workplace">{[e.shift_name, e.workplace].filter(Boolean).join(' · ') || '—'}</td>
                      <td className="amount-cell" data-label="Time">{e.start_time ? `${timeOf(e.start_time)}–${timeOf(e.end_time)}` : '—'}</td>
                      <td className="amount-cell" data-label="Break">{e.break_minutes ? `${e.break_minutes} min` : '—'}</td>
                      <td className="amount-cell" data-label="Total"><strong>{e.entry_type === 'work' ? fmtHours(e.total_hours) : '—'}</strong></td>
                      <td className="amount-cell" data-label="Overtime">{Number(e.overtime_minutes || 0) > 0
                        ? <span className="overtime-text">+{fmtHours(Number(e.overtime_minutes) / 60)}</span> : '—'}</td>
                      <td data-label="Paid">{e.entry_type !== 'absence_unpaid' && e.paid ? <span className="badge badge-income">Paid</span> : <span className="badge">Unpaid</span>}</td>
                      <td className="actions-cell" data-label=""><RowMore />
                        <span className="row row-actions">
                          <button className="btn btn-ghost btn-sm" onClick={() => setEditing({ date: String(e.date).slice(0, 10), item: e })}>Edit</button>
                          <button className="btn btn-ghost btn-sm danger-text" onClick={() => setDeleting(e)}>Delete</button>
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table></div>
          ) : (
            <div className="card no-print">
              <Empty icon="work" title={`No entries in ${monthLabel(month)} yet`}
                hint="Click a day in the calendar, or add your first shift, holiday or absence." />
              <div className="row" style={{ justifyContent: 'center' }}>
                <button className="btn btn-gold" onClick={() => setEditing({ date: today(), item: null })}>
                  <Icon name="plus" size={16} />Add entry
                </button>
              </div>
            </div>
          )}

          <SectionHead title="Work report" sub="Totals for any date range — download as CSV or print a clean copy." />
          <div className="card work-report work-report-card print-block">
            <div className="print-only report-preview-head work-report-print-head">
              <div>
                <h2>Work hours report</h2>
                <p className="muted">{fmtDate(reportRange.start)} – {fmtDate(reportRange.end)}</p>
              </div>
            </div>
            <div className="report-control-row work-report-controls no-print">
              <Field label="From"><DateInput value={reportRange.start} max={reportRange.end || undefined} ariaLabel="Report from date"
                onChange={(v) => setReportRange({ ...reportRange, start: v })} /></Field>
              <Field label="To"><DateInput value={reportRange.end} min={reportRange.start || undefined} ariaLabel="Report to date"
                onChange={(v) => setReportRange({ ...reportRange, end: v })} /></Field>
              <div className="report-actions work-report-actions">
                <button className="btn" disabled={reportBusy || !reportRange.start || !reportRange.end} onClick={loadReport}>
                  {reportBusy ? 'Working…' : 'Load report'}
                </button>
                <button className="btn" disabled={reportBusy || !reportRange.start || !reportRange.end} onClick={downloadCsv}>
                  <Icon name="download" size={16} />Download CSV
                </button>
                <button className="btn" onClick={() => window.print()}>
                  <Icon name="print" size={16} />Print report
                </button>
              </div>
            </div>

            {report ? (
              <div style={{ marginTop: 20 }}>
                {reportTotalRows.length > 0 && (
                  <div className="kpi-grid kpi-cards" style={{ marginBottom: 16 }}>
                    {reportTotalRows.map(([k, v]) => (
                      <Stat key={k} label={prettyKey(k)}
                        value={/hour/i.test(k) && typeof v === 'number' ? fmtHours(v)
                          : /earning|wage|pay|amount/i.test(k) && typeof v === 'number' ? fmtMoney(v, wageCurrency)
                            : String(v)} />
                    ))}
                  </div>
                )}
                {reportEntries.length ? (
                  <div className="table-wrap card-table-wrap"><table className="table-compact work-report-table card-table">
                    <thead><tr><th>Date</th><th>Type</th><th>Shift / workplace</th><th>Time</th><th>Paid hours</th><th>Overtime</th><th>Paid</th></tr></thead>
                    <tbody>
                      {reportEntries.map((e, i) => (
                        <tr key={e.id ?? i}>
                          <td className="date-cell" data-label="Date">{fmtDate(e.date)}</td>
                          <td data-label="Type">{typeOf(e.entry_type).label}</td>
                          <td data-label="Shift / workplace">{[e.shift_name, e.workplace].filter(Boolean).join(' · ') || '—'}</td>
                          <td className="amount-cell" data-label="Time">{e.start_time ? `${timeOf(e.start_time)}–${timeOf(e.end_time)}` : '—'}</td>
                          <td className="amount-cell" data-label="Paid hours">{e.total_hours != null ? fmtHours(e.total_hours) : '—'}</td>
                          <td className="amount-cell" data-label="Overtime">{Number(e.overtime_minutes || 0) > 0 ? `+${fmtHours(Number(e.overtime_minutes) / 60)}` : '—'}</td>
                          <td data-label="Paid">{e.entry_type === 'absence_unpaid' || !e.paid ? 'Unpaid' : 'Paid'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table></div>
                ) : !reportTotalRows.length && (
                  <Empty icon="work" title="No entries in this range" hint="Choose a wider date range, or log shifts first." />
                )}
              </div>
            ) : (
              <p className="muted no-print" style={{ marginTop: 16 }}>
                Pick a range and load the report to see totals here before printing or downloading.
              </p>
            )}
          </div>
        </section>
      )}

      {dayChoice && (
        <Modal title={fmtDate(dayChoice.date)} onClose={() => setDayChoice(null)}>
          <div className="stack" style={{ gap: 12 }}>
            {dayChoice.entries.map((e) => (
              <button key={e.id} type="button" className="day-choice-row"
                onClick={() => { setEditing({ date: dayChoice.date, item: e }); setDayChoice(null); }}>
                <span className={`status-chip ${typeOf(e.entry_type).cls}`}>{typeOf(e.entry_type).label}</span>
                <span className="link-main">
                  <strong>{e.entry_type === 'work' ? fmtHours(e.total_hours) : typeOf(e.entry_type).label}</strong>
                  <span className="muted small">
                    {[e.start_time ? `${timeOf(e.start_time)}–${timeOf(e.end_time)}` : null, e.shift_name, e.workplace]
                      .filter(Boolean).join(' · ') || 'Tap to edit'}
                  </span>
                </span>
                <span className="muted row">Edit<Icon name="chevronRight" size={16} /></span>
              </button>
            ))}
            <button type="button" className="btn btn-gold"
              onClick={() => { setEditing({ date: dayChoice.date, item: null }); setDayChoice(null); }}>
              <Icon name="plus" size={16} />Add another entry this day
            </button>
          </div>
        </Modal>
      )}
      {editing && (
        <EntryForm date={editing.date} item={editing.item}
          onClose={() => setEditing(undefined)}
          onSaved={() => { setEditing(undefined); setNotice(editing.item ? 'Entry saved.' : 'Entry added.'); load(); }} />
      )}
      {settingsOpen && (
        <SettingsForm settings={settings} base={base}
          onClose={() => setSettingsOpen(false)}
          onSaved={() => { setSettingsOpen(false); setNotice('Work settings saved.'); load(); }} />
      )}
      {deleting && (
        <ConfirmDelete name={`${typeOf(deleting.entry_type).label} · ${fmtDate(deleting.date)}`} busy={busy}
          onCancel={() => setDeleting(null)}
          onConfirm={() => act(() => api(`/work/entries/${deleting.id}`, { method: 'DELETE' }), 'Entry deleted.', { rethrow: true })
            .then(() => setDeleting(null))} />
      )}
    </div>
  );
}

function EntryForm({ date, item, onClose, onSaved }) {
  const [form, setForm] = useState(() => ({
    date, entry_type: 'work', start_time: '09:00', end_time: '17:00', break_minutes: 30,
    shift_name: '', workplace: '', notes: '', paid: true,
    ...(item ? { ...item, date: String(item.date).slice(0, 10), start_time: timeOf(item.start_time), end_time: timeOf(item.end_time),
      // Unpaid leave is never paid, even if a stale row stored paid=true.
      paid: item.entry_type === 'absence_unpaid' ? false : item.paid } : {}),
  }));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e?.target ? (e.target.type === 'checkbox' ? e.target.checked : e.target.value) : e });
  const isWork = form.entry_type === 'work';
  const isUnpaid = form.entry_type === 'absence_unpaid';
  const minutes = shiftMinutes(form.start_time, form.end_time, form.break_minutes);
  const overnight = isWork && form.start_time && form.end_time && form.end_time <= form.start_time;

  async function submit(e) {
    e.preventDefault(); setError('');
    if (!form.date) return setError('Choose a date.');
    if (isWork && (!form.start_time || !form.end_time)) return setError('Enter the shift start and end times.');
    if (isWork && minutes != null && minutes <= 0) return setError('The break is longer than the shift — check the start, end and break times.');
    setBusy(true);
    try {
      const body = {
        date: form.date, entry_type: form.entry_type,
        start_time: form.start_time || null, end_time: form.end_time || null,
        break_minutes: parseNumber(form.break_minutes, 0),
        shift_name: form.shift_name || '', workplace: form.workplace || '',
        notes: form.notes || '', paid: isUnpaid ? false : !!form.paid,
      };
      await api(item ? `/work/entries/${item.id}` : '/work/entries',
        { method: item ? 'PUT' : 'POST', body });
      onSaved();
    } catch (err) { setError(describeError(err)); } finally { setBusy(false); }
  }

  return (
    <Modal title={item ? `Edit entry — ${fmtDate(form.date)}` : `Add entry — ${fmtDate(form.date)}`} onClose={onClose} dismissible={!busy}>
      <form onSubmit={submit}>
        <ErrorBox message={error} />
        <div className="form-grid work-form-grid">
          <Field label="Date"><DateInput required value={form.date} ariaLabel="Entry date" onChange={set('date')} /></Field>
          <Field label="Entry type">
            <select value={form.entry_type} onChange={(e) => setForm({
              ...form, entry_type: e.target.value,
              // Selecting unpaid leave unticks Paid immediately (v11.1).
              paid: e.target.value === 'absence_unpaid' ? false : form.paid,
            })}>
              {ENTRY_TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
            </select>
          </Field>
          <Field label={isWork ? 'Start time' : 'Start time (optional)'}>
            <TimeInput required={isWork} value={form.start_time || ''} ariaLabel="Start time" onChange={set('start_time')} />
          </Field>
          <Field label={isWork ? 'End time' : 'End time (optional)'}>
            <TimeInput required={isWork} value={form.end_time || ''} ariaLabel="End time" onChange={set('end_time')} />
          </Field>
          <Field label="Break (minutes)">
            <NumericInput integer min="0" value={form.break_minutes ?? ''} onChange={set('break_minutes')} />
          </Field>
          <Field label="Shift name">
            <input value={form.shift_name || ''} onChange={set('shift_name')} placeholder="e.g. Morning, Night, Late" />
          </Field>
          <Field label="Workplace" span>
            <input value={form.workplace || ''} onChange={set('workplace')} placeholder="Optional" />
          </Field>
          <Field label="Notes" span>
            <textarea value={form.notes || ''} onChange={set('notes')} placeholder="Optional note" />
          </Field>
          <label className="check-row field-span">
            <input type="checkbox" checked={!isUnpaid && !!form.paid} disabled={isUnpaid}
              onChange={set('paid')} /> Paid
            {isUnpaid && <span className="muted small">— unpaid leave is always unpaid, so this stays unticked.</span>}
          </label>
        </div>
        {isWork && minutes != null && (
          <div className="alert alert-info" style={{ marginTop: 16, marginBottom: 0 }}>
            <span>
              Total <strong>{fmtHours(minutes / 60)}</strong> after break.
              {overnight && ' This shift ends after midnight — it is counted as an overnight shift starting on the date above.'}
            </span>
          </div>
        )}
        <div className="form-actions">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>Cancel</button>
          <button className="btn btn-gold" disabled={busy}>{busy ? 'Saving…' : item ? 'Save entry' : 'Add entry'}</button>
        </div>
      </form>
    </Modal>
  );
}

function SettingsForm({ settings, base, onClose, onSaved }) {
  const [form, setForm] = useState(() => ({
    contract_hours_per_week: '', contract_hours_per_month: '',
    daily_overtime_threshold_hours: '', hourly_wage: '', wage_currency: base,
    ...(settings || {}),
  }));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e?.target ? e.target.value : e });
  const numOrNull = (v) => (v === '' || v === null || v === undefined ? null : parseNumber(v));

  async function submit(e) {
    e.preventDefault(); setError(''); setBusy(true);
    try {
      await api('/work/settings', {
        method: 'PUT',
        body: {
          contract_hours_per_week: numOrNull(form.contract_hours_per_week),
          contract_hours_per_month: numOrNull(form.contract_hours_per_month),
          daily_overtime_threshold_hours: numOrNull(form.daily_overtime_threshold_hours),
          hourly_wage: numOrNull(form.hourly_wage),
          wage_currency: form.wage_currency || base,
        },
      });
      onSaved();
    } catch (err) { setError(describeError(err)); } finally { setBusy(false); }
  }

  return (
    <Modal title="Contract & wage settings" onClose={onClose} dismissible={!busy}>
      <form onSubmit={submit}>
        <ErrorBox message={error} />
        <div className="form-grid work-form-grid">
          <Field label="Contract hours per week">
            <NumericInput min="0" value={form.contract_hours_per_week ?? ''} onChange={set('contract_hours_per_week')} placeholder="e.g. 40" />
          </Field>
          <Field label="Contract hours per month">
            <NumericInput min="0" value={form.contract_hours_per_month ?? ''} onChange={set('contract_hours_per_month')} placeholder="e.g. 173.33" />
          </Field>
          <Field label="Daily overtime after (hours)">
            <NumericInput min="0" value={form.daily_overtime_threshold_hours ?? ''} onChange={set('daily_overtime_threshold_hours')} placeholder="e.g. 8" />
          </Field>
          <Field label="Hourly wage">
            <NumericInput min="0" value={form.hourly_wage ?? ''} onChange={set('hourly_wage')} placeholder="0.00" />
          </Field>
          <Field label="Wage currency">
            <CurrencySelect value={form.wage_currency || base} onChange={(v) => setForm({ ...form, wage_currency: v })} />
          </Field>
        </div>
        <p className="muted small" style={{ marginTop: 16, lineHeight: 1.55 }}>
          Hours beyond the daily threshold count as overtime. The hourly wage is used only to estimate earnings.
        </p>
        <div className="form-actions">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>Cancel</button>
          <button className="btn btn-gold" disabled={busy}>{busy ? 'Saving…' : 'Save settings'}</button>
        </div>
      </form>
    </Modal>
  );
}
