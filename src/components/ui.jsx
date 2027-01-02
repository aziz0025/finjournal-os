import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CURRENCIES, clampPercent, currentMonth, dmyToIso, isoToDmy, maskDmy, monthLabelLong, today } from '../utils.js';
import { parseNumber, sanitizeNumericInput, toggleSign } from '../numeric.js';
import { describeError } from '../api.js';
import { groupCategories } from '../financeTypes.js';
import { plainNumber } from '../lib/roundMoney.js';
import { getLocale, getNumberLocale, isRtl, translateText } from '../lib/i18n.js';
import { presetText } from '../lib/userText.js';

const PATHS = {
  dashboard: 'M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z',
  finance: 'M3 7a2 2 0 012-2h13a1 1 0 011 1v2H6a2 2 0 000 4h14v6a1 1 0 01-1 1H5a2 2 0 01-2-2z',
  trading: 'M4 19V5M4 15l5-6 4 3 7-8',
  clock: 'M12 21a9 9 0 110-18 9 9 0 010 18zM12 7v5l3 2',
  market: 'M6 3v3M6 15v6M4 6h4v9H4zM12 5v2M12 13v6M10 7h4v6h-4zM18 2v4M18 12v10M16 6h4v6h-4z',
  ai: 'M4 5h16v11H9l-5 4zM8 9h8M8 12h5',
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
  shopping: 'M3 4h2l2.4 12.2a1 1 0 001 .8h9.9a1 1 0 001-.8L21 8H6M9 20h.01M17 20h.01',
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
  chevronUp: 'M5 15l7-7 7 7',
  arrowUp: 'M12 19V5M5 12l7-7 7 7',
  arrowDown: 'M12 5v14M19 12l-7 7-7-7',
  check: 'M4 12.5l5 5L20 6.5',
  alert: 'M12 3l10 18H2zM12 10v5M12 18.5h.01',
  info: 'M12 21a9 9 0 110-18 9 9 0 010 18zM12 11v5M12 7.5h.01',
  upload: 'M12 15V3M6 9l6-6 6 6M4 21h16',
  search: 'M11 5a6 6 0 106 6 6 6 0 00-6-6zM20 20l-3.8-3.8',
  faceid: 'M4 8V6a2 2 0 012-2h2M16 4h2a2 2 0 012 2v2M20 16v2a2 2 0 01-2 2h-2M8 20H6a2 2 0 01-2-2v-2M9 9v1.5M15 9v1.5M12 9v4h-1M9 15.5c1.8 1.4 4.2 1.4 6 0',
  eye: 'M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12zM12 15a3 3 0 100-6 3 3 0 000 6z',
  eyeOff: 'M4 4l16 16M9.9 5.9A9.5 9.5 0 0112 5.5c6.5 0 10 6.5 10 6.5a17.6 17.6 0 01-3.2 3.7M6 8.2A16.9 16.9 0 002 12s3.5 6.5 10 6.5c1.2 0 2.3-.2 3.3-.6',
  copy: 'M9 9h11v11H9zM5 15H4a1 1 0 01-1-1V4a1 1 0 011-1h10a1 1 0 011 1v1',
  more: 'M6 12a1 1 0 1 1-2 0 1 1 0 0 1 2 0M13 12a1 1 0 1 1-2 0 1 1 0 0 1 2 0M20 12a1 1 0 1 1-2 0 1 1 0 0 1 2 0',
  bell: 'M18 16H6c1.2-1.4 2-3 2-6a4 4 0 018 0c0 3 .8 4.6 2 6zM10 19a2.2 2.2 0 004 0',
  guide: 'M4 19.5A2.5 2.5 0 016.5 17H20V4H6.5A2.5 2.5 0 004 6.5zM4 19.5A2.5 2.5 0 006.5 22H20v-5',
};
/**
 * The single icon set for the whole app: inline SVG, 24x24 viewBox,
 * one stroke width, round caps/joins, currentColor. Decorative by
 * default — the control around it carries the accessible name.
 */
