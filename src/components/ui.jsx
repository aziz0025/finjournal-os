import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CURRENCIES } from '../lib/money.js';
import { friendlyError as describeError } from '../lib/db.js';
import { parseNumber, sanitizeNumericInput, toggleSign } from '../lib/numeric.js';

const PATHS = {
  dashboard: 'M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z',
  finance: 'M3 7a2 2 0 012-2h13a1 1 0 011 1v2H6a2 2 0 000 4h14v6a1 1 0 01-1 1H5a2 2 0 01-2-2z',
  trading: 'M4 19V5M4 15l5-6 4 3 7-8',
  clock: 'M12 21a9 9 0 110-18 9 9 0 010 18zM12 7v5l3 2',
  ai: 'M12 3l1.8 4.6L18 9l-4.2 1.4L12 15l-1.8-4.6L6 9l4.2-1.4zM19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z',
  reports: 'M6 3h9l4 4v14H6zM9 17v-5M12 17V9M15 17v-8',
  settings: 'M12 15a3 3 0 100-6 3 3 0 000 6zM19 12a7 7 0 00-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 00-2-1.2L14 3h-4l-.5 2.6a7 7 0 00-2 1.2l-2.4-1-2 3.4 2 1.6A7 7 0 005 12c0 .4 0 .8.1 1.2l-2 1.6 2 3.4 2.4-1a7 7 0 002 1.2L10 21h4l.5-2.6a7 7 0 002-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z',
  admin: 'M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6zM9 12l2 2 4-4',
  plus: 'M12 5v14M5 12h14',
  logout: 'M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9',
  x: 'M6 6l12 12M18 6L6 18',
  analytics: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  download: 'M12 3v12M6 11l6 6 6-6M4 21h16',
  print: 'M6 9V3h12v6M6 18H4a2 2 0 01-2-2v-5a2 2 0 012-2h16a2 2 0 012 2v5a2 2 0 01-2 2h-2M6 14h12v7H6z',
  mail: 'M4 6h16a1 1 0 011 1v10a1 1 0 01-1 1H4a1 1 0 01-1-1V7a1 1 0 011-1zM3 7l9 6 9-6',
  archive: 'M3 4h18v4H3zM5 8v11a1 1 0 001 1h12a1 1 0 001-1V8M10 12h4',
  edit: 'M17 3a2.8 2.8 0 114 4L8 20l-5 1 1-5z',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13a1 1 0 001 1h8a1 1 0 001-1l1-13M10 11v6M14 11v6',
  refresh: 'M21 12a9 9 0 11-2.6-6.4M21 3v6h-6',
  key: 'M14 10a4 4 0 10-4 4c.5 0 1-.1 1.4-.3L21 20l2-2-3-3 2-2-3.5-3.5A4 4 0 0014 10z',
  // v4 modules
  budget: 'M12 3v18M16.5 6.2c-.8-1-2.4-1.5-4.5-1.5-2.8 0-4.7 1.4-4.7 3.4 0 4.6 9.6 2.4 9.6 6.9 0 2-2 3.4-4.9 3.4-2.2 0-3.9-.6-4.8-1.7',
  planning: 'M5 4h14a1 1 0 011 1v15a1 1 0 01-1 1H5a1 1 0 01-1-1V5a1 1 0 011-1zM8 10l2.2 2.2L14.5 8M8 17h8',
  work: 'M4 8h16a1 1 0 011 1v10a1 1 0 01-1 1H4a1 1 0 01-1-1V9a1 1 0 011-1zM9 8V6a3 3 0 013-3v0a3 3 0 013 3v2M3 13h18M12 12v3',
  calendar: 'M5 5h14a1 1 0 011 1v14a1 1 0 01-1 1H5a1 1 0 01-1-1V6a1 1 0 011-1zM4 10h16M8 3v4M16 3v4M8 14h3M8 17h5',
  target: 'M12 21a9 9 0 110-18 9 9 0 010 18zM12 17a5 5 0 110-10 5 5 0 010 10zM12 13a1 1 0 110-2 1 1 0 010 2z',
  wallet: 'M3 7a2 2 0 012-2h13a1 1 0 011 1v2H6a2 2 0 000 4h14v6a1 1 0 01-1 1H5a2 2 0 01-2-2zM16.5 14.5h.01',
  paperclip: 'M21 12.5l-8.5 8.5a5.5 5.5 0 01-7.8-7.8L13 5a3.7 3.7 0 015.2 5.2l-8.2 8.2a1.85 1.85 0 01-2.6-2.6L14 9.2',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4',
  image: 'M4 5h16v14H4zM4 16l5-5 3 3 4-4 4 4M9 9h.01',
  server: 'M4 4h16v6H4zM4 14h16v6H4zM7 7h.01M7 17h.01',
  pause: 'M9 5v14M15 5v14',
  play: 'M7 4l13 8-13 8z',
  chevronLeft: 'M15 5l-7 7 7 7',
  chevronRight: 'M9 5l7 7-7 7',
  chevronDown: 'M5 9l7 7 7-7',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
};
export function Icon({ name, size = 20 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name] || PATHS.dashboard} />
    </svg>
  );
}

