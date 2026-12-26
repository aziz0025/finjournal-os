import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, describeError } from '../api.js';
import { browserTimezone } from '../utils.js';
import { ErrorBox, Loading, SectionHead } from '../components/ui.jsx';
import { SESSION_DEFS, sessionsAt } from '../sessions.js';
import { getLanguage, getLocale, shortMonthName } from '../lib/i18n.js';

/** Fetches market clock once a minute; ticks locally every second. */
export function useMarketClock(timezone) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [now, setNow] = useState(() => new Date());
  const tz = timezone || browserTimezone();

  const inFlight = useRef(false);
  const load = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const res = await api(`/market/clock?timezone=${encodeURIComponent(tz)}`);
      setData(res); setError('');
    } catch (e) { setError(describeError(e)); }
    finally { inFlight.current = false; }
  }, [tz]);

  useEffect(() => {
    load();
    const id = setInterval(() => { if (!document.hidden) load(); }, 60000);
    return () => clearInterval(id);
  }, [load]);
  useEffect(() => {
    const id = setInterval(() => { if (!document.hidden) setNow(new Date()); }, 1000);
    return () => clearInterval(id);
  }, []);

  // If a session boundary passes between refetches, refresh promptly.
  const boundaryRef = useRef(0);
  useEffect(() => {
    if (!data?.sessions) return;
    const passed = data.sessions.some((s) => {
      const target = new Date(s.is_open ? s.closes_at_utc : s.opens_at_utc).getTime();
      return Number.isFinite(target) && target <= now.getTime() && target > boundaryRef.current;
    });
    if (passed) { boundaryRef.current = now.getTime(); load(); }
  }, [now, data, load]);

  return { data, error, now, reload: load, timezone: tz };
}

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
  if (!data?.sessions?.length) {
    // Server clock unavailable: fall back to the same local session
    // logic the trade form uses for auto-session detection.
    const local = sessionsAt(now);
    return (
      <div className="strip kpi-cards" aria-label="Market session status">
        {SESSION_DEFS.map((def) => {
          const open = local.open.includes(def.name);
          return (
            <span className="strip-item" key={def.name}>
              <span className={`dot ${open ? 'dot-open' : 'dot-closed'}`} />
              <strong>{def.name}</strong>
              <span className="muted">{open ? 'open' : 'closed'}</span>
            </span>
          );
        })}
      </div>
    );
  }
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
  const { data, error, now, reload } = useMarketClock(tz);
  return (
    <div>
      <div className="page-head">
        <h2>Market Clock</h2>
        <p>Forex sessions in your timezone ({tz}) — local time {timeInZone(now, tz)}, {dateInZone(now, tz)}.
          Right now: <strong>{sessionsAt(now).label}</strong>
          {sessionsAt(now).isOverlap ? ' (overlap)' : ''} — the same detection that fills a trade's session automatically.
          Updates every second; session data refreshes each minute.</p>
      </div>
      <ErrorBox message={error} onRetry={reload} />
      {!data && !error && <Loading label="Loading market sessions…" />}
      {data && (
        <section className="section-box page-section-box" aria-label="Market sessions">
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
                  <p className="small"><span className="muted">{s.is_open ? 'Closes in: ' : 'Opens in: '}</span><strong>{countdown(s.is_open ? s.closes_at_utc : s.opens_at_utc, now)}</strong></p>
                </div>
              </div>
            ))}
          </div>
          {!(data.sessions || []).length && <div className="card"><p className="muted">No session data returned yet.</p></div>}
          <SectionHead title="Session overlaps" sub="Periods when two major sessions are open at the same time." />
          <div className="grid grid-3">
            {(data.overlaps || []).map((o) => (
              <div className="card" key={o.name}>
                <div className="row"><span className={`dot ${o.is_active ? 'dot-open' : 'dot-closed'}`} /><strong>{o.name}</strong><span className="spacer" /><span className={`badge ${o.is_active ? 'badge-open' : ''}`}>{o.is_active ? 'Active now' : 'Inactive'}</span></div>
              </div>
            ))}
            {!(data.overlaps || []).length && <div className="card"><p className="muted">No overlap data returned yet.</p></div>}
          </div>
        </section>
      )}
    </div>
  );
}