const warnedIcons = new Set();
const UNKNOWN_ICON_PATH = 'M12 21a9 9 0 110-18 9 9 0 010 18zM12 12h.01';
export function Icon({ name, size = 16, className }) {
  const known = Boolean(PATHS[name]);
  if (!known && !warnedIcons.has(name)) {
    warnedIcons.add(name);
    console.warn(`[FinJournal OS] Unknown icon "${name}" — showing a neutral placeholder.`);
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"
      data-icon={name} className={`${className || ''}${known ? '' : ' icon-unknown'}`.trim() || undefined}>
      <path d={PATHS[name] || UNKNOWN_ICON_PATH} />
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
  const titleId = useId();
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
        const inside = dialogRef.current.contains(document.activeElement)
          && document.activeElement !== dialogRef.current;
        if (!inside) {
          // Focus sits on the dialog shell (or escaped it): pull it
          // back to the first/last control instead of letting Tab
          // reach the page behind the backdrop.
          e.preventDefault(); (e.shiftKey ? last : first).focus();
        } else if (e.shiftKey && document.activeElement === first) {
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
        role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="modal-head">
          <h3 id={titleId}>{title}</h3>
          <button type="button" className="icon-btn" onClick={onClose} disabled={!dismissible}
            aria-label="Close"><Icon name="x" size={18} /></button>
        </div>
        <div className="modal-body" onFocusCapture={onFocusCapture}>{children}</div>
      </div>
    </div>,
    document.body,
  );
}

export function Field({ label, children, span, hint, error }) {
  return (
    <label className={`field ${span ? 'field-span' : ''}`}>
      <span>{label}</span>
      {children}
      {hint && !error && <span className="muted small">{hint}</span>}
      {error && <span className="danger-text small" role="alert">{error}</span>}
    </label>
  );
}
export function CurrencySelect({ value, onChange, label = 'Currency' }) {
  // A symbol's quote currency (e.g. JPY from USDJPY) may sit outside the
  // finance currency list — keep it selectable instead of blanking it.
  const options = value && !CURRENCIES.includes(value) ? [value, ...CURRENCIES] : CURRENCIES;
  return <select value={value} aria-label={label} onChange={(e) => onChange(e.target.value)}>{options.map((c) => <option key={c} value={c}>{c}</option>)}</select>;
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
    const canonical = plainNumber(integer ? Math.trunc(n) : n);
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
export function Empty({ title, hint, action, icon = 'info' }) {
  return (
    <div className="empty">
      <div className="empty-art empty-art-icon" aria-hidden="true"><Icon name={icon || 'info'} size={18} /></div>
      <p className="empty-title">{title}</p>
      {hint && <p className="muted">{hint}</p>}
      {action && <div className="row" style={{ justifyContent: 'center', marginTop: 16 }}>{action}</div>}
    </div>
  );
}
/* v13.17.9: skeletons appear only on a genuine first load. Data
 * served from the shared cache (or a preloaded page chunk) resolves
 * in well under this delay, so instant navigation never flashes a
 * skeleton; a real network load still shows one promptly. */
export const SKELETON_DELAY_MS = 180;
function useDelayedSkeleton(delayMs = SKELETON_DELAY_MS) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setShow(true), delayMs);
    return () => clearTimeout(t);
  }, [delayMs]);
  return show;
}
export function Loading({ label = 'Loading…' }) {
  const show = useDelayedSkeleton();
  if (!show) return <div role="status" aria-label={label} aria-busy="true" className="loading-pending" />;
  return (
    <div role="status" aria-label={label} aria-busy="true">
      <div className="skeleton skeleton-single" aria-hidden="true">
        <div className="skeleton-block skeleton-panel">
          <div className="skeleton-line mid" /><div className="skeleton-line big" />
          <div className="skeleton-line" /><div className="skeleton-line mid" />
        </div>
      </div>
      <p className="muted small loading-label" style={{ textAlign: 'center', marginTop: 8 }}>{label}</p>
    </div>
  );
}
/** Skeleton placeholder blocks for a known layout (rows of text). */
export function Skeleton({ rows = 3, label = 'Loading…' }) {
  const show = useDelayedSkeleton();
  if (!show) return <div role="status" aria-label={label} aria-busy="true" className="loading-pending" />;
  return (
    <div role="status" aria-label={label} aria-busy="true">
      <div className="skeleton skeleton-single" aria-hidden="true">
        <div className="skeleton-block skeleton-panel">
          {Array.from({ length: rows }, (_, i) => (
            <React.Fragment key={i}>
              <div className="skeleton-line mid" /><div className="skeleton-line" />
            </React.Fragment>
          ))}
        </div>
      </div>
    </div>
  );
}

/** v7 quick-add: the phone centre button stores an action and navigates;
 *  the target view opens its "new" form on mount (or immediately, via the
 *  window event, when the user is already on that view). */
export function useQuickAdd(action, open) {
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    try {
      if (sessionStorage.getItem('fj-quick-add') === action) {
        sessionStorage.removeItem('fj-quick-add');
        openRef.current();
      }
    } catch { /* storage unavailable */ }
    const fn = (e) => { if (e.detail === action) openRef.current(); };
    window.addEventListener('fj:quick-add', fn);
    return () => window.removeEventListener('fj:quick-add', fn);
  }, [action]);
}
export function ErrorBox({ message, onRetry }) {
  if (!message) return null;
  return (
    <div className="alert alert-error" role="alert">
      <span className="row"><Icon name="alert" size={16} /><span>{message}</span></span>
      {onRetry && <button type="button" className="btn btn-ghost btn-sm" onClick={onRetry}>Retry</button>}
    </div>
  );
}
/** `share` (0 to 1, v15.2.0): phone only, a bar under the figure. */
export function Stat({ label, value, sub, tone, accent, semantic, share, className = '' }) {
  const text = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v) : undefined);
  return (
    <div className={`card stat kpi-card ${accent ? `stat-accent-${accent}` : ''}${semantic ? ` stat-semantic-${semantic}` : ''} ${className}`}>
      <p className="stat-label" title={text(label)}>{label}</p>
      <p className={`stat-value kpi-value-wrap ${tone || ''}`} title={text(value)}>{typeof value === 'number' ? value.toLocaleString(getNumberLocale()) : value}</p>
      <p className="muted small stat-sub" title={text(sub)} aria-hidden={sub ? undefined : true}>{sub || '\u00a0'}</p>
      {share != null && <span className="stat-share" aria-hidden="true"><i style={{ width: `${share * 100}%` }} /></span>}
    </div>
  );
}
export function SectionHead({ title, sub, action }) {
  return <div className="section-head"><div><h2>{title}</h2>{sub && <p className="muted section-head-sub intro-text" onClick={(e) => e.currentTarget.classList.toggle('is-open')}>{sub}</p>}</div>{action}</div>;
}
/** Phone only (v15.0.1): a row shows one short entry, this opens the
 *  rest of it. The CSS reads aria-expanded (see plumage.css). */
