import React, { useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { friendlyError, db } from '../lib/db.js';
import { APP_VERSION, EDITION } from '../lib/money.js';
import { Field, ErrorBox } from '../components/ui.jsx';

function Shell({ title, sub, children }) {
  return (
    <div className="auth-wrap">
      <div className="auth-card">
        <div className="brand">
          <div className="brand-mark">FJ</div>
          <div><h1>FinJournal OS</h1><p>{EDITION}</p></div>
        </div>
        <h2>{title}</h2>
        {sub && <p className="muted">{sub}</p>}
        {children}
        <p className="auth-version">Version {APP_VERSION} · {EDITION}</p>
      </div>
    </div>
  );
}

export function SetupScreen() {
  return (
    <Shell title="Setup needed" sub="This copy of FinJournal OS is not connected to Supabase yet.">
      <div className="stack" style={{ marginTop: 16, gap: 12 }}>
        <p className="muted">
          Create a <code>.env</code> file next to <code>package.json</code> (or set the same
          variables in your hosting / GitHub Actions secrets), then rebuild:
        </p>
        <pre className="setup-code">{'VITE_SUPABASE_URL=https://YOUR-PROJECT.supabase.co\nVITE_SUPABASE_ANON_KEY=YOUR-ANON-PUBLIC-KEY'}</pre>
        <p className="muted small">
          Both values are in your Supabase project under Settings → API. The anon key is
          public by design; row-level security protects every account.
        </p>
        <button type="button" className="btn btn-ghost" onClick={() => {
          window.localStorage.setItem('fj-demo', '1'); window.location.hash = '#/dashboard'; window.location.reload();
        }}>Try the demo (sample data, no account)</button>
      </div>
    </Shell>
  );
}

export function GateScreen({ profile, onSignOut, onRefresh }) {
  const status = profile?.status || 'pending';
  const copy = {
    unverified: ['Verify your email', 'Your email address is not verified yet. Enter the 6-digit code we sent you, or request a new one from the sign-in screen.'],
    pending: ['Waiting for approval', 'Your email is verified. An administrator must approve your account before you can use FinJournal OS. You will be able to sign in as soon as it is approved.'],
    rejected: ['Account not approved', 'Your account request was not approved. Please contact the administrator if you believe this is a mistake.'],
    blocked: ['Account blocked', 'Access to this account has been blocked by the administrator. Please contact the administrator.'],
  }[status] || ['Waiting for approval', 'Your account is not active yet.'];
  return (
    <Shell title={copy[0]} sub={copy[1]}>
      <div className="stack" style={{ marginTop: 18, gap: 10 }}>
        <p className="muted small">Signed in as {profile?.email || ''} · status: <strong>{status}</strong></p>
        <button type="button" className="btn btn-gold" onClick={onRefresh}>Check again</button>
        <button type="button" className="btn btn-ghost" onClick={onSignOut}>Sign out</button>
      </div>
    </Shell>
  );
}

export default function Auth() {
  const [mode, setMode] = useState('signin'); // signin | register | verify | forgot | recovery
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function run(fn) {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try { await fn(); } catch (err) { setError(friendlyError(err)); } finally { setBusy(false); }
  }
  const signIn = () => run(async () => {
    const { error: e } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    if (e) throw e;
  });
  const register = () => run(async () => {
    const { data, error: e } = await supabase.auth.signUp({
      email: email.trim(), password,
      options: { data: { name: name.trim() } },
    });
    if (e) throw e;
    if (data.session) { setNotice('Account created.'); return; }
    setMode('verify');
    setNotice(`We sent a 6-digit verification code to ${email.trim()}.`);
  });
  const verify = () => run(async () => {
    let { error: e } = await supabase.auth.verifyOtp({ email: email.trim(), token: code.trim(), type: 'signup' });
    if (e) ({ error: e } = await supabase.auth.verifyOtp({ email: email.trim(), token: code.trim(), type: 'email' }));
    if (e) throw e;
    // Tell the admin (best effort; app works without the Edge Function).
    db.invokeFn('send-email', { kind: 'admin_new_request', email: email.trim(), name: name.trim() }).catch(() => {});
    setNotice('Email verified. Your account now waits for administrator approval.');
  });
  const resend = () => run(async () => {
    const { error: e } = await supabase.auth.resend({ type: 'signup', email: email.trim() });
    if (e) throw e;
    setNotice('A new code was sent. Check your inbox and spam folder.');
  });
  const forgot = () => run(async () => {
    const { error: e } = await supabase.auth.resetPasswordForEmail(email.trim());
    if (e) throw e;
    setMode('recovery');
    setNotice(`We sent a 6-digit recovery code to ${email.trim()}.`);
  });
  const recover = () => run(async () => {
    const { error: e } = await supabase.auth.verifyOtp({ email: email.trim(), token: code.trim(), type: 'recovery' });
    if (e) throw e;
    const { error: e2 } = await supabase.auth.updateUser({ password });
    if (e2) throw e2;
    setNotice('Password updated. You are signed in.');
  });

  const titles = {
    signin: ['Sign in', 'Welcome back to FinJournal OS.'],
    register: ['Create account', 'Register, verify your email, then wait for administrator approval.'],
    verify: ['Verify your email', 'Enter the 6-digit code from your email.'],
    forgot: ['Forgot password', 'We will email you a 6-digit recovery code.'],
    recovery: ['Reset password', 'Enter the recovery code and choose a new password.'],
  }[mode];

  return (
    <Shell title={titles[0]} sub={titles[1]}>
      <form className="auth-form" onSubmit={(e) => {
        e.preventDefault();
        ({ signin: signIn, register, verify, forgot, recovery: recover })[mode]();
      }}>
        <ErrorBox message={error} />
        {notice && <div className="alert alert-ok" role="status">{notice}</div>}
        {mode === 'register' && (
          <Field label="Full name"><input value={name} onChange={(e) => setName(e.target.value)} required autoComplete="name" /></Field>
        )}
        <Field label="Email">
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
        </Field>
        {(mode === 'verify' || mode === 'recovery') && (
          <Field label="6-digit code">
            <input className="code-input" inputMode="numeric" autoComplete="one-time-code" maxLength={6}
              value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} required />
          </Field>
        )}
        {mode !== 'verify' && mode !== 'forgot' && (
          <Field label={mode === 'recovery' ? 'New password' : 'Password'}>
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8}
              autoComplete={mode === 'signin' ? 'current-password' : 'new-password'} />
          </Field>
        )}
        <button type="submit" className="btn btn-gold" disabled={busy}>
          {busy ? 'Please wait…' : { signin: 'Sign in', register: 'Create account', verify: 'Verify email', forgot: 'Send recovery code', recovery: 'Set new password' }[mode]}
        </button>
      </form>
      <div className="auth-switch">
        {mode === 'signin' && (<>
          <p>No account yet? <button type="button" className="link-btn" onClick={() => setMode('register')}>Register</button></p>
          <p><button type="button" className="link-btn" onClick={() => setMode('forgot')}>Forgot password?</button></p>
          <p><button type="button" className="link-btn" onClick={() => setMode('verify')}>I have a verification code</button></p>
        </>)}
        {mode !== 'signin' && <p><button type="button" className="link-btn" onClick={() => setMode('signin')}>Back to sign in</button></p>}
        <p><button type="button" className="link-btn" onClick={() => {
          window.localStorage.setItem('fj-demo', '1'); window.location.hash = '#/dashboard'; window.location.reload();
        }}>Try the demo (sample data, no account)</button></p>
        {mode === 'verify' && <p>Did not receive it? <button type="button" className="link-btn" disabled={busy} onClick={resend}>Resend code</button></p>}
      </div>
    </Shell>
  );
}
