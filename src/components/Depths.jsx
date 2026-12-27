import React, { useEffect, useRef, useState } from 'react';

/* FinJournal OS v14.1.0 — light rising out of the dark.
 * A black horizon with light behind it, and a few motes drifting up.
 * `page` fills the sign-in and start screens, `hero` sits behind the
 * total balance. Pure decoration: hidden from assistive tech and from
 * print; the motes stop off-screen, in a hidden tab and when the
 * device asks for reduced motion. */
export default function Depths({ variant = 'page' }) {
  const canvasRef = useRef(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return undefined;
    let width = 0; let height = 0; let frame = 0; let last = 0; let visible = true;
    let motes = [];
    const mote = (anywhere) => ({
      x: Math.random() * width,
      y: anywhere ? Math.random() * height : height + 4,
      r: 0.4 + Math.random() * 0.9,
      v: 5 + Math.random() * 11,
      phase: Math.random() * 6.28,
      light: 0.25 + Math.random() * 0.55,
    });
    const resize = () => {
      const box = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = box.width; height = box.height;
      canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = Math.min(variant === 'hero' ? 26 : 70, Math.round((width * height) / 9000));
      motes = Array.from({ length: count }, () => mote(true));
    };
    const draw = (now) => {
      frame = requestAnimationFrame(draw);
      if (now - last < 33) return; // 30 pictures a second is plenty
      const dt = Math.min(0.1, (now - last) / 1000); last = now;
      ctx.clearRect(0, 0, width, height);
      for (let i = 0; i < motes.length; i += 1) {
        const m = motes[i];
        m.y -= m.v * dt;
        if (m.y < -4) motes[i] = mote(false);
        // Bright near the light below, gone near the top.
        const depth = Math.max(0, m.y / height);
        ctx.globalAlpha = m.light * depth * (0.65 + 0.35 * Math.sin(now / 900 + m.phase));
        ctx.fillStyle = m.r > 1 ? '#d5fffc' : '#4fe3dc';
        ctx.beginPath();
        ctx.arc(m.x + Math.sin(now / 2600 + m.phase) * 6, m.y, m.r, 0, 6.29);
        ctx.fill();
      }
    };
    const update = () => {
      cancelAnimationFrame(frame);
      if (visible && !document.hidden) { last = performance.now(); frame = requestAnimationFrame(draw); }
    };
    resize();
    const sizes = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
    sizes?.observe(canvas);
    const views = typeof IntersectionObserver === 'function'
      ? new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; update(); }) : null;
    views?.observe(canvas);
    document.addEventListener('visibilitychange', update);
    update();
    return () => {
      cancelAnimationFrame(frame); sizes?.disconnect(); views?.disconnect();
      document.removeEventListener('visibilitychange', update);
    };
  }, [variant]);
  // The dawn is timed from the moment the page opened, so the start
  // screen, the session check and the sign-in form share one sunrise.
  // Fixed once: a later render must not shift the running sunrise.
  const [since] = useState(() => (variant === 'page'
    ? { '--dawn': -Math.round(performance.now()) } : undefined));
  return (
    <div className={`depths depths-${variant}`} style={since} aria-hidden="true">
      <div className="depths-sky"><div className="depths-light" /><div className="depths-arc" /></div>
      <canvas ref={canvasRef} />
    </div>
  );
}
