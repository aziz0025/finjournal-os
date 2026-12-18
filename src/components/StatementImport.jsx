import React, { useMemo, useRef, useState } from 'react';
import { api, asList, describeError } from '../api.js';
import {
  categoriesOf, idOrNull, subtypesOf, typeKeyOf,
} from '../financeTypes.js';
import { fmtDate, fmtMoney, fmtSignedMoney } from '../utils.js';
import {
  STATEMENT_BANKS, bankLabel, buildImportPayload, decodeStatementBytes,
  guessClassification, importStatementRows, markDuplicates,
  parseStatementCsv, parseStatementLines, reconcile,
} from '../lib/statement-import.js';
import { ErrorBox, Field, Icon, Modal, Scrollable } from './ui.jsx';

/**
 * Bank statement import (v13.6.0): VR Bank / N26 / Revolut PDF + CSV.
 * Nothing is created until the user reviews the preview and confirms.
 * The account must be chosen explicitly — there is no silent default.
 */
export default function StatementImport({
  accounts, hierarchy, onClose, onImported,
}) {
  const [accountId, setAccountId] = useState('');
  const [bankChoice, setBankChoice] = useState('auto');
  const [fileName, setFileName] = useState('');
  const [parsed, setParsed] = useState(null);
  const [rows, setRows] = useState([]);
  const [parsing, setParsing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');
  const [dedupeError, setDedupeError] = useState('');
  const [confirmAnyway, setConfirmAnyway] = useState(false);
  const [result, setResult] = useState(null);
  const sourceRef = useRef(null); // { kind: 'csv'|'pdf', text?, lines? }

  const account = accounts.find((a) => String(a.id) === String(accountId)) || null;
  const currency = account?.currency || parsed?.currency || 'EUR';
  const types = (hierarchy?.types || []).filter((t) => !t.archived);

  const resolveClassification = (row) => {
    const guess = guessClassification(row.description, row.signedCents);
    const type = types.find((t) => typeKeyOf(t) === guess.typeKey)
      || types.find((t) => typeKeyOf(t) === (row.signedCents >= 0 ? 'income' : 'expenses'))
      || types[0];
    const subs = subtypesOf(hierarchy, type?.id).filter((s) => !s.archived);
    const subtype = subs.find((s) => (s.slug || s.key || '') === guess.subtypeKey)
      || subs.find((s) => String(s.name || '').toLowerCase() === guess.subtypeKey)
      || subs[0];
    const cats = categoriesOf(hierarchy, type, subtype).filter((c) => !c.archived);
    const category = guess.categoryName
      ? cats.find((c) => String(c.name).toLowerCase() === guess.categoryName.toLowerCase())
      : null;
    return {
      type_id: type?.id ?? '', subtype_id: subtype?.id ?? '',
      category_id: category?.id ?? '',
    };
  };

  async function fetchExisting(id) {
    const all = [];
    for (let offset = 0; offset < 20000; offset += 2000) {
      // eslint-disable-next-line no-await-in-loop
      const page = asList(await api(
        `/transactions?limit=2000&offset=${offset}&account_id=${encodeURIComponent(id)}`));
      all.push(...page);
      if (page.length < 2000) break;
    }
    return all;
  }

  async function applyParsed(next, forAccountId) {
    setParsed(next);
    setResult(null);
    setConfirmAnyway(false);
    let marked = next.rows.map((r) => ({ ...r, duplicate: null, include: true }));
    setDedupeError('');
    if (forAccountId) {
      try {
        const existing = await fetchExisting(forAccountId);
        marked = markDuplicates(next.rows, existing, forAccountId);
      } catch (e) {
        setDedupeError(`Existing transactions could not be loaded for the duplicate check (${describeError(e)}). Duplicates are not flagged.`);
      }
    }
    setRows(marked.map((r) => ({ ...r, ...resolveClassification(r), imported: false })));
  }

  async function parseSource(source, bank, forAccountId) {
    const next = source.kind === 'pdf'
      ? parseStatementLines(source.lines, { bank })
      : parseStatementCsv(source.text, { bank });
    await applyParsed(next, forAccountId);
  }

  async function onFile(file) {
    if (!file) return;
    setParsing(true); setError(''); setResult(null);
    setFileName(file.name);
    try {
      const buffer = await file.arrayBuffer();
      const head = new Uint8Array(buffer.slice(0, 5));
      const isPdf = /\.pdf$/i.test(file.name)
        || file.type === 'application/pdf'
        || String.fromCharCode(...head) === '%PDF-';
      let source;
      if (isPdf) {
        // pdf.js is a lazy chunk: only fetched for a PDF import.
        const { extractPdfLines } = await import('../lib/statement-pdf.js');
        const lines = await extractPdfLines(buffer);
        if (!lines.length) {
          throw new Error('No text could be read from this PDF. Scanned/image statements cannot be imported — please use the bank\'s text PDF or CSV export.');
        }
        source = { kind: 'pdf', lines };
      } else {
        source = { kind: 'csv', text: decodeStatementBytes(buffer) };
      }
      sourceRef.current = source;
      await parseSource(source, bankChoice, accountId);
    } catch (e) {
      setParsed(null); setRows([]);
      setError(describeError(e));
    } finally { setParsing(false); }
  }

  async function onAccountChange(id) {
    setAccountId(id);
    if (parsed && sourceRef.current) {
      setParsing(true);
      try { await parseSource(sourceRef.current, bankChoice, id); }
      finally { setParsing(false); }
    }
  }

  async function onBankChange(bank) {
    setBankChoice(bank);
    if (sourceRef.current) {
      setParsing(true);
      try { await parseSource(sourceRef.current, bank, accountId); }
      finally { setParsing(false); }
    }
  }

  const updateRow = (idx, patch) => setRows((prev) => prev.map(
    (r, i) => (i === idx ? { ...r, ...patch } : r)));

  const changeType = (idx, typeId) => {
    const subs = subtypesOf(hierarchy, typeId).filter((s) => !s.archived);
    updateRow(idx, { type_id: typeId, subtype_id: subs[0]?.id ?? '', category_id: '' });
  };

  const included = rows.filter((r) => r.include && !r.imported);
  const duplicateCount = rows.filter((r) => r.duplicate).length;
  const recon = useMemo(
    () => (parsed ? reconcile(rows, parsed.openingCents, parsed.closingCents) : null),
    [parsed, rows]);
  const currencyMismatch = Boolean(parsed?.currency && account
    && parsed.currency !== account.currency);
  const needsConfirm = Boolean((recon && recon.matches === false)
    || currencyMismatch || dedupeError);
  const canImport = Boolean(account && included.length && !importing && !parsing
    && (!needsConfirm || confirmAnyway));

  async function doImport() {
    if (!canImport) return;
    setImporting(true); setError('');
    const prepared = included.map((row) => {
      const type = types.find((t) => String(t.id) === String(row.type_id));
      return {
        row,
        payload: buildImportPayload(row, {
          account, bank: parsed.bank, fileName,
          typeId: idOrNull(row.type_id), subtypeId: idOrNull(row.subtype_id),
          categoryId: row.category_id ? (Number(row.category_id) || row.category_id) : null,
          typeKey: typeKeyOf(type),
        }),
      };
    });
    const outcome = await importStatementRows(prepared, (payload) => api('/transactions', {
      method: 'POST', body: payload,
    }));
    const createdRows = new Set(outcome.created.map((c) => c.row));
    setRows((prev) => prev.map((r) => (createdRows.has(r)
      ? { ...r, imported: true, include: false } : r)));
    setResult(outcome);
    setImporting(false);
    if (outcome.created.length) onImported?.(outcome.created.length);
  }

  const money = (cents) => fmtMoney(cents / 100, currency);

  return (
    <Modal title="Import bank statement" onClose={onClose} wide dismissible={!importing && !parsing}>
      <p className="muted">
        Import a VR Bank, N26 or Revolut statement as PDF or CSV.
        Nothing is saved until you review the preview below and confirm.
        Amounts that cannot be read exactly are listed as errors, never guessed.
      </p>
      <div className="statement-import-controls">
        <Field label="Account (required)">
          <select value={accountId} onChange={(e) => onAccountChange(e.target.value)}
            aria-label="Account for imported transactions">
            <option value="">Choose account</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>{a.name} ({a.currency})</option>
            ))}
          </select>
        </Field>
        <Field label="Bank">
          <select value={bankChoice} onChange={(e) => onBankChange(e.target.value)}
            aria-label="Bank format">
            {STATEMENT_BANKS.map((b) => (
              <option key={b.id} value={b.id}>{b.label}</option>
            ))}
          </select>
        </Field>
        <Field label="Statement file (PDF or CSV)">
          <input type="file" accept=".pdf,.csv,application/pdf,text/csv"
            aria-label="Statement file"
            onChange={(e) => onFile(e.target.files?.[0])} />
        </Field>
      </div>
      {!accounts.length && (
        <p className="alert alert-warn">Add an account first, then import a statement into it.</p>
      )}
      {parsing && <p className="muted" role="status">Reading statement…</p>}
      <ErrorBox message={error} />
      {dedupeError && <p className="alert alert-warn" role="alert">{dedupeError}</p>}

      {parsed && !parsing && (
        <>
          <p className="muted small">
            {fileName} · detected: {bankLabel(parsed.detectedBank)}
            {parsed.bank !== parsed.detectedBank
              ? ` · reading as: ${bankLabel(parsed.bank)}` : ''}
            {' · '}{rows.length} booking{rows.length === 1 ? '' : 's'} read
            {duplicateCount ? ` · ${duplicateCount} duplicate${duplicateCount === 1 ? '' : 's'} excluded` : ''}
            {parsed.errors.length ? ` · ${parsed.errors.length} row error${parsed.errors.length === 1 ? '' : 's'}` : ''}
            {parsed.excluded?.length ? ` · ${parsed.excluded.length} pending excluded` : ''}
          </p>
          {!account && (
            <p className="alert alert-warn">
              Choose the account above — duplicates are then checked against
              that account, and import stays disabled until you choose.
            </p>
          )}
          {currencyMismatch && (
            <p className="alert alert-warn" role="alert">
              This statement is in {parsed.currency}, but the chosen account
              is {account.currency}. Imported amounts would be recorded as{' '}
              {account.currency} unchanged.
            </p>
          )}

          {recon && (recon.openingCents !== null || recon.closingCents !== null) && (
            <div className={`alert ${recon.matches === false ? 'alert-error' : 'alert-info'}`}
              role={recon.matches === false ? 'alert' : undefined}>
              <strong>Reconciliation</strong>
              <div className="statement-recon">
                <span>Opening balance: {recon.openingCents !== null ? money(recon.openingCents) : 'not printed'}</span>
                <span>Statement bookings: {fmtSignedMoney(recon.sumCents / 100, currency, recon.sumCents >= 0 ? 'receive' : 'payment')}</span>
                <span>Expected closing: {recon.expectedClosingCents !== null ? money(recon.expectedClosingCents) : '—'}</span>
                <span>Printed closing balance: {recon.closingCents !== null ? money(recon.closingCents) : 'not printed'}</span>
                {recon.differenceCents !== null && (
                  <span className={recon.matches ? 'pos' : 'neg'}>
                    Difference: {money(recon.differenceCents)}
                    {recon.matches ? ' — statement reconciles exactly.'
                      : ' — the statement does not reconcile. A booking may be missing or misread; check the row errors below.'}
                  </span>
                )}
                <span className="muted">
                  Selected for import: {included.length} booking{included.length === 1 ? '' : 's'}
                  {' '}({fmtSignedMoney(recon.includedCents / 100, currency, recon.includedCents >= 0 ? 'receive' : 'payment')})
                </span>
              </div>
            </div>
          )}

          {parsed.excluded?.length > 0 && (
            <div className="alert alert-info">
              <strong>{parsed.excluded.length} pending booking{parsed.excluded.length === 1 ? '' : 's'} excluded</strong>
              {' '}— pending bookings are not imported; import them from a
              later statement once they are completed.
              <ul className="statement-errors">
                {parsed.excluded.map((e, i) => (
                  <li key={i}>Line {e.line}: {e.message}</li>
                ))}
              </ul>
            </div>
          )}

          {parsed.errors.length > 0 && (
            <div className="alert alert-warn">
              <strong>{parsed.errors.length} row{parsed.errors.length === 1 ? '' : 's'} could not be read and will not be imported:</strong>
              <ul className="statement-errors">
                {parsed.errors.map((e, i) => (
                  <li key={i}>Line {e.line}: {e.message}
                    {e.raw && <div className="muted small">{e.raw}</div>}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {rows.length > 0 && (
            <>
              <div className="row statement-import-select">
                <button type="button" className="btn btn-ghost btn-sm"
                  onClick={() => setRows((prev) => prev.map((r) => (
                    r.imported ? r : { ...r, include: !r.duplicate })))}>
                  Select all (except duplicates)
                </button>
                <button type="button" className="btn btn-ghost btn-sm"
                  onClick={() => setRows((prev) => prev.map((r) => ({ ...r, include: false })))}>
                  Select none
                </button>
              </div>
              <Scrollable innerClassName="table-wrap" label="Statement preview">
                <table className="statement-preview">
                  <thead>
                    <tr>
                      <th aria-label="Include" /><th>Date</th><th>Description</th>
                      <th>Amount</th><th>Direction</th>
                      <th>Type</th><th>Subtype</th><th>Category</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, idx) => {
                      const type = types.find((t) => String(t.id) === String(row.type_id));
                      const subs = subtypesOf(hierarchy, row.type_id)
                        .filter((s) => !s.archived || String(s.id) === String(row.subtype_id));
                      const subtype = subs.find((s) => String(s.id) === String(row.subtype_id));
                      const cats = categoriesOf(hierarchy, type, subtype)
                        .filter((c) => !c.archived || String(c.id) === String(row.category_id));
                      const direction = row.signedCents >= 0 ? 'receive' : 'payment';
                      return (
                        <tr key={`${row.line}-${idx}`}
                          className={row.duplicate && !row.imported ? 'statement-duplicate' : ''}>
                          <td>
                            <input type="checkbox" checked={Boolean(row.include)}
                              disabled={row.imported}
                              aria-label={`Include ${row.description}`}
                              onChange={(e) => updateRow(idx, { include: e.target.checked })} />
                          </td>
                          <td className="date-cell">{fmtDate(row.date)}</td>
                          <td>
                            <strong>{row.description}</strong>
                            {row.duplicate && !row.imported && (
                              <div><span className="badge badge-pending">
                                Duplicate{row.duplicate === 'existing'
                                  ? ' — already in this account' : ' — repeated in this file'}
                              </span></div>
                            )}
                            {row.imported && (
                              <div><span className="badge badge-receive">Imported</span></div>
                            )}
                            {row.feeCents > 0 && (
                              <div className="muted small">
                                Includes bank fee {money(row.feeCents)}
                              </div>
                            )}
                          </td>
                          <td className={direction === 'receive' ? 'pos' : 'neg'}>
                            <strong>{fmtSignedMoney(Math.abs(row.signedCents) / 100, currency, direction)}</strong>
                          </td>
                          <td>
                            <span className={`badge badge-${direction}`}>
                              {direction === 'receive' ? 'Receive (+)' : 'Payment (−)'}
                            </span>
                          </td>
                          <td>
                            <select value={row.type_id} disabled={row.imported}
                              aria-label="Type"
                              onChange={(e) => changeType(idx, e.target.value)}>
                              {types.map((t) => (
                                <option key={t.id} value={t.id}>{t.name}</option>
                              ))}
                            </select>
                          </td>
                          <td>
                            <select value={row.subtype_id} disabled={row.imported}
                              aria-label="Subtype"
                              onChange={(e) => updateRow(idx, {
                                subtype_id: e.target.value, category_id: '',
                              })}>
                              {subs.map((s) => (
                                <option key={s.id} value={s.id}>{s.name}</option>
                              ))}
                            </select>
                          </td>
                          <td>
                            <select value={row.category_id} disabled={row.imported}
                              aria-label="Category"
                              onChange={(e) => updateRow(idx, { category_id: e.target.value })}>
                              <option value="">No category</option>
                              {cats.map((c) => (
                                <option key={c.id} value={c.id}>{c.name}</option>
                              ))}
                            </select>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </Scrollable>
            </>
          )}

          {result && (
            <div className={`alert ${result.failed.length ? 'alert-warn' : 'alert-ok'}`} role="status">
              <strong>
                Imported {result.created.length} transaction{result.created.length === 1 ? '' : 's'}
                {account ? ` into ${account.name}` : ''}.
              </strong>
              {result.failed.length > 0 && (
                <>
                  <div>{result.failed.length} row{result.failed.length === 1 ? '' : 's'} failed and {result.failed.length === 1 ? 'was' : 'were'} not imported — they stay selected above so you can retry:</div>
                  <ul className="statement-errors">
                    {result.failed.map((f, i) => (
                      <li key={i}>{fmtDate(f.row.date)} · {f.row.description}: {f.message}</li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}

          {needsConfirm && included.length > 0 && (
            <label className="statement-confirm">
              <input type="checkbox" checked={confirmAnyway}
                onChange={(e) => setConfirmAnyway(e.target.checked)} />
              <span>
                I have checked the warning above and want to import anyway.
              </span>
            </label>
          )}
        </>
      )}

      <div className="form-actions">
        <button type="button" className="btn btn-ghost" onClick={onClose}
          disabled={importing}>
          {result?.created.length ? 'Done' : 'Cancel'}
        </button>
        <button type="button" className="btn btn-gold" onClick={doImport}
          disabled={!canImport}>
          <Icon name="upload" size={16} />
          {importing ? 'Importing…'
            : `Import ${included.length} transaction${included.length === 1 ? '' : 's'}`}
        </button>
      </div>
    </Modal>
  );
}
