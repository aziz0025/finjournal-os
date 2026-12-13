import React, { useState } from 'react';
import { Modal, ErrorBox, Icon } from './ui.jsx';
import { friendlyError } from '../lib/db.js';

export function PageHead({ title, sub, action }) {
  return (
    <div className="page-head row" style={{ alignItems: 'flex-start' }}>
      <div style={{ flex: 1 }}><h2>{title}</h2>{sub && <p>{sub}</p>}</div>
      {action}
    </div>
  );
}

export function FxWarning({ missing }) {
  if (!missing?.length) return null;
  return (
    <div className="fx-warning-box" role="alert" style={{ marginBottom: 14 }}>
      Missing exchange rate for {missing.join(', ')} — those amounts are excluded from base-currency totals.
      Add a rate in Settings → Exchange rates.
    </div>
  );
}

/** Form modal with double-submit prevention and inline friendly errors.
    onSubmit(values) may throw; the dialog stays open with the error shown. */
export function FormModal({ title, initial, onClose, onSubmit, submitLabel = 'Save', wide, children }) {
  const [values, setValues] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k, v) => setValues((s) => ({ ...s, [k]: v }));
  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError('');
    try {
      await onSubmit(values);
      onClose();
    } catch (err) {
      if (err?.message !== '__saved__') setError(friendlyError(err)); // '__saved__' = saved, keep dialog open
    } finally { setBusy(false); }
  }
  return (
    <Modal title={title} onClose={onClose} wide={wide} dismissible={!busy}>
      <form onSubmit={submit}>
        <ErrorBox message={error} />
        {children(values, set)}
        <div className="form-actions">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-gold" disabled={busy}>{busy ? 'Saving…' : submitLabel}</button>
        </div>
      </form>
    </Modal>
  );
}

export function AddButton({ label, onClick }) {
  return <button type="button" className="btn btn-gold" onClick={onClick}><Icon name="plus" size={16} /> {label}</button>;
}

export function RowActions({ onEdit, onDelete }) {
  return (
    <span className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
      {onEdit && <button type="button" className="icon-btn" aria-label="Edit" onClick={onEdit}><Icon name="edit" size={16} /></button>}
      {onDelete && <button type="button" className="icon-btn" aria-label="Delete" onClick={onDelete}><Icon name="trash" size={16} /></button>}
    </span>
  );
}

/** Clean a form object for Supabase: '' -> null for nullable FK/number fields. */
export function clean(obj, numeric = []) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    if (v === '') { out[k] = null; continue; }
    out[k] = numeric.includes(k) ? Number(v) : v;
  }
  return out;
}
