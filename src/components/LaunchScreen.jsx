import React, { useEffect, useState } from 'react';
import BrandLogo from './BrandLogo.jsx';
import Depths from './Depths.jsx';
import { LAUNCH_MIN_MS } from '../lib/launch.js';

/* FinJournal OS v14.2.0 — start screen: the sunrise, the logo and a
 * thin line that follows the real loading (never faster than the
 * sunrise itself, so it does not stand full while the light rises). */
export default function LaunchScreen({ progress = 0, startedAt = 0, leaving = false }) {
  const [age, setAge] = useState(() => performance.now() - startedAt);
  useEffect(() => {
    if (leaving) return undefined;
    const timer = setInterval(() => setAge(performance.now() - startedAt), 150);
    return () => clearInterval(timer);
  }, [leaving, startedAt]);
  const shown = leaving ? 1 : Math.min(0.08 + progress * 0.92, Math.max(0.08, age / LAUNCH_MIN_MS));
  return (
    <div className={`launch${leaving ? ' launch-leaving' : ''}`} role="status"
      aria-label="Loading FinJournal OS…" aria-busy={!leaving} aria-hidden={leaving || undefined}>
      <Depths />
      <div className="dawn">
        <BrandLogo className="dawn-logo" />
        <strong data-no-translate>FinJournal OS</strong>
        <div className="dawn-line" aria-hidden="true"><i style={{ transform: `scaleX(${shown.toFixed(3)})` }} /></div>
      </div>
    </div>
  );
}
