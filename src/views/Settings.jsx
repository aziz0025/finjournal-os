import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { api, describeError, setToken } from '../api.js';
import { APP_VERSION, CURRENCIES, TIMEZONES, browserTimezone, chartDateLabel, fmtDate, fmtMoney, fmtNum, fmtRate, inverseRate, parseNumber, today } from '../utils.js';
import { CollapsibleSection, ConfirmDelete, CurrencySelect, DateInput, ErrorBox, Field, Icon, Loading, Modal, SectionNav, useSections, NumericInput, useNotice } from '../components/ui.jsx';
import {
  CH, tick, tooltipStyle, chartDefs, ChartCard, LineChart, Line, XAxis, YAxis,
  CartesianGrid, Tooltip, ReferenceLine,
} from '../components/charts.jsx';
import TypesManager from '../components/TypesManager.jsx';
import { AccessHelpCard } from '../components/AdminTools.jsx';
import MyBackup from '../components/MyBackup.jsx';
import DeleteAllTransactions from '../components/DeleteAllTransactions.jsx';
import TradingSymbols from '../components/TradingSymbols.jsx';
import { AppLockCard } from '../components/AppLock.jsx';
import CtraderSync from '../components/CtraderSync.jsx';
import LanguageSelector from '../components/LanguageSelector.jsx';
import { getLanguage, sectionSearchKeywords } from '../lib/i18n.js';

