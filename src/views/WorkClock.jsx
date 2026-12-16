import React, { useEffect, useMemo, useState } from 'react';
import { Field, Empty, ConfirmDelete, CurrencySelect, SectionHead, Stat, Icon , NumericInput } from '../components/ui.jsx';
import { PageHead, FormModal, AddButton, RowActions, clean } from '../components/common.jsx';
import { WorkHoursChart } from '../components/charts.jsx';
import { db } from '../lib/db.js';
import { supabase } from '../lib/supabase.js';
import {
  fmtMoney, fmtHours, currentMonth, addMonths, monthLabel, monthStart, monthEnd,
  entryHours, downloadCsv, today, num, toISODate,
} from '../lib/money.js';

export function WorkHours({ ctx }) {
  const { data, base, userId, reload } = ctx;
  const [month, setMonth] = useState(currentMonth());
  const [modal, setModal] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settings = data.work_settings || { contract_hours_week: 40, hourly_wage: null, currency: base };

  const entries = data.work_entries;
  const inMonth = entries.filter((e) => String(e.work_date).slice(0, 7) === month);
  const monthHours = inMonth.reduce((s, e) => s + entryHours(e), 0);
  const yearHours = entries.filter((e) => String(e.work_date).slice(0, 4) === month.slice(0, 4))
    .reduce((s, e) => s + entryHours(e), 0);
  // ISO weeks intersecting the month
  const weeks = useMemo(() => {
    const map = new Map();
    for (const e of entries) {
      const d = new Date(`${e.work_date}T00:00:00`);
      const monday = new Date(d); monday.setDate(d.getDate() - ((d.getDay() + 6) % 7));
      const key = toISODate(monday);
      if (!map.has(key)) map.set(key, { week_start: key, hours: 0 });
      map.get(key).hours += entryHours(e);
    }
    return [...map.values()].sort((a, b) => a.week_start.localeCompare(b.week_start)).slice(-8)
      .map((w) => ({ ...w, overtime_hours: Math.max(0, w.hours - num(settings.contract_hours_week)) }));
  }, [entries, settings.contract_hours_week]);
  const thisWeek = weeks[weeks.length - 1] || { hours: 0, overtime_hours: 0 };
  const contractMonth = num(settings.contract_hours_week) * 52 / 12;
  const earnings = settings.hourly_wage ? monthHours * num(settings.hourly_wage) : null;

  const [y, m] = month.split('-').map(Number);
  const first = new Date(y, m - 1, 1);
  const startOffset = (first.getDay() + 6) % 7; // Monday first
  const daysInMonth = new Date(y, m, 0).getDate();
  const cells = [];
  for (let i = 0; i < startOffset; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(`${month}-${String(d).padStart(2, '0')}`);

  function exportCsv() {
    downloadCsv(`work-hours-${month}.csv`, [
      ['Date', 'Kind', 'Shift', 'Workplace', 'Start', 'End', 'Break (min)', 'Hours', 'Absence type', 'Note'],
      ...inMonth.map((e) => [e.work_date, e.kind, e.shift_name || '', e.workplace || '', e.start_time || '',
        e.end_time || '', e.break_minutes ?? '', entryHours(e).toFixed(2), e.absence_type || '', e.note || '']),
      [], ['Total hours', monthHours.toFixed(2)],
    ]);
  }

  return (
    <div className="work-view">
      <PageHead title="Work Hours" sub={`${monthLabel(month)} · contract ${settings.contract_hours_week} h/week`}
        action={<span className="row">
          <button type="button" className="btn btn-ghost" onClick={() => setSettingsOpen(true)}>Work settings</button>
          <button type="button" className="btn btn-ghost" onClick={exportCsv}><Icon name="download" size={15} /> CSV</button>
          <AddButton label="Add entry" onClick={() => setModal({})} />
        </span>} />
      <div className="row" style={{ marginBottom: 12 }}>
        <button type="button" className="icon-btn" aria-label="Previous month" onClick={() => setMonth(addMonths(month, -1))}><Icon name="chevronLeft" size={16} /></button>
        <input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} style={{ maxWidth: 180 }} />
        <button type="button" className="icon-btn" aria-label="Next month" onClick={() => setMonth(addMonths(month, 1))}><Icon name="chevronRight" size={16} /></button>
        <span className="spacer" />
        <span className="muted small">{monthStart(month)} – {monthEnd(month)}</span>
      </div>
      <div className="kpi-grid" style={{ marginBottom: 14 }}>
        <Stat label="Hours this month" value={fmtHours(monthHours)} sub={`Contract ≈ ${fmtHours(contractMonth)} · ${monthHours >= contractMonth ? 'overtime' : 'under'} ${fmtHours(Math.abs(monthHours - contractMonth))}`} />
        <Stat label="Latest week" value={fmtHours(thisWeek.hours)} sub={`Overtime ${fmtHours(thisWeek.overtime_hours)}`} />
        <Stat label="Hours this year" value={fmtHours(yearHours)} />
        <Stat label="Shifts this month" value={inMonth.filter((e) => e.kind === 'shift').length}
          sub={`${inMonth.filter((e) => e.kind === 'holiday').length} holidays · ${inMonth.filter((e) => e.kind === 'absence').length} absences`} />
        {earnings !== null && <Stat label="Estimated earnings" value={fmtMoney(earnings, settings.currency || base)} sub={`${fmtMoney(settings.hourly_wage, settings.currency || base)} / hour`} />}
      </div>

      <div className="card work-calendar-card">
        <div className="cal-grid" style={{ marginBottom: 6 }}>
          {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div key={d} className="muted small" style={{ textAlign: 'center' }}>{d}</div>)}
        </div>
        <div className="cal-grid">
          {cells.map((date, i) => date === null
            ? <div key={`x${i}`} />
            : (
              <button type="button" key={date} className={`cal-day ${date === today() ? 'today' : ''}`}
                onClick={() => setModal({ date })}>
                <span className="small">{Number(date.slice(8))}</span>
                {entries.filter((e) => e.work_date === date).map((e) => (
                  <span key={e.id} className={`work-chip ${e.kind !== 'shift' ? e.kind : ''}`}>
                    {e.kind === 'shift' ? `${String(e.start_time || '').slice(0, 5)}–${String(e.end_time || '').slice(0, 5)} (${fmtHours(entryHours(e))})`
                      : e.kind === 'holiday' ? 'Holiday' : (e.absence_type || 'Absence')}
                  </span>
                ))}
              </button>
            ))}
        </div>
      </div>

      <div style={{ marginTop: 14 }}>
        <WorkHoursChart rows={weeks} contractHours={num(settings.contract_hours_week)} />
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <SectionHead title="Shift history" sub={monthLabel(month)} />
        {!inMonth.length && <Empty title="No entries this month" hint="Tap a day in the calendar to add a shift, holiday or absence." />}
        {!!inMonth.length && (
          <div className="table-wrap"><table>
            <thead><tr><th>Date</th><th>Kind</th><th>Shift</th><th>Time</th><th>Break</th><th>Hours</th><th>Note</th><th aria-label="Actions" /></tr></thead>
            <tbody>{[...inMonth].sort((a, b) => a.work_date.localeCompare(b.work_date)).map((e) => (
              <tr key={e.id}><td>{e.work_date}</td><td>{e.kind}{e.absence_type ? ` · ${e.absence_type}` : ''}</td>
                <td>{e.shift_name || ''}{e.workplace ? <span className="muted small"> · {e.workplace}</span> : ''}</td>
                <td>{e.start_time ? `${String(e.start_time).slice(0, 5)}–${String(e.end_time || '').slice(0, 5)}` : '—'}</td>
                <td>{e.break_minutes ?? 0} min</td><td>{e.kind === 'shift' ? fmtHours(entryHours(e)) : '—'}</td>
                <td className="muted">{e.note || ''}</td>
                <td><RowActions onEdit={() => setModal({ record: e })} onDelete={() => setDeleting(e)} /></td></tr>
            ))}</tbody>
          </table></div>
        )}
      </div>

      {modal && (
        <FormModal title={modal.record ? 'Edit work entry' : 'Add work entry'}
          initial={modal.record || { work_date: modal.date || today(), kind: 'shift', start_time: '09:00', end_time: '17:00', break_minutes: 30, absence_type: '', shift_name: '', workplace: '', note: '' }}
          onClose={() => setModal(null)}
          onSubmit={async (v) => {
            const row = clean(v, ['break_minutes']);
            if (row.kind !== 'shift') { row.start_time = null; row.end_time = null; }
            const { id, ...rest } = row;
            if (id) await db.update('work_entries', id, rest);
            else await db.insert('work_entries', { ...rest, user_id: userId });
            await reload();
          }}>
          {(v, set) => (
            <div className="form-grid">
              <Field label="Date"><input type="date" required value={v.work_date} onChange={(e) => set('work_date', e.target.value)} /></Field>
              <Field label="Kind"><select value={v.kind} onChange={(e) => set('kind', e.target.value)}>
                <option value="shift">Shift</option><option value="holiday">Holiday</option><option value="absence">Absence</option></select></Field>
              {v.kind === 'shift' && <>
                <Field label="Start"><input type="time" required value={String(v.start_time || '').slice(0, 5)} onChange={(e) => set('start_time', e.target.value)} /></Field>
                <Field label="End"><input type="time" required value={String(v.end_time || '').slice(0, 5)} onChange={(e) => set('end_time', e.target.value)} /></Field>
                <Field label="Break (minutes)"><NumericInput value={v.break_minutes ?? 0} onChange={(x) => set('break_minutes', x)} /></Field>
                <Field label="Shift name"><input value={v.shift_name || ''} onChange={(e) => set('shift_name', e.target.value)} placeholder="Morning / Night…" /></Field>
                <Field label="Workplace"><input value={v.workplace || ''} onChange={(e) => set('workplace', e.target.value)} /></Field>
                <p className="muted small field-span">Total: {fmtHours(entryHours(v))} (overnight shifts wrap past midnight)</p>
              </>}
              {v.kind === 'absence' && (
                <Field label="Absence type"><select value={v.absence_type || 'sick'} onChange={(e) => set('absence_type', e.target.value)}>
                  {['sick', 'vacation', 'unpaid', 'personal', 'other'].map((a) => <option key={a} value={a}>{a}</option>)}</select></Field>
              )}
              <Field label="Note" span><input value={v.note || ''} onChange={(e) => set('note', e.target.value)} /></Field>
            </div>
          )}
        </FormModal>
      )}
      {settingsOpen && (
        <FormModal title="Work settings" initial={settings} onClose={() => setSettingsOpen(false)}
          onSubmit={async (v) => {
            const row = clean({ contract_hours_week: v.contract_hours_week, hourly_wage: v.hourly_wage, currency: v.currency },
              ['contract_hours_week', 'hourly_wage']);
            // work_settings is keyed by user_id (upsert)
            const { error } = await supabase.from('work_settings').upsert({ ...row, user_id: userId }, { onConflict: 'user_id' });
            if (error) throw error;
            await reload();
          }}>
          {(v, set) => (
            <div className="form-grid">
              <Field label="Contract hours / week"><NumericInput value={v.contract_hours_week} onChange={(x) => set('contract_hours_week', x)} /></Field>
              <Field label="Hourly wage"><NumericInput value={v.hourly_wage ?? ''} onChange={(x) => set('hourly_wage', x)} /></Field>
              <Field label="Wage currency"><CurrencySelect value={v.currency || base} onChange={(c) => set('currency', c)} /></Field>
            </div>
          )}
        </FormModal>
      )}
      {deleting && <ConfirmDelete name={`entry on ${deleting.work_date}`} onCancel={() => setDeleting(null)}
        onConfirm={async () => { await db.remove('work_entries', deleting.id); setDeleting(null); await reload(); }} />}
    </div>
  );
}