// ------------------------------------------------------------------
// Dialog layer stack + body scroll lock (v6)
//
// Root cause of the "Delete my account" white-wash hang: the dialog was
// rendered inline inside <main> (which carries a transform animation,
// a containing block for position:fixed descendants) and the v5.3
// scroll lock shifted <body> with position:fixed; top:-<scrollY>.
// On a long page (Settings, delete button at the very bottom) the
// fixed backdrop/dialog could end up centred far outside the visible
// viewport while the shifted body exposed the browser's default white
// canvas — near-white headings on white, translucent cards grey, no
// visible dialog, page apparently hung. Fixes, belt and braces:
//  1. Every modal/lightbox is portalled to <body>, outside any
//     transformed/animated/overflow-clipped ancestor.
//  2. The scroll lock no longer moves the body: it only sets
//     overflow:hidden on <html>/<body> (restoring the exact previous
//     inline values), so the page behind never shifts or washes out.
//  3. <html> has a dark background + color-scheme:dark (styles.css),
//     so no uncovered canvas can ever render white.
//  4. A layer stack makes Escape / focus-trap act on the topmost
//     dialog only (confirm-over-form, lightbox-over-modal).
// ------------------------------------------------------------------
let lockCount = 0;
let savedLockStyles = null;
export function useBodyScrollLock() {
  useEffect(() => {
    if (lockCount === 0) {
      const html = document.documentElement;
      const body = document.body;
      savedLockStyles = {
        htmlOverflow: html.style.overflow,
        bodyOverflow: body.style.overflow,
        bodyPaddingRight: body.style.paddingRight,
      };
      // Compensate for the disappearing scrollbar so the page behind
      // the dialog does not jump sideways on desktop.
      const scrollbar = window.innerWidth - html.clientWidth;
      html.style.overflow = 'hidden';
      body.style.overflow = 'hidden';
      if (scrollbar > 0) body.style.paddingRight = `${scrollbar}px`;
    }
    lockCount += 1;
    return () => {
      lockCount = Math.max(0, lockCount - 1);
      if (lockCount === 0 && savedLockStyles) {
        const html = document.documentElement;
        const body = document.body;
        html.style.overflow = savedLockStyles.htmlOverflow;
        body.style.overflow = savedLockStyles.bodyOverflow;
        body.style.paddingRight = savedLockStyles.bodyPaddingRight;
        savedLockStyles = null;
      }
    };
  }, []);
}

const dialogStack = [];
let dialogSeq = 0;
/** Register this dialog as a layer; returns isTop() for Escape/trap. */
export function useDialogLayer() {
  const idRef = useRef(0);
  if (!idRef.current) { dialogSeq += 1; idRef.current = dialogSeq; }
  useEffect(() => {
    const id = idRef.current;
    dialogStack.push(id);
    return () => {
      const i = dialogStack.indexOf(id);
      if (i !== -1) dialogStack.splice(i, 1);
    };
  }, []);
  return () => dialogStack[dialogStack.length - 1] === idRef.current;
}