export function RowMore() {
  const [open, setOpen] = useState(false);
  return (
    <button type="button" className="row-more" aria-label="Details" aria-expanded={open}
      onClick={() => setOpen((v) => !v)}><Icon name="chevronDown" size={18} /></button>
  );
}
/** What is left of the income, as a part of it: 0 to 1, null without income. */
export const leftOf = (income, expense) => (Number(income) > 0
  ? Math.min(1, Math.max(0, 1 - Math.abs(Number(expense) || 0) / Number(income))) : null);
/** Phone only (v15.2.0): a section shows its main figures, this opens the
 *  rest. Everything marked fold-extra beside it is hidden while closed. */
export function ShowMore() {
  const [open, setOpen] = useState(false);
  return (
    <button type="button" className="fold-btn" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
      {open ? 'Show less' : 'Show more'}<Icon name="chevronDown" size={18} />
    </button>
  );
}
export const toneOf = (n) => (Number(n) > 0 ? 'pos' : Number(n) < 0 ? 'neg' : '');
export function Progress({ value, max, tone, label }) {
  // Clamped 0–100 (v10.3): a negative actual (e.g. debt/trading) must
  // never render as a positive-width bar, and over-plan caps at 100%.
  const pct = clampPercent(max > 0 ? (Number(value) / Number(max)) * 100 : 0);
  const over = Number(value) > Number(max) && Number(max) > 0;
  const cls = tone || (over ? 'over' : pct > 90 ? 'danger' : pct > 75 ? 'warn' : '');
  return <div className="progress" role="progressbar" aria-label={label} aria-valuenow={Math.round(pct)} aria-valuemin="0" aria-valuemax="100"><div className={`progress-fill ${cls}`} style={{ width: `${pct}%` }} /></div>;
}
/**
 * Delete confirmation. Owns its busy/error state: if onConfirm throws
 * (or rejects), the dialog stays open with the friendly error inside
 * it instead of closing silently or leaving an unhandled rejection.
 * While deleting, Cancel/backdrop/Escape are disabled so the request
 * always settles visibly — it can never look hung.
 */
export function ConfirmDelete({ name, onConfirm, onCancel, busy: busyProp = false, note = '' }) {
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
      {note && <p className="muted" style={{ lineHeight: 1.6 }}>{note}</p>}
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


/* ------------------------------------------------------------------ */
/* Date / month / time pickers — custom touch popovers (no native     */
/* picker: iOS/Android hide or break it inside modals and filters).   */
/* Values stay ISO (yyyy-mm-dd / yyyy-mm / HH:mm / yyyy-mm-ddTHH:mm). */
/* ------------------------------------------------------------------ */
/* Month names: first three letters only, every language (v13.20.3). */
const localeMonthNames = () => Array.from({ length: 12 }, (_, i) => (
  [...new Date(2024, i, 1).toLocaleDateString(getLocale(), { month: 'long' })
    .replace(/[^\p{L}]/gu, '')].slice(0, 3).join('')
));
// Monday-first weekday names in the UI language (2024-01-01 was a Monday).
const localeWeekdayNames = () => Array.from({ length: 7 }, (_, i) => (
  new Date(2024, 0, 1 + i).toLocaleDateString(getLocale(), { weekday: 'short' })
));
// Previous/next chevrons point the way time flows in the UI direction.
const pickerChevrons = () => (isRtl()
  ? { prev: 'chevronRight', next: 'chevronLeft' }
  : { prev: 'chevronLeft', next: 'chevronRight' });
const pad2 = (n) => String(n).padStart(2, '0');
const isoOf = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;
const parseIso = (v) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || ''));
  return m ? { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) } : null;
};

