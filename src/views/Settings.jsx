import React, { useEffect, useState } from 'react';
import { Field, Empty, ConfirmDelete, CurrencySelect, SectionHead, ErrorBox, Icon, NumericInput } from '../components/ui.jsx';
import { PageHead, FormModal, AddButton, RowActions, clean } from '../components/common.jsx';
import { db, friendlyError, USER_TABLES } from '../lib/db.js';
import { supabase } from '../lib/supabase.js';
import {
  fmtRate, inverseRate, fmtBytes, fmtDateTime, today, TIMEZONES, browserTimezone,
  downloadText, APP_VERSION, EDITION, CURRENCIES,
} from '../lib/money.js';
import { DEFAULT_SYMBOLS, normalizeSymbols, symbolSpecLabel, symbolPayload } from '../lib/symbols.js';

const MODULE_LABELS = { finance: 'Finance', budgets: 'Budgets', planning: 'Planning', work: 'Work Hours', trading: 'Trading', ai: 'AI Assistant', reports: 'Reports' };

export default function Settings({ ctx }) {
  const { data, base, profile, userId, reload, refreshProfile } = ctx;
  const [rateModal, setRateModal] = useState(null);
  const [deletingRate, setDeletingRate] = useState(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  return (
    <div className="stack">
      <PageHead title="Settings" sub={`FinJournal OS ${APP_VERSION} · ${EDITION}`} />
      <ErrorBox message={error} />
      {notice && <div className="alert alert-ok" role="status">{notice}</div>}

      <div className="card">
        <SectionHead title="Profile" sub={`${profile.email} · ${profile.role} · ${profile.status}`} />
        <ProfileForm ctx={ctx} onDone={() => { setNotice('Profile saved.'); refreshProfile(); }} onError={setError} />
        <p className="muted small" style={{ marginTop: 12 }}>
          Modules enabled for your account: {Object.entries(profile.modules || {})
            .filter(([, v]) => v).map(([k]) => MODULE_LABELS[k] || k).join(', ') || 'none'}
          {profile.role === 'admin' ? ' · Administrator' : ''}
        </p>
      </div>

      <div className="card">
        <SectionHead title="Exchange rates"
          sub="Convention: 1 base currency = rate quote currency. Example: base EUR, quote USD, rate 1.0867 means 1 EUR = 1.0867 USD, so 108.67 USD = 100 EUR. Totals use the rate on or before each transaction date."
          action={<AddButton label="Add rate" onClick={() => setRateModal({})} />} />
        {!data.exchange_rates.length && <Empty title="No exchange rates yet" hint={`Add a rate for every currency you hold besides ${base}, otherwise those amounts cannot be converted.`} />}
        {!!data.exchange_rates.length && (
          <div className="table-wrap"><table>
            <thead><tr><th>Date</th><th>Rate</th><th>Inverse</th><th aria-label="Actions" /></tr></thead>
            <tbody>{[...data.exchange_rates].sort((a, b) => String(b.rate_date).localeCompare(String(a.rate_date))).map((r) => (
              <tr key={r.id}><td>{r.rate_date}</td>
                <td>1 {r.base_currency} = <strong>{fmtRate(r.rate)}</strong> {r.quote_currency}</td>
                <td className="muted">1 {r.quote_currency} = {fmtRate(inverseRate(r.rate))} {r.base_currency}</td>
                <td><RowActions onEdit={() => setRateModal({ record: r })} onDelete={() => setDeletingRate(r)} /></td></tr>
            ))}</tbody>
          </table></div>
        )}
      </div>

      <TradingSymbols ctx={ctx} setNotice={setNotice} setError={setError} />

      <MyBackup ctx={ctx} setNotice={setNotice} setError={setError} />

      <div className="card danger-card">
        <SectionHead title="Delete account" sub="Permanently deletes your account and all your data. This cannot be undone." />
        <DeleteAccount ctx={ctx} />
      </div>

      {rateModal && (
        <FormModal title={rateModal.record ? 'Edit exchange rate' : 'Add exchange rate'}
          initial={rateModal.record || { base_currency: base, quote_currency: CURRENCIES.find((c) => c !== base) || 'USD', rate: '', rate_date: today() }}
          onClose={() => setRateModal(null)}
          onSubmit={async (v) => {
            if (v.base_currency === v.quote_currency) throw new Error('Base and quote currency must differ.');
            if (!(Number(v.rate) > 0)) throw new Error('Rate must be greater than zero.');
            const row = clean(v, ['rate']);
            const { id, ...rest } = row;
            if (id) await db.update('exchange_rates', id, rest);
            else await db.insert('exchange_rates', { ...rest, user_id: userId });
            await reload();
          }}>
          {(v, set) => (
            <div className="form-grid">
              <Field label="Base currency"><CurrencySelect value={v.base_currency} onChange={(c) => set('base_currency', c)} /></Field>
              <Field label="Quote currency"><CurrencySelect value={v.quote_currency} onChange={(c) => set('quote_currency', c)} /></Field>
              <Field label={`Rate — 1 ${v.base_currency} = ? ${v.quote_currency}`}>
                <NumericInput value={v.rate} onChange={(x) => set('rate', x)} placeholder="1.0867" /></Field>
              <Field label="Rate date"><input type="date" required value={v.rate_date} onChange={(e) => set('rate_date', e.target.value)} /></Field>
              {Number(v.rate) > 0 && (
                <p className="muted small field-span">
                  1 {v.base_currency} = {fmtRate(v.rate)} {v.quote_currency} · inverse: 1 {v.quote_currency} = {fmtRate(inverseRate(v.rate))} {v.base_currency}
                </p>
              )}
            </div>
          )}
        </FormModal>
      )}
      {deletingRate && <ConfirmDelete name="this exchange rate" onCancel={() => setDeletingRate(null)}
        onConfirm={async () => { await db.remove('exchange_rates', deletingRate.id); setDeletingRate(null); await reload(); }} />}
    </div>
  );
}

function ProfileForm({ ctx, onDone, onError }) {
  const { profile, userId } = ctx;
  const [name, setName] = useState(profile.name || '');
  const [baseCurrency, setBaseCurrency] = useState(profile.base_currency || 'EUR');
  const [timezone, setTimezone] = useState(profile.timezone || browserTimezone());
  const [busy, setBusy] = useState(false);
  async function save(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); onError('');
    try {
      await db.update('profiles', userId, { name: name.trim(), base_currency: baseCurrency, timezone });
      onDone();
    } catch (err) { onError(friendlyError(err)); } finally { setBusy(false); }
  }
  return (
    <form onSubmit={save}>
      <div className="form-grid">
        <Field label="Name"><input value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Base currency"><CurrencySelect value={baseCurrency} onChange={setBaseCurrency} /></Field>
        <Field label="Timezone"><select value={timezone} onChange={(e) => setTimezone(e.target.value)}>
          {[...new Set([timezone, ...TIMEZONES])].map((tz) => <option key={tz} value={tz}>{tz}</option>)}</select></Field>
      </div>
      <div className="form-actions"><button type="submit" className="btn btn-gold" disabled={busy}>{busy ? 'Saving…' : 'Save profile'}</button></div>
    </form>
  );
}

