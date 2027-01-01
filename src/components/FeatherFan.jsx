import React, { useMemo, useState } from 'react';
import { FAN, fanLayout } from '../lib/plumage.js';
import { fmtMoney, monthLabel } from '../utils.js';

/* FinJournal OS v15.0.0 — twelve months as tail feathers. A long
 * feather is a month with a large net result, a hollow one lost money.
 * Pointing at a feather reads it, choosing it opens that month. */
export default function FeatherFan({ rows, base, month, onSelect }) {
  const feathers = useMemo(() => fanLayout(rows), [rows]);
  const [read, setRead] = useState(null);
  if (feathers.length < 2) return null;
  const shown = feathers.find((f) => f.month === (read || month)) || feathers[feathers.length - 1];
  const label = (f) => `${monthLabel(f.month)} · ${fmtMoney(f.value, base)}`;
  return (
    <div className="fan" onPointerLeave={() => setRead(null)}>
      <svg viewBox={`0 0 ${FAN.width} ${FAN.height}`} role="group" aria-label="Monthly net cash-flow trend">
        {feathers.map((f, i) => (
          <g key={f.month} className={`feather${f.month === shown.month ? ' is-on' : ''}${f.hollow ? ' is-hollow' : ''}`}
            style={{ '--feather': f.color, '--fold': f.fold, '--at': i }}
            role="button" tabIndex={0} aria-label={label(f)} aria-pressed={f.month === month}
            onPointerEnter={() => setRead(f.month)} onFocus={() => setRead(f.month)} onBlur={() => setRead(null)}
            onClick={() => onSelect(f.month)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(f.month); } }}>
            <path className="feather-touch" d={f.touch} />
            <path className="feather-vane" d={f.path} />
            <path className="feather-spine" d={f.spine} />
          </g>
        ))}
      </svg>
      <div className="fan-read" aria-hidden="true">
        <span>Net</span>
        <span>{monthLabel(shown.month)}</span>
        <strong>{fmtMoney(shown.value, base)}</strong>
      </div>
    </div>
  );
}