/** Fixed popover in a portal; bottom sheet on phones (see styles.css). */
function PickerPopover({ open, anchorRef, onClose, label, children }) {
  const [pos, setPos] = useState(null);
  const popRef = useRef(null);
  const closeAndRestore = useCallback(() => {
    onClose();
    window.requestAnimationFrame(() => {
      anchorRef.current?.focus({ preventScroll: true });
    });
  }, [anchorRef, onClose]);
  useEffect(() => {
    if (!open) return undefined;
    const rect = anchorRef.current?.getBoundingClientRect();
    if (rect) {
      // Anchored to the field: same inline-start edge as the field
      // (inline-end edge in RTL), flipped above it when there is no
      // room below, always clamped inside the viewport.
      const width = Math.min(340, window.innerWidth - 16);
      const anchorLeft = isRtl() ? rect.right - width : rect.left;
      const left = Math.max(8, Math.min(anchorLeft, window.innerWidth - width - 8));
      const estHeight = 440;
      const below = rect.bottom + 6 + estHeight <= window.innerHeight;
      const top = below ? rect.bottom + 6 : Math.max(8, rect.top - estHeight - 6);
      setPos({
        left, top, width,
        minWidth: Math.min(Math.max(rect.width, 260), width),
        placement: below ? 'below' : 'above',
      });
    }
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); closeAndRestore(); }
    };
    const onResize = () => onClose();
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    // Initial focus inside the popover (the selected day/month first),
    // without scrolling the page behind it.
    const focusTimer = window.setTimeout(() => {
      const el = popRef.current;
      const target = el?.querySelector(
        '.picker-day.selected, .month-btn.selected, [aria-pressed="true"], '
        + 'button:not([disabled]), select:not([disabled])');
      target?.focus({ preventScroll: true });
    }, 0);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open, anchorRef, onClose, closeAndRestore]);
  if (!open) return null;
  const { placement, ...style } = pos || {};
  return createPortal(
    <div className="picker-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) closeAndRestore(); }}>
      <div ref={popRef} className="picker-popover picker-popover-anchored" role="dialog" aria-modal="true"
        aria-label={label} data-placement={placement || 'below'} style={pos ? style : undefined}>
        {children}
      </div>
    </div>,
    document.body,
  );
}

/**
 * MonthPicker — button + popover (year stepper, 3x4 month grid,
 * This month, Clear when not required). Emits yyyy-mm or ''.
 * With a placeholder (Finance filter: placeholder="All time") an
 * empty value shows that placeholder as the active state — never the
 * current month — and the popover offers it as a selectable option
 * that clears the month; picking a month deactivates it. Without a
 * placeholder (required form fields) an empty value shows the
 * current month muted, as before.
 */
export function MonthPicker({ value, onChange, ariaLabel = 'Choose a month', required, placeholder, className = '', style, disabled }) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef(null);
  const shown = value || currentMonth();
  const showPlaceholder = !value && Boolean(placeholder);
  const [viewYear, setViewYear] = useState(() => Number(shown.slice(0, 4)));
  const close = useCallback(() => setOpen(false), []);
  const pick = (v) => {
    onChange(v); setOpen(false);
    window.requestAnimationFrame(() => btnRef.current?.focus({ preventScroll: true }));
  };
  const chevrons = pickerChevrons();
  const monthShort = localeMonthNames();
  const fullLabel = showPlaceholder ? placeholder : monthLabelLong(shown);
  return (
    <span className={`month-picker picker-anchor ${value ? 'has-value' : showPlaceholder ? 'is-all-time' : 'is-placeholder'} ${className}`} style={style}>
      <button type="button" ref={btnRef} className="month-picker-btn" disabled={disabled}
        aria-haspopup="dialog" aria-expanded={open} aria-required={required || undefined}
        aria-label={value ? `${ariaLabel}: ${monthLabelLong(value)}`
          : showPlaceholder ? `${ariaLabel}: ${placeholder}`
          : `${ariaLabel}: ${monthLabelLong(shown)}`}
        onClick={() => { setViewYear(Number(shown.slice(0, 4))); setOpen((o) => !o); }}>
        <Icon name="calendar" size={16} />
        <span className="month-picker-text month-picker-text-full" title={fullLabel}>{fullLabel}</span>
        <Icon name="chevronDown" size={16} />
      </button>
      <PickerPopover open={open} anchorRef={btnRef} onClose={close} label={ariaLabel}>
        {placeholder && !required && (
          <button type="button" aria-pressed={!value} onClick={() => pick('')}
            className={`month-btn picker-all-time ${!value ? 'selected' : ''}`}>{placeholder}</button>
        )}
        <div className="picker-head">
          <button type="button" className="picker-nav-btn picker-nav-prev" aria-label="Previous year"
            onClick={() => setViewYear((y) => y - 1)}><Icon name={chevrons.prev} size={18} /></button>
          <strong className="picker-title">{viewYear}</strong>
          <button type="button" className="picker-nav-btn picker-nav-next" aria-label="Next year"
            onClick={() => setViewYear((y) => y + 1)}><Icon name={chevrons.next} size={18} /></button>
        </div>
        <div className="month-grid">
          {monthShort.map((name, i) => {
            const v = `${viewYear}-${pad2(i + 1)}`;
            return (
              <button key={name} type="button"
                className={`month-btn ${value === v ? 'selected' : ''} ${currentMonth() === v ? 'is-current' : ''}`}
                aria-pressed={value === v} onClick={() => pick(v)}>{name}</button>
            );
          })}
        </div>
        <div className="picker-foot">
          {!required && !placeholder && (
            <button type="button" className="btn btn-ghost picker-action" onClick={() => pick('')}>Clear</button>
          )}
          <span className="spacer" />
          <button type="button" className="btn btn-ghost picker-action"
            onClick={() => pick(currentMonth())}>This month</button>
        </div>
      </PickerPopover>
    </span>
  );
}