/* ---------------- Trading symbols (Settings-editable dropdown) ---------------- */
function TradingSymbols({ ctx, setNotice, setError }) {
  const { data, userId, reload } = ctx;
  const [modal, setModal] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const own = normalizeSymbols(data.trading_symbols || []);
  const missing = data.missing_tables?.includes('trading_symbols');
  const shown = own.length ? own : DEFAULT_SYMBOLS;
  async function seedDefaults() {
    setError('');
    try {
      for (const sym of DEFAULT_SYMBOLS) {
        await db.insert('trading_symbols', { ...symbolPayload(sym), user_id: userId });
      }
      setNotice('Default symbols added. Edit them any time.');
      await reload();
    } catch (err) { setError(friendlyError(err)); }
  }
  return (
    <div className="card">
      <SectionHead title="Trading symbols"
        sub="Used by the trade form dropdown and the Trading tools. Pip value is per pip, per lot."
        action={!missing && <AddButton label="Add symbol" onClick={() => setModal({})} />} />
      {missing && <p className="muted">The trading_symbols table is not set up yet — built-in defaults are used.
        Ask the administrator to run the latest upgrade SQL to edit symbols.</p>}
      {!missing && !own.length && (
        <div className="row" style={{ marginBottom: 12 }}>
          <p className="muted small" style={{ flex: 1 }}>No symbols saved yet — built-in defaults are shown and used.</p>
          <button type="button" className="btn btn-ghost btn-sm" onClick={seedDefaults}>Add default symbols</button>
        </div>)}
      <div className="table-wrap"><table>
        <thead><tr><th>Symbol</th><th>Spec</th><th>Archived</th><th aria-label="Actions" /></tr></thead>
        <tbody>{shown.map((sym) => (
          <tr key={sym.id || sym.name}><td><strong>{sym.name}</strong></td>
            <td className="muted small">{symbolSpecLabel(sym)}</td>
            <td>{sym.archived ? 'Yes' : 'No'}</td>
            <td>{sym.id && <RowActions onEdit={() => setModal({ record: sym })}
              onDelete={() => setDeleting(sym)} />}</td></tr>
        ))}</tbody>
      </table></div>
      {modal && (
        <FormModal title={modal.record ? 'Edit symbol' : 'Add symbol'}
          initial={modal.record || { name: '', contract_size: '', pip_size: '', pip_value: '', digits: 2, currency: 'USD', archived: false, sort_order: own.length }}
          onClose={() => setModal(null)}
          onSubmit={async (v) => {
            const row = symbolPayload(v);
            if (!row.name) throw new Error('Enter a symbol name, e.g. XAUUSD.');
            if (modal.record?.id) await db.update('trading_symbols', modal.record.id, row);
            else await db.insert('trading_symbols', { ...row, user_id: userId });
            await reload();
          }}>
          {(v, set) => (
            <div className="form-grid">
              <Field label="Symbol"><input required value={v.name} onChange={(e) => set('name', e.target.value.toUpperCase())} placeholder="XAUUSD" /></Field>
              <Field label="Contract size"><NumericInput value={v.contract_size ?? ''} onChange={(x) => set('contract_size', x)} /></Field>
              <Field label="Pip size"><NumericInput value={v.pip_size ?? ''} onChange={(x) => set('pip_size', x)} /></Field>
              <Field label="Pip value (per lot)"><NumericInput value={v.pip_value ?? ''} onChange={(x) => set('pip_value', x)} /></Field>
              <Field label="Digits"><NumericInput integer value={v.digits ?? ''} onChange={(x) => set('digits', x)} /></Field>
              <Field label="Currency"><CurrencySelect value={v.currency || 'USD'} onChange={(c) => set('currency', c)} /></Field>
              <Field label="Sort order"><NumericInput integer value={v.sort_order ?? 0} onChange={(x) => set('sort_order', x)} /></Field>
              <Field label="Archived"><select value={String(Boolean(v.archived))} onChange={(e) => set('archived', e.target.value === 'true')}>
                <option value="false">No</option><option value="true">Yes</option></select></Field>
            </div>
          )}
        </FormModal>
      )}
      {deleting && <ConfirmDelete name={deleting.name} onCancel={() => setDeleting(null)}
        onConfirm={async () => { await db.remove('trading_symbols', deleting.id); setDeleting(null); await reload(); }} />}
    </div>
  );
}

