import React, { useEffect, useMemo, useState } from 'react';
import { api, asList, describeError } from '../api.js';
import { browserTimezone, countLabel, fmtDateTime, fmtMoney, fmtNum } from '../utils.js';
import { accountLabel, statusLabel } from '../tradingMeta.js';
import { decodeStatementBytes } from '../lib/statement-import.js';
import {
  IMPORT_FIELDS, REQUIRED_FIELDS, dayOrder, findDuplicates, readTradeFile, readTrades,
} from '../lib/trade-import.js';
import { normalizeSymbolName } from '../lib/compute.js';
import { userText } from '../lib/userText.js';
import { ErrorBox, Field, Icon, Modal, Scrollable, toneOf } from './ui.jsx';

const FORMATS = {
  ctrader: 'cTrader history', metatrader: 'MetaTrader report', finjournal: 'FinJournal OS export',
};
/** MetaTrader servers: UTC+2 in winter, UTC+3 in summer. */
const SERVER_ZONE = 'Europe/Athens';
const SHOWN = 100;
const net = (t) => (Number(t.profit_loss) || 0) + (Number(t.commission) || 0) + (Number(t.swap) || 0);

/**
 * v14.25.0: trades from a file. The file is read on this device, every
 * trade is shown first and nothing is saved before Import is pressed.
 */
