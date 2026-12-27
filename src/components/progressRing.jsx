/* FinJournal OS v13.18.2 — progress ring (pure SVG, no Recharts).
 * Split out of charts.jsx so Home can render rings immediately
 * without pulling the whole Recharts bundle into first paint.
 * Colours/geometry are byte-identical to the v13.18.1 ring. */
import React, { useId } from 'react';

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
/* Percent in the page's own digits (Persian: ۹۲٪), no app imports so
   the ring stays free-standing. */
const ringPct = (p) => new Intl.NumberFormat(
  typeof document !== 'undefined' && document.documentElement.lang === 'fa' ? 'fa-IR' : 'en-GB',
  { style: 'percent', maximumFractionDigits: 0, useGrouping: false },
).format(Math.round(p) / 100);
const RING = {
  blue: '#00cdc6', red: '#f26d85', near: '#e8ba57', green: '#34c795',
  track: 'rgba(127,146,171,.18)',
};
/* v14.16.0: each ring runs from a lighter to its own colour, so the
   meaning (on plan, near, over, done) stays readable at a glance. */
const RING_TO = { '#00cdc6': '#5b8def', '#f26d85': '#d9508f', '#e8ba57': '#df8f20', '#34c795': '#00cdc6' };

/* ---------------- progress ring ---------------- */
export function ProgressRing({
  value, max, percent, size = 92, stroke = 10, color, label, sub, tone,
}) {
  const gid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const pctRaw = percent !== undefined && percent !== null && percent !== ''
    ? num(percent)
    : (num(max) > 0 ? (num(value) / num(max)) * 100 : 0);
  const pct = Math.max(0, pctRaw); // negative actual -> 0% ring, never a positive arc
  const clamped = Math.min(100, pct);
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const auto = pct > 100 ? RING.red : pct >= 85 ? RING.near : RING.blue;
  const ringColor = color || (tone === 'over' ? RING.red : tone === 'near' ? RING.near : tone === 'done' ? RING.green : auto);
  return (
    <div className="progress-ring" style={{ width: size, height: size }} role="img"
      aria-label={`${Math.round(pct)} percent${sub ? ` — ${sub}` : ''}`}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <defs>
          <linearGradient id={gid} x1="0" y1="1" x2="1" y2="0">
            <stop offset="0%" stopColor={ringColor} />
            <stop offset="100%" stopColor={RING_TO[ringColor] || ringColor} />
          </linearGradient>
        </defs>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={RING.track} strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none"
          stroke={`url(#${gid})`} strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c - (clamped / 100) * c}
          transform={`rotate(-90 ${size / 2} ${size / 2})`} className="progress-ring-arc" />
      </svg>
      <div className="progress-ring-center">
        <strong style={{ fontSize: Math.max(13, size * 0.19) }}>{label ?? ringPct(pct)}</strong>
        {sub && <span>{sub}</span>}
      </div>
    </div>
  );
}