export default function Settings({ user, modules, go, sub, onSubChange, onUserChange, onLogout }) {
  const isAdmin = user?.role === 'admin' || user?.role === 'owner';
  const financeEnabled = modules ? modules.finance : user?.modules?.finance !== false;
  const tradingEnabled = modules ? modules.trading : user?.modules?.trading !== false;
  const [form, setForm] = useState({
    full_name: user?.full_name || '',
    language: user?.language || getLanguage(),
    base_currency: user?.base_currency || 'EUR',
    timezone: user?.timezone || browserTimezone(),
  });
  const [pw, setPw] = useState({ current_password: '', new_password: '', confirm: '' });
  const [error, setError] = useState('');
  const [notice, setNotice] = useNotice();
  const [busyProfile, setBusyProfile] = useState(false);
  const [busyPassword, setBusyPassword] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deletingTransactions, setDeletingTransactions] = useState(false);
  const [deleteForm, setDeleteForm] = useState({ password: '', confirmation: '' });
  const [deleteError, setDeleteError] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const zones = TIMEZONES.includes(form.timezone) ? TIMEZONES : [form.timezone, ...TIMEZONES];

  async function saveSettings(e) {
    e.preventDefault();
    if (busyProfile) return;
    if (!form.full_name.trim()) { setError('Enter your full name.'); return; }
    setBusyProfile(true); setError(''); setNotice('');
    try {
      const body = { ...form, full_name: form.full_name.trim() };
      const updated = await api('/auth/me/settings', { method: 'PATCH', body });
      onUserChange(updated?.user || updated || { ...user, ...body });
      setNotice('Settings saved.');
    } catch (err) { setError(describeError(err)); } finally { setBusyProfile(false); }
  }

  async function changePassword(e) {
    e.preventDefault();
    if (busyPassword) return;
    setError(''); setNotice('');
    if (pw.new_password !== pw.confirm) { setError('New passwords do not match.'); return; }
    if (pw.new_password.length < 8) { setError('New password must be at least 8 characters.'); return; }
    setBusyPassword(true);
    try {
      // skipAuthRedirect: a wrong current password returns 401, which
      // must show as a friendly error here — not sign the user out.
      const res = await api('/auth/me/password', {
        method: 'POST', skipAuthRedirect: true,
        body: { current_password: pw.current_password, new_password: pw.new_password },
      });
      setPw({ current_password: '', new_password: '', confirm: '' });
      if (res?.access_token) setToken(res.access_token);
      setNotice('Password changed.');
    } catch (err) {
      setError(err.status === 401
        ? 'Your current password is incorrect. Please check it and try again.'
        : describeError(err));
    } finally { setBusyPassword(false); }
  }

  const closeDelete = () => { if (!deleteBusy) setDeletingAccount(false); };

  async function deleteAccount(e) {
    e.preventDefault();
    if (deleteBusy || deleteForm.confirmation !== 'DELETE' || !deleteForm.password) return;
    setDeleteBusy(true); setDeleteError('');
    try {
      // skipAuthRedirect: a wrong password returns 401 and must stay a
      // friendly in-dialog error, never an abrupt sign-out. Generous
      // timeout: deleting cascades through all of the user's data.
      await api('/auth/me', {
        method: 'DELETE', skipAuthRedirect: true, timeoutMs: 60000,
        body: { password: deleteForm.password, confirmation: 'DELETE' },
      });
      setDeletingAccount(false);
      setDeleteForm({ password: '', confirmation: '' });
      onLogout?.();
    } catch (err) {
      setDeleteError(err.status === 401
        ? 'Your password is incorrect. Your account has not been deleted — please check your password and try again, or cancel.'
        : describeError(err));
      setDeleteForm((f) => ({ ...f, password: '' }));
    } finally {
      setDeleteBusy(false);
    }
  }

  const sections = [
    { id: 'profile', label: 'Profile', keywords: 'name language english deutsch persian base currency timezone password account' },
    { id: 'app-lock', label: 'App lock', keywords: 'face id touch id fingerprint pin code lock security' },
    ...(financeEnabled ? [{ id: 'exchange-rates', label: 'Exchange rates', keywords: 'currency convert eur usd afn rate' }] : []),
    ...(financeEnabled ? [{ id: 'types', label: 'Types & Subtypes', keywords: 'income expenses saving debt transfer categories transaction types' }] : []),
    ...(tradingEnabled ? [{ id: 'symbols', label: 'Trading symbols', keywords: 'instrument contract pip xauusd forex' }] : []),
    ...(tradingEnabled ? [{ id: 'ctrader', label: 'cTrader', keywords: 'robot bot sync broker connection trades' }] : []),
    { id: 'email', label: 'Email & access', keywords: 'account email recovery reports access devices admin backups email settings' },
    { id: 'my-backup', label: 'My backup', keywords: 'backup restore download my data' },
    { id: 'modules', label: 'Modules', keywords: 'enabled finance trading reports admin' },
    { id: 'about', label: 'About', keywords: 'version finjournal' },
    { id: 'danger', label: 'Danger zone', keywords: 'delete account remove transactions all' },
  ];
  // Search matches the current language too (رمز عبور / Passwort /
  // پشتیبان), not only the English keywords above.
  const searchableSections = sections.map((s) => ({
    ...s, keywords: sectionSearchKeywords(s),
  }));
  const sec = useSections(searchableSections, {
    defaultOpen: ['profile'], activeId: sub, onActiveChange: onSubChange,
  });
  const sectionProps = (id) => ({
    id, open: sec.isOpen(id), hidden: sec.isHidden(id), onToggle: sec.toggle,
  });

  return (
    <div>
      <div className="page-head"><h2>Settings</h2><p className="page-intro intro-text">Your profile, currency, timezone, types and account. Jump to a section or search — long lists stay collapsed until you open them.</p></div>
      <SectionNav sections={searchableSections} activeId={sec.active} onSelect={sec.select}
        matchingIds={sec.search.trim() ? sec.visibleSections.map((s) => s.id) : undefined}
        search={sec.search} onSearch={sec.setSearch} searchLabel="Search" />
      <ErrorBox message={error} />
      {notice && <div className="alert alert-ok" role="status">{notice}</div>}
      {sec.search && !sec.visibleSections.length && (
        <div className="card section-empty">
          No settings match “{sec.search}”.{' '}
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => sec.setSearch('')}>Clear search</button>
        </div>
      )}

      <CollapsibleSection {...sectionProps('profile')} title="Profile & password"
        sub="Your name, language, base currency, timezone and password.">
        <div className="grid grid-2">
          <div className="card">
            <h3>Profile</h3>
            <p className="muted small" style={{ marginBottom: 16 }}>
              <span data-no-translate>{user?.email}</span>{user?.role ? ` · ${user.role}` : ''}
              {user?.email_verified != null ? (user.email_verified ? ' · email verified' : ' · email not verified') : ''}
            </p>
            <form onSubmit={saveSettings}>
              <div className="stack">
                <Field label="Full name"><input required value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} /></Field>
                <div className="field">
                  <span>Language</span>
                  <LanguageSelector hideLabel value={form.language}
                    onChange={(code) => setForm((f) => ({ ...f, language: code }))} />
                  <span className="muted small">
                    Applies immediately on this device and is saved to your account
                    when you choose Save settings, so your other devices follow.
                    Your records, amounts and dates themselves never change.
                  </span>
                </div>
                <Field label="Base currency">
                  <CurrencySelect value={form.base_currency} onChange={(v) => setForm({ ...form, base_currency: v })} />
                  <span className="muted small">
                    Every total, chart and report is shown in this currency. Accounts keep their own
                    currency (for example a USD account and an AFN account) and are converted into
                    {' '}{form.base_currency} with the dated exchange rates below. If you change the base
                    currency, save first, then add rates quoted against the new base.
                  </span>
                </Field>
                <Field label="Timezone (used for session detection)">
                  <select value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value })}>
                    {zones.map((z) => <option key={z} value={z}>{z.replace(/_/g, ' ')}</option>)}
                  </select>
                  <span className="muted small">
                    Trade open/close times are read in this timezone, and the trading
                    session (Sydney, Tokyo, London, New York or Overlap) is detected
                    automatically from them. The Market Clock uses it too.
                  </span>
                </Field>
              </div>
              <div className="form-actions"><button className="btn btn-gold" disabled={busyProfile}>{busyProfile ? 'Saving…' : 'Save settings'}</button></div>
            </form>
          </div>
          <div className="card">
            <h3>Change password</h3>
            <form onSubmit={changePassword}>
              <div className="stack">
                <Field label="Current password"><input required type="password" autoComplete="current-password" value={pw.current_password} onChange={(e) => setPw({ ...pw, current_password: e.target.value })} /></Field>
                <Field label="New password"><input required type="password" autoComplete="new-password" value={pw.new_password} onChange={(e) => setPw({ ...pw, new_password: e.target.value })} /></Field>
                <Field label="Confirm new password"><input required type="password" autoComplete="new-password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} /></Field>
              </div>
              <div className="form-actions"><button className="btn btn-gold" disabled={busyPassword}>{busyPassword ? 'Saving…' : 'Change password'}</button></div>
            </form>
          </div>
        </div>
      </CollapsibleSection>

      <CollapsibleSection {...sectionProps('app-lock')} title="App lock"
        sub="Open the app with your face, your fingerprint or a 4-digit code.">
        <AppLockCard user={user} onPassword={onLogout} />
      </CollapsibleSection>

      {financeEnabled && (
        <CollapsibleSection {...sectionProps('exchange-rates')} title="Exchange rates"
          sub={`Convert your other-currency accounts into your base currency (${user?.base_currency || 'EUR'}). One clear rule: a rate says how much foreign currency 1 unit of base currency buys.`}>
          <ExchangeRates base={user?.base_currency || 'EUR'} pendingBase={form.base_currency} />
        </CollapsibleSection>
      )}

      {financeEnabled && (
        <CollapsibleSection {...sectionProps('types')} title="Types & Subtypes"
          sub="Income (Fixed, Variable) · Expenses (Needed, Wanted) · Saving (Fixed, Variable) · Debt (Debt I Owe, Debt Owed To Me) · Transfer (Internal Transfer) — with your categories under each subtype. Collapsed until you open it.">
          <TypesManager />
        </CollapsibleSection>
      )}

      {tradingEnabled && (
        <CollapsibleSection {...sectionProps('symbols')} title="Trading symbols"
          sub="Your instruments for the trade form and trading tools — contract size, pip size and pip value per lot drive the automatic risk amount and PnL.">
          <TradingSymbols />
        </CollapsibleSection>
      )}

      {tradingEnabled && (
        <CollapsibleSection {...sectionProps('ctrader')} title="cTrader"
          sub="Your cTrader trades come into the journal by themselves.">
          <CtraderSync isOwner={user?.role === 'owner'} />
        </CollapsibleSection>
      )}

      <CollapsibleSection {...sectionProps('email')} title="Account email, recovery & access"
        sub="Where codes and reports are sent, and how to reach FinJournal OS from other devices.">
        <div className="grid grid-2">
          <div className="card help-card">
            <h3>Your account email</h3>
            <p><strong data-no-translate>{user?.email || '—'}</strong></p>
            <p>
              Registration verification codes, password-recovery codes and emailed PDF reports are
              always sent to this account email address — never to any other address. If you no
              longer have access to this inbox, ask your administrator for help before you get locked out.
            </p>
            <p>
              Forgot your password? Sign out, choose <strong>“Forgot your password?”</strong> on the
              sign-in screen, and enter the 6-digit code emailed to you.
            </p>
          </div>
          <AccessHelpCard isAdmin={isAdmin} />
        </div>
        {isAdmin && (
          <div className="card" style={{ marginTop: 12 }}>
            <h3>Project administration</h3>
            <p className="muted small" style={{ lineHeight: 1.6, marginBottom: 12 }}>
              Email delivery settings and project backups live in one place now — the
              Admin section — instead of being repeated here. “My backup” below is still
              only your own data.
            </p>
            <div className="row">
              <button type="button" className="btn" onClick={() => go?.('admin', 'email')}>
                <Icon name="mail" size={16} />Email settings in Admin
              </button>
              <button type="button" className="btn" onClick={() => go?.('admin', 'backups')}>
                <Icon name="archive" size={16} />Project backups in Admin
              </button>
            </div>
          </div>
        )}
      </CollapsibleSection>

      <CollapsibleSection {...sectionProps('my-backup')} title="My backup"
        sub="A backup of only your own data — restoring it replaces only your data; other users are never affected.">
        <MyBackup user={user} onLogout={onLogout} embedded />
      </CollapsibleSection>

      <CollapsibleSection {...sectionProps('modules')} title="Your modules"
        sub="Enabled by your administrator.">
        <div className="card">
          {[['finance', 'Finance'], ['budget', 'Budgets'], ['planning', 'Planning'], ['work', 'Work Hours'],
            ['shopping', 'Shopping'], ['trading', 'Trading'], ['ai', 'AI Assistant'], ['reports', 'Reports']].map(([m, label]) => {
            const enabled = modules ? modules[m] : Boolean(user?.modules?.[m]);
            return (
              <div className="list-item" key={m}>
                <span>{label}</span>
                <span className={`badge ${enabled ? 'badge-open' : 'badge-closed'}`}>{enabled ? 'Enabled' : 'Disabled'}</span>
              </div>
            );
          })}
        </div>
      </CollapsibleSection>

      <CollapsibleSection {...sectionProps('about')} title="About"
        sub="Version and edition of this app.">
        <div className="card">
          <div className="list-item" style={{ padding: '4px 0' }}>
            <span>FinJournal OS</span>
            <span className="badge">Version {APP_VERSION}</span>
          </div>
          <p className="muted small" style={{ lineHeight: 1.55 }}>
            Private personal finance and manual Forex trading journal,
            hosted on Supabase with strict per-user data isolation.
          </p>
        </div>
      </CollapsibleSection>

      <CollapsibleSection {...sectionProps('danger')} title="Danger zone">
        {financeEnabled && (
          <div className="card danger-card" style={{ marginBottom: 12 }}>
            <div className="row">
              <div style={{ flex: '1 1 320px' }}>
                <h3 style={{ marginBottom: 4 }}>Delete all transactions</h3>
                <p className="muted small" style={{ lineHeight: 1.55 }}>
                  Permanently deletes your transactions — all accounts, or one
                  selected account — after an exact preview, your password and
                  typing DELETE. Transfers are kept unless you include them.
                  Accounts, categories, types, budgets, plans, goals and debts
                  stay. Create a backup first; this cannot be undone.
                </p>
              </div>
              <button className="btn btn-danger"
                onClick={() => setDeletingTransactions(true)}>
                <Icon name="trash" size={16} />Delete all transactions
              </button>
            </div>
          </div>
        )}
        <div className="card danger-card">
          <div className="row">
            <div style={{ flex: '1 1 320px' }}>
              <h3 style={{ marginBottom: 4 }}>Delete my account</h3>
              <p className="muted small" style={{ lineHeight: 1.55 }}>
                Permanently deletes your account and all of your data — accounts, transactions,
                trades and settings. This cannot be undone. Download a report or ask your
                administrator for a backup first if you might need your records.
              </p>
            </div>
            {user?.role === 'owner' ? (
              <p className="muted small" style={{ lineHeight: 1.55, maxWidth: 360 }}>You are the Owner (creator) of this app, so this account cannot be deleted. Transfer ownership first in Admin → Users, then delete the account if you still want to.</p>
            ) : (
            <button className="btn btn-danger"
              onClick={() => { setDeletingAccount(true); setDeleteForm({ password: '', confirmation: '' }); setDeleteError(''); }}>
              Delete my account
            </button>
            )}
          </div>
        </div>
      </CollapsibleSection>

      {deletingTransactions && (
        <DeleteAllTransactions go={go}
          onClose={() => setDeletingTransactions(false)}
          onDone={(message) => { setDeletingTransactions(false); setNotice(message); }} />
      )}
      {deletingAccount && (
        <Modal title="Delete my account permanently" onClose={closeDelete} dismissible={!deleteBusy}>
          <form onSubmit={deleteAccount}>
            <p style={{ lineHeight: 1.6 }}>
              This permanently deletes <strong data-no-translate>{user?.email}</strong> and all of your data.
              You will be signed out immediately. This cannot be undone.
            </p>
            <div className="stack" style={{ marginTop: 16 }}>
              <Field label="Your password">
                <input required type="password" autoComplete="current-password"
                  value={deleteForm.password}
                  onChange={(e) => setDeleteForm({ ...deleteForm, password: e.target.value })} />
              </Field>
              <Field label="Type DELETE to confirm">
                <input required autoComplete="off" value={deleteForm.confirmation}
                  onChange={(e) => setDeleteForm({ ...deleteForm, confirmation: e.target.value })}
                  placeholder="DELETE" />
              </Field>
            </div>
            <ErrorBox message={deleteError} />
            <div className="form-actions">
              <button type="button" className="btn btn-ghost" disabled={deleteBusy} onClick={closeDelete}>Cancel</button>
              <button className="btn btn-danger"
                disabled={deleteBusy || deleteForm.confirmation !== 'DELETE' || !deleteForm.password}>
                {deleteBusy ? 'Deleting…' : 'Delete my account permanently'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

/**
 * Dated exchange-rate manager. Convention (shown in plain words in the UI):
 *   rate for USD with base EUR = 1.0867  means  1 EUR = 1.0867 USD.
 * Conversion of a transaction/balance uses the latest rate dated on or
 * before that item's date; without one the amount is flagged, not guessed.
 */
function ExchangeRates({ base, pendingBase }) {
  const [rates, setRates] = useState([]);
  const [serverBase, setServerBase] = useState(base);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useNotice();
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(null); // rate row being edited
  const [deleting, setDeleting] = useState(null);
  const foreign = CURRENCIES.filter((c) => c !== serverBase);
  const [form, setForm] = useState({ currency: '', rate: '', date: today(), note: '' });
  const currency = form.currency && form.currency !== serverBase ? form.currency : (foreign[0] || 'USD');
  const rateNum = parseNumber(form.rate);
  const hasRate = Number.isFinite(rateNum) && rateNum > 0;

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const res = await api('/exchange-rates');
      const list = Array.isArray(res) ? res : (res?.rates || res?.items || []);
      setRates(list.filter((r) => !r.live)); // the live Market rate is not a saved rate
      if (res?.base_currency) setServerBase(res.base_currency);
    } catch (err) { setError(describeError(err)); } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { setServerBase(base); }, [base]);

  const grouped = useMemo(() => {
    const map = new Map();
    for (const r of rates) {
      if (!map.has(r.currency)) map.set(r.currency, []);
      map.get(r.currency).push(r);
    }
    for (const rows of map.values()) rows.sort((a, b) => String(b.date).localeCompare(String(a.date)));
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [rates]);

  const chartUid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const chartRows = useMemo(() => (grouped.find(([c]) => c === currency)?.[1] || [])
    .slice().sort((a, b) => String(a.date).localeCompare(String(b.date)))
    .map((r) => ({ label: chartDateLabel(r.date), tooltipLabel: fmtDate(r.date), date: r.date, rate: Number(r.rate) })), [grouped, currency]);

  function startEdit(row) {
    setEditing(row);
    setForm({ currency: row.currency, rate: String(row.rate), date: String(row.date).slice(0, 10), note: row.note || '' });
    setNotice(''); setError('');
  }
  function resetForm() {
    setEditing(null);
    setForm({ currency, rate: '', date: today(), note: '' });
  }

  async function submit(e) {
    e.preventDefault();
    if (!hasRate) { setError('Enter a rate greater than zero — for example 1.0867.'); return; }
    setBusy(true); setError(''); setNotice('');
    const body = { currency, rate: rateNum, date: form.date, note: form.note || undefined };
    try {
      if (editing) await api(`/exchange-rates/${editing.id}`, { method: 'PUT', body });
      else await api('/exchange-rates', { method: 'POST', body });
      setNotice(editing
        ? `Rate updated: 1 ${serverBase} = ${fmtRate(rateNum)} ${currency} on ${fmtDate(form.date)}.`
        : `Rate saved: 1 ${serverBase} = ${fmtRate(rateNum)} ${currency} on ${fmtDate(form.date)}.`);
      resetForm();
      await load();
    } catch (err) { setError(describeError(err)); } finally { setBusy(false); }
  }

  async function doDelete() {
    // Throws on failure: ConfirmDelete keeps the dialog open with the error.
    await api(`/exchange-rates/${deleting.id}`, { method: 'DELETE' });
    if (editing && String(editing.id) === String(deleting.id)) resetForm();
    setDeleting(null);
    setNotice('Exchange rate deleted.');
    await load();
  }

  return (
    <div className="stack">
      <div className="alert alert-info" role="note">
        <span>
        <strong>How to read a rate:</strong> with base currency {serverBase}, a USD rate of{' '}
        <strong>{fmtRate(1.0867)}</strong> means <strong>{`${fmtNum(1, 0)} ${serverBase} = ${fmtRate(1.0867)} USD`}</strong> — so{' '}
        {fmtMoney(108.67, 'USD')} is worth {fmtMoney(100, serverBase)}. Each transaction and balance
        is converted with the latest rate dated <strong>on or before</strong> its own date. If no
        such rate exists, that currency is flagged with a warning instead of being guessed — add a
        rate dated before your earliest transaction in that currency to clear it.{' '}
        Without a rate of your own, amounts of the last 7 days use the live Market rate (EUR, USD, BTC). Your own rates always come first.
        {pendingBase && pendingBase !== serverBase && (
          <> You have selected {pendingBase} above but not saved yet: rates below still use {serverBase} until you save settings.</>
        )}
        </span>
      </div>
      <ErrorBox message={error} onRetry={load} />
      {notice && <div className="alert alert-ok" role="status">{notice}</div>}

      <div className="grid grid-2" >
        <div className="card">
          <h3>{editing ? 'Edit exchange rate' : 'Add exchange rate'}</h3>
          <form onSubmit={submit}>
            <div className="stack">
              <Field label="Currency (the foreign currency)">
                <select value={currency} onChange={(e) => setForm({ ...form, currency: e.target.value })}>
                  {foreign.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </Field>
              <Field label={`Rate — 1 ${serverBase} (base) = ? ${currency}`}>
                <NumericInput required min="0"
                  value={form.rate} placeholder={currency === 'USD' ? 'e.g. 1.0867' : currency === 'AFN' ? 'e.g. 75.50' : 'e.g. 1.0867'}
                  onChange={(v) => setForm({ ...form, rate: v })} />
                <span className="muted small">
                  {hasRate
                    ? <>That means <strong>1 {serverBase} = {fmtRate(rateNum)} {currency}</strong> and{' '}
                        <strong>1 {currency} = {fmtRate(inverseRate(rateNum))} {serverBase}</strong>.{' '}
                        Example: {fmtMoney(100, currency)} = {fmtMoney(100 / rateNum, serverBase)}.</>
                    : <>Type how many {currency} one {serverBase} buys. The inverse (1 {currency} = ? {serverBase}) is calculated for you.</>}
                </span>
              </Field>
              <Field label="Date this rate applies from">
                <DateInput required value={form.date} ariaLabel="Exchange rate date" onChange={(v) => setForm({ ...form, date: v })} />
                <span className="muted small">Used for transactions on this date and later, until a newer rate for {currency} takes over.</span>
              </Field>
              <Field label="Note (optional)">
                <input value={form.note} placeholder="e.g. Bank rate, money changer…" onChange={(e) => setForm({ ...form, note: e.target.value })} />
              </Field>
            </div>
            <div className="form-actions">
              {editing && <button type="button" className="btn btn-ghost" onClick={resetForm}>Cancel edit</button>}
              <button className="btn btn-gold" disabled={busy || !hasRate}>
                {busy ? 'Saving…' : editing ? 'Save rate' : 'Add rate'}
              </button>
            </div>
          </form>
        </div>

        <ChartCard title={`${currency} rate history`} sub={`How many ${currency} 1 ${serverBase} buys, by rate date.`}
          empty={chartRows.length < 2 ? `Not enough ${currency} rates to chart yet` : null}
          emptyHint={`Add at least two dated ${currency} rates and the movement will chart here.`}>
          <LineChart data={chartRows} margin={{ top: 6, right: 12, left: 4, bottom: 0 }}>
            {chartDefs(chartUid)}
            <CartesianGrid stroke={CH.grid} vertical={false} />
            <XAxis dataKey="label" tick={tick} axisLine={false} tickLine={false} tickMargin={8}
              interval="preserveStartEnd" minTickGap={16} padding={{ left: 16, right: 16 }} />
            <YAxis tick={tick} axisLine={false} tickLine={false} width={64}
              domain={['auto', 'auto']} tickFormatter={(v) => fmtRate(v)} />
            <Tooltip contentStyle={tooltipStyle}
              labelFormatter={(v, payload) => payload?.[0]?.payload?.tooltipLabel || v}
              formatter={(v) => [`1 ${serverBase} = ${fmtRate(v)} ${currency} · 1 ${currency} = ${fmtRate(inverseRate(v))} ${serverBase}`, 'Rate']} />
            {hasRate && <ReferenceLine y={rateNum} stroke={CH.planned} strokeDasharray="4 4" />}
            <Line type="linear" dataKey="rate" name="Rate" stroke={`url(#${chartUid}-line)`} strokeWidth={2.4}
              strokeLinejoin="round" dot={{ r: 3, fill: '#000000', stroke: CH.blue, strokeWidth: 1.6 }} activeDot={{ r: 5 }} />
          </LineChart>
        </ChartCard>
      </div>

      {loading ? <Loading label="Loading exchange rates…" /> : grouped.length ? (
        grouped.map(([cur, rows]) => (
          <div className="card" key={cur}>
            <div className="row">
              <h3 style={{ margin: 0 }}>{cur}</h3>
              <span className="badge badge-transfer">
                Latest: 1 {serverBase} = {fmtRate(rows[0].rate)} {cur} · {fmtDate(rows[0].date)}
              </span>
              <span className="spacer" />
              <button className="btn btn-ghost btn-sm" onClick={() => setForm({ ...form, currency: cur })}>Chart {cur}</button>
            </div>
            <div className="table-wrap table-plain card-table-wrap" style={{ marginTop: 12 }}><table className="table-compact rates-table card-table">
              <thead><tr><th>Date</th><th>{`1 ${serverBase} =`}</th><th>{`1 ${cur} =`}</th><th>Note</th><th /></tr></thead>
              <tbody>{rows.map((r, i) => (
                <tr key={r.id}>
                  <td className="date-cell" data-label="Date"><strong>{fmtDate(r.date)}</strong>{i === 0 && <span className="muted small"> · latest</span>}</td>
                  <td className="amount-cell" data-label={`1 ${serverBase} =`}>{fmtRate(r.rate)} {cur}</td>
                  <td className="amount-cell" data-label={`1 ${cur} =`}>{fmtRate(r.inverse_rate ?? inverseRate(r.rate))} {serverBase}</td>
                  <td className="muted" data-label="Note"><span data-no-translate>{r.note || '—'}</span></td>
                  <td className="actions-cell" data-label=""><span className="row row-actions">
                    <button className="btn btn-ghost btn-sm" onClick={() => startEdit(r)}>Edit</button>
                    <button className="btn btn-ghost btn-sm" onClick={() => setDeleting(r)}>Delete</button>
                  </span></td>
                </tr>
              ))}</tbody>
            </table></div>
          </div>
        ))
      ) : (
        <div className="card">
          <div className="empty empty-compact">
            <p className="empty-title">No exchange rates yet</p>
            <p className="muted">
              If all your accounts are in {serverBase}, you do not need any. If you also hold money in
              another currency (for example USD or AFN), add a rate for it above so those balances
              can be included in your {serverBase} totals.
            </p>
          </div>
        </div>
      )}

      {deleting && (
        <ConfirmDelete
          name={`the ${deleting.currency} rate from ${fmtDate(deleting.date)} (1 ${serverBase} = ${fmtRate(deleting.rate)} ${deleting.currency})`}
          onCancel={() => setDeleting(null)} onConfirm={doDelete} />
      )}
    </div>
  );
}
