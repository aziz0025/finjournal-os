import React, { useMemo, useRef, useState } from 'react';
import { api, asList, describeError } from '../api.js';
import {
  categoriesOf, idOrNull, subtypeKeyOf, subtypesOf, typeColor, typeKeyOf,
} from '../financeTypes.js';
import { fmtDate, fmtMoney, fmtSignedMoney } from '../utils.js';
import {
  STATEMENT_BANKS, accountBankMismatch, bankLabel, bankShortLabel,
  buildImportPayload, buildTransferImportPayload, decodeStatementBytes,
  guessClassification, importStatementRows, markDuplicates,
  markDuplicatesByMappedAccount, markTransferDuplicates,
  parseStatementCsv, parseStatementLines, reconcile, robotBankGroups,
  suggestAccountForBank,
} from '../lib/statement-import.js';
import { ErrorBox, Field, Icon, Modal, Scrollable } from './ui.jsx';

const foldName = (v) => String(v || '').trim().toLowerCase()
  .replace(/[^a-z0-9]+/g, '');
const ROBOT_TYPE_KEYS = {
  income: 'income', expenses: 'expenses', expense: 'expenses',
  saving: 'saving', savings: 'saving', debt: 'debt', transfer: 'transfer',
};

/**
 * Bank statement import (v13.6.0): VR Bank / N26 / Revolut PDF + CSV.
 * FinJournal Bank Tool robot CSVs (v13.7.2): transactions.csv is
 * split by bank with one account selector per bank, transfers.csv
 * maps from/to banks to accounts and creates real transfers.
 * Nothing is created until the user reviews the preview and confirms.
 * The account must be chosen explicitly — there is no silent default
 * (robot banks are only pre-selected when an account name clearly
 * matches that bank, and a clearly wrong-bank account blocks import).
 */