/**
 * DateInput — always dd/mmm/yyyy (01/Jul/2025), value/onChange ISO.
 * Local text is never wiped while editing: only a valid date is
 * emitted as you type; clearing/invalid text settles on blur (or the
 * calendar's Clear). The calendar button opens a custom touch
 * popover (Mon-first, month/year jump, Today/Clear, min/max).
 */
export function DateInput({ value, onChange, required, ariaLabel = 'Date', min, max, disabled }) {
  const [text, setText] = useState(() => isoToDmy(value));
  const [open, setOpen] = useState(false);
  const [view, setView] = useState(() => {
    const p = parseIso(value) || parseIso(today());
    return { y: p.y, m: p.m };
  });
  const btnRef = useRef(null);
  const editingRef = useRef(false);
  const close = useCallback(() => setOpen(false), []);
  // External value changes sync in — but never over text being edited.
  useEffect(() => { if (!editingRef.current) setText(isoToDmy(value)); }, [value]);
  const inRange = (iso) => Boolean(iso) && (!min || iso >= min) && (!max || iso <= max);
  const typedIso = dmyToIso(text);
  const invalid = text.length >= 10 && !inRange(typedIso);
  const todayIso = today();
  const openCalendar = () => {
    const p = parseIso(value) || parseIso(todayIso);
    let { y, m } = p;
    const minP = parseIso(min); const maxP = parseIso(max);
    if (minP && isoOf(y, m, 1) < isoOf(minP.y, minP.m, 1)) ({ y, m } = minP);
    if (maxP && isoOf(y, m, 1) > isoOf(maxP.y, maxP.m, 1)) ({ y, m } = maxP);
    setView({ y, m });
    setOpen((o) => !o);
  };
  const pick = (iso) => {
    editingRef.current = false;
    setText(isoToDmy(iso));
    onChange(iso);
    setOpen(false);
    window.requestAnimationFrame(() => btnRef.current?.focus({ preventScroll: true }));
  };
  const chevrons = pickerChevrons();
  const monthNames = localeMonthNames();
  const weekdayNames = localeWeekdayNames();
  const moveMonth = (delta) => setView(({ y, m }) => {
    const d = new Date(y, m - 1 + delta, 1);
    return { y: d.getFullYear(), m: d.getMonth() + 1 };
  });
  const firstOffset = (new Date(view.y, view.m - 1, 1).getDay() + 6) % 7; // Monday first
  const daysInMonth = new Date(view.y, view.m, 0).getDate();
  const minYear = Math.min(view.y, parseIso(min)?.y ?? view.y - 15);
  const maxYear = Math.max(view.y, parseIso(max)?.y ?? view.y + 15);
  const years = Array.from({ length: maxYear - minYear + 1 }, (_, i) => minYear + i);
  const viewMonthKey = `${view.y}-${pad2(view.m)}`;
  return (
    <span className="date-input picker-anchor">
      <input type="text" inputMode="text" autoComplete="off" placeholder="dd/mmm/yyyy"
        aria-label={`${ariaLabel} (dd/mmm/yyyy)`} required={required} disabled={disabled} value={text}
        aria-invalid={invalid || undefined}
        onFocus={() => { editingRef.current = true; }}
        onChange={(e) => {
          editingRef.current = true;
          const masked = maskDmy(e.target.value);
          setText(masked);
          const iso = dmyToIso(masked);
          if (inRange(iso)) onChange(iso);
        }}
        onBlur={(e) => {
          if (e.relatedTarget && e.currentTarget.closest('.date-input')?.contains(e.relatedTarget)) return;
          editingRef.current = false;
          if (text.trim() === '') { if (value) onChange(''); setText(''); }
          else if (inRange(typedIso)) { onChange(typedIso); setText(isoToDmy(typedIso)); }
          else setText(isoToDmy(value));
        }} />
      <button type="button" ref={btnRef} className="date-input-btn" disabled={disabled}
        aria-label={`Open calendar for ${ariaLabel}`} aria-haspopup="dialog" aria-expanded={open}
        onMouseDown={(e) => e.preventDefault()} onClick={openCalendar}>
        <Icon name="calendar" size={18} />
      </button>
      <PickerPopover open={open} anchorRef={btnRef} onClose={close} label={`${ariaLabel} calendar`}>
        <div className="picker-head">
          <button type="button" className="picker-nav-btn picker-nav-prev" aria-label="Previous month"
            disabled={Boolean(min) && viewMonthKey <= min.slice(0, 7)}
            onMouseDown={(e) => e.preventDefault()} onClick={() => moveMonth(-1)}>
            <Icon name={chevrons.prev} size={18} />
          </button>
          <span className="picker-selects">
            <select aria-label="Month" value={view.m}
              onChange={(e) => setView((v) => ({ ...v, m: Number(e.target.value) }))}>
              {monthNames.map((name, i) => <option key={name} value={i + 1}>{name}</option>)}
            </select>
            <select aria-label="Year" value={view.y}
              onChange={(e) => setView((v) => ({ ...v, y: Number(e.target.value) }))}>
              {years.map((y) => <option key={y} value={y}>{y}</option>)}
            </select>
          </span>
          <button type="button" className="picker-nav-btn picker-nav-next" aria-label="Next month"
            disabled={Boolean(max) && viewMonthKey >= max.slice(0, 7)}
            onMouseDown={(e) => e.preventDefault()} onClick={() => moveMonth(1)}>
            <Icon name={chevrons.next} size={18} />
          </button>
        </div>
        <div className="picker-weekdays" aria-hidden="true">
          {weekdayNames.map((d) => <span key={d} className="picker-weekday">{d}</span>)}
        </div>
        <div className="picker-days">
          {Array.from({ length: firstOffset }, (_, i) => <span key={`b${i}`} className="picker-day blank picker-day-blank" aria-hidden="true" />)}
          {Array.from({ length: daysInMonth }, (_, i) => i + 1).map((day) => {
            const iso = isoOf(view.y, view.m, day);
            return (
              <button key={iso} type="button" disabled={!inRange(iso)}
                className={`picker-day ${iso === value ? 'selected' : ''} ${iso === todayIso ? 'is-today' : ''}`}
                aria-pressed={iso === value} aria-label={isoToDmy(iso)}
                onMouseDown={(e) => e.preventDefault()} onClick={() => pick(iso)}>{day}</button>
            );
          })}
        </div>
        <div className="picker-foot">
          <button type="button" className="btn btn-ghost picker-action"
            onMouseDown={(e) => e.preventDefault()} onClick={() => pick('')}>Clear</button>
          <span className="spacer" />
          <button type="button" className="btn btn-ghost picker-action" disabled={!inRange(todayIso)}
            onMouseDown={(e) => e.preventDefault()} onClick={() => pick(todayIso)}>Today</button>
        </div>
      </PickerPopover>
    </span>
  );
}

