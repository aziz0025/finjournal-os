import React, { useEffect, useRef, useState } from 'react';
import { browserTimezone } from '../utils.js';
import { SectionHead } from '../components/ui.jsx';
import { marketClock } from '../lib/compute.js';
import { sessionsAt } from '../sessions.js';
import { getLanguage, getLocale, shortMonthName } from '../lib/i18n.js';

/** The clock, worked out on the device every second, so it is never
    behind: not after the tab was hidden, not at the minute a session
    opens or closes. */
export function useMarketClock(timezone) {
  const tz = timezone || browserTimezone();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const tick = () => { if (!document.hidden) setNow(new Date()); };
    const id = setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);
  // Nothing but the countdowns moves until the next change.
  const cache = useRef(null);
  const ms = now.getTime();
  const c = cache.current;
  if (!c || c.tz !== tz || ms < c.from || ms >= c.until) {
    const data = marketClock(tz, now);
    cache.current = { tz, data, from: ms, until: Date.parse(data.changes_at_utc) };
  }
  return { data: cache.current.data, now, timezone: tz };
}

const CLOSED_REASON = {
  weekend: 'Weekend', christmas: 'Christmas Day', new_year: 'New Year\'s Day',
};

/** "Mon 28 Dec, 23:00" in the user's timezone. */
const whenInZone = (iso, tz) => {
  const date = new Date(iso);
  const time = new Intl.DateTimeFormat(getLocale(), {
    timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(date);
  return `${dateInZone(date, tz)}, ${time}`;
};

export function countdown(targetIso, now) {
  if (!targetIso) return '—';
  const diff = new Date(targetIso).getTime() - now.getTime();
  if (!Number.isFinite(diff)) return '—';
  if (diff <= 0) return 'now';
  const s = Math.floor(diff / 1000);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (getLanguage() === 'fa') {
    const fa = (n, pad = 1) => n.toLocaleString('fa-IR', { minimumIntegerDigits: pad });
    return d > 0 ? `${fa(d)} روز و ${fa(h)} ساعت` : `${fa(h, 2)}:${fa(m, 2)}:${fa(sec, 2)}`;
  }
  if (d > 0) return `${d}d ${h}h ${m}m`;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export const timeInZone = (date, tz) => {
  try { return new Intl.DateTimeFormat(getLocale(), { timeZone: tz, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(date); }
  catch { return date.toLocaleTimeString('en-GB'); }
};
export const dateInZone = (date, tz) => {
  try {
    const weekday = new Intl.DateTimeFormat(getLocale(), { timeZone: tz, weekday: 'short' }).format(date);
    const day = new Intl.DateTimeFormat(getLocale(), { timeZone: tz, day: '2-digit' }).format(date);
    return `${weekday} ${day} ${shortMonthName(date, tz)}`;
  } catch { return ''; }
};

export function SessionStrip({ timezone }) {
  const { data, now } = useMarketClock(timezone);
  return (
    <div className="strip kpi-cards" aria-label="Market session status">
      {data.sessions.map((s) => (
        <span className="strip-item" key={s.name}>
          <span className={`dot ${s.is_open ? 'dot-open' : 'dot-closed'}`} />
          <strong>{s.name}</strong>
          <span className="muted">{s.is_open ? `open · closes in ${countdown(s.closes_at_utc, now)}` : `closed · opens in ${countdown(s.opens_at_utc, now)}`}</span>
        </span>
      ))}
    </div>
  );
}

export default function MarketClock({ user }) {
  const tz = user?.timezone || browserTimezone();
  const { data, now } = useMarketClock(tz);
  const { market } = data;
  return (
    <div>
      <div className="page-head">
        <h2>Market Clock</h2>
        <p>Forex sessions in your timezone ({tz}) — local time {timeInZone(now, tz)}, {dateInZone(now, tz)}.
          Right now: <strong>{sessionsAt(now).label}</strong>
          {sessionsAt(now).isOverlap ? ' (overlap)' : ''} — the same detection that fills a trade's session automatically. Updates every second.</p>
      </div>
        <section className="section-box page-section-box" aria-label="Market sessions">
          <div className={`card market-week ${market.is_open ? 'is-open' : ''}`} role="status">
            <div className="row">
              <span className={`dot ${market.is_open ? 'dot-open' : 'dot-closed'}`} />
              <strong>Forex market</strong>
              <span className={`badge ${market.is_open ? 'badge-open' : 'badge-closed'}`}>{market.is_open ? 'Open' : 'Closed'}</span>
              {market.reason && <span className="muted small">{CLOSED_REASON[market.reason]}</span>}
            </div>
            <p className="market-week-next">
              <span className="muted">{market.is_open ? 'Closes in: ' : 'Opens in: '}</span>
              <strong>{countdown(market.changes_at_utc, now)}</strong>
              <span className="muted small">{whenInZone(market.changes_at_utc, tz)}</span>
            </p>
            <p className="muted small">
              Open from Sunday 17:00 to Friday 17:00 New York time, closed on 25 December and 1 January.
              Your broker can differ slightly, and gold and indices also pause every day. The Market page shows the live status of each symbol.
            </p>
          </div>
          <div className="grid grid-4">
            {(data.sessions || []).map((s) => (
              <div className={`card session-card ${s.is_open ? 'is-open' : ''}`} key={s.name}>
                <div className="row"><span className={`dot ${s.is_open ? 'dot-open' : 'dot-closed'}`} /><strong>{s.name}</strong><span className="spacer" /><span className={`badge ${s.is_open ? 'badge-open' : 'badge-closed'}`}>{s.is_open ? 'Open' : 'Closed'}</span></div>
                <p className="muted small" style={{ marginTop: 8 }}>{s.city}{s.timezone ? ` · ${s.timezone}` : ''}</p>
                <p className="session-time">{s.timezone ? timeInZone(now, s.timezone) : timeInZone(now, tz)}</p>
                <p className="muted small">{s.timezone ? dateInZone(now, s.timezone) : ''} local</p>
                {(() => {
                  const opens = new Date(s.opens_at_utc).getTime();
                  const closes = new Date(s.closes_at_utc).getTime();
                  const pct = s.is_open && closes > opens
                    ? Math.min(100, Math.max(0, ((now.getTime() - opens) / (closes - opens)) * 100)) : 0;
                  return (
                    <div className={`session-progress ${s.is_open ? '' : 'is-closed'}`} role="progressbar"
                      aria-label={`${s.name} session progress`} aria-valuenow={Math.round(pct)} aria-valuemin="0" aria-valuemax="100">
                      <div style={{ width: `${pct}%` }} />
                    </div>
                  );
                })()}
                <div className="stack" style={{ gap: 4, marginTop: 16 }}>
                  <p className="small"><span className="muted">Session hours: </span>{s.open_local || '—'} – {s.close_local || '—'}</p>
                  <p className="small"><span className="muted">In your time: </span>{whenInZone(s.opens_at_utc, tz)} – {timeInZone(new Date(s.closes_at_utc), tz).slice(0, 5)}</p>
                  {s.shortened && <p className="muted small">Shorter than usual: the forex market opens or closes during this session.</p>}
                  <p className="small"><span className="muted">{s.is_open ? 'Closes in: ' : 'Opens in: '}</span><strong>{countdown(s.is_open ? s.closes_at_utc : s.opens_at_utc, now)}</strong></p>
                </div>
              </div>
            ))}
          </div>
          <SectionHead title="Session overlaps" sub="Periods when two major sessions are open at the same time." />
          <div className="grid grid-3">
            {(data.overlaps || []).map((o) => (
              <div className="card" key={o.name}>
                <div className="row"><span className={`dot ${o.is_active ? 'dot-open' : 'dot-closed'}`} /><strong>{o.name}</strong><span className="spacer" /><span className={`badge ${o.is_active ? 'badge-open' : ''}`}>{o.is_active ? 'Active now' : 'Inactive'}</span></div>
              </div>
            ))}
          </div>
        </section>
    </div>
  );
}
