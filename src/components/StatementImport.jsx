import React, {
  useEffect, useMemo, useRef, useState,
} from 'react';
import { api, asList, describeError } from '../api.js';
import {
  categoriesOf, idOrNull, subtypesOf, typeKeyOf,
} from '../financeTypes.js';
import { fmtDate, fmtMoney, fmtSignedMoney } from '../utils.js';
import {
  STATEMENT_BANKS, bankLabel, buildImportPayload, decodeStatementBytes,
  guessClassification, parseStatementCsv, parseStatementLines, reconcile,
} from '../lib/statement-import.js';
import {
  buildTransferPayload, detectTransferPairs, importStatementBatch,
  markBatchDuplicates, markRowsAgainstTransfers, pairDuplicatesExistingTransfer,
  resolvePairs, statementOwnIban, suggestAccountForFile, validateManualPair,
} from '../lib/statement-match.js';
import { ErrorBox, Field, Icon, Modal, Scrollable } from './ui.jsx';

/**
 * Bank statement import (v13.6.0, multi-file + internal transfers
 * v13.7.0): VR Bank / N26 / Revolut PDF + CSV. Several files can be
 * selected together; each file's bank is detected from its content
 * and matched to the user's corresponding account (name / IBAN /
 * currency hints, with the reason shown) — the user confirms or
 * corrects per file. Bookings that are a transfer between the user's
 * own accounts are detected across files: high-confidence pairs are
 * matched automatically, weaker pairs are only suggested and need
 * explicit confirmation. A matched pair becomes ONE Transfer record,
 * never income + expense. Nothing is created until the user reviews
 * the combined preview and confirms.
 */