export function Modal({ title, onClose, children, wide, dismissible = true }) {
  useBodyScrollLock();
  const isTop = useDialogLayer();
  const backdropRef = useRef(null);
  const dialogRef = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const dismissibleRef = useRef(dismissible);
  dismissibleRef.current = dismissible;

  // Escape closes only the topmost dismissible dialog; Tab is trapped
  // inside it. Handlers read refs so they never go stale.
  useEffect(() => {
    const fn = (e) => {
      if (!isTop()) return;
      if (e.key === 'Escape' && dismissibleRef.current) {
        e.preventDefault();
        closeRef.current();
      } else if (e.key === 'Tab' && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), '
          + 'textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
        );
        if (!focusables.length) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault(); last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault(); first.focus();
        }
      }
    };
    window.addEventListener('keydown', fn);
    return () => window.removeEventListener('keydown', fn);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Initial focus without scrolling the page or (on phones) popping the
  // keyboard open: first field on desktop, the dialog itself on touch.
  // Focus returns to the opener when the dialog closes.
  useEffect(() => {
    const previouslyFocused = document.activeElement;
    const dialog = dialogRef.current;
    if (dialog) {
      const desktop = window.matchMedia('(min-width: 641px) and (pointer: fine)').matches;
      const firstField = desktop
        ? dialog.querySelector('input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled])')
        : null;
      (firstField || dialog).focus({ preventScroll: true });
    }
    return () => {
      if (previouslyFocused && document.contains(previouslyFocused)) {
        previouslyFocused.focus({ preventScroll: true });
      }
    };
  }, []);

  // Track the visual viewport so the phone sheet shrinks above the iOS
  // keyboard instead of hiding the footer actions behind it.
  useEffect(() => {
    const vv = window.visualViewport;
    const el = backdropRef.current;
    if (!vv || !el) return undefined;
    const apply = () => {
      el.style.setProperty('--vvh', `${vv.height}px`);
      el.style.setProperty('--vvtop', `${vv.offsetTop}px`);
    };
    apply();
    vv.addEventListener('resize', apply);
    vv.addEventListener('scroll', apply);
    return () => { vv.removeEventListener('resize', apply); vv.removeEventListener('scroll', apply); };
  }, []);
  // Keep the focused field visible above the keyboard on phones.
  const onFocusCapture = (e) => {
    if (window.innerWidth > 640) return;
    const t = e.target;
    if (!t || !/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName)) return;
    window.setTimeout(() => {
      try { t.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch { /* older Safari */ }
    }, 320);
  };
  return createPortal(
    <div className="modal-backdrop" ref={backdropRef}
      onMouseDown={(e) => {
        if (dismissible && e.target === e.currentTarget) onClose();
      }}>
      <div className={`modal ${wide ? 'modal-wide' : ''}`} ref={dialogRef} tabIndex={-1}
        role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button type="button" className="icon-btn" onClick={onClose} disabled={!dismissible}
            aria-label="Close"><Icon name="x" size={18} /></button>
        </div>
        <div className="modal-body" onFocusCapture={onFocusCapture}>{children}</div>
      </div>
    </div>,
    document.body,
  );
}

export function Field({ label, children, span }) {
  return <label className={`field ${span ? 'field-span' : ''}`}><span>{label}</span>{children}</label>;
}
export function CurrencySelect({ value, onChange }) {
  return <select value={value} onChange={(e) => onChange(e.target.value)}>{CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}</select>;
}
export function Empty({ title, hint }) {
  return <div className="empty"><p className="empty-title">{title}</p>{hint && <p className="muted">{hint}</p>}</div>;
}
export function Loading({ label = 'Loading…' }) { return <div className="empty"><div className="spinner" /><p className="muted">{label}</p></div>; }
export function ErrorBox({ message, onRetry }) {
  if (!message) return null;
  return <div className="alert alert-error" role="alert"><span>{message}</span>{onRetry && <button type="button" className="btn btn-ghost btn-sm" onClick={onRetry}>Retry</button>}</div>;
}
export function Stat({ label, value, sub, tone }) {
  const text = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v) : undefined);
  return (
    <div className="card stat">
      <p className="stat-label" title={text(label)}>{label}</p>
      <p className={`stat-value ${tone || ''}`} title={text(value)}>{value}</p>
      {sub && <p className="muted small stat-sub" title={text(sub)}>{sub}</p>}
    </div>
  );
}
export function SectionHead({ title, sub, action }) {
  return <div className="section-head"><div><h2>{title}</h2>{sub && <p className="muted">{sub}</p>}</div>{action}</div>;
}
export const toneOf = (n) => (Number(n) > 0 ? 'pos' : Number(n) < 0 ? 'neg' : '');
export function Progress({ value, max, tone }) {
  const pct = max > 0 ? Math.min(100, (Number(value) / Number(max)) * 100) : 0;
  const over = Number(value) > Number(max) && Number(max) > 0;
  const cls = tone || (over ? 'over' : pct > 90 ? 'danger' : pct > 75 ? 'warn' : '');
  return <div className="progress" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin="0" aria-valuemax="100"><div className={`progress-fill ${cls}`} style={{ width: `${pct}%` }} /></div>;
}
/**
 * Delete confirmation. Owns its busy/error state: if onConfirm throws
 * (or rejects), the dialog stays open with the friendly error inside
 * it instead of closing silently or leaving an unhandled rejection.
 * While deleting, Cancel/backdrop/Escape are disabled so the request
 * always settles visibly — it can never look hung.
 */