const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const maskTime = (v) => {
  const raw = String(v || '').replace(/[^0-9:]/g, '');
  if (raw.includes(':')) {
    const [h = '', m = ''] = raw.split(':');
    return `${h.slice(0, 2)}:${m.slice(0, 2)}`;
  }
  const d = raw.slice(0, 4);
  return d.length <= 2 ? d : `${d.slice(0, 2)}:${d.slice(2)}`;
};
const normalizeTime = (v) => {
  const m = TIME_RE.exec(String(v || '').trim());
  return m ? `${pad2(Number(m[1]))}:${m[2]}` : '';
};

/** TimeInput — HH:mm text, emits valid HH:mm (or '' on clear/blur). */
export function TimeInput({ value, onChange, required, ariaLabel = 'Time', disabled }) {
  const [text, setText] = useState(() => normalizeTime(value) || '');
  const editingRef = useRef(false);
  useEffect(() => { if (!editingRef.current) setText(normalizeTime(value) || ''); }, [value]);
  const invalid = text.length >= 4 && !normalizeTime(text);
  return (
    <span className="time-input">
      <input type="text" inputMode="numeric" autoComplete="off" placeholder="HH:mm"
        aria-label={`${ariaLabel} (HH:mm)`} required={required} disabled={disabled} value={text}
        aria-invalid={invalid || undefined}
        onFocus={() => { editingRef.current = true; }}
        onChange={(e) => {
          editingRef.current = true;
          const masked = maskTime(e.target.value);
          setText(masked);
          const t = normalizeTime(masked);
          if (t) onChange(t);
        }}
        onBlur={() => {
          editingRef.current = false;
          const t = normalizeTime(text);
          if (text.trim() === '') { if (value) onChange(''); setText(''); }
          else if (t) { onChange(t); setText(t); }
          else setText(normalizeTime(value) || '');
        }} />
    </span>
  );
}

/**
 * DateTimeInput — DateInput + HH:mm, emits yyyy-mm-ddTHH:mm.
 * Internal parts survive one side being cleared (emits '' until
 * both are present again) so editing never wipes the other half.
 */
