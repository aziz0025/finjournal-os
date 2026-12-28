/* FinJournal OS v14.19.0 — lock screen, its set-up and its settings. */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Depths from './Depths.jsx';
import BrandLogo from './BrandLogo.jsx';
import { Icon, Modal } from './ui.jsx';
import { getNumberLocale, translateText } from '../lib/i18n.js';
import {
  MAX_TRIES, PIN_LENGTH, bioAvailable, bioName, checkBio, checkPin, disableBio,
  enableBio, markAsked, pinDigits, readLock, removeLock, requirePassword, setPin,
} from '../lib/appLock.js';

/** Four dots and a number pad. A keyboard works too. */
function PinPad({ onFull, busy, wrong, extra }) {
  const [pin, setPinText] = useState('');
  const pinRef = useRef('');
  const full = useRef(onFull); full.current = onFull;
  const blocked = useRef(busy); blocked.current = busy;
  const put = useCallback((next) => {
    if (blocked.current) return;
    pinRef.current = pinDigits(next); setPinText(pinRef.current);
    if (pinRef.current.length === PIN_LENGTH) {
      const done = pinRef.current;
      blocked.current = true;
      // The fourth dot is seen before the pad empties.
      setTimeout(() => { pinRef.current = ''; setPinText(''); blocked.current = false; full.current(done); }, 160);
    }
  }, []);
  useEffect(() => {
    const onKey = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Backspace') { e.preventDefault(); put(pinRef.current.slice(0, -1)); }
      else if (e.key.length === 1 && pinDigits(e.key)) { e.preventDefault(); put(pinRef.current + e.key); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [put]);
  const show = (d) => Number(d).toLocaleString(getNumberLocale());
  return (
    <div className="pin" dir="ltr">
      <div className={`pin-dots${wrong ? ' pin-wrong' : ''}`} key={wrong} role="img"
        aria-label={`${pin.length} of ${PIN_LENGTH} digits entered`}>
        {Array.from({ length: PIN_LENGTH }, (_, i) => <i key={i} className={i < pin.length ? 'on' : ''} />)}
      </div>
      <div className="pin-pad">
        {'123456789'.split('').map((d) => (
          <button type="button" key={d} data-no-translate disabled={busy} onClick={() => put(pinRef.current + d)}>{show(d)}</button>
        ))}
        {extra || <span />}
        <button type="button" data-no-translate disabled={busy} onClick={() => put(`${pinRef.current}0`)}>{show(0)}</button>
        <button type="button" className="pin-tool" aria-label="Delete last digit" disabled={busy || !pin}
          onClick={() => put(pinRef.current.slice(0, -1))}>⌫</button>
      </div>
    </div>
  );
}

/** Covers everything. `delay`: wait for the start screen to fade. */
export function LockScreen({ userId, onUnlock, onPassword, delay = 0, back = false }) {
  const [lock] = useState(() => readLock(userId));
  const [text, setText] = useState('');
  const [wrong, setWrong] = useState(0);
  const [out, setOut] = useState(Boolean(lock?.out));
  const [busy, setBusy] = useState(false);
  const asking = useRef(null);
  const boxRef = useRef(null);
  const done = useRef(onUnlock); done.current = onUnlock;

  const askBio = useCallback(async (byHand) => {
    asking.current?.abort();
    const mine = new AbortController(); asking.current = mine;
    try {
      if (await checkBio(userId, mine.signal)) { if (!mine.signal.aborted) done.current(); return; }
      if (byHand) setText('Not recognised. Enter your code.');
    } catch {
      // Some browsers want a tap first: the button stays on the pad.
      if (byHand && !mine.signal.aborted) setText('Not recognised. Enter your code.');
    }
  }, [userId]);
  useEffect(() => {
    if (!lock?.cred || lock.out) return undefined;
    const timer = setTimeout(() => askBio(false), delay);
    return () => { clearTimeout(timer); asking.current?.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askBio]);
  // The page behind cannot be reached by touch, keyboard or reader.
  useEffect(() => {
    const own = boxRef.current;
    const others = [...document.body.children].filter((el) => el !== own && !el.inert);
    others.forEach((el) => { el.inert = true; });
    own?.focus();
    return () => others.forEach((el) => { el.inert = false; });
  }, []);

  async function tryPin(pin) {
    setBusy(true);
    try {
      const { ok, left } = await checkPin(userId, pin);
      if (ok) { asking.current?.abort(); done.current(); return; }
      setWrong((n) => n + 1);
      if (left <= 0) { asking.current?.abort(); setOut(true); }
      else setText(left === 1 ? 'Wrong code. One try left.' : `Wrong code. ${left} tries left.`);
    } catch { setText('The code could not be checked. Please try again.'); } finally { setBusy(false); }
  }
  const usePassword = () => { requirePassword(userId); onPassword(); };

  return createPortal(
    <div className={`lock${back ? ' lock-back' : ''}`} role="dialog" aria-modal="true" aria-label="App locked"
      tabIndex={-1} ref={boxRef}>
      <Depths />
      <div className="lock-box">
        <BrandLogo />
        <h1>{out ? 'Password needed' : 'Enter your code'}</h1>
        <p className="lock-text" role="status">
          {out ? 'For your safety, sign in again with your account password.' : text}
        </p>
        {out ? (
          <button type="button" className="btn btn-gold" onClick={usePassword}>Sign in with password</button>
        ) : (
          <>
            <PinPad onFull={tryPin} busy={busy} wrong={wrong} extra={lock?.cred ? (
              <button type="button" className="pin-tool" aria-label={translateText(bioName())} title={translateText(bioName())} onClick={() => askBio(true)}>
                <Icon name="faceid" size={28} />
              </button>
            ) : null} />
            <button type="button" className="btn btn-ghost lock-forgot" onClick={usePassword}>Forgot your code?</button>
          </>
        )}
      </div>
    </div>, document.body);
}

/** Code, the same code again, then Face ID where the device has it.
 *  `check`: 'change' and 'off' ask for the present code first. */
export function LockSetup({ user, mode = 'new', invite = false, onClose, onPassword }) {
  const [step, setStep] = useState(invite ? 'invite' : mode === 'new' ? 'first' : 'current');
  const [first, setFirst] = useState('');
  const [text, setText] = useState('');
  const [wrong, setWrong] = useState(0);
  const [busy, setBusy] = useState(false);
  const no = (message) => { setText(message); setWrong((n) => n + 1); };

  async function onPin(pin) {
    setText('');
    if (step === 'first') { setFirst(pin); setStep('again'); return; }
    if (step === 'again' && pin !== first) { setStep('first'); no('The codes are not the same. Choose again.'); return; }
    setBusy(true);
    try {
      if (step === 'current') {
        const { ok, left } = await checkPin(user.id, pin);
        if (!ok && left <= 0) { onPassword(); return; }
        if (!ok) { no(left === 1 ? 'Wrong code. One try left.' : `Wrong code. ${left} tries left.`); return; }
        if (mode === 'off') { removeLock(user.id); onClose(); return; }
        setStep('first'); return;
      }
      await setPin(user.id, pin); markAsked(user.id);
      setStep(!readLock(user.id)?.cred && await bioAvailable() ? 'bio' : 'ready');
    } catch { no('The code could not be saved on this device.'); } finally { setBusy(false); }
  }
  async function addBio() {
    setBusy(true); setText('');
    try { await enableBio(user.id, user.email); setStep('ready'); }
    catch { setText('It was not switched on. Your code still protects the app.'); }
    finally { setBusy(false); }
  }
  const close = () => { markAsked(user.id); onClose(); };
  const title = { invite: 'Protect your app', current: 'Enter your present code', first: 'Choose a 4-digit code',
    again: 'Enter the code again', bio: 'Open with your face or finger', ready: 'The lock is on' }[step];
  return (
    <Modal title={title} onClose={close} dismissible={!busy}>
      <div className="lock-setup">
        {step === 'invite' && (
          <>
            <Icon name="faceid" size={44} />
            <p>FinJournal OS can ask for your face, your fingerprint or a 4-digit code each time it opens. You can change this later in Settings.</p>
          </>
        )}
        {text && <p className="lock-text" role="status">{text}</p>}
        {['current', 'first', 'again'].includes(step) && <PinPad key={step} onFull={onPin} busy={busy} wrong={wrong} />}
        {step === 'bio' && (
          <>
            <Icon name="faceid" size={44} />
            <p>Your face or fingerprint stays with your device. FinJournal OS only hears yes or no. The code always works too.</p>
          </>
        )}
        {step === 'ready' && <p>The app asks each time it opens, and when you come back after 5 minutes.</p>}
        <div className="row lock-actions">
          {step === 'invite' && (
            <>
              <button type="button" className="btn btn-gold" onClick={() => setStep('first')}>Set up the lock</button>
              <button type="button" className="btn btn-ghost" onClick={close}>Not now</button>
            </>
          )}
          {step === 'bio' && (
            <>
              <button type="button" className="btn btn-gold" disabled={busy} onClick={addBio}>{`Turn on ${translateText(bioName())}`}</button>
              <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setStep('ready')}>Only the code</button>
            </>
          )}
          {step === 'ready' && <button type="button" className="btn btn-gold" onClick={close}>Done</button>}
        </div>
      </div>
    </Modal>
  );
}

/** Settings → App lock. */
export function AppLockCard({ user, onPassword }) {
  const [mode, setMode] = useState('');
  const [bio, setBio] = useState(false);
  const [text, setText] = useState('');
  const [, refresh] = useState(0);
  useEffect(() => { let on = true; bioAvailable().then((ok) => { if (on) setBio(ok); }); return () => { on = false; }; }, []);
  const lock = readLock(user.id);
  async function toggleBio() {
    setText('');
    if (lock.cred) disableBio(user.id);
    else {
      try { await enableBio(user.id, user.email); }
      catch { setText('It was not switched on. Your code still protects the app.'); }
    }
    refresh((n) => n + 1);
  }
  return (
    <div className="card">
      <div className="list-item"><span>4-digit code</span>
        <span className={`badge ${lock ? 'badge-open' : 'badge-closed'}`}>{lock ? 'On' : 'Off'}</span></div>
      {lock && (
        <div className="list-item"><span>{bioName()}</span>
          <span className={`badge ${lock.cred ? 'badge-open' : 'badge-closed'}`}>{lock.cred ? 'On' : bio ? 'Off' : 'Not on this device'}</span></div>
      )}
      <p className="muted small" style={{ lineHeight: 1.6, margin: '12px 0' }}>
        {`The lock belongs to this device only; set it up on each device. After ${MAX_TRIES} wrong codes the app asks for your account password.`}
      </p>
      {text && <p className="lock-text" role="status">{text}</p>}
      <div className="row">
        {!lock && <button type="button" className="btn btn-gold" onClick={() => setMode('new')}>Set up the lock</button>}
        {lock && (bio || lock.cred) && (
          <button type="button" className="btn" onClick={toggleBio}>{lock.cred ? `Turn off ${translateText(bioName())}` : `Turn on ${translateText(bioName())}`}</button>
        )}
        {lock && <button type="button" className="btn" onClick={() => setMode('change')}>Change code</button>}
        {lock && <button type="button" className="btn btn-ghost" onClick={() => setMode('off')}>Turn off the lock</button>}
      </div>
      {mode && <LockSetup user={user} mode={mode} onPassword={onPassword} onClose={() => { setMode(''); refresh((n) => n + 1); }} />}
    </div>
  );
}