export default function StatementImport({
  accounts, hierarchy, onClose, onImported,
}) {
  const [accountId, setAccountId] = useState('');
  const [bankChoice, setBankChoice] = useState('auto');
  const [fileName, setFileName] = useState('');
  const [parsed, setParsed] = useState(null);
  const [rows, setRows] = useState([]);
  const [bankMapping, setBankMapping] = useState({}); // robot tx: bankId -> accountId
  const [transferMapping, setTransferMapping] = useState({}); // 'from:bankId'/'to:bankId' -> accountId
  const [parsing, setParsing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');
  const [dedupeError, setDedupeError] = useState('');
  const [confirmAnyway, setConfirmAnyway] = useState(false);
  const [result, setResult] = useState(null);
  const sourceRef = useRef(null); // { kind: 'csv'|'pdf', text?, lines? }
  const existingTxRef = useRef({}); // accountId -> existing transactions
  const existingTransfersRef = useRef(null);

  const account = accounts.find((a) => String(a.id) === String(accountId)) || null;
  const accountById = (id) => accounts.find((a) => String(a.id) === String(id)) || null;
  const currency = account?.currency || parsed?.currency || 'EUR';
  const types = (hierarchy?.types || []).filter((t) => !t.archived);
  const robotKind = parsed?.robot?.kind || null;
  const isRobotTx = robotKind === 'transactions';
  const isRobotTransfers = robotKind === 'transfers';
  const isRobot = isRobotTx || isRobotTransfers;

  const resolveClassification = (row) => {
    const guess = guessClassification(row.description, row.signedCents);
    // Robot rows carry Type/Subtype/Category names from the file:
    // resolve those first; the description guess is only a fallback
    // for a name the hierarchy does not know.
    if (row.typeName || row.classification?.typeName) {
      const typeName = row.typeName || row.classification.typeName;
      const subtypeName = row.subtypeName || row.classification?.subtypeName || '';
      const categoryName = row.categoryName || row.classification?.categoryName || '';
      const wantedKey = ROBOT_TYPE_KEYS[foldName(typeName)];
      const type = types.find((t) => wantedKey && typeKeyOf(t) === wantedKey)
        || types.find((t) => foldName(t.name) === foldName(typeName));
      if (type) {
        const subs = subtypesOf(hierarchy, type.id).filter((s) => !s.archived);
        let subtype = subs.find((s) => foldName(s.name) === foldName(subtypeName))
          || subs.find((s) => subtypeKeyOf(s) === subtypeName.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-'));
        if (!subtype) {
          subtype = (guess.typeKey === typeKeyOf(type)
            ? subs.find((s) => subtypeKeyOf(s) === guess.subtypeKey
              || foldName(s.name) === foldName(guess.subtypeKey))
            : null) || subs[0];
        }
        const cats = categoriesOf(hierarchy, type, subtype).filter((c) => !c.archived);
        let category = categoryName
          ? cats.find((c) => foldName(c.name) === foldName(categoryName))
          : null;
        if (!category && !categoryName && guess.categoryName
          && guess.typeKey === typeKeyOf(type)) {
          category = cats.find(
            (c) => foldName(c.name) === foldName(guess.categoryName));
        }
        return {
          type_id: type.id ?? '', subtype_id: subtype?.id ?? '',
          category_id: category?.id ?? '',
        };
      }
    }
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
      // Duplicate detection must be exact: never from the page cache.
      const page = asList(await api(
        `/transactions?limit=2000&offset=${offset}&account_id=${encodeURIComponent(id)}`,
        { cache: false }));
      all.push(...page);
      if (page.length < 2000) break;
    }
    return all;
  }

  async function fetchExistingTransfers() {
    const all = [];
    for (let offset = 0; offset < 20000; offset += 2000) {
      // eslint-disable-next-line no-await-in-loop
      const page = asList(await api(`/transfers?limit=2000&offset=${offset}`,
        { cache: false }));
      all.push(...page);
      if (page.length < 2000) break;
    }
    return all;
  }

  async function ensureExistingTx(ids) {
    const wanted = [...new Set(ids.filter(Boolean).map(String))]
      .filter((id) => !existingTxRef.current[id]);
    await Promise.all(wanted.map(async (id) => {
      existingTxRef.current[id] = await fetchExisting(id);
    }));
  }

  const suggestMapping = (groups) => {
    const mapping = {};
    for (const g of groups) {
      const suggested = suggestAccountForBank(accounts, g.bankId, g.hints);
      if (suggested) mapping[g.bankId] = String(suggested.id);
    }
    return mapping;
  };

  const transferSideGroups = (list, side) => {
    const groups = new Map();
    for (const row of list) {
      const bankId = side === 'from' ? row.fromBankId : row.toBankId;
      const hint = side === 'from' ? row.fromAccountHint : row.toAccountHint;
      if (!groups.has(bankId)) {
        groups.set(bankId, {
          bankId, bankLabel: bankShortLabel(bankId), rows: [], hints: [],
        });
      }
      const g = groups.get(bankId);
      g.rows.push(row);
      if (hint && !g.hints.includes(hint)) g.hints.push(hint);
    }
    return [...groups.values()].map((g) => ({
      ...g,
      count: g.rows.length,
      includedCount: g.rows.filter((r) => r.include !== false && !r.imported).length,
    }));
  };

  const withTransferAccountIds = (list, mapping) => list.map((row) => ({
    ...row,
    fromAccountId: mapping[`from:${row.fromBankId}`] || '',
    toAccountId: mapping[`to:${row.toBankId}`] || '',
  }));

  async function applyParsed(next, forAccountId) {
    setParsed(next);
    setResult(null);
    setConfirmAnyway(false);
    setDedupeError('');
    existingTxRef.current = {};
    existingTransfersRef.current = null;

    if (next.robot?.kind === 'transactions') {
      const mapping = suggestMapping(robotBankGroups(next.rows));
      setBankMapping(mapping);
      setTransferMapping({});
      let marked = next.rows.map((r) => ({ ...r, duplicate: null, include: true }));
      const mappedIds = Object.values(mapping);
      if (mappedIds.length) {
        try {
          await ensureExistingTx(mappedIds);
          marked = markDuplicatesByMappedAccount(
            next.rows, existingTxRef.current, mapping);
        } catch (e) {
          setDedupeError(`Existing transactions could not be loaded for the duplicate check (${describeError(e)}). Duplicates are not flagged.`);
        }
      }
      setRows(marked.map((r) => ({ ...r, ...resolveClassification(r), imported: false })));
      return;
    }

    if (next.robot?.kind === 'transfers') {
      const mapping = {};
      for (const side of ['from', 'to']) {
        for (const g of transferSideGroups(next.rows, side)) {
          const suggested = suggestAccountForBank(accounts, g.bankId, g.hints);
          if (suggested) mapping[`${side}:${g.bankId}`] = String(suggested.id);
        }
      }
      setTransferMapping(mapping);
      setBankMapping({});
      let marked = withTransferAccountIds(next.rows, mapping)
        .map((r) => ({ ...r, duplicate: null, include: true }));
      try {
        existingTransfersRef.current = await fetchExistingTransfers();
        marked = markTransferDuplicates(marked, existingTransfersRef.current);
      } catch (e) {
        setDedupeError(`Existing transfers could not be loaded for the duplicate check (${describeError(e)}). Duplicates are not flagged.`);
      }
      setRows(marked.map((r) => ({ ...r, imported: false })));
      return;
    }

    setBankMapping({});
    setTransferMapping({});
    let marked = next.rows.map((r) => ({ ...r, duplicate: null, include: true }));
    if (forAccountId) {
      try {
        const existing = await fetchExisting(forAccountId);
        existingTxRef.current[String(forAccountId)] = existing;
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
    if (parsed && !isRobot && sourceRef.current) {
      setParsing(true);
      try { await parseSource(sourceRef.current, bankChoice, id); }
      finally { setParsing(false); }
    }
  }

  async function onBankChange(bank) {
    setBankChoice(bank);
    if (sourceRef.current && !isRobot) {
      setParsing(true);
      try { await parseSource(sourceRef.current, bank, accountId); }
      finally { setParsing(false); }
    }
  }

  async function onBankMappingChange(bankId, id) {
    const mapping = { ...bankMapping, [bankId]: id };
    if (!id) delete mapping[bankId];
    setBankMapping(mapping);
    setConfirmAnyway(false);
    if (id) {
      try {
        await ensureExistingTx([id]);
        setDedupeError('');
      } catch (e) {
        setDedupeError(`Existing transactions could not be loaded for the duplicate check (${describeError(e)}). Duplicates are not flagged.`);
        return;
      }
    }
    setRows((prev) => {
      const marked = markDuplicatesByMappedAccount(prev, existingTxRef.current, mapping);
      return prev.map((row, i) => (row.bankId === bankId && !row.imported
        ? { ...row, duplicate: marked[i].duplicate, include: marked[i].include }
        : row));
    });
  }

  async function onTransferMappingChange(side, bankId, id) {
    const mapping = { ...transferMapping, [`${side}:${bankId}`]: id };
    if (!id) delete mapping[`${side}:${bankId}`];
    setTransferMapping(mapping);
    setConfirmAnyway(false);
    if (!existingTransfersRef.current) {
      try {
        existingTransfersRef.current = await fetchExistingTransfers();
        setDedupeError('');
      } catch (e) {
        setDedupeError(`Existing transfers could not be loaded for the duplicate check (${describeError(e)}). Duplicates are not flagged.`);
      }
    }
    setRows((prev) => {
      const withIds = withTransferAccountIds(prev, mapping);
      const marked = existingTransfersRef.current
        ? markTransferDuplicates(withIds, existingTransfersRef.current)
        : withIds;
      return prev.map((row, i) => {
        const affected = side === 'from'
          ? row.fromBankId === bankId : row.toBankId === bankId;
        return {
          ...row,
          fromAccountId: withIds[i].fromAccountId,
          toAccountId: withIds[i].toAccountId,
          ...(affected && !row.imported
            ? { duplicate: marked[i].duplicate, include: marked[i].include }
            : {}),
        };
      });
    });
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
    () => (parsed && !parsed.robot
      ? reconcile(rows, parsed.openingCents, parsed.closingCents) : null),
    [parsed, rows]);
  const groups = useMemo(
    () => (isRobotTx ? robotBankGroups(rows) : []), [isRobotTx, rows]);
  const fromGroups = useMemo(
    () => (isRobotTransfers ? transferSideGroups(rows, 'from') : []),
    [isRobotTransfers, rows]);
  const toGroups = useMemo(
    () => (isRobotTransfers ? transferSideGroups(rows, 'to') : []),
    [isRobotTransfers, rows]);

  const mismatchMessage = (bankId, label, mapped, sideLabel) => {
    const other = mapped ? accountBankMismatch(mapped, bankId) : null;
    if (!other) return null;
    return `${sideLabel ? `${sideLabel} ` : ''}${label} rows are mapped to `
      + `“${mapped.name}”, which looks like a ${bankShortLabel(other)} account. `
      + `Choose your ${label} account for the ${label} rows — import is blocked `
      + 'until the account matches the bank.';
  };

  // Hard blockers: unmapped included banks, clearly wrong-bank
  // accounts, and same-account transfers. These cannot be confirmed
  // away; the mapping itself must be fixed.
  const blockers = [];
  if (isRobotTx) {
    for (const g of groups) {
      if (!g.includedCount) continue;
      const mapped = accountById(bankMapping[g.bankId]);
      if (!mapped) {
        blockers.push(`Choose the account for the ${g.bankLabel} rows `
          + `(${g.includedCount} selected) — import is disabled until every `
          + 'included bank is mapped to an account.');
      } else {
        const msg = mismatchMessage(g.bankId, g.bankLabel, mapped);
        if (msg) blockers.push(msg);
      }
    }
  }
  if (isRobotTransfers) {
    const seen = new Set();
    const push = (msg) => { if (msg && !seen.has(msg)) { seen.add(msg); blockers.push(msg); } };
    for (const row of included) {
      const fromMapped = accountById(transferMapping[`from:${row.fromBankId}`]);
      const toMapped = accountById(transferMapping[`to:${row.toBankId}`]);
      if (!fromMapped) {
        push(`Choose the From account for the ${row.fromBankLabel} transfers `
          + '— import is disabled until every included bank is mapped.');
      } else push(mismatchMessage(row.fromBankId, row.fromBankLabel, fromMapped, 'From:'));
      if (!toMapped) {
        push(`Choose the To account for the ${row.toBankLabel} transfers `
          + '— import is disabled until every included bank is mapped.');
      } else push(mismatchMessage(row.toBankId, row.toBankLabel, toMapped, 'To:'));
      if (fromMapped && toMapped && String(fromMapped.id) === String(toMapped.id)) {
        push(`A ${row.fromBankLabel} → ${row.toBankLabel} transfer is mapped to `
          + `the same account (“${fromMapped.name}”) on both sides. Choose two `
          + 'different accounts — import is blocked.');
      }
    }
  }

  const currencyMismatch = (() => {
    if (!parsed) return false;
    if (isRobotTx) {
      return included.some((row) => {
        const mapped = accountById(bankMapping[row.bankId]);
        return row.currency && mapped && row.currency !== mapped.currency;
      });
    }
    if (isRobotTransfers) {
      return included.some((row) => {
        const fromMapped = accountById(transferMapping[`from:${row.fromBankId}`]);
        const toMapped = accountById(transferMapping[`to:${row.toBankId}`]);
        return row.currency && ((fromMapped && row.currency !== fromMapped.currency)
          || (toMapped && row.currency !== toMapped.currency));
      });
    }
    return Boolean(parsed.currency && account && parsed.currency !== account.currency);
  })();
  const needsConfirm = Boolean((recon && recon.matches === false)
    || currencyMismatch || dedupeError);
  const canImport = Boolean(included.length && !importing && !parsing
    && !blockers.length
    && (isRobot || account)
    && (!needsConfirm || confirmAnyway));

  async function doImport() {
    if (!canImport) return;
    setImporting(true); setError('');
    let prepared;
    let create;
    if (isRobotTransfers) {
      prepared = included.map((row) => ({
        row,
        payload: buildTransferImportPayload(row, {
          fromAccount: accountById(transferMapping[`from:${row.fromBankId}`]),
          toAccount: accountById(transferMapping[`to:${row.toBankId}`]),
          fileName,
        }),
      }));
      create = (payload) => api('/transfers', { method: 'POST', body: payload });
    } else {
      prepared = included.map((row) => {
        const type = types.find((t) => String(t.id) === String(row.type_id));
        const rowAccount = isRobotTx
          ? accountById(bankMapping[row.bankId]) : account;
        return {
          row,
          payload: buildImportPayload(row, {
            account: rowAccount,
            bank: isRobotTx ? row.bankId : parsed.bank,
            fileName,
            typeId: idOrNull(row.type_id), subtypeId: idOrNull(row.subtype_id),
            categoryId: row.category_id ? (Number(row.category_id) || row.category_id) : null,
            typeKey: typeKeyOf(type),
          }),
        };
      });
      create = (payload) => api('/transactions', { method: 'POST', body: payload });
    }
    const outcome = await importStatementRows(prepared, create);
    const createdRows = new Set(outcome.created.map((c) => c.row));
    setRows((prev) => prev.map((r) => (createdRows.has(r)
      ? { ...r, imported: true, include: false } : r)));
    setResult(outcome);
    setImporting(false);
    if (outcome.created.length) onImported?.(outcome.created.length);
  }

  const money = (cents, cur = currency) => fmtMoney(cents / 100, cur);
  const itemWord = isRobotTransfers ? 'transfer' : 'booking';
  const importWord = isRobotTransfers ? 'transfer' : 'transaction';

  const accountOptions = accounts.map((a) => (
    <option key={a.id} value={a.id}>{a.name} ({a.currency})</option>
  ));

  const renderMappingGroup = ({
    key, bankId, label, count, includedCount, hints, value, onChange, sideLabel,
  }) => {
    const mapped = accountById(value);
    const mismatch = mapped ? mismatchMessage(bankId, label, mapped, sideLabel) : null;
    return (
      <div className="statement-bank-group" key={key}>
        <div className="statement-bank-group-head">
          <strong>{sideLabel ? `${sideLabel}: ` : ''}{label}</strong>
          <span className="muted small">
            {count} {itemWord}{count === 1 ? '' : 's'}
            {includedCount !== count ? ` · ${includedCount} selected` : ''}
            {hints.length ? ` · robot account: ${hints.join(', ')}` : ''}
          </span>
        </div>
        <Field label={`${sideLabel ? `${sideLabel} account` : 'Account'} for ${label} (required)`}>
          <select value={value || ''} onChange={(e) => onChange(e.target.value)}
            aria-label={`${sideLabel ? `${sideLabel} account` : 'Account'} for ${label} rows`}>
            <option value="">Choose account</option>
            {accountOptions}
          </select>
        </Field>
        {mismatch && <p className="alert alert-error" role="alert">{mismatch}</p>}
        {!mapped && includedCount > 0 && (
          <p className="alert alert-warn" role="alert">
            Choose your {label} account — the {label} {itemWord}s cannot be
            imported until this bank is mapped.
          </p>
        )}
      </div>
    );
  };

  return (
    <Modal title="Import bank statement" onClose={onClose} wide dismissible={!importing && !parsing}>
      <p className="muted">
        Import a VR Bank, N26 or Revolut statement as PDF or CSV, or a
        FinJournal Bank Tool <strong>transactions.csv</strong> /{' '}
        <strong>transfers.csv</strong>. Nothing is saved until you review
        the preview below and confirm. Amounts that cannot be read
        exactly are listed as errors, never guessed.
      </p>
      <div className="statement-import-controls">
        {!isRobot && (
          <>
            <Field label="Account (required)">
              <select value={accountId} onChange={(e) => onAccountChange(e.target.value)}
                aria-label="Account for imported transactions">
                <option value="">Choose account</option>
                {accountOptions}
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
          </>
        )}
        <Field label="Statement file (PDF or CSV)">
          <input type="file" accept=".pdf,.csv,application/pdf,text/csv"
            aria-label="Statement file"
            onChange={(e) => onFile(e.target.files?.[0])} />
        </Field>
      </div>
      {isRobot && (
        <p className="alert alert-info" role="status">
          <strong>FinJournal Bank Tool file detected</strong> (
          {isRobotTransfers ? 'transfers.csv' : 'transactions.csv'}).
          The single Account/Bank selectors do not apply to this file —
          each bank in the file is mapped to its own account below
          {isRobotTx
            ? ' (Revolut rows go to your Revolut account, N26 rows to your N26 account, VR Bank rows to your VR Bank account)'
            : ' (From and To banks are mapped separately)'}
          , and import is blocked if a bank is mapped to an account that
          clearly belongs to a different bank.
        </p>
      )}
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
            {!isRobot && parsed.bank !== parsed.detectedBank
              ? ` · reading as: ${bankLabel(parsed.bank)}` : ''}
            {' · '}{rows.length} {itemWord}{rows.length === 1 ? '' : 's'} read
            {duplicateCount ? ` · ${duplicateCount} duplicate${duplicateCount === 1 ? '' : 's'} excluded` : ''}
            {parsed.errors.length ? ` · ${parsed.errors.length} row error${parsed.errors.length === 1 ? '' : 's'}` : ''}
            {parsed.excluded?.length ? ` · ${parsed.excluded.length} pending excluded` : ''}
          </p>
          {!isRobot && !account && (
            <p className="alert alert-warn">
              Choose the account above — duplicates are then checked against
              that account, and import stays disabled until you choose.
            </p>
          )}
          {currencyMismatch && (
            <p className="alert alert-warn" role="alert">
              {isRobot
                ? 'Some rows are in a different currency than the account they are mapped to. Imported amounts would be recorded in the account currency unchanged — check the per-bank mapping below.'
                : `This statement is in ${parsed.currency}, but the chosen account is ${account.currency}. Imported amounts would be recorded as ${account.currency} unchanged.`}
            </p>
          )}

          {isRobotTx && groups.length > 0 && (
            <div className="statement-bank-groups">
              <h3>Account for each bank</h3>
              {groups.map((g) => renderMappingGroup({
                key: g.bankId, bankId: g.bankId, label: g.bankLabel,
                count: g.count, includedCount: g.includedCount,
                hints: g.hints, value: bankMapping[g.bankId],
                onChange: (id) => onBankMappingChange(g.bankId, id),
              }))}
            </div>
          )}
          {isRobotTransfers && rows.length > 0 && (
            <div className="statement-bank-groups">
              <h3>Accounts for each bank</h3>
              {fromGroups.map((g) => renderMappingGroup({
                key: `from:${g.bankId}`, bankId: g.bankId, label: g.bankLabel,
                count: g.count, includedCount: g.includedCount,
                hints: g.hints, value: transferMapping[`from:${g.bankId}`],
                sideLabel: 'From',
                onChange: (id) => onTransferMappingChange('from', g.bankId, id),
              }))}
              {toGroups.map((g) => renderMappingGroup({
                key: `to:${g.bankId}`, bankId: g.bankId, label: g.bankLabel,
                count: g.count, includedCount: g.includedCount,
                hints: g.hints, value: transferMapping[`to:${g.bankId}`],
                sideLabel: 'To',
                onChange: (id) => onTransferMappingChange('to', g.bankId, id),
              }))}
            </div>
          )}
          {blockers.length > 0 && (
            <div className="alert alert-error" role="alert">
              <strong>Import is blocked:</strong>
              <ul className="statement-errors">
                {blockers.map((b, i) => <li key={i}>{b}</li>)}
              </ul>
            </div>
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
              {isRobotTransfers ? (
                <Scrollable innerClassName="table-wrap card-table-wrap card-table-wrap-wide" label="Transfer preview">
                  <table className="statement-preview statement-preview-transfers card-table card-table-wide">
                    <thead>
                      <tr>
                        <th aria-label="Include" /><th>Date</th><th>From</th>
                        <th>To</th><th>Amount</th><th>Description</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row, idx) => {
                        const fromMapped = accountById(transferMapping[`from:${row.fromBankId}`]);
                        const toMapped = accountById(transferMapping[`to:${row.toBankId}`]);
                        return (
                          <tr key={`${row.line}-${idx}`}
                            className={row.duplicate && !row.imported ? 'statement-duplicate' : ''}>
                            <td data-label="Include">
                              <input type="checkbox" checked={Boolean(row.include)}
                                disabled={row.imported}
                                aria-label={`Include ${row.description}`}
                                onChange={(e) => updateRow(idx, { include: e.target.checked })} />
                            </td>
                            <td className="date-cell" data-label="Date">{fmtDate(row.date)}
                              {row.toDate && row.toDate !== row.date && (
                                <div className="muted small">→ {fmtDate(row.toDate)}</div>
                              )}
                            </td>
                            <td data-label="From"><strong>{row.fromBankLabel}</strong>
                              {row.fromAccountHint && <div className="muted small">{row.fromAccountHint}</div>}
                              {fromMapped && <div className="muted small">→ {fromMapped.name}</div>}
                            </td>
                            <td data-label="To"><strong>{row.toBankLabel}</strong>
                              {row.toAccountHint && <div className="muted small">{row.toAccountHint}</div>}
                              {toMapped && <div className="muted small">→ {toMapped.name}</div>}
                            </td>
                            <td className="amount-cell" data-label="Amount"><strong>{money(row.amountCents, row.currency || currency)}</strong></td>
                            <td data-label="Description">
                              <strong data-no-translate>{row.description}</strong>
                              {row.duplicate && !row.imported && (
                                <div><span className="badge badge-pending">
                                  Duplicate{row.duplicate === 'existing'
                                    ? ' — already recorded' : ' — repeated in this file'}
                                </span></div>
                              )}
                              {row.imported && (
                                <div><span className="badge badge-receive">Imported</span></div>
                              )}
                              {(row.confidence || row.reason) && (
                                <div className="muted small">
                                  {[row.confidence && `Confidence: ${row.confidence}`,
                                    row.reason].filter(Boolean).join(' · ')}
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </Scrollable>
              ) : (
                <Scrollable innerClassName="table-wrap card-table-wrap card-table-wrap-wide" label="Statement preview">
                  <table className={`statement-preview card-table card-table-wide${isRobotTx ? ' statement-preview-robot' : ''}`}>
                    <thead>
                      <tr>
                        <th aria-label="Include" /><th>Date</th>
                        {isRobotTx && <th>Bank</th>}
                        <th>Description</th>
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
                        const rowCurrency = row.currency || currency;
                        const mapped = isRobotTx
                          ? accountById(bankMapping[row.bankId]) : null;
                        return (
                          <tr key={`${row.line}-${idx}`}
                            className={row.duplicate && !row.imported ? 'statement-duplicate' : ''}>
                            <td data-label="Include">
                              <input type="checkbox" checked={Boolean(row.include)}
                                disabled={row.imported}
                                aria-label={`Include ${row.description}`}
                                onChange={(e) => updateRow(idx, { include: e.target.checked })} />
                            </td>
                            <td className="date-cell" data-label="Date">{fmtDate(row.date)}</td>
                            {isRobotTx && (
                              <td data-label="Bank"><strong>{row.bankLabel}</strong>
                                {row.accountHint && (
                                  <div className="muted small">{row.accountHint}</div>
                                )}
                                {mapped && (
                                  <div className="muted small">→ {mapped.name}</div>
                                )}
                              </td>
                            )}
                            <td data-label="Description">
                              <strong data-no-translate>{row.description}</strong>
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
                                  Includes bank fee {money(row.feeCents, rowCurrency)}
                                </div>
                              )}
                            </td>
                            <td className="amount-cell" data-label="Amount"
                              style={{ color: typeColor(types.find((x) => String(x.id) === String(row.type_id))) }}>
                              <strong>{fmtSignedMoney(Math.abs(row.signedCents) / 100, rowCurrency, direction)}</strong>
                            </td>
                            <td data-label="Direction">
                              <span className={`badge badge-${direction}`}>
                                {direction === 'receive' ? 'Receive (+)' : 'Payment (−)'}
                              </span>
                            </td>
                            <td data-label="Type">
                              <select value={row.type_id} disabled={row.imported}
                                aria-label="Type"
                                onChange={(e) => changeType(idx, e.target.value)}>
                                {types.map((t) => (
                                  <option key={t.id} value={t.id}>{t.name}</option>
                                ))}
                              </select>
                            </td>
                            <td data-label="Subtype">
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
                            <td data-label="Category">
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
              )}
            </>
          )}

          {result && (
            <div className={`alert ${result.failed.length ? 'alert-warn' : 'alert-ok'}`} role="status">
              <strong>
                Imported {result.created.length} {importWord}{result.created.length === 1 ? '' : 's'}
                {!isRobot && account ? ` into ${account.name}` : ''}
                {isRobotTx ? ' into the mapped bank accounts' : ''}.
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

          {needsConfirm && included.length > 0 && !blockers.length && (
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
            : `Import ${included.length} ${importWord}${included.length === 1 ? '' : 's'}`}
        </button>
      </div>
    </Modal>
  );
}
