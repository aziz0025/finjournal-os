import React, { useState } from 'react';
import { FAN, PLUMAGE, fanLayout } from '../lib/plumage.js';

/* FinJournal OS v15.0.0 — the open tail of the bird behind the start
 * and sign-in pages. Pure decoration: hidden from assistive tech and
 * from print, and it stands still when the device asks for less
 * motion (see plumage.css). */
const TAIL = fanLayout(PLUMAGE.map((color, i) => ({
  month: color, value: 0.84 + 0.16 * Math.sin((i / (PLUMAGE.length - 1)) * Math.PI),
})));

export default function Depths() {
  // Timed from the moment the page opened, so the start screen and the
  // sign-in form share one opening. Fixed once: a later render must not
  // shift it.
  const [since] = useState(() => ({ '--opened': -Math.round(performance.now()) }));
  return (
    <div className="depths" style={since} aria-hidden="true">
      <svg viewBox={`0 0 ${FAN.width} ${FAN.height}`}>
        {TAIL.map((f, i) => (
          <g key={f.color} className="feather" style={{ '--feather': f.color, '--fold': f.fold, '--at': i }}>
            <path className="feather-vane" d={f.path} /><path className="feather-spine" d={f.spine} />
          </g>
        ))}
      </svg>
    </div>
  );
}