export default function StatementImport({
  accounts, hierarchy, onClose, onImported,
}) {
  const [files, setFiles] = useState([]);
  const [rows, setRows] = useState([]);
  const [existing, setExisting] = useState({ transactions: [], transfers: [] });
  const [existingLoaded, setExistingLoaded] = useState(false);
  const [dedupeError, setDedupeError] = useState('');
  const [parsing, setParsing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');
  const [confirmAnyway, setConfirmAnyway] = useState(false);
  const [result, setResult] = useState(null);
  const [rejectedKeys, setRejectedKeys] = useState(() => new Set());
  const [acceptedKeys, setAcceptedKeys] = useState(() => new Set());
  const [manualPairs, setManualPairs] = useState([]);
  const [pairAccounts, setPairAccounts] = useState({});
  const [selectedForMatch, setSelectedForMatch] = useState([]);
  const [matchError, setMatchError] = useState('');
  const [fileFilter, setFileFilter] = useState('all');
  const [accountFilter, setAccountFilter] = useState('all');
  const [showFilter, setShowFilter] = useState('all');
  const fileSeq = useRef(0);

  const types = (hierarchy?.types || []).filter((t) => !t.archived);
  const accountsById = useMemo(
    () => new Map(accounts.map((a) => [String(a.id), a])), [accounts]);
  const accountOf = (id) => accountsById.get(String(id)) || null;

  const fetchAll = async (path) => {
    const all = [];
    for (let offset = 0; offset < 20000; offset += 2000) {
      // eslint-disable-next-line no-await-in-loop
      const page = asList(await api(`${path}?limit=2000&offset=${offset}`));
      all.push(...page);
      if (page.length < 2000) break;
    }
    return all;
  };

  /* Existing transactions + transfers, once, for dedupe. */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [transactions, transfers] = await Promise.all([
          fetchAll('/transactions'), fetchAll('/transfers'),
        ]);
        if (!cancelled) {
          setExisting({ transactions, transfers });
          setExistingLoaded(true);
        }
      } catch (e) {
        if (!cancelled) {
          setExistingLoaded(true);
          setDedupeError(`Existing transactions/transfers could not be loaded for the duplicate check (${describeError(e)}). Duplicates are not flagged.`);
        }
      }
    })();
    return () => { cancelled = true; };
  }, []);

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

  /**
   * Rebuild the flat row list from the parsed files, re-running
   * dedupe (across files, existing transactions and existing
   * transfers) while preserving the user's per-row choices
   * (include tick, Type/Subtype/Category, already-imported).
   */
  function rebuildRows(nextFiles, prevRows, existingData) {
    const prevById = new Map(prevRows.map((r) => [r.id, r]));
    const flat = [];
    for (const file of nextFiles) {
      if (!file.parsed) continue;
      const account = accountOf(file.accountId);
      file.parsed.rows.forEach((r, idx) => {
        const id = `${file.id}:${idx}`;
        const prev = prevById.get(id);
        flat.push({
          ...r,
          id,
          fileId: file.id,
          accountId: file.accountId || '',
          currency: r.currency || file.parsed.currency || account?.currency || 'EUR',
          include: prev ? prev.include : true,
          imported: prev ? prev.imported : false,
          type_id: prev?.type_id, subtype_id: prev?.subtype_id,
          category_id: prev?.category_id,
          userTouchedInclude: prev?.userTouchedInclude || false,
        });
      });
    }
    let marked = markBatchDuplicates(flat, existingData.transactions);
    marked = markRowsAgainstTransfers(marked, existingData.transfers);
    return marked.map((r) => {
      const prev = prevById.get(r.id);
      return {
        ...r,
        // A fresh duplicate flag excludes the row, unless the user
        // already explicitly ticked it back in.
        include: r.imported ? false
          : (r.userTouchedInclude ? r.include : !r.duplicate),
        ...(prev?.type_id !== undefined && prev?.type_id !== ''
          ? { type_id: prev.type_id, subtype_id: prev.subtype_id, category_id: prev.category_id }
          : resolveClassification(r)),
      };
    });
  }

  // Re-run dedupe once existing data arrives (files may parse first).
  useEffect(() => {
    if (existingLoaded && files.length) {
      setRows((prev) => rebuildRows(files, prev, existing));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [existingLoaded]);

  function parseFile(file, bankChoice) {
    const parsed = file.kind === 'pdf'
      ? parseStatementLines(file.source.lines, { bank: bankChoice })
      : parseStatementCsv(file.source.text, { bank: bankChoice });
    const ownIban = statementOwnIban(file.source.text
      || (file.source.lines || []).map((l) => l.text || l).join('\n'));
    const suggestion = suggestAccountForFile({
      bank: parsed.bank, currency: parsed.currency,
      ibanLast4: ownIban?.last4,
    }, accounts);
    return { parsed, suggestion };
  }

  async function onFiles(fileList) {
    const chosen = [...(fileList || [])];
    if (!chosen.length) return;
    setParsing(true); setError(''); setResult(null);
    const added = [];
    for (const file of chosen) {
      fileSeq.current += 1;
      const entry = {
        id: `f${fileSeq.current}`, name: file.name, kind: 'csv',
        source: null, accountId: '', accountTouched: false,
        bankChoice: 'auto', parsed: null, suggestion: null, error: '',
      };
      try {
        // eslint-disable-next-line no-await-in-loop
        const buffer = await file.arrayBuffer();
        const head = new Uint8Array(buffer.slice(0, 5));
        const isPdf = /\.pdf$/i.test(file.name)
          || file.type === 'application/pdf'
          || String.fromCharCode(...head) === '%PDF-';
        if (isPdf) {
          // pdf.js is a lazy chunk: only fetched for a PDF import.
          // eslint-disable-next-line no-await-in-loop
          const { extractPdfLines } = await import('../lib/statement-pdf.js');
          // eslint-disable-next-line no-await-in-loop
          const lines = await extractPdfLines(buffer);
          if (!lines.length) {
            throw new Error('No text could be read from this PDF. Scanned/image statements cannot be imported — please use the bank\'s text PDF or CSV export.');
          }
          entry.kind = 'pdf';
          entry.source = { lines };
        } else {
          entry.source = { text: decodeStatementBytes(buffer) };
        }
        const { parsed, suggestion } = parseFile(entry, 'auto');
        entry.parsed = parsed;
        entry.suggestion = suggestion;
        if (suggestion.accountId) entry.accountId = String(suggestion.accountId);
      } catch (e) {
        entry.error = describeError(e);
      }
      added.push(entry);
    }
    const nextFiles = [...files, ...added];
    setFiles(nextFiles);
    setRows((prev) => rebuildRows(nextFiles, prev, existing));
    setParsing(false);
  }

  function updateFile(fileId, patch, { reparse = false } = {}) {
    const nextFiles = files.map((f) => {
      if (f.id !== fileId) return f;
      const next = { ...f, ...patch };
      if (reparse && next.source) {
        const { parsed, suggestion } = parseFile(next, next.bankChoice);
        next.parsed = parsed;
        next.suggestion = suggestion;
        if (!next.accountTouched) {
          next.accountId = suggestion.accountId ? String(suggestion.accountId) : '';
        }
      }
      return next;
    });
    setFiles(nextFiles);
    setResult(null);
    // A reparse can change row meaning: drop that file's row choices.
    setRows((prev) => rebuildRows(
      nextFiles,
      reparse ? prev.filter((r) => r.fileId !== fileId) : prev,
      existing,
    ));
  }

  function removeFile(fileId) {
    const nextFiles = files.filter((f) => f.id !== fileId);
    setFiles(nextFiles);
    setRows((prev) => rebuildRows(
      nextFiles, prev.filter((r) => r.fileId !== fileId), existing));
    setManualPairs((prev) => prev.filter(
      (p) => !p.outId.startsWith(`${fileId}:`) && !p.inId.startsWith(`${fileId}:`)));
    setSelectedForMatch((prev) => prev.filter((id) => !id.startsWith(`${fileId}:`)));
  }

  const updateRow = (id, patch) => setRows((prev) => prev.map(
    (r) => (r.id === id ? { ...r, ...patch } : r)));

  const changeType = (id, typeId) => {
    const subs = subtypesOf(hierarchy, typeId).filter((s) => !s.archived);
    updateRow(id, { type_id: typeId, subtype_id: subs[0]?.id ?? '', category_id: '' });
  };

  /* Transfer detection over the whole batch. */
  const rowsById = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const activeManualPairs = manualPairs.filter((p) => {
    const out = rowsById.get(p.outId);
    const inn = rowsById.get(p.inId);
    return out && inn && out.include && inn.include && !out.imported && !inn.imported;
  });
  const detected = useMemo(
    () => detectTransferPairs(rows, accounts), [rows, accounts]);
  const { matched, suggested, possible } = useMemo(
    () => resolvePairs(detected, {
      rejectedKeys, acceptedKeys, manualPairs: activeManualPairs,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [detected, rejectedKeys, acceptedKeys, manualPairs, rows]);
  const matchedRowIds = useMemo(
    () => new Set(matched.flatMap((p) => [p.outId, p.inId])), [matched]);
  const suggestedRowIds = useMemo(
    () => new Set([...suggested, ...possible].flatMap((p) => [p.outId, p.inId])),
    [suggested, possible]);
  const duplicateTransferPairs = matched.filter((p) => pairDuplicatesExistingTransfer(
    p, rowsById.get(p.outId), rowsById.get(p.inId), existing.transfers));

  const unmatchedIncluded = rows.filter(
    (r) => r.include && !r.imported && !matchedRowIds.has(r.id));
  const filesMissingAccount = files.filter(
    (f) => f.parsed && !f.accountId && f.parsed.rows.length);
  const reconByFile = useMemo(() => new Map(files.map((f) => [
    f.id,
    f.parsed
      ? reconcile(rows.filter((r) => r.fileId === f.id),
        f.parsed.openingCents, f.parsed.closingCents)
      : null,
  ])), [files, rows]);
  const anyReconMismatch = [...reconByFile.values()]
    .some((r) => r && r.matches === false);
  const anyCurrencyMismatch = files.some((f) => f.parsed?.currency
    && f.accountId && accountOf(f.accountId)
    && f.parsed.currency !== accountOf(f.accountId).currency);
  const needsConfirm = Boolean(anyReconMismatch || anyCurrencyMismatch
    || dedupeError || duplicateTransferPairs.length);
  const importCount = unmatchedIncluded.length + matched.length;
  const pairAccountClash = matched.some((pair) => {
    const override = pairAccounts[pair.key] || {};
    const fromId = override.fromAccountId ?? rowsById.get(pair.outId)?.accountId;
    const toId = override.toAccountId ?? rowsById.get(pair.inId)?.accountId;
    return String(fromId) === String(toId);
  });
  const canImport = Boolean(importCount && !importing && !parsing
    && !filesMissingAccount.length && !pairAccountClash
    && (!needsConfirm || confirmAnyway));

  const visibleRows = rows.filter((r) => {
    if (fileFilter !== 'all' && r.fileId !== fileFilter) return false;
    if (accountFilter !== 'all' && String(r.accountId) !== accountFilter) return false;
    if (showFilter === 'matched' && !matchedRowIds.has(r.id)) return false;
    if (showFilter === 'suggested' && !suggestedRowIds.has(r.id)) return false;
    if (showFilter === 'unmatched' && (matchedRowIds.has(r.id) || suggestedRowIds.has(r.id))) return false;
    if (showFilter === 'duplicates' && !r.duplicate) return false;
    return true;
  }).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

  function toggleMatchSelection(id) {
    setMatchError('');
    setSelectedForMatch((prev) => (prev.includes(id)
      ? prev.filter((x) => x !== id)
      : [...prev.slice(-1), id]));
  }

  function matchSelected() {
    const [a, b] = selectedForMatch.map((id) => rowsById.get(id));
    const { ok, error: err, pair } = validateManualPair(a, b);
    if (!ok) { setMatchError(err); return; }
    setManualPairs((prev) => [...prev.filter(
      (p) => p.outId !== pair.outId && p.inId !== pair.inId
        && p.outId !== pair.inId && p.inId !== pair.outId), pair]);
    setRejectedKeys((prev) => {
      const next = new Set(prev);
      next.delete(pair.key);
      return next;
    });
    setSelectedForMatch([]);
    setMatchError('');
  }

  function unmatchPair(pair) {
    if (pair.level === 'manual') {
      setManualPairs((prev) => prev.filter((p) => p.key !== pair.key));
    } else {
      setRejectedKeys((prev) => new Set(prev).add(pair.key));
      setAcceptedKeys((prev) => {
        const next = new Set(prev);
        next.delete(pair.key);
        return next;
      });
    }
  }

  async function doImport() {
    if (!canImport) return;
    setImporting(true); setError('');
    const fileNames = Object.fromEntries(files.map((f) => [f.id, f.name]));
    const prepared = [
      ...matched.map((pair) => {
        const outRow = rowsById.get(pair.outId);
        const inRow = rowsById.get(pair.inId);
        const override = pairAccounts[pair.key] || {};
        return {
          kind: 'transfer', pair, row: outRow, rows: [outRow, inRow],
          payload: buildTransferPayload(pair, outRow, inRow, {
            accountsById,
            fromAccountId: override.fromAccountId,
            toAccountId: override.toAccountId,
            fileNames,
          }),
        };
      }),
      ...unmatchedIncluded.map((row) => {
        const file = files.find((f) => f.id === row.fileId);
        const type = types.find((t) => String(t.id) === String(row.type_id));
        return {
          kind: 'transaction', row, rows: [row],
          payload: buildImportPayload(row, {
            account: accountOf(row.accountId),
            bank: file?.parsed?.bank || 'generic',
            fileName: file?.name,
            typeId: idOrNull(row.type_id), subtypeId: idOrNull(row.subtype_id),
            categoryId: row.category_id
              ? (Number(row.category_id) || row.category_id) : null,
            typeKey: typeKeyOf(type),
          }),
        };
      }),
    ];
    const outcome = await importStatementBatch(prepared, {
      createTransaction: (payload) => api('/transactions', { method: 'POST', body: payload }),
      createTransfer: (payload) => api('/transfers', { method: 'POST', body: payload }),
    });
    const createdRowIds = new Set(
      outcome.created.flatMap((c) => c.rows.map((r) => r.id)));
    setRows((prev) => prev.map((r) => (createdRowIds.has(r.id)
      ? { ...r, imported: true, include: false } : r)));
    // Created transfers must count as existing for any retry.
    if (outcome.created.some((c) => c.kind === 'transfer')) {
      try {
        const transfers = await fetchAll('/transfers');
        setExisting((prev) => ({ ...prev, transfers }));
      } catch { /* imported rows stay marked; dedupe refresh is best-effort */ }
    }
    setResult(outcome);
    setImporting(false);
    if (outcome.created.length) {
      const txCount = outcome.created.filter((c) => c.kind === 'transaction').length;
      const trCount = outcome.created.filter((c) => c.kind === 'transfer').length;
      onImported?.(
        `Imported ${txCount} transaction${txCount === 1 ? '' : 's'}`
        + (trCount ? ` and ${trCount} internal transfer${trCount === 1 ? '' : 's'}` : '')
        + ' from bank statements.');
    }
  }

  const money = (cents, currency) => fmtMoney(cents / 100, currency || 'EUR');
  const pairRowLabel = (row) => (row
    ? `${fmtDate(row.date)} · ${accountOf(row.accountId)?.name || 'account'} · `
      + `${fmtSignedMoney(Math.abs(row.signedCents) / 100, row.currency, row.signedCents >= 0 ? 'receive' : 'payment')} · ${row.description}`
    : '');

  const renderPair = (pair, { confirmable = false } = {}) => {
    const outRow = rowsById.get(pair.outId);
    const inRow = rowsById.get(pair.inId);
    if (!outRow || !inRow) return null;
    const override = pairAccounts[pair.key] || {};
    const fromId = override.fromAccountId ?? outRow.accountId;
    const toId = override.toAccountId ?? inRow.accountId;
    const isDuplicateTransfer = duplicateTransferPairs.some((p) => p.key === pair.key);
    return (
      <li key={pair.key} className="statement-pair">
        <div className="statement-pair-head">
          <strong>
            {accountOf(fromId)?.name || 'Account'} → {accountOf(toId)?.name || 'Account'}
          </strong>
          <span className={`badge ${pair.level === 'high' || pair.level === 'manual' ? 'badge-receive' : 'badge-pending'}`}>
            {pair.level === 'manual' ? 'Matched by you'
              : `${pair.level === 'high' ? 'Internal transfer' : pair.level === 'medium' ? 'Suggested transfer' : 'Possible transfer'} · ${pair.score}/100`}
          </span>
          {isDuplicateTransfer && (
            <span className="badge badge-pending">Already recorded as a transfer</span>
          )}
        </div>
        <div className="muted small">{pairRowLabel(outRow)}</div>
        <div className="muted small">{pairRowLabel(inRow)}</div>
        <div className="muted small">Why: {pair.reasons.join('; ')}.</div>
        {!confirmable && (
          <div className="statement-pair-accounts">
            <label>
              From
              <select value={fromId} aria-label="Transfer from account"
                onChange={(e) => setPairAccounts((prev) => ({
                  ...prev,
                  [pair.key]: { fromAccountId: e.target.value, toAccountId: toId },
                }))}>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>{a.name} ({a.currency})</option>
                ))}
              </select>
            </label>
            <button type="button" className="btn btn-ghost btn-sm"
              onClick={() => setPairAccounts((prev) => ({
                ...prev,
                [pair.key]: { fromAccountId: toId, toAccountId: fromId },
              }))}>
              Swap direction
            </button>
            <label>
              To
              <select value={toId} aria-label="Transfer to account"
                onChange={(e) => setPairAccounts((prev) => ({
                  ...prev,
                  [pair.key]: { fromAccountId: fromId, toAccountId: e.target.value },
                }))}>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>{a.name} ({a.currency})</option>
                ))}
              </select>
            </label>
            {String(fromId) === String(toId) && (
              <span className="neg small">Choose two different accounts.</span>
            )}
          </div>
        )}
        <div className="row statement-pair-actions">
          {confirmable ? (
            <>
              <button type="button" className="btn btn-ghost btn-sm"
                onClick={() => setAcceptedKeys((prev) => new Set(prev).add(pair.key))}>
                Yes, this is a transfer between my accounts
              </button>
              <button type="button" className="btn btn-ghost btn-sm"
                onClick={() => unmatchPair(pair)}>
                No, keep as income/expense
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-ghost btn-sm"
              onClick={() => unmatchPair(pair)}>
              Unmatch — import as income/expense instead
            </button>
          )}
        </div>
      </li>
    );
  };

  const duplicateCount = rows.filter((r) => r.duplicate && !r.imported).length;

  return (
    <Modal title="Import bank statements" onClose={onClose} wide dismissible={!importing && !parsing}>
      <p className="muted">
        Select one or several VR Bank, N26 or Revolut statements (PDF or
        CSV) together. Each file is matched to your account, and transfers
        between your own accounts are detected across the files — they
        become one Transfer, not income and expense. Nothing is saved
        until you review the preview and confirm. Amounts that cannot be
        read exactly are listed as errors, never guessed.
      </p>
      <div className="statement-import-controls">
        <Field label="Statement files (PDF or CSV, several allowed)">
          <input type="file" multiple accept=".pdf,.csv,application/pdf,text/csv"
            aria-label="Statement files"
            onChange={(e) => { onFiles(e.target.files); e.target.value = ''; }} />
        </Field>
      </div>
      {!accounts.length && (
        <p className="alert alert-warn">Add an account first, then import a statement into it.</p>
      )}
      {parsing && <p className="muted" role="status">Reading statements…</p>}
      <ErrorBox message={error} />
      {dedupeError && <p className="alert alert-warn" role="alert">{dedupeError}</p>}

      {files.map((file) => {
        const recon = reconByFile.get(file.id);
        const fileRows = rows.filter((r) => r.fileId === file.id);
        const account = accountOf(file.accountId);
        const currency = account?.currency || file.parsed?.currency || 'EUR';
        const currencyMismatch = Boolean(file.parsed?.currency && account
          && file.parsed.currency !== account.currency);
        return (
          <section key={file.id} className="statement-file-card">
            <div className="statement-file-head">
              <strong>{file.name}</strong>
              {file.parsed && (
                <span className="badge badge-transfer">
                  Detected: {bankLabel(file.parsed.detectedBank)}
                </span>
              )}
              {file.suggestion?.accountId && !file.accountTouched && (
                <span className="badge badge-receive">
                  Account auto-matched ({file.suggestion.confidence} confidence)
                </span>
              )}
              {file.suggestion?.ambiguous && !file.accountId && (
                <span className="badge badge-pending">Account ambiguous — please choose</span>
              )}
              <span className="spacer" />
              <button type="button" className="btn btn-ghost btn-sm"
                onClick={() => removeFile(file.id)} disabled={importing}>
                Remove file
              </button>
            </div>
            {file.error && <p className="alert alert-error" role="alert">{file.error}</p>}
            {file.parsed && (
              <>
                <div className="statement-file-controls">
                  <Field label="Account (required)">
                    <select value={file.accountId}
                      aria-label={`Account for ${file.name}`}
                      onChange={(e) => updateFile(file.id, {
                        accountId: e.target.value, accountTouched: true,
                      })}>
                      <option value="">Choose account</option>
                      {accounts.map((a) => (
                        <option key={a.id} value={a.id}>{a.name} ({a.currency})</option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Bank">
                    <select value={file.bankChoice}
                      aria-label={`Bank format for ${file.name}`}
                      onChange={(e) => updateFile(file.id,
                        { bankChoice: e.target.value }, { reparse: true })}>
                      {STATEMENT_BANKS.map((b) => (
                        <option key={b.id} value={b.id}>{b.label}</option>
                      ))}
                    </select>
                  </Field>
                </div>
                {file.suggestion && (
                  <p className="muted small">
                    {file.accountTouched
                      ? `Auto-match suggestion was: ${file.suggestion.reason}`
                      : file.suggestion.reason}
                  </p>
                )}
                <p className="muted small">
                  {fileRows.length} booking{fileRows.length === 1 ? '' : 's'} read
                  {file.parsed.bank !== file.parsed.detectedBank
                    ? ` · reading as ${bankLabel(file.parsed.bank)}` : ''}
                  {fileRows.some((r) => r.duplicate)
                    ? ` · ${fileRows.filter((r) => r.duplicate).length} duplicate(s) excluded` : ''}
                  {file.parsed.errors.length
                    ? ` · ${file.parsed.errors.length} row error(s)` : ''}
                  {file.parsed.excluded?.length
                    ? ` · ${file.parsed.excluded.length} pending excluded` : ''}
                </p>
                {!file.accountId && fileRows.length > 0 && (
                  <p className="alert alert-warn">
                    Choose the account for this file — duplicates and
                    transfers are then checked against it, and import stays
                    disabled until every file has an account.
                  </p>
                )}
                {currencyMismatch && (
                  <p className="alert alert-warn" role="alert">
                    This statement is in {file.parsed.currency}, but the chosen
                    account is {account.currency}. Imported amounts would be
                    recorded as {account.currency} unchanged.
                  </p>
                )}
                {recon && (recon.openingCents !== null || recon.closingCents !== null) && (
                  <div className={`alert ${recon.matches === false ? 'alert-error' : 'alert-info'}`}
                    role={recon.matches === false ? 'alert' : undefined}>
                    <strong>Reconciliation — {file.name}</strong>
                    <div className="statement-recon">
                      <span>Opening balance: {recon.openingCents !== null ? money(recon.openingCents, currency) : 'not printed'}</span>
                      <span>Statement bookings: {fmtSignedMoney(recon.sumCents / 100, currency, recon.sumCents >= 0 ? 'receive' : 'payment')}</span>
                      <span>Expected closing: {recon.expectedClosingCents !== null ? money(recon.expectedClosingCents, currency) : '—'}</span>
                      <span>Printed closing balance: {recon.closingCents !== null ? money(recon.closingCents, currency) : 'not printed'}</span>
                      {recon.differenceCents !== null && (
                        <span className={recon.matches ? 'pos' : 'neg'}>
                          Difference: {money(recon.differenceCents, currency)}
                          {recon.matches ? ' — statement reconciles exactly.'
                            : ' — the statement does not reconcile. A booking may be missing or misread; check the row errors below.'}
                        </span>
                      )}
                    </div>
                  </div>
                )}
                {file.parsed.excluded?.length > 0 && (
                  <div className="alert alert-info">
                    <strong>{file.parsed.excluded.length} pending booking(s) excluded</strong>
                    {' '}— pending bookings are not imported; import them from
                    a later statement once they are completed.
                    <ul className="statement-errors">
                      {file.parsed.excluded.map((e, i) => (
                        <li key={i}>Line {e.line}: {e.message}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {file.parsed.errors.length > 0 && (
                  <div className="alert alert-warn">
                    <strong>{file.parsed.errors.length} row(s) could not be read and will not be imported:</strong>
                    <ul className="statement-errors">
                      {file.parsed.errors.map((e, i) => (
                        <li key={i}>Line {e.line}: {e.message}
                          {e.raw && <div className="muted small">{e.raw}</div>}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            )}
          </section>
        );
      })}

      {rows.length > 0 && !parsing && (
        <>
          <h3>Combined preview</h3>
          <p className="muted small">
            {rows.length} booking(s) from {files.filter((f) => f.parsed).length} file(s)
            {duplicateCount ? ` · ${duplicateCount} duplicate(s) excluded` : ''}
            {' · '}{matched.length} internal transfer(s) matched
            {suggested.length ? ` · ${suggested.length} suggested` : ''}
            {possible.length ? ` · ${possible.length} possible` : ''}
            {' · '}{unmatchedIncluded.length} income/expense booking(s) selected
          </p>

          {matched.length > 0 && (
            <div className="alert alert-info">
              <strong>{matched.length} transfer(s) between your own accounts</strong>
              {' '}— each pair becomes ONE Transfer record, not income +
              expense. Unmatch any pair that is wrong.
              <ul className="statement-pairs">
                {matched.map((pair) => renderPair(pair))}
              </ul>
            </div>
          )}
          {(suggested.length > 0 || possible.length > 0) && (
            <div className="alert alert-warn">
              <strong>Possible transfers — your confirmation needed</strong>
              {' '}These pairs could be transfers between your accounts, but
              the evidence is not strong enough to decide automatically
              (for example salary and rent of the same amount). They stay
              income/expense unless you confirm them.
              <ul className="statement-pairs">
                {[...suggested, ...possible].map(
                  (pair) => renderPair(pair, { confirmable: true }))}
              </ul>
            </div>
          )}

          <div className="statement-filters">
            <Field label="File">
              <select value={fileFilter} aria-label="Filter by file"
                onChange={(e) => setFileFilter(e.target.value)}>
                <option value="all">All files</option>
                {files.filter((f) => f.parsed).map((f) => (
                  <option key={f.id} value={f.id}>{f.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Account">
              <select value={accountFilter} aria-label="Filter by account"
                onChange={(e) => setAccountFilter(e.target.value)}>
                <option value="all">All accounts</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>{a.name} ({a.currency})</option>
                ))}
              </select>
            </Field>
            <Field label="Show">
              <select value={showFilter} aria-label="Filter bookings"
                onChange={(e) => setShowFilter(e.target.value)}>
                <option value="all">All bookings</option>
                <option value="matched">Matched transfers</option>
                <option value="suggested">Suggested / possible transfers</option>
                <option value="unmatched">Income / expense only</option>
                <option value="duplicates">Duplicates</option>
              </select>
            </Field>
          </div>

          <div className="row statement-import-select">
            <button type="button" className="btn btn-ghost btn-sm"
              onClick={() => setRows((prev) => prev.map((r) => (
                r.imported ? r : { ...r, include: !r.duplicate, userTouchedInclude: false })))}>
              Select all (except duplicates)
            </button>
            <button type="button" className="btn btn-ghost btn-sm"
              onClick={() => setRows((prev) => prev.map((r) => (
                { ...r, include: false, userTouchedInclude: true })))}>
              Select none
            </button>
            <button type="button" className="btn btn-ghost btn-sm"
              disabled={selectedForMatch.length !== 2}
              onClick={matchSelected}>
              Match selected two as transfer ({selectedForMatch.length}/2)
            </button>
            {selectedForMatch.length > 0 && (
              <button type="button" className="btn btn-ghost btn-sm"
                onClick={() => setSelectedForMatch([])}>
                Clear match selection
              </button>
            )}
          </div>
          <p className="muted small">
            To match two bookings by hand, tick “Select to match” on one
            money-out and one money-in booking, then use the button above.
          </p>
          {matchError && <p className="alert alert-warn" role="alert">{matchError}</p>}

          <Scrollable innerClassName="table-wrap" label="Statement preview">
            <table className="statement-preview">
              <thead>
                <tr>
                  <th aria-label="Include" /><th>Date</th><th>Description</th>
                  <th>File / Account</th><th>Amount</th><th>Direction</th>
                  <th>Type</th><th>Subtype</th><th>Category</th><th>Match</th>
                </tr>
              </thead>
              <tbody>
                {visibleRows.map((row) => {
                  const file = files.find((f) => f.id === row.fileId);
                  const type = types.find((t) => String(t.id) === String(row.type_id));
                  const subs = subtypesOf(hierarchy, row.type_id)
                    .filter((s) => !s.archived || String(s.id) === String(row.subtype_id));
                  const subtype = subs.find((s) => String(s.id) === String(row.subtype_id));
                  const cats = categoriesOf(hierarchy, type, subtype)
                    .filter((c) => !c.archived || String(c.id) === String(row.category_id));
                  const direction = row.signedCents >= 0 ? 'receive' : 'payment';
                  const isMatched = matchedRowIds.has(row.id);
                  const isSuggested = suggestedRowIds.has(row.id);
                  return (
                    <tr key={row.id}
                      className={row.duplicate && !row.imported ? 'statement-duplicate' : ''}>
                      <td>
                        <input type="checkbox" checked={Boolean(row.include)}
                          disabled={row.imported}
                          aria-label={`Include ${row.description}`}
                          onChange={(e) => updateRow(row.id, {
                            include: e.target.checked, userTouchedInclude: true,
                          })} />
                      </td>
                      <td className="date-cell">{fmtDate(row.date)}</td>
                      <td>
                        <strong>{row.description}</strong>
                        {row.duplicate && !row.imported && (
                          <div><span className="badge badge-pending">
                            Duplicate{row.duplicate === 'existing'
                              ? ' — already in this account'
                              : row.duplicate === 'existing-transfer'
                                ? ' — already recorded as a transfer'
                                : ' — repeated in the selected files'}
                          </span></div>
                        )}
                        {isMatched && !row.imported && (
                          <div><span className="badge badge-transfer">
                            Internal transfer — one Transfer record
                          </span></div>
                        )}
                        {isSuggested && !row.imported && (
                          <div><span className="badge badge-pending">
                            Possible transfer — confirm above
                          </span></div>
                        )}
                        {row.imported && (
                          <div><span className="badge badge-receive">Imported</span></div>
                        )}
                        {row.feeCents > 0 && (
                          <div className="muted small">
                            Includes bank fee {money(row.feeCents, row.currency)}
                          </div>
                        )}
                      </td>
                      <td className="muted small">
                        {file?.name}
                        <div>{accountOf(row.accountId)?.name || 'No account chosen'}</div>
                      </td>
                      <td className={direction === 'receive' ? 'pos' : 'neg'}>
                        <strong>{fmtSignedMoney(Math.abs(row.signedCents) / 100, row.currency, direction)}</strong>
                      </td>
                      <td>
                        <span className={`badge badge-${direction}`}>
                          {direction === 'receive' ? 'Receive (+)' : 'Payment (−)'}
                        </span>
                      </td>
                      <td>
                        {isMatched ? (
                          <span className="badge badge-transfer">Transfer</span>
                        ) : (
                          <select value={row.type_id} disabled={row.imported}
                            aria-label="Type"
                            onChange={(e) => changeType(row.id, e.target.value)}>
                            {types.map((t) => (
                              <option key={t.id} value={t.id}>{t.name}</option>
                            ))}
                          </select>
                        )}
                      </td>
                      <td>
                        {!isMatched && (
                          <select value={row.subtype_id} disabled={row.imported}
                            aria-label="Subtype"
                            onChange={(e) => updateRow(row.id, {
                              subtype_id: e.target.value, category_id: '',
                            })}>
                            {subs.map((s) => (
                              <option key={s.id} value={s.id}>{s.name}</option>
                            ))}
                          </select>
                        )}
                      </td>
                      <td>
                        {!isMatched && (
                          <select value={row.category_id} disabled={row.imported}
                            aria-label="Category"
                            onChange={(e) => updateRow(row.id, { category_id: e.target.value })}>
                            <option value="">No category</option>
                            {cats.map((c) => (
                              <option key={c.id} value={c.id}>{c.name}</option>
                            ))}
                          </select>
                        )}
                      </td>
                      <td>
                        {!row.imported && !isMatched && (
                          <label className="statement-match-select">
                            <input type="checkbox"
                              checked={selectedForMatch.includes(row.id)}
                              aria-label={`Select ${row.description} to match manually`}
                              onChange={() => toggleMatchSelection(row.id)} />
                            Select to match
                          </label>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Scrollable>
          {!visibleRows.length && (
            <p className="muted">No bookings match the current filter.</p>
          )}
        </>
      )}

      {result && (
        <div className={`alert ${result.failed.length ? 'alert-warn' : 'alert-ok'}`} role="status">
          <strong>
            Imported {result.created.filter((c) => c.kind === 'transaction').length} transaction(s)
            {' '}and {result.created.filter((c) => c.kind === 'transfer').length} internal transfer(s).
          </strong>
          {result.failed.length > 0 && (
            <>
              <div>{result.failed.length} item(s) failed and were not imported — they stay selected above so you can retry:</div>
              <ul className="statement-errors">
                {result.failed.map((f, i) => (
                  <li key={i}>
                    {f.kind === 'transfer' ? 'Transfer' : 'Transaction'} ·{' '}
                    {fmtDate(f.row.date)} · {f.row.description}: {f.message}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {needsConfirm && importCount > 0 && (
        <label className="statement-confirm">
          <input type="checkbox" checked={confirmAnyway}
            onChange={(e) => setConfirmAnyway(e.target.checked)} />
          <span>
            I have checked the warning above and want to import anyway.
            {duplicateTransferPairs.length > 0
              && ' This includes a transfer that is already recorded.'}
          </span>
        </label>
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
            : `Import ${unmatchedIncluded.length} transaction${unmatchedIncluded.length === 1 ? '' : 's'}`
              + (matched.length ? ` + ${matched.length} transfer${matched.length === 1 ? '' : 's'}` : '')}
        </button>
      </div>
    </Modal>
  );
}
