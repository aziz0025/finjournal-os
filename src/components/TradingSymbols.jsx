import React, { useCallback, useEffect, useState } from 'react';
import { api, describeError } from '../api.js';
import { parseNumber } from '../utils.js';
import { fetchSymbols, symbolPayload, symbolSpecLabel } from '../symbols.js';
import {
  ConfirmDelete, Empty, ErrorBox, Field, Icon, Loading, Modal, NumericInput, useNotice } from './ui.jsx';

/**
 * Settings → Trading symbols (v9.2). The user's own instrument list:
 * add / edit / archive / delete / reorder. These symbols feed the
 * trade form's Instrument dropdown (auto risk amount + auto PnL are
 * computed from pip size and pip value per lot) and the Trading →
 * Tools calculators. Strictly the signed-in user's own list.
 */

const CURRENCY_SUGGESTIONS = ['USD', 'EUR', 'GBP', 'JPY', 'CHF', 'AUD', 'CAD', 'NZD', 'AFN'];

const blankForm = (sortOrder) => ({
  name: '', contract_size: '', pip_size: '', pip_value: '',
  digits: '5', currency: 'USD', archived: false, sort_order: sortOrder,
});

export default function TradingSymbols() {
  const [symbols, setSymbols] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useNotice();
  const [editing, setEditing] = useState(null); // { item|null }
  const [deleting, setDeleting] = useState(null);
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(async () => {
    setError('');
    try { setSymbols(await fetchSymbols()); }
    catch (e) { setSymbols([]); setError(describeError(e)); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function move(index, delta) {
    const list = [...(symbols || [])];
    const target = index + delta;
    if (target < 0 || target >= list.length) return;
    [list[index], list[target]] = [list[target], list[index]];
    const reordered = list.map((s, i) => ({ ...s, sort_order: i }));
    setSymbols(reordered); // optimistic; reload below settles truth
    setError(''); setNotice('');
    try {
      await api('/trading/symbols/reorder', {
        method: 'POST', body: { ids: reordered.map((s) => s.id) },
      });
    } catch {
      // Reorder endpoint is optional in the contract — fall back to
      // saving the two swapped rows' sort_order individually.
      try {
        await Promise.all([reordered[index], reordered[target]].map((s) => api(
          `/trading/symbols/${s.id}`, { method: 'PUT', body: symbolPayload(s) },
        )));
      } catch (e) {
        setError(`Could not save the new order: ${describeError(e)}`);
      }
    }
    load();
  }

  async function toggleArchive(symbol) {
    setBusyId(symbol.id); setError(''); setNotice('');
    try {
      await api(`/trading/symbols/${symbol.id}`, {
        method: 'PUT',
        body: symbolPayload({ ...symbol, archived: !symbol.archived }),
      });
      setNotice(symbol.archived
        ? `${symbol.name} is active again and back in the Instrument dropdown.`
        : `${symbol.name} archived — hidden from the Instrument dropdown, kept for existing trades.`);
      await load();
    } catch (e) { setError(describeError(e)); } finally { setBusyId(null); }
  }

  return (
    <div className="card">
      <div className="row">
        <div style={{ flex: '1 1 280px', minWidth: 0 }}>
          <h3 style={{ marginBottom: 4 }}>Your symbols</h3>
          <p className="muted small" style={{ lineHeight: 1.55 }}>
            Used in the trade form and trading tools. Pip value is the value of
            one pip for one lot — it drives the automatic risk amount and PnL
            suggestion, so match it to your broker.
          </p>
        </div>
        <button type="button" className="btn btn-gold"
          onClick={() => setEditing({ item: null })}>
          Add symbol
        </button>
      </div>
      <ErrorBox message={error} onRetry={load} />
      {notice && <div className="alert alert-ok" role="status" style={{ marginTop: 12 }}>{notice}</div>}
      {symbols === null ? <Loading label="Loading trading symbols…" />
        : symbols.length ? (
          <div className="symbol-list" style={{ marginTop: 8 }}>
            {symbols.map((s, i) => (
              <div className={`symbol-row ${s.archived ? 'is-archived' : ''}`} key={s.id ?? s.name}>
                <span className="archived-content symbol-dimmed">
                <span className="symbol-order">
                  <button type="button" className="btn btn-ghost" aria-label={`Move ${s.name} up`}
                    disabled={i === 0} onClick={() => move(i, -1)}><Icon name="arrowUp" size={16} /></button>
                  <button type="button" className="btn btn-ghost" aria-label={`Move ${s.name} down`}
                    disabled={i === symbols.length - 1} onClick={() => move(i, 1)}><Icon name="arrowDown" size={16} /></button>
                </span>
                <div className="symbol-main">
                  <strong>{s.name}</strong>{' '}
                  {s.archived && <span className="badge badge-archived">Archived</span>}
                  <p className="muted small">{symbolSpecLabel(s)}</p>
                </div>
                </span>
                <span className="symbol-actions">
                  <button type="button" className="btn btn-ghost btn-sm"
                    onClick={() => setEditing({ item: s })}>Edit</button>
                  <button type="button" className="btn btn-ghost btn-sm" disabled={busyId === s.id}
                    onClick={() => toggleArchive(s)}>
                    {s.archived ? 'Unarchive' : 'Archive'}
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm"
                    onClick={() => setDeleting(s)}>Delete</button>
                </span>
              </div>
            ))}
          </div>
        ) : (
          <Empty icon="trading" title="No trading symbols yet"
            hint="Add your first symbol — for example XAUUSD with contract size 100, pip size 0.1 and pip value 10 USD — and it will appear in the trade form." />
        )}
      {editing && (
        <SymbolForm item={editing.item} nextSortOrder={(symbols || []).length}
          onClose={() => setEditing(null)}
          onSaved={async (name) => {
            setEditing(null);
            setNotice(editing.item ? `${name} updated.` : `${name} added to your symbols.`);
            await load();
          }} />
      )}
      {deleting && (
        <ConfirmDelete name={`the ${deleting.name} symbol`}
          note="Existing trades keep their instrument name; the symbol simply leaves your list and dropdowns. Archiving hides it without deleting."
          onCancel={() => setDeleting(null)}
          onConfirm={async () => {
            await api(`/trading/symbols/${deleting.id}`, { method: 'DELETE' });
            setDeleting(null);
            setNotice(`${deleting.name} deleted.`);
            await load();
          }} />
      )}
    </div>
  );
}

function SymbolForm({ item, nextSortOrder, onClose, onSaved }) {
  const [form, setForm] = useState(() => (item
    ? {
      name: item.name, contract_size: item.contract_size ?? '',
      pip_size: item.pip_size ?? '', pip_value: item.pip_value ?? '',
      digits: item.digits ?? '', currency: item.currency || 'USD',
      archived: Boolean(item.archived), sort_order: item.sort_order ?? 0,
    }
    : blankForm(nextSortOrder)));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e?.target ? e.target.value : e });
  const contract = parseNumber(form.contract_size);
  const pipSize = parseNumber(form.pip_size);
  const pipValue = parseNumber(form.pip_value);
  const impliedPipValue = contract > 0 && pipSize > 0 ? contract * pipSize : null;
  const pipValueDiffers = impliedPipValue !== null
    && Number.isFinite(pipValue)
    && Math.abs(pipValue - impliedPipValue) > Math.max(1e-9, impliedPipValue * 1e-9);

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    const name = form.name.trim().toUpperCase();
    if (!name) { setError('Enter a symbol name, for example XAUUSD.'); return; }
    if (!(contract > 0)) { setError('Contract size must be above zero — for example 100 for gold, 100000 for EURUSD.'); return; }
    if (!(pipSize > 0)) { setError('Pip size must be above zero — for example 0.1 for gold, 0.0001 for EURUSD.'); return; }
    if (!(pipValue > 0)) { setError('Pip value per lot must be above zero — for example 10 for XAUUSD and EURUSD.'); return; }
    const digits = parseNumber(form.digits);
    if (!Number.isFinite(digits) || digits < 0 || digits > 8) {
      setError('Digits must be a whole number from 0 to 8 — for example 2 for XAUUSD, 5 for EURUSD, 3 for USDJPY.');
      return;
    }
    if (!form.currency.trim()) { setError('Enter the currency the pip value is in, for example USD.'); return; }
    setBusy(true); setError('');
    try {
      const body = symbolPayload({ ...form, name });
      if (item?.id != null) await api(`/trading/symbols/${item.id}`, { method: 'PUT', body });
      else await api('/trading/symbols', { method: 'POST', body });
      await onSaved(name);
    } catch (err) { setError(describeError(err)); } finally { setBusy(false); }
  }

  return (
    <Modal title={item ? `Edit symbol — ${item.name}` : 'Add trading symbol'}
      wide onClose={onClose} dismissible={!busy}>
      <form onSubmit={submit}>
        <ErrorBox message={error} />
        <div className="form-grid symbol-form-grid">
          <Field label="Symbol name">
            <input required value={form.name} onChange={set('name')}
              placeholder="XAUUSD, EURUSD, GBPJPY…" autoCapitalize="characters" autoComplete="off" />
          </Field>
          <Field label="Currency (pip value currency)">
            <input required value={form.currency} list="symbol-currencies"
              onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase() })}
              placeholder="USD" maxLength={10} autoCapitalize="characters" autoComplete="off" />
            <datalist id="symbol-currencies">
              {CURRENCY_SUGGESTIONS.map((c) => <option key={c} value={c} />)}
            </datalist>
          </Field>
          <Field label="Contract size (per lot)">
            <NumericInput required min="0" value={form.contract_size}
              onChange={set('contract_size')} placeholder="e.g. 100 or 100000" />
          </Field>
          <Field label="Pip size">
            <NumericInput required min="0" value={form.pip_size}
              onChange={set('pip_size')} placeholder="e.g. 0.1 or 0.0001" />
          </Field>
          <Field label={`Pip value per lot (${form.currency || 'USD'})`}>
            <NumericInput required min="0" value={form.pip_value}
              onChange={set('pip_value')} placeholder="e.g. 10" />
            {impliedPipValue !== null && (
              <span className="muted small">
                Contract × pip size = {String(Math.round(impliedPipValue * 1e8) / 1e8)}.
                {pipValueDiffers && (
                  <> Your pip value differs — that is fine if your broker quotes it
                    differently (for example already converted to your account currency).{' '}
                    <button type="button" className="link-btn"
                      onClick={() => setForm({ ...form, pip_value: String(impliedPipValue) })}>
                      Use contract × pip size
                    </button></>
                )}
              </span>
            )}
          </Field>
          <Field label="Digits (price decimals)">
            <NumericInput integer required min="0" max="8" value={form.digits}
              onChange={set('digits')} placeholder="e.g. 2 or 5" />
            <span className="muted small">XAUUSD 2 · EURUSD 5 · USDJPY 3.</span>
          </Field>
          {item && (
            <label className="check-row field-span archived-check-row">
              <input type="checkbox" checked={Boolean(form.archived)}
                onChange={(e) => setForm({ ...form, archived: e.target.checked })} />
              Archived (hidden from dropdowns, kept for existing trades)
            </label>
          )}
        </div>
        <div className="form-actions">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>Cancel</button>
          <button className="btn btn-gold" disabled={busy}>
            {busy ? 'Saving…' : item ? 'Save symbol' : 'Add symbol'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