export function DateTimeInput({ value, onChange, required, ariaLabel = 'Date and time', min, max, disabled }) {
  const parse = (v) => {
    const [d = '', t = ''] = String(v || '').replace(' ', 'T').split('T');
    return { date: parseIso(d) ? d.slice(0, 10) : '', time: normalizeTime(t.slice(0, 5)) };
  };
  const [parts, setParts] = useState(() => parse(value));
  const lastEmitted = useRef(value || '');
  useEffect(() => {
    if ((value || '') !== lastEmitted.current) {
      lastEmitted.current = value || '';
      setParts(parse(value));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  const update = (next) => {
    setParts(next);
    const v = next.date && next.time ? `${next.date}T${next.time}` : '';
    lastEmitted.current = v;
    onChange(v);
  };
  return (
    <span className="datetime-input">
      <DateInput value={parts.date} required={required} disabled={disabled}
        ariaLabel={`${ariaLabel} date`} min={min} max={max}
        onChange={(date) => update({ ...parts, date })} />
      <TimeInput value={parts.time} required={required} disabled={disabled}
        ariaLabel={`${ariaLabel} time`}
        onChange={(time) => update({ ...parts, time })} />
    </span>
  );
}

/**
 * Scrollable — wraps a horizontally scrolling region (tab bar, wide
 * table) and shows a narrow overlay fade + chevron hint on whichever
 * side has more content. NO mask-image (v10.2): iOS Safari painted
 * the masked region solid black. The overlay is pointer-events:none
 * and cannot hide content. Inner keeps its classes (.tabs, .table-wrap).
 */
export function Scrollable({ className = '', innerClassName = '', children, label, style, role }) {
  const ref = useRef(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const update = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    // Right-to-left bars count from 0 down to -max.
    const at = getComputedStyle(el).direction === 'rtl' ? max + el.scrollLeft : el.scrollLeft;
    setEdges({ left: max > 4 && at > 4, right: max > 4 && at < max - 4 });
  }, []);
  useEffect(() => {
    update();
    const el = ref.current;
    if (!el) return undefined;
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    ro?.observe(el);
    window.addEventListener('resize', update);
    return () => { ro?.disconnect(); window.removeEventListener('resize', update); };
  }, [update, children]);
  // Keep the active tab visible when it *changes* (deep link / back),
  // without fighting a user who scrolled the bar themselves.
  const lastActiveRef = useRef(null);
  useEffect(() => {
    const el = ref.current;
    const active = el?.querySelector('[aria-selected="true"], .section-nav-chip.active');
    const key = active ? active.textContent : null;
    // Re-check when the bar widens after data arrives (tab counts),
    // not only when the active tab itself changes.
    const widthKey = el ? el.scrollWidth : 0;
    if (key === lastActiveRef.current?.key && widthKey === lastActiveRef.current?.width) return;
    lastActiveRef.current = { key, width: widthKey };
    if (el && active && el.scrollWidth > el.clientWidth) {
      const scroll = () => {
        // Measured on screen, so it is right in both directions.
        const bar = el.getBoundingClientRect(); const tab = active.getBoundingClientRect();
        el.scrollBy({ left: tab.left + tab.width / 2 - (bar.left + bar.width / 2), behavior: 'auto' });
      };
      scroll();
      // Layout may still be settling (lazy chunk, fonts): once more.
      const t = window.setTimeout(scroll, 350);
      return () => window.clearTimeout(t);
    }
    return undefined;
  }, [children]);
  return (
    <div className={`scroll-region ${className}`} style={style}
      data-can-left={edges.left || undefined} data-can-right={edges.right || undefined}>
      <div ref={ref} className={`scroll-region-inner ${innerClassName}`}
        onScroll={update} role={role || (label ? 'region' : undefined)} aria-label={label}>
        {children}
      </div>
      <span className="scroll-hint scroll-hint-left" aria-hidden="true"><Icon name="chevronLeft" size={16} /></span>
      <span className="scroll-hint scroll-hint-right" aria-hidden="true"><Icon name="chevronRight" size={16} /></span>
    </div>
  );
}

/**
 * In-page section navigation (v10.1, Settings/Admin): a sticky,
 * sideways-scrollable chip bar. Tapping a chip opens that collapsible
 * group and scrolls to it — it never touches location.hash (the hash
 * belongs to the router), so back/refresh keep working.
 */
export function SectionNav({ sections, activeId, onSelect, search, onSearch, searchLabel = 'Search', matchingIds }) {
  const searching = Boolean(search?.trim());
  return (
    <div className={`section-nav-wrap no-print${searching ? ' is-searching' : ''}`}>
      <Scrollable innerClassName="section-nav" label="Sections on this page">
        {sections.map((s) => {
          const dimmed = searching && Array.isArray(matchingIds) && !matchingIds.includes(s.id);
          return (
            <button key={s.id} type="button"
              className={`section-nav-chip ${activeId === s.id ? 'active' : ''}${dimmed ? ' is-dimmed' : ''}`}
              aria-current={activeId === s.id ? 'true' : undefined}
              aria-disabled={dimmed || undefined}
              title={dimmed ? `${s.label} — no match for this search` : undefined}
              onClick={() => onSelect(s.id)}>
              {s.label}
            </button>
          );
        })}
      </Scrollable>
      {onSearch && (
        <label className="section-search section-search-focusable">
          <Icon name="search" size={16} />
          <input type="search" className="section-search-input" value={search} placeholder={searchLabel}
            aria-label={searchLabel} onChange={(e) => onSearch(e.target.value)} />
          {search && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onSearch('')}>Clear</button>
          )}
        </label>
      )}
    </div>
  );
}

/**
 * Collapsible page group (v10.1). Content stays mounted while closed
 * (hidden with CSS) so forms keep their state and data is not
 * refetched on every open/close.
 */
export function CollapsibleSection({ id, title, sub, open, onToggle, hidden, children, action }) {
  if (hidden) return null;
  return (
    <section className={`page-section section-box page-section-box section-anchor ${open ? 'is-open' : 'is-closed'}`} id={`section-${id}`}
      aria-labelledby={`section-${id}-title`}>
      <div className="page-section-head">
        <button type="button" className="page-section-toggle" aria-expanded={open}
          aria-controls={`section-${id}-body`} onClick={() => onToggle(id)}>
          <span className="page-section-titles">
            <span className="page-section-title" id={`section-${id}-title`}>{title}</span>
            {sub && <span className="page-section-sub">{sub}</span>}
          </span>
          <span className="page-section-chevron" aria-hidden="true">
            <Icon name={open ? 'chevronUp' : 'chevronDown'} size={18} />
          </span>
        </button>
        {action}
      </div>
      <div className="page-section-body" id={`section-${id}-body`} hidden={!open}>
        {children}
      </div>
    </section>
  );
}