export default function TradeImport({ accounts, symbols, user, onClose, onImported }) {
  const active = accounts.filter((a) => !a.archived);
  const ownZone = user?.timezone || browserTimezone() || 'Europe/Berlin';
  const [accountId, setAccountId] = useState(active.length === 1 ? String(active[0].id) : '');
  const [file, setFile] = useState(null);
  const [columns, setColumns] = useState({});
  const [zone, setZone] = useState(ownZone);
  const [order, setOrder] = useState('dmy');
  const [existing, setExisting] = useState(null);
  const [changed, setChanged] = useState({}); // row index -> ticked by hand
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const account = active.find((a) => String(a.id) === accountId) || null;

  // Duplicates must be exact: every trade, never from the cache.
  useEffect(() => {
    let live = true;
    api('/trades?limit=all', { cache: false })
      .then((rows) => { if (live) setExisting(asList(rows)); })
      .catch((e) => { if (live) setError(describeError(e)); });
    return () => { live = false; };
  }, []);

  async function choose(picked) {
    setError(''); setFile(null); setChanged({}); setAll(false);
    if (!picked) return;
    try {
      if (picked.size > 15 * 1024 * 1024) throw new Error('This file is too large (more than 15 MB).');
      const bytes = new Uint8Array(await picked.arrayBuffer());
      if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
        throw new Error('This is an Excel file. Open it and save it as CSV, then choose the CSV file.');
      }
      const read = readTradeFile(decodeStatementBytes(bytes));
      if (!read) throw new Error('No table of trades was found in this file.');
      if (read.format === 'deals') {
        throw new Error('This file lists single deals, not whole trades. Export the “Positions” of your history instead.');
      }
      setColumns(read.columns);
      setZone(read.hints.offset || (read.format === 'metatrader' ? SERVER_ZONE : ownZone));
      setFile({ ...read, name: picked.name });
    } catch (e) { setError(describeError(e)); }
  }

  const missing = file ? REQUIRED_FIELDS.filter((f) => columns[f] === undefined)
    .concat(columns.opened_at === undefined && columns.closed_at === undefined ? ['opened_at'] : []) : [];
  const dates = useMemo(() => (file ? dayOrder(file.rows.slice(file.headerIndex + 1)
    .flatMap((row) => [row.cells[columns.opened_at], row.cells[columns.closed_at]])) : null),
  [file, columns.opened_at, columns.closed_at]);
  useEffect(() => { if (dates) setOrder(dates.order); }, [dates]);
  const slashDates = file && [columns.opened_at, columns.closed_at].some((i) => i !== undefined
    && file.rows.slice(file.headerIndex + 1).some((row) => /^\s*\d{1,2}\/\d{1,2}\//.test(row.cells[i] || '')));

  const read = useMemo(() => {
    if (!file || missing.length) return null;
    const sizes = new Map(symbols.map((s) => [normalizeSymbolName(s.name), Number(s.contract_size)]));
    return readTrades(file, {
      columns, zone, order, currency: file.hints.currency || account?.currency || 'USD',
      contractSizeOf: (name) => sizes.get(normalizeSymbolName(name)),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, columns, zone, order, account?.currency, symbols, missing.length]);
  const doubled = useMemo(() => (read && existing
    ? findDuplicates(read.trades.map((r) => r.trade), existing
      .filter((t) => !t.trading_account_id || !accountId || String(t.trading_account_id) === accountId))
    : []), [read, existing, accountId]);
  const rows = (read?.trades || []).map((row, i) => ({
    ...row, index: i, doubled: Boolean(doubled[i]), on: changed[i] ?? !doubled[i],
  }));
  const chosen = rows.filter((r) => r.on);
  const doubledCount = rows.filter((r) => r.doubled).length;
  const totals = chosen.reduce((map, { trade }) => (trade.status === 'closed'
    ? map.set(trade.currency, (map.get(trade.currency) || 0) + net(trade)) : map), new Map());
  const noTime = rows.filter((r) => r.noOpenTime).length;
  const setAllRows = (on) => setChanged(Object.fromEntries(rows
    .map((r) => [r.index, on && !r.doubled])));

  async function save() {
    if (busy || !account || !chosen.length) return;
    setBusy(true); setError('');
    try {
      const res = await api('/trades/import', { method: 'POST', body: {
        trading_account_id: account.id,
        trades: chosen.map((r) => ({ ...r.trade, allow_duplicate: r.doubled })),
      } });
      setResult({ ...res, failed: (res.failed || []).map((f) => ({ ...f, line: chosen[f.index]?.line })) });
      await onImported?.();
    } catch (e) { setError(describeError(e)); } finally { setBusy(false); }
  }
  async function undo() {
    if (busy) return;
    setBusy(true); setError('');
    try {
      const res = await api('/trades/import/undo', { method: 'POST', body: { ids: result.ids } });
      setResult({ undone: res.deleted });
      await onImported?.();
    } catch (e) { setError(describeError(e)); } finally { setBusy(false); }
  }

  if (result) {
    return (
      <Modal key="result" title="Import trades" onClose={onClose} dismissible={!busy}>
        <ErrorBox message={error} />
        <div className="alert alert-ok" role="status">
          <strong>{result.undone !== undefined
            ? `${countLabel(result.undone, 'imported trade')} removed again.`
            : `${countLabel(result.imported, 'trade')} imported into ${userText(accountLabel(account))}.`}</strong>
        </div>
        {result.skipped > 0 && (
          <p className="muted small">{`${countLabel(result.skipped, 'trade')} left out: already in your journal.`}</p>
        )}
        {result.failed?.length > 0 && (
          <div className="alert alert-warn" style={{ marginTop: 12 }}>
            <strong>{`${countLabel(result.failed.length, 'row')} could not be saved:`}</strong>
            <ul className="statement-errors">{result.failed.map((f) => (
              <li key={f.index}><span>{`Line ${f.line}`}</span>: <span>{f.message}</span></li>
            ))}</ul>
          </div>
        )}
        <div className="form-actions">
          {result.ids?.length > 0 && (
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={undo}>
              {busy ? 'Working…' : 'Undo this import'}
            </button>
          )}
          <button type="button" className="btn btn-gold" disabled={busy} onClick={onClose}>Done</button>
        </div>
      </Modal>
    );
  }

  const shown = all ? rows : rows.slice(0, SHOWN);
  return (
    <Modal key="choose" title="Import trades" wide onClose={onClose} dismissible={!busy}>
      <p className="muted small" style={{ marginBottom: 16, lineHeight: 1.55 }}>
        Choose the history file of your trading platform: cTrader (CSV), MetaTrader 4 or 5
        (report as HTML or CSV), or a trades CSV of this app. You see every trade first;
        nothing is saved before you press Import.
      </p>
      <ErrorBox message={error} />
      {!active.length && (
        <p className="alert alert-info">Add a trading account first (Trading → Accounts); every imported trade belongs to one.</p>
      )}
      <div className="form-grid">
        <Field label="Import into">
          <select required value={accountId} disabled={busy} onChange={(e) => { setAccountId(e.target.value); setChanged({}); }}>
            <option value="">Choose trading account</option>
            {active.map((a) => <option key={a.id} value={a.id}>{`${userText(accountLabel(a))} (${a.currency})`}</option>)}
          </select>
        </Field>
        <Field label="History file (CSV or HTML)">
          <input type="file" accept=".csv,.txt,.htm,.html,text/csv,text/plain,text/html,text/comma-separated-values,application/vnd.ms-excel"
            aria-label="History file" disabled={busy} onChange={(e) => choose(e.target.files?.[0])} />
        </Field>
        {file && (
          <Field label="Time zone of the file">
            <select value={zone} disabled={busy} onChange={(e) => { setZone(e.target.value); setChanged({}); }}>
              {file.hints.offset && <option value={file.hints.offset}>{`As written in the file (UTC${file.hints.offset})`}</option>}
              <option value={ownZone}>{`My time zone (${ownZone})`}</option>
              <option value={SERVER_ZONE}>MetaTrader server time (UTC+2, summer UTC+3)</option>
              <option value="+0">UTC</option>
            </select>
          </Field>
        )}
        {slashDates && !dates?.certain && (
          <Field label="Dates in the file">
            <select value={order} disabled={busy} onChange={(e) => { setOrder(e.target.value); setChanged({}); }}>
              <option value="dmy">Day / month / year</option>
              <option value="mdy">Month / day / year</option>
            </select>
          </Field>
        )}
      </div>

      {file && (
        <details className="trade-import-columns" open={missing.length > 0 ? true : undefined} style={{ marginTop: 16 }}>
          <summary>{missing.length ? 'Choose the missing columns' : 'Columns of the file'}
            {FORMATS[file.format] && <> · <span className="badge">{FORMATS[file.format]}</span></>}</summary>
          <div className="form-grid" style={{ marginTop: 12 }}>
            {IMPORT_FIELDS.map(({ key, label }) => (
              <Field key={key} label={missing.includes(key) ? `${label} (needed)` : label}>
                <select value={columns[key] ?? ''} disabled={busy}
                  onChange={(e) => {
                    const next = { ...columns };
                    if (e.target.value === '') delete next[key]; else next[key] = Number(e.target.value);
                    setColumns(next); setChanged({});
                  }}>
                  <option value="">—</option>
                  {file.header.map((name, i) => <option key={i} value={i}>{userText(name || String(i + 1))}</option>)}
                </select>
              </Field>
            ))}
          </div>
        </details>
      )}

      {read && (
        <>
          <div className="alert alert-info" role="status" style={{ marginTop: 16 }}>
            <strong>{`${countLabel(rows.length, 'trade')} found · ${chosen.length} selected`}</strong>
            {doubledCount > 0 && <div>{`${countLabel(doubledCount, 'trade')} already in your journal — not selected.`}</div>}
            {[...totals].map(([currency, total]) => (
              <div key={currency}>Result of the selected trades: <strong className={toneOf(total)}>{fmtMoney(total, currency)}</strong></div>
            ))}
            {account && totals.size > 0 && [...totals.keys()].every((c) => c === account.currency) && (
              <div>Account balance: <strong dir="ltr" className="nowrap" style={{ display: 'inline-block' }}>{fmtMoney(account.balance, account.currency)} → {fmtMoney(Number(account.balance) + [...totals.values()][0], account.currency)}</strong></div>
            )}
            {account && [...totals.keys()].some((c) => c !== account.currency) && (
              <div>The file is not in the currency of this account — check that you chose the right account.</div>
            )}
            {read.money > 0 && <div>{`${countLabel(read.money, 'deposit or withdrawal', 'deposits or withdrawals')} in the file not imported — record them with “Transfer money” in the account.`}</div>}
            {noTime > 0 && <div>The file has no opening time; the closing time is used for both.</div>}
          </div>
          {read.errors.length > 0 && (
            <div className="alert alert-warn">
              <strong>{`${countLabel(read.errors.length, 'row')} could not be read and will not be imported:`}</strong>
              <ul className="statement-errors">{read.errors.slice(0, 50).map((e) => (
                <li key={e.line}><span>{`Line ${e.line}`}</span>: <span>{e.message}</span>
                  <div className="muted small" data-no-translate>{e.raw}</div></li>
              ))}</ul>
            </div>
          )}
          {rows.length > 0 && (
            <>
              <div className="row statement-import-select">
                <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setAllRows(true)}>Select all (except duplicates)</button>
                <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setAllRows(false)}>Select none</button>
              </div>
              <Scrollable innerClassName="table-wrap card-table-wrap" label="Trades in the file">
                <table className="card-table trade-import-table">
                  <thead><tr><th aria-label="Include" /><th>Opened</th><th>Instrument</th><th>Direction</th><th>Lots</th><th>Entry → exit</th><th className="amount-cell">Result</th></tr></thead>
                  <tbody>{shown.map((r) => (
                    <tr key={r.index} className={r.doubled ? 'statement-duplicate' : ''}>
                      <td data-label="Include"><input type="checkbox" checked={r.on} disabled={busy}
                        aria-label={`Include ${r.trade.instrument}`}
                        onChange={(e) => setChanged({ ...changed, [r.index]: e.target.checked })} /></td>
                      <td className="date-cell" data-label="Opened">{fmtDateTime(r.trade.opened_at)}</td>
                      <td data-label="Instrument"><strong data-no-translate>{r.trade.instrument}</strong>
                        {r.doubled && <div><span className="badge badge-pending">Already in your journal</span></div>}
                        {r.trade.status !== 'closed' && <div><span className={`badge badge-${r.trade.status}`}>{statusLabel(r.trade.status)}</span></div>}</td>
                      <td data-label="Direction"><span className={`badge badge-${r.trade.direction}`}>{r.trade.direction === 'buy' ? 'Buy' : 'Sell'}</span></td>
                      <td data-label="Lots">{fmtNum(r.trade.lot_size, 2)}</td>
                      <td data-label="Entry → exit"><span dir="ltr" data-no-translate>{r.trade.entry_price}{r.trade.exit_price ? ` → ${r.trade.exit_price}` : ''}</span></td>
                      <td className={`amount-cell ${toneOf(net(r.trade))}`} data-label="Result">
                        <strong>{r.trade.status === 'closed' ? fmtMoney(net(r.trade), r.trade.currency) : '—'}</strong></td>
                    </tr>
                  ))}</tbody>
                </table>
              </Scrollable>
              {rows.length > shown.length && (
                <button type="button" className="btn btn-ghost btn-sm" style={{ marginTop: 12 }} onClick={() => setAll(true)}>
                  {`Show all ${rows.length} trades`}
                </button>
              )}
            </>
          )}
        </>
      )}

      <div className="form-actions">
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn-gold" onClick={save}
          disabled={busy || !account || !chosen.length || !existing}>
          <Icon name="upload" size={16} />{busy ? 'Importing…' : `Import ${countLabel(chosen.length, 'trade')}`}
        </button>
      </div>
    </Modal>
  );
}