export function ConfirmDelete({ name, onConfirm, onCancel, busy: busyProp = false }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const deleting = busy || busyProp;
  async function confirm() {
    if (deleting) return;
    setBusy(true); setError('');
    try {
      await onConfirm();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="Delete item" onClose={onCancel} dismissible={!deleting}>
      <p>Delete <strong>{name}</strong>? This cannot be undone.</p>
      <ErrorBox message={error} />
      <div className="form-actions">
        <button type="button" className="btn btn-ghost" disabled={deleting} onClick={onCancel}>Cancel</button>
        <button type="button" className="btn btn-danger" disabled={deleting} onClick={confirm}>
          {deleting ? 'Deleting…' : 'Delete'}
        </button>
      </div>
    </Modal>
  );
}

/**
 * NumericInput (v9.2) — the app-wide numeric field.
 *
 * type="text" + inputMode="decimal" (or "numeric" for integers) gives
 * the simple iOS/Android number pad with a decimal separator. That pad
 * has NO minus key on iOS, so `signed` fields render a small ± toggle
 * button inside the field instead of forcing the full keyboard.
 * A decimal comma is normalised to a dot as you type ("1,5" -> "1.5"),
 * junk characters never enter the value, and onChange always receives
 * the cleaned string — submit handlers parse it with parseNumber /
 * numOrNull, so payloads stay real numbers.
 */
export function NumericInput({
  value, onChange, signed = false, integer = false,
  min, max, readOnly = false, disabled = false, className = '', ...rest
}) {
  const text = value === null || value === undefined ? '' : String(value);
  const negative = text.startsWith('-');
  // Minus always allowed through the pattern (v10.3): a typed -50 must
  // reach submit validation for a friendly message, not be flipped to
  // +50 or blocked by a cryptic browser pattern error.
  const pattern = integer ? '-?[0-9]*' : '-?[0-9]*[.]?[0-9]*';
  function handleChange(e) {
    e.target.setCustomValidity('');
    onChange?.(sanitizeNumericInput(e.target.value, { signed, integer }));
  }
  function handleBlur(e) {
    const n = parseNumber(text);
    if (!Number.isFinite(n)) {
      if (text && text !== '-') e.target.setCustomValidity('Enter a number.');
      if (text === '-' || text === '.' || text === '-.') onChange?.('');
      return;
    }
    if (min !== undefined && n < Number(min)) {
      e.target.setCustomValidity(n < 0 && Number(min) >= 0
        ? 'Enter a positive amount greater than zero — do not type a minus sign; use the Direction (Receive + / Payment −) for the sign.'
        : `Enter a value of at least ${min}.`);
    } else if (max !== undefined && n > Number(max)) {
      e.target.setCustomValidity(`Enter a value of at most ${max}.`);
    } else {
      e.target.setCustomValidity('');
    }
    // Canonical form on blur: "1,50" / "01.50" -> "1.5".
    const canonical = String(integer ? Math.trunc(n) : n);
    if (canonical !== text) onChange?.(canonical);
  }
  const input = (
    <input
      type="text"
      inputMode={integer ? 'numeric' : 'decimal'}
      pattern={pattern}
      autoComplete="off"
      autoCorrect="off"
      spellCheck={false}
      value={text}
      onChange={handleChange}
      onBlur={handleBlur}
      readOnly={readOnly}
      disabled={disabled}
      className={className || undefined}
      {...rest}
    />
  );
  if (!signed || readOnly || disabled) return input;
  return (
    <span className="numeric-input">
      {input}
      <button
        type="button"
        className={`numeric-sign ${negative ? 'is-negative' : ''}`}
        aria-label={negative ? 'Make positive' : 'Make negative'}
        aria-pressed={negative}
        title="Toggle + / − sign"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => onChange?.(toggleSign(text))}
      >±</button>
    </span>
  );
}
