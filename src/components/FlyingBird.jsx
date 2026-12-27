import React, { useState } from 'react';
import flight from '../assets/bird-flight.webp';

/* FinJournal OS v14.4.0 — the bird of the logo, really flying: one
 * wing beat in 16 pictures (scripts/build-bird-flight.py). Its styles
 * are in index.html, because the same bird is already in the air
 * before the app code arrives; here it goes on from that moment. */
export default function FlyingBird({ since = 0 }) {
  const [style] = useState(() => {
    const first = document.querySelector('.boot-shell .bird-x')?.getAnimations?.()[0]?.currentTime;
    return { '--flown': Math.max(0, Math.round(Number(first) || performance.now() - since)) };
  });
  return (
    <div className="bird" style={style} aria-hidden="true">
      <div className="bird-x"><div className="bird-y"><div className="bird-cell">
        <img src={flight} alt="" draggable="false" />
      </div></div></div>
    </div>
  );
}