/** Shared open/search state for Settings/Admin section pages.
 * Accordion behaviour: opening one section (chip, heading toggle or
 * deep link) collapses every other, so expanded sections never
 * accumulate into an endless page. While searching, only the
 * matching section(s) are shown, expanded; clearing the search
 * returns to the single section that was open before. */
export function useSections(sections, { defaultOpen = [], activeId = '', onActiveChange } = {}) {
  const [openIds, setOpenIds] = useState(() => new Set(defaultOpen.slice(0, 1)));
  const [search, setSearch] = useState('');
  const [active, setActive] = useState(activeId || sections[0]?.id || '');
  // Deep link (#/settings/types): open only that group + scroll to it.
  useEffect(() => {
    if (!activeId) return;
    setSearch('');
    setActive(activeId);
    setOpenIds(new Set([activeId]));
    // The section may mount after the lazy chunk + data load (Admin
    // gates on users, Settings on profile), and App scrolls to top on
    // view change — so keep retrying until it exists (up to ~15s on a
    // slow phone), then scroll once the open state has rendered.
    let tries = 0;
    const timer = window.setInterval(() => {
      const el = document.getElementById(`section-${activeId}`);
      tries += 1;
      if (el) {
        window.clearInterval(timer);
        window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
          el.scrollIntoView({ behavior: 'auto', block: 'start' });
        }));
      } else if (tries > 150) window.clearInterval(timer);
    }, 100);
    return () => window.clearInterval(timer);
  }, [activeId]);
  const toggle = useCallback((id) => {
    setSearch('');
    setOpenIds((prev) => (prev.has(id) ? new Set() : new Set([id])));
    setActive(id);
  }, []);
  const select = useCallback((id) => {
    // A chip tap leaves search mode and opens exactly that section.
    setSearch('');
    setActive(id);
    setOpenIds(new Set([id]));
    onActiveChange?.(id);
    window.setTimeout(() => {
      document.getElementById(`section-${id}`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 30);
  }, [onActiveChange]);
  const q = search.trim().toLowerCase();
  const matches = useCallback((section) => !q
    || `${section.label} ${section.keywords || ''} ${translateText(section.label)}`
      .toLowerCase().includes(q), [q]);
  const visibleSections = sections.filter(matches);
  // While searching, bring the first match under the sticky chip bar
  // (scroll-margin in styles.css keeps its title clear of the bar)
  // instead of leaving a sliver of the previous section on screen.
  const firstMatchId = q ? visibleSections[0]?.id : null;
  const lastScrolledMatchRef = useRef(null);
  useEffect(() => {
    if (!firstMatchId) { lastScrolledMatchRef.current = null; return undefined; }
    if (lastScrolledMatchRef.current === firstMatchId) return undefined;
    lastScrolledMatchRef.current = firstMatchId;
    const t = window.setTimeout(() => {
      document.getElementById(`section-${firstMatchId}`)
        ?.scrollIntoView({ behavior: 'auto', block: 'start' });
    }, 60);
    return () => window.clearTimeout(t);
  }, [firstMatchId]);
  return {
    openIds, toggle, select, active, search, setSearch,
    isOpen: (id) => (q
      ? visibleSections.some((s) => s.id === id)
      : openIds.has(id)),
    isHidden: (id) => !visibleSections.some((s) => s.id === id),
    visibleSections,
  };
}

/**
 * Success notice ("toast") that cannot go stale: auto-clears after a
 * few seconds and immediately on any hash-route change, so a message
 * from one tab/section never lingers over another.
 */
export function useNotice(timeoutMs = 6000) {
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(''), timeoutMs);
    const onRoute = () => setNotice('');
    window.addEventListener('hashchange', onRoute);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('hashchange', onRoute);
    };
  }, [notice, timeoutMs]);
  return [notice, setNotice];
}

/**
 * Category dropdown grouped by Type · Subtype with <optgroup>, deduped
 * by id — same-named categories under different types stay distinct.
 */
export function CategorySelect({
  value, onChange, categories = [], types = [], subtypes = [],
  placeholder = 'Any category', required = false, ariaLabel = 'Category',
}) {
  const visible = (categories || [])
    .filter((c) => !c.archived || String(c.id) === String(value));
  const groups = groupCategories(visible, { types, subtypes });
  return (
    <select value={value ?? ''} required={required} aria-label={ariaLabel}
      onChange={(e) => onChange(e.target.value)}>
      <option value="">{placeholder}</option>
      {groups.map((g) => (
        <optgroup key={g.label} label={presetText(g.label)}>
          {g.options.map((c) => (
            <option key={c.id} value={c.id}>
              {c.icon ? `${c.icon} ` : ''}{presetText(c.name)}{c.archived ? ' (archived)' : ''}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}