/* ---------------- Market clock ----------------
   Standard Forex sessions in local exchange time. Open/closed is computed
   from the IANA timezone, so DST is handled by the browser. */
const SESSIONS = [
  { name: 'Sydney', city: 'Sydney', tz: 'Australia/Sydney', open: 7, close: 16 },
  { name: 'Tokyo', city: 'Tokyo', tz: 'Asia/Tokyo', open: 9, close: 18 },
  { name: 'London', city: 'London', tz: 'Europe/London', open: 8, close: 17 },
  { name: 'New York', city: 'New York', tz: 'America/New_York', open: 8, close: 17 },
];
function localParts(date, tz) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(date);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  return { weekday: get('weekday'), hour: Number(get('hour')) % 24, minute: Number(get('minute')) };
}
function sessionState(s, now) {
  const { weekday, hour, minute } = localParts(now, s.tz);
  const mins = hour * 60 + minute;
  const weekend = weekday === 'Sat' || weekday === 'Sun';
  const isOpen = !weekend && mins >= s.open * 60 && mins < s.close * 60;
  const minsTo = isOpen ? s.close * 60 - mins
    : weekend ? null : (mins < s.open * 60 ? s.open * 60 - mins : 24 * 60 - mins + s.open * 60);
  const progress = isOpen
    ? Math.min(100, Math.max(0, ((mins - s.open * 60) / ((s.close - s.open) * 60)) * 100))
    : 0;
  return { ...s, isOpen, minsTo, progress, localTime: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}` };
}
const fmtCountdown = (mins) => (mins === null ? 'opens Monday'
  : `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m`);

export function MarketClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer;
    const tick = () => { if (!document.hidden) setNow(new Date()); };
    timer = setInterval(tick, 30000);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, []);
  const states = SESSIONS.map((s) => sessionState(s, now));
  const overlaps = [
    ['Sydney + Tokyo', states[0].isOpen && states[1].isOpen],
    ['Tokyo + London', states[1].isOpen && states[2].isOpen],
    ['London + New York', states[2].isOpen && states[3].isOpen],
  ];
  return (
    <div>
      <PageHead title="Market Clock" sub="Forex sessions in exchange local time. Updates pause while this tab is hidden." />
      <div className="strip" aria-label="Market session status" style={{ marginBottom: 14 }}>
        {states.map((s) => (
          <span className="strip-item" key={s.name}>
            <span className={`dot ${s.isOpen ? 'dot-open' : 'dot-closed'}`} /> {s.name}
            <span className="muted"> {s.isOpen ? `open · closes in ${fmtCountdown(s.minsTo)}` : `closed · ${fmtCountdown(s.minsTo)}`}</span>
          </span>
        ))}
      </div>
      <div className="grid grid-4">
        {states.map((s) => (
          <div className={`card session-card ${s.isOpen ? 'is-open' : ''}`} key={s.name}>
            <div className="row"><span className={`dot ${s.isOpen ? 'dot-open' : 'dot-closed'}`} /><strong>{s.name}</strong>
              <span className="spacer" /><span className={`badge ${s.isOpen ? 'badge-open' : 'badge-closed'}`}>{s.isOpen ? 'Open' : 'Closed'}</span></div>
            <p className="muted small" style={{ marginTop: 6 }}>{s.city} · {s.tz}</p>
            <p className="session-time">{s.localTime}</p>
            <p className="small"><span className="muted">Session hours: </span>{String(s.open).padStart(2, '0')}:00 – {String(s.close).padStart(2, '0')}:00 local</p>
            <p className="small"><span className="muted">{s.isOpen ? 'Closes in: ' : 'Opens in: '}</span><strong>{fmtCountdown(s.minsTo)}</strong></p>
            <div className="session-progress" role="progressbar" aria-valuenow={Math.round(s.progress)}
              aria-valuemin="0" aria-valuemax="100" aria-label={`${s.name} session progress`}>
              <div style={{ width: `${s.progress}%` }} />
            </div>
            <p className="muted small" style={{ marginTop: 6 }}>{s.isOpen ? `${Math.round(s.progress)}% of the session elapsed` : 'Session not started'}</p>
          </div>
        ))}
      </div>
      <div className="grid grid-3" style={{ marginTop: 14 }}>
        {overlaps.map(([name, active]) => (
          <div className="card" key={name}>
            <div className="row"><span className={`dot ${active ? 'dot-open' : 'dot-closed'}`} /><strong>{name}</strong>
              <span className="spacer" /><span className={`badge ${active ? 'badge-open' : ''}`}>{active ? 'Active now' : 'Inactive'}</span></div>
            <p className="muted small" style={{ marginTop: 6 }}>Session overlap — usually the most liquid, volatile hours.</p>
          </div>
        ))}
      </div>
      <p className="muted small" style={{ marginTop: 14 }}>
        Your time: {now.toLocaleTimeString('en-GB')} · Sessions are closed on weekends. Hours are the
        conventional Forex session windows and can vary by broker and holiday.
      </p>
    </div>
  );
}