/* ---------------- My backup ----------------
   Export: JSON of all own tables. Stored copy goes to the private
   'personal-backups' bucket at {user_id}/{filename} + a personal_backups row.
   Import: preview counts, strong confirm, then replace own data with id
   remapping in FK-safe order. Attachment *files* are not inside the JSON;
   their metadata rows are kept only if the storage file still exists. */
function buildBackup(ctx) {
  const tables = {};
  for (const t of USER_TABLES) {
    tables[t] = t === 'work_settings'
      ? (ctx.data.work_settings ? [ctx.data.work_settings] : [])
      : (ctx.data[t] || []);
  }
  return {
    app: 'FinJournal OS', edition: EDITION, version: APP_VERSION,
    exported_at: new Date().toISOString(), base_currency: ctx.base, tables,
  };
}
const countsOf = (backup) => Object.fromEntries(
  Object.entries(backup?.tables || {}).map(([t, rows]) => [t, Array.isArray(rows) ? rows.length : 0]));

function MyBackup({ ctx, setNotice, setError }) {
  const { userId, reload } = ctx;
  const [backups, setBackups] = useState([]);
  const [busy, setBusy] = useState(false);
  const [importPreview, setImportPreview] = useState(null); // {backup, fileName}
  const [confirmText, setConfirmText] = useState('');

  async function loadList() {
    try { setBackups(await db.list('personal_backups', { userId, order: 'created_at', ascending: false })); }
    catch { setBackups([]); }
  }
  useEffect(() => { loadList(); /* eslint-disable-next-line */ }, []);

  async function createStoredBackup() {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const backup = buildBackup(ctx);
      const fileName = `finjournal-backup-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
      const blob = new Blob([JSON.stringify(backup)], { type: 'application/json' });
      const path = `${userId}/${fileName}`;
      const { error } = await supabase.storage.from('personal-backups')
        .upload(path, blob, { contentType: 'application/json', upsert: false });
      if (error) throw error;
      await db.insert('personal_backups', {
        user_id: userId, file_name: fileName, storage_path: path, label: 'Manual backup',
        size_bytes: blob.size, counts: countsOf(backup), source: 'manual',
      });
      setNotice('Backup created and stored privately in your account.');
      await loadList();
    } catch (err) { setError(friendlyError(err)); } finally { setBusy(false); }
  }

  function downloadLocal() {
    const backup = buildBackup(ctx);
    downloadText(`finjournal-backup-${today()}.json`, JSON.stringify(backup, null, 2), 'application/json');
    setNotice('Backup JSON downloaded. Keep it somewhere safe.');
  }

  async function downloadStored(b) {
    setError('');
    try {
      const { data, error } = await supabase.storage.from('personal-backups').download(b.storage_path);
      if (error) throw error;
      const url = URL.createObjectURL(data);
      const a = document.createElement('a');
      a.href = url; a.download = b.file_name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    } catch (err) { setError(friendlyError(err)); }
  }

  async function deleteStored(b) {
    setBusy(true); setError('');
    try {
      await supabase.storage.from('personal-backups').remove([b.storage_path]);
      await db.remove('personal_backups', b.id);
      await loadList();
    } catch (err) { setError(friendlyError(err)); } finally { setBusy(false); }
  }

  async function readImportFile(file) {
    setError(''); setConfirmText('');
    try {
      const backup = JSON.parse(await file.text());
      if (!backup?.tables || typeof backup.tables !== 'object') throw new Error('This is not a FinJournal OS backup file.');
      setImportPreview({ backup, fileName: file.name });
    } catch (err) { setError(friendlyError(err)); }
  }

  async function runImport() {
    if (busy || confirmText !== 'RESTORE') return;
    setBusy(true); setError('');
    try {
      await importBackup(ctx, importPreview.backup);
      setImportPreview(null); setConfirmText('');
      setNotice('Backup imported. Your data has been replaced with the backup contents.');
      await reload();
    } catch (err) {
      setError(`Import failed: ${friendlyError(err)} Your previous data may be partly replaced — re-run the import or restore a stored backup.`);
    } finally { setBusy(false); }
  }

  return (
    <div className="card">
      <SectionHead title="My backup"
        sub="Your own data only: accounts, transactions, budgets, planning, work hours, trades and exchange rates. Screenshot files stay in private storage and are not inside the JSON." />
      <div className="row">
        <button type="button" className="btn btn-gold" disabled={busy} onClick={createStoredBackup}>
          <Icon name="archive" size={15} /> {busy ? 'Working…' : 'Create stored backup'}</button>
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={downloadLocal}>
          <Icon name="download" size={15} /> Download JSON</button>
        <label className="btn btn-ghost" style={{ cursor: 'pointer' }}>
          Import JSON…
          <input type="file" accept="application/json,.json" style={{ display: 'none' }}
            onChange={(e) => { if (e.target.files[0]) readImportFile(e.target.files[0]); e.target.value = ''; }} />
        </label>
      </div>

      {!!backups.length && (
        <div className="table-wrap" style={{ marginTop: 14 }}><table>
          <thead><tr><th>Backup</th><th>Created</th><th>Size</th><th>Contents</th><th aria-label="Actions" /></tr></thead>
          <tbody>{backups.map((b) => (
            <tr key={b.id}><td>{b.label || b.file_name}<span className="muted small"> · {b.source || ''}</span></td>
              <td>{fmtDateTime(b.created_at)}</td><td>{fmtBytes(b.size_bytes)}</td>
              <td className="muted small">{b.counts ? Object.entries(b.counts).filter(([, n]) => n).map(([t, n]) => `${t}: ${n}`).join(' · ') : '—'}</td>
              <td><span className="row" style={{ flexWrap: 'nowrap' }}>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => downloadStored(b)}>Download</button>
                <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => deleteStored(b)}>Delete</button>
              </span></td></tr>
          ))}</tbody>
        </table></div>
      )}
      {!backups.length && <p className="muted small" style={{ marginTop: 10 }}>No stored backups yet.</p>}

      {importPreview && (
        <div className="alert alert-info" style={{ display: 'block', marginTop: 14 }}>
          <p><strong>Import {importPreview.fileName}?</strong> Exported {fmtDateTime(importPreview.backup.exported_at)}.
            This <strong>replaces all your current data</strong> with the backup:</p>
          <p className="small">{Object.entries(countsOf(importPreview.backup)).filter(([, n]) => n)
            .map(([t, n]) => `${t}: ${n}`).join(' · ') || 'empty backup'}</p>
          <p className="small">Create a stored backup first if you might want to go back. Type RESTORE to confirm.</p>
          <div className="row" style={{ marginTop: 8 }}>
            <input value={confirmText} onChange={(e) => setConfirmText(e.target.value)} placeholder="RESTORE" style={{ maxWidth: 180 }} />
            <button type="button" className="btn btn-danger" disabled={busy || confirmText !== 'RESTORE'} onClick={runImport}>
              {busy ? 'Importing…' : 'Replace my data'}</button>
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setImportPreview(null)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Replace own data from a backup, remapping ids so FKs stay consistent. */
async function importBackup(ctx, backup) {
  const { userId } = ctx;
  const tables = backup.tables || {};
  // FK-safe delete order (children first), then insert parents first.
  const deleteOrder = ['plan_links', 'trade_attachments', 'trading_cash_movements', 'transactions', 'transfers',
    'budgets', 'plans', 'work_entries', 'trades', 'trading_accounts', 'trading_symbols', 'categories', 'subtypes',
    'transaction_types', 'goals', 'debts', 'accounts', 'exchange_rates'];
  for (const t of deleteOrder) {
    try { await db.removeWhere(t, { user_id: userId }); }
    catch { /* optional v11.1 table not set up yet: skip, import the rest */ }
  }

  const idMap = new Map();
  const remap = (v) => (v && idMap.has(v) ? idMap.get(v) : v);
  const insertOrder = ['accounts', 'transaction_types', 'subtypes', 'categories', 'goals', 'debts',
    'transactions', 'transfers', 'budgets', 'plans', 'plan_links', 'work_entries',
    'trading_accounts', 'trading_symbols', 'trading_cash_movements', 'trades',
    'trade_attachments', 'exchange_rates'];
  const fkFields = ['account_id', 'type_id', 'subtype_id', 'category_id', 'goal_id', 'debt_id',
    'from_account_id', 'to_account_id', 'plan_id', 'transaction_id', 'trade_id', 'trading_account_id'];
  for (const t of insertOrder) {
    const rows = Array.isArray(tables[t]) ? tables[t] : [];
    for (const original of rows) {
      const { id: oldId, created_at, updated_at, user_id: _u, ...rest } = original;
      for (const f of fkFields) if (rest[f]) rest[f] = remap(rest[f]);
      // Attachment metadata only makes sense if its file still exists under
      // this user; skip rows pointing at another user's storage path.
      if (t === 'trade_attachments' && !String(rest.storage_path || '').startsWith(`${userId}/`)) continue;
      let created;
      try { created = await db.insert(t, { ...rest, user_id: userId }); }
      catch (err) {
        if (['trading_accounts', 'trading_symbols', 'trading_cash_movements'].includes(t)) continue;
        throw err;
      }
      if (oldId && created?.id) idMap.set(oldId, created.id);
    }
  }
  const ws = Array.isArray(tables.work_settings) ? tables.work_settings[0] : null;
  if (ws) {
    const { user_id: _u, created_at, updated_at, ...rest } = ws;
    const { error } = await supabase.from('work_settings')
      .upsert({ ...rest, user_id: userId }, { onConflict: 'user_id' });
    if (error) throw error;
  }
}

function DeleteAccount({ ctx }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run() {
    if (busy || text !== 'DELETE') return;
    setBusy(true); setError('');
    try {
      await db.invokeFn('delete-account', {});
      await supabase.auth.signOut();
    } catch (err) {
      setError(`${friendlyError(err)} If the delete-account Edge Function is not deployed, ask the administrator to delete your account from the Admin page.`);
    } finally { setBusy(false); }
  }
  return (
    <div>
      <ErrorBox message={error} />
      <div className="row">
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Type DELETE to confirm" style={{ maxWidth: 240 }} />
        <button type="button" className="btn btn-danger" disabled={busy || text !== 'DELETE'} onClick={run}>
          {busy ? 'Deleting…' : 'Delete my account'}</button>
      </div>
    </div>
  );
}
