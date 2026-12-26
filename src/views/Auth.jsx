import React, { useEffect, useRef, useState } from 'react';
import Depths from '../components/Depths.jsx';
import { api, describeError, setToken } from '../api.js';
import { Field, ErrorBox, Icon } from '../components/ui.jsx';
import { APP_VERSION } from '../utils.js';
import LanguageSelector from '../components/LanguageSelector.jsx';
import BrandLogo from '../components/BrandLogo.jsx';
import { getLanguage, getNumberLocale } from '../lib/i18n.js';

const RESEND_COOLDOWN = 60; // seconds between verification-code emails

// Modes: login | register | verify (email code) | forgot | reset
export default function Auth({ onLogin }) {
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ full_name: '', email: '', password: '' });
  const [reset, setReset] = useState({ code: '', new_password: '', confirm: '' });
  const [verifyCode, setVerifyCode] = useState('');
  const [emailSent, setEmailSent] = useState(null); // null unknown | true | false
  const [unverified, setUnverified] = useState(false); // login blocked: email not verified
  const [cooldown, setCooldown] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const timer = useRef(null);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const setR = (k) => (e) => setReset({ ...reset, [k]: e.target.value });

  useEffect(() => () => { if (timer.current) clearInterval(timer.current); }, []);

  // After an in-app restore the user is signed out; show why.
  useEffect(() => {
    try {
      const msg = sessionStorage.getItem('finjournal_restore_notice');
      if (msg) {
        sessionStorage.removeItem('finjournal_restore_notice');
        setNotice(msg);
      }
    } catch { /* private mode */ }
  }, []);

  function startCooldown(seconds = RESEND_COOLDOWN) {
    setCooldown(seconds);
    if (timer.current) clearInterval(timer.current);
    timer.current = setInterval(() => {
      setCooldown((c) => {
        if (c <= 1) { clearInterval(timer.current); return 0; }
        return c - 1;
      });
    }, 1000);
  }

  function go(next) { setMode(next); setError(''); setNotice(''); setUnverified(false); }

  const email = () => form.email.trim();

  async function resendVerification() {
    if (cooldown > 0 || busy) return;
    setError(''); setNotice(''); setBusy(true);
    try {
      const res = await api('/auth/resend-verification', { method: 'POST', body: { email: email() } });
      if (res?.email_sent === false) {
        setEmailSent(false);
        setError('We could not send the verification email. Please contact your administrator — they can check the email settings and help you finish registering.');
      } else {
        setEmailSent(true);
        setNotice(res?.message || `A new 6-digit verification code has been sent to ${email()}.`);
      }
      startCooldown(Number(res?.retry_after) || RESEND_COOLDOWN);
    } catch (err) {
      setError(describeError(err));
      const retry = Number(err.data?.retry_after ?? err.data?.detail?.retry_after);
      startCooldown(retry > 0 ? retry : RESEND_COOLDOWN);
    } finally { setBusy(false); }
  }

  async function submit(e) {
    e.preventDefault();
    setError(''); setNotice(''); setBusy(true);
    try {
      if (mode === 'register') {
        const res = await api('/auth/register', {
          method: 'POST',
          body: { full_name: form.full_name.trim(), email: email(), password: form.password, language: getLanguage() },
        });
        if (res?.verification_required === false && res?.email_sent === undefined) {
          // Older backend without email verification: straight to pending approval.
          setNotice(res?.message || 'Registration received. Your account is awaiting administrator approval.');
          setMode('login');
        } else {
          setEmailSent(res?.email_sent !== false);
          setVerifyCode('');
          setMode('verify');
          if (res?.email_sent !== false) startCooldown();
          if (res?.email_sent === false) {
            setError('Your account was created, but the verification email could not be sent. Please contact your administrator — they can check the email settings, then use “Resend code” below.');
          } else {
            setNotice(res?.message || `We sent a 6-digit verification code to ${res?.email || email()}. Enter it below to verify your email.`);
          }
        }
      } else if (mode === 'verify') {
        if (!/^\d{6}$/.test(verifyCode.trim())) throw new Error('Enter the 6-digit code from your email.');
        const res = await api('/auth/verify-email', {
          method: 'POST', body: { email: email(), code: verifyCode.trim() },
        });
        setVerifyCode('');
        setForm({ ...form, password: '' });
        setMode('login');
        setNotice(res?.message
          || 'Email verified. Your account is now awaiting administrator approval — you will be able to sign in once an administrator approves it.');
      } else if (mode === 'forgot') {
        const res = await api('/auth/forgot-password', { method: 'POST', body: { email: email() } });
        setNotice(res?.message || 'If an account exists for that email, a 6-digit recovery code has been sent to it. Enter the code below to choose a new password.');
        setMode('reset');
      } else if (mode === 'reset') {
        if (!/^\d{6}$/.test(reset.code.trim())) throw new Error('Enter the 6-digit code from your email.');
        if (reset.new_password.length < 8) throw new Error('New password must be at least 8 characters.');
        if (reset.new_password !== reset.confirm) throw new Error('New passwords do not match.');
        const res = await api('/auth/reset-password', {
          method: 'POST',
          body: { email: email(), code: reset.code.trim(), new_password: reset.new_password },
        });
        setReset({ code: '', new_password: '', confirm: '' });
        setForm({ ...form, password: '' });
        setMode('login');
        setNotice(res?.message || 'Your password has been reset. Sign in with your new password.');
      } else {
        const res = await api('/auth/login', { method: 'POST', body: { email: email(), password: form.password } });
        if (!res?.access_token) throw new Error('Login did not return an access token.');
        setToken(res.access_token);
        onLogin(res.user);
      }
    } catch (err) {
      const msg = err.message || 'Something went wrong.';
      const code = String(err.error_code || err.code || '');
      const looksUnverified = err.status === 403
        && (/verif/i.test(msg) || /verif/i.test(code)
          || err.data?.verification_required === true
          || err.data?.status === 'unverified' || err.data?.detail?.status === 'unverified');
      if (mode === 'login' && looksUnverified) {
        setUnverified(true);
        setError('Your email address has not been verified yet. Enter the 6-digit code we emailed you, or request a new code below. After verification, an administrator still needs to approve your account.');
      } else if (mode === 'login' && /pending|approval|not.*approved/i.test(msg)) {
        setError('Your account is awaiting administrator approval. Please try again once an administrator has approved it.');
      } else if (mode === 'login' && /block|disabled|suspend|reject/i.test(msg)) {
        setError('This account has been blocked. Please contact your administrator.');
      } else if (mode === 'verify' && /expir/i.test(msg)) {
        setError(`${msg} Request a new code below — codes are only valid for a short time.`);
      } else if (mode === 'verify' && /invalid|incorrect|wrong|not match|no longer/i.test(msg)) {
        setError(`${msg} Check the code in the most recent email to ${email()}, or request a new one below.`);
      } else if ((mode === 'forgot' || mode === 'reset') && (err.status === 503 || /smtp|mail|email.*(not|unavailable)|not configured/i.test(msg) || code)) {
        setError(`Password recovery by email is not available right now: ${describeError(err)} Please contact your administrator to reset your password.`);
      } else {
        setError(describeError(err));
      }
    } finally { setBusy(false); }
  }

  async function resendRecoveryCode() {
    setError(''); setNotice(''); setBusy(true);
    try {
      const res = await api('/auth/forgot-password', { method: 'POST', body: { email: email() } });
      setNotice(res?.message || 'A new 6-digit recovery code has been sent to your account email.');
    } catch (err) {
      setError(err.status === 503 || err.error_code
        ? `Password recovery by email is not available right now: ${describeError(err)} Please contact your administrator.`
        : describeError(err));
    } finally { setBusy(false); }
  }

  const headings = {
    login: ['Sign in', 'Sign in to your private journal. Your data is isolated per account.'],
    register: ['Create your account', 'Register, verify your email with the 6-digit code we send you, then wait for an administrator to approve your account.'],
    verify: ['Verify your email', `Enter the 6-digit code sent to ${email() || 'your email address'}. After verification, an administrator approves your account before you can sign in.`],
    forgot: ['Forgot your password?', 'Enter your account email and we will send a 6-digit recovery code to that address.'],
    reset: ['Reset your password', 'Enter the 6-digit code sent to your account email, then choose a new password.'],
  };
  const [title, sub] = headings[mode];
  const submitLabel = busy ? 'Please wait…'
    : mode === 'login' ? 'Sign in'
    : mode === 'register' ? 'Register'
    : mode === 'verify' ? 'Verify email'
    : mode === 'forgot' ? 'Email me a recovery code'
    : 'Reset password';
  const resendLabel = cooldown > 0
    ? `Resend code in ${cooldown.toLocaleString(getNumberLocale())}s`
    : 'Didn’t get the code? Resend it';

  return (
    <div className="auth-wrap">
      <Depths />
      <div className="auth-shell section-box auth-section-box">
        <aside className="auth-side" aria-hidden="true">
          <div className="brand"><BrandLogo /><div><h1>FinJournal OS</h1><p>Private finance &amp; trading journal</p></div></div>
          <h2>Out of the dark, into clarity.</h2>
          <p>Personal finance, budgets, planning, work hours and a manual Forex journal — one private workspace for you, family and friends.</p>
          <div className="auth-points">
            <div className="auth-point"><span className="qa-icon"><Icon name="finance" size={18} /></span><span><strong>Finance in every currency</strong><span>Accounts, cash flow, debts and reports converted to your base currency.</span></span></div>
            <div className="auth-point"><span className="qa-icon"><Icon name="trading" size={18} /></span><span><strong>Manual trading journal</strong><span>Accounts, trades, analytics and risk tools — no broker connection, ever.</span></span></div>
            <div className="auth-point"><span className="qa-icon"><Icon name="admin" size={18} /></span><span><strong>Private by design</strong><span>Hosted on Supabase, with strict per-user data isolation.</span></span></div>
          </div>
          <p className="auth-side-foot">Registration is verified by email and approved by an administrator. Only you can see your own financial data.</p>
        </aside>
      <div className="auth-card">
        <div className="auth-language"><LanguageSelector compact /></div>
        <div className="brand"><BrandLogo /><div><h1>FinJournal OS</h1><p>Private finance &amp; trading journal</p></div></div>
        {mode === 'login' && <p className="auth-tagline">Out of the dark, into clarity.</p>}
        <h2>{title}</h2>
        <p className="muted auth-intro intro-text">{sub}</p>
        {(mode === 'register' || mode === 'verify') && (
          <>
            <div className="auth-steps" aria-hidden="true">
              <span className="on" /><span className={mode === 'verify' ? 'on' : ''} /><span />
            </div>
            <p className="muted small auth-step-labels">
              <span>1. Register</span><span>2. Verify email</span><span>3. Admin approval</span>
            </p>
          </>
        )}
        {(mode === 'forgot' || mode === 'reset') && (
          <div className="auth-steps" aria-hidden="true">
            <span className="on" /><span className={mode === 'reset' ? 'on' : ''} />
          </div>
        )}
        <form className="auth-form" onSubmit={submit}>
          <ErrorBox message={error} />
          {notice && <div className="alert alert-info" role="status" style={{ marginBottom: 0 }}>{notice}</div>}
          {mode === 'register' && (
            <Field label="Full name"><input required autoComplete="name" value={form.full_name} onChange={set('full_name')} placeholder="Your name" /></Field>
          )}
          <Field label="Account email">
            <input required type="email" name="email" autoComplete="email" spellCheck={false} value={form.email} onChange={set('email')}
              placeholder="you@example.com" readOnly={mode === 'reset' || mode === 'verify'} />
          </Field>
          {(mode === 'login' || mode === 'register') && (
            <Field label="Password" hint={mode === 'register' ? 'At least 8 characters' : undefined}><input required type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={form.password} onChange={set('password')} placeholder={mode === 'register' ? 'At least 8 characters' : '••••••••'} /></Field>
          )}
          {mode === 'verify' && (
            <>
              <Field label="6-digit verification code">
                <input required className="code-input" inputMode="numeric" name="one-time-code" autoComplete="one-time-code" spellCheck={false}
                  pattern="[0-9]{6}" maxLength={6} value={verifyCode} autoFocus
                  onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="000000" aria-describedby="verify-hint" />
              </Field>
              <p className="muted small" id="verify-hint" style={{ marginTop: -8, lineHeight: 1.55 }}>
                The code was sent to {email() || 'your account email'} — check the spam folder too.
                It expires soon; request a new one below if it no longer works.
                {emailSent === false && ' If no email arrives, the email settings may need fixing — please contact your administrator.'}
              </p>
            </>
          )}
          {mode === 'reset' && (
            <>
              <Field label="6-digit recovery code">
                <input required className="code-input" inputMode="numeric" name="one-time-code" autoComplete="one-time-code" spellCheck={false}
                  pattern="[0-9]{6}" maxLength={6} value={reset.code}
                  onChange={(e) => setReset({ ...reset, code: e.target.value.replace(/\D/g, '').slice(0, 6) })}
                  placeholder="000000" aria-describedby="code-hint" />
              </Field>
              <p className="muted small" id="code-hint" style={{ marginTop: -8 }}>
                The code was sent to {form.email || 'your account email'}. It expires soon — request a new one below if it no longer works.
              </p>
              <Field label="New password"><input required type="password" autoComplete="new-password" value={reset.new_password} onChange={setR('new_password')} placeholder="At least 8 characters" /></Field>
              <Field label="Confirm new password"><input required type="password" autoComplete="new-password" value={reset.confirm} onChange={setR('confirm')} placeholder="Repeat the new password" /></Field>
            </>
          )}
          <button className="btn btn-gold auth-submit-btn" disabled={busy}>{submitLabel}</button>
          {mode === 'login' && unverified && (
            <div className="auth-verify-actions">
              <button type="button" className="btn auth-secondary-btn" disabled={busy}
                onClick={() => { setMode('verify'); setError(''); setNotice(''); }}>
                Enter verification code
              </button>
              <button type="button" className="link-btn auth-link-btn" disabled={busy || cooldown > 0} onClick={resendVerification}>
                {resendLabel}
              </button>
            </div>
          )}
          {mode === 'login' && !unverified && (
            <button type="button" className="link-btn auth-link-btn" onClick={() => go('forgot')}>Forgot your password?</button>
          )}
          {mode === 'verify' && (
            <button type="button" className="link-btn auth-link-btn" disabled={busy || cooldown > 0} onClick={resendVerification}>
              {resendLabel}
            </button>
          )}
          {mode === 'reset' && (
            <button type="button" className="link-btn auth-link-btn" disabled={busy} onClick={resendRecoveryCode}>Didn’t get the code? Send a new one</button>
          )}
        </form>
        <p className="auth-version">FinJournal OS {APP_VERSION}</p>
        <p className="auth-switch">
          {mode === 'login' && <>New here? <button className="link-btn auth-link-btn" disabled={busy} onClick={() => go('register')}>Create an account</button></>}
          {mode === 'register' && <>Already registered? <button className="link-btn auth-link-btn" disabled={busy} onClick={() => go('login')}>Sign in</button></>}
          {mode === 'verify' && <>Wrong email address? <button className="link-btn auth-link-btn" disabled={busy} onClick={() => go('register')}>Register again</button>{' · '}<button className="link-btn auth-link-btn" disabled={busy} onClick={() => go('login')}>Back to sign in</button></>}
          {(mode === 'forgot' || mode === 'reset') && <>Remembered it? <button className="link-btn auth-link-btn" disabled={busy} onClick={() => go('login')}>Back to sign in</button></>}
        </p>
      </div>
      </div>
    </div>
  );
}
