/**
 * Multi-file statement import + internal-transfer detection (v13.7.0).
 *
 * Pure helpers shared by the StatementImport dialog and the tests.
 * Several statement files (VR Bank / N26 / Revolut, PDF or CSV) are
 * parsed together; each file is assigned to one of the user's own
 * accounts (auto-suggested from the detected bank, account name /
 * notes hints, IBAN last digits and currency — the user confirms or
 * corrects). Bookings that are really a transfer between the user's
 * own accounts are detected across files (and within the batch):
 * opposite amounts, close dates and counterparty / reference /
 * keyword hints are scored, and only high-confidence pairs are
 * matched automatically. Medium pairs are suggested and low pairs
 * shown as possible — both need the user's explicit confirmation,
 * so e.g. a salary credit and a rent debit of the same amount are
 * never silently turned into a transfer. A matched pair becomes ONE
 * Transfer record on confirm, never income + expense.
 *
 * Money stays integer cents end to end, exactly like
 * statement-import.js.
 */
import {
  bankLabel, dedupeKey, existingSignedCents, foldKey,
} from './statement-import.js';

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

const norm = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const lower = (v) => norm(v).toLowerCase();
const dayMs = 24 * 60 * 60 * 1000;

/** Whole days from a to b (ISO dates), or null when unreadable. */
export function dayDiff(a, b) {
  const ta = Date.parse(`${String(a || '').slice(0, 10)}T00:00:00Z`);
  const tb = Date.parse(`${String(b || '').slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(ta) || Number.isNaN(tb)) return null;
  return Math.round((tb - ta) / dayMs);
}

const centsOf = (amount) => Math.round(Math.abs(Number(amount || 0)) * 100);

/** Significant words of a description (for overlap hints). */
const STOPWORDS = new Set([
  'und', 'der', 'die', 'das', 'von', 'vom', 'fuer', 'mit', 'the', 'and',
  'for', 'eur', 'euro', 'gmbh', 'konto', 'buchung', 'zahlung', 'payment',
  'sepa', 'lastschrift', 'gutschrift', 'ueberweisung', 'uberweisung',
  'transfer', 'reference', 'referenz', 'verwendungszweck', 'nr', 'iban',
  'bic', 'datum', 'wertstellung', 'betrag', 'amount', 'date', 'name',
]);
export function significantWords(text) {
  return new Set(lower(text)
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 && !STOPWORDS.has(w) && !/^\d+$/.test(w)));
}

/** Long alphanumeric reference tokens (payment references, IDs). */
export function referenceTokens(text) {
  return new Set((String(text || '').toUpperCase().match(/[A-Z0-9]{6,}/g) || [])
    .filter((t) => /\d/.test(t) && /[A-Z]/.test(t) || /^\d{8,}$/.test(t)));
}

/** IBANs printed in a text, normalised without spaces. */
export function ibansIn(text) {
  const found = String(text || '').toUpperCase()
    .match(/\b[A-Z]{2}\d{2}(?:[ ]?\d{4}){2,}(?:[ ]?\d{1,3})?\b/g) || [];
  return [...new Set(found.map((i) => i.replace(/ /g, ''))
    .filter((i) => i.length >= 15 && i.length <= 34))];
}

/**
 * The statement's own IBAN: the first IBAN printed next to an "IBAN"
 * label (account header), never a counterparty IBAN buried in a
 * booking. Returns { iban, last4 } or null.
 */
export function statementOwnIban(text) {
  const src = String(text || '');
  const labelled = src.match(/IBAN[:\s]*([A-Z]{2}\d{2}(?:[ ]?\d{4}){2,}(?:[ ]?\d{1,3})?)/i);
  const iban = labelled
    ? labelled[1].replace(/ /g, '').toUpperCase()
    : null;
  if (!iban || iban.length < 15) return null;
  return { iban, last4: iban.slice(-4) };
}

/* ------------------------------------------------------------------ */
/* Account auto-match for one statement file                           */
/* ------------------------------------------------------------------ */

export const BANK_KEYWORDS = {
  vrbank: ['vr bank', 'vr-bank', 'vrbank', 'volksbank', 'raiffeisen'],
  n26: ['n26'],
  revolut: ['revolut'],
};

const containsKeyword = (text, keywords) => {
  const hay = ` ${lower(text).replace(/[^a-z0-9]+/g, ' ')} `;
  return keywords.some((k) => hay.includes(` ${k.replace(/[^a-z0-9]+/g, ' ')} `)
    || lower(text).includes(k));
};

/** IBAN last-4 hints an account carries in its name / notes. */
export function accountIbanHints(account) {
  const hints = new Set();
  for (const iban of ibansIn(`${account?.name || ''} ${account?.notes || ''}`)) {
    hints.add(iban.slice(-4));
  }
  const tail = String(`${account?.name || ''} ${account?.notes || ''}`)
    .match(/(?:iban|konto|account)[^\d]{0,12}(?:\*{2,}|x{2,}|…|\.\.\.)\s*(\d{4})\b/i);
  if (tail) hints.add(tail[1]);
  return hints;
}

/**
 * Suggest which of the user's accounts a statement file belongs to.
 * Scoring: detected-bank keyword in the account name (+50) or notes
 * (+30), statement IBAN last digits matching an IBAN hint on the
 * account (+60), currency match (+10) / mismatch (−40), bank-type
 * account (+5). Auto-matched only when the best score is at least
 * 50 AND clearly ahead of the runner-up; otherwise the result is
 * ambiguous / no match and the user chooses. Nothing is guessed
 * silently — the reason is always returned for display.
 */
export function suggestAccountForFile(
  { bank, currency, ibanLast4 } = {}, accounts,
) {
  const keywords = BANK_KEYWORDS[bank] || [];
  const scored = (accounts || []).map((account) => {
    let score = 0;
    const reasons = [];
    if (keywords.length && containsKeyword(account.name, keywords)) {
      score += 50;
      reasons.push(`account name mentions ${bankLabel(bank).split(' (')[0]}`);
    } else if (keywords.length && containsKeyword(account.notes, keywords)) {
      score += 30;
      reasons.push(`account notes mention ${bankLabel(bank).split(' (')[0]}`);
    }
    if (ibanLast4 && accountIbanHints(account).has(String(ibanLast4))) {
      score += 60;
      reasons.push(`statement IBAN ends ${ibanLast4}, matching this account`);
    }
    if (currency && account.currency) {
      if (String(account.currency).toUpperCase() === String(currency).toUpperCase()) {
        score += 10;
        reasons.push(`currency ${String(currency).toUpperCase()} matches`);
      } else {
        score -= 40;
        reasons.push(`currency differs (${account.currency} vs statement ${currency})`);
      }
    }
    if (String(account.type || account.kind || '').toLowerCase() === 'bank') {
      score += 5;
    }
    return { account, score, reasons };
  }).sort((a, b) => b.score - a.score);

  const [best, second] = scored;
  if (!best || best.score < 50) {
    return {
      accountId: null, confidence: null, ambiguous: false,
      reason: bank && bank !== 'generic'
        ? `Detected ${bankLabel(bank)}, but no account name or IBAN hint matches it — please choose the account.`
        : 'Bank could not be detected from the file — please choose the account.',
      candidates: scored.filter((s) => s.score > 0)
        .map((s) => ({ accountId: s.account.id, score: s.score, reasons: s.reasons })),
    };
  }
  if (second && second.score >= 50 && best.score - second.score < 15) {
    return {
      accountId: null, confidence: null, ambiguous: true,
      reason: `Detected ${bankLabel(bank)}; more than one account matches `
        + `(${best.account.name}, ${second.account.name}) — please choose.`,
      candidates: scored.filter((s) => s.score >= 50)
        .map((s) => ({ accountId: s.account.id, score: s.score, reasons: s.reasons })),
    };
  }
  return {
    accountId: best.account.id,
    confidence: best.score >= 70 ? 'high' : 'medium',
    ambiguous: false,
    reason: `Detected ${bankLabel(bank)} — matched to ${best.account.name}: `
      + `${best.reasons.join('; ')}. Please check.`,
    candidates: scored.filter((s) => s.score > 0)
      .map((s) => ({ accountId: s.account.id, score: s.score, reasons: s.reasons })),
  };
}

/* ------------------------------------------------------------------ */
/* Batch dedupe: across files, existing transactions, transfers       */
/* ------------------------------------------------------------------ */

/**
 * Flag duplicates for the whole batch. Rows carry accountId; the
 * dedupe key includes the account, so the same booking appearing in
 * two files of the same account (or twice in one file) is flagged,
 * as is a booking already recorded as a transaction. Duplicates are
 * excluded by default but can be re-included by the user.
 */
export function markBatchDuplicates(rows, existingTransactions) {
  const existing = new Set((existingTransactions || []).map((tx) => dedupeKey({
    accountId: tx.account_id,
    date: String(tx.date || '').slice(0, 10),
    signedCents: existingSignedCents(tx),
    description: tx.description,
  })));
  const seen = new Set();
  return (rows || []).map((row) => {
    if (!row.accountId) return { ...row, duplicate: null, include: row.include !== false };
    const key = dedupeKey({ accountId: row.accountId, ...row });
    let duplicate = null;
    if (existing.has(key)) duplicate = 'existing';
    else if (seen.has(key)) duplicate = 'in-batch';
    seen.add(key);
    return { ...row, dedupeKey: key, duplicate, include: !duplicate };
  });
}

const transferSides = (transfer) => ({
  fromAccountId: transfer.from_account_id,
  toAccountId: transfer.to_account_id,
  sentCents: centsOf(transfer.amount),
  receivedCents: transfer.to_amount === null || transfer.to_amount === undefined
    ? centsOf(transfer.amount) : centsOf(transfer.to_amount),
  feeCents: centsOf(transfer.fee),
  date: String(transfer.date || '').slice(0, 10),
  description: transfer.description || '',
});

/**
 * Flag statement rows that are already recorded as one side of an
 * existing Transfer (e.g. the same statements imported before, or a
 * transfer entered by hand). A row matches a side when the account
 * and the exact amount agree (sent amount, or sent + fee for the
 * outgoing side) and the dates are the same — or within 3 days with
 * a shared description word/reference. Returns rows with
 * duplicate: 'existing-transfer' added where matched (existing
 * duplicate flags are kept).
 */
export function markRowsAgainstTransfers(rows, existingTransfers) {
  const transfers = (existingTransfers || []).map(transferSides);
  if (!transfers.length) return rows || [];
  return (rows || []).map((row) => {
    if (row.duplicate || !row.accountId) return row;
    const abs = Math.abs(row.signedCents);
    const hit = transfers.some((t) => {
      const side = row.signedCents < 0
        ? (String(t.fromAccountId) === String(row.accountId)
          && (abs === t.sentCents || abs === t.sentCents + t.feeCents))
        : (String(t.toAccountId) === String(row.accountId)
          && abs === t.receivedCents);
      if (!side) return false;
      const diff = dayDiff(t.date, row.date);
      if (diff === 0) return true;
      if (diff === null || Math.abs(diff) > 3) return false;
      const sharedWords = [...significantWords(row.description)]
        .some((w) => significantWords(t.description).has(w));
      const sharedRefs = [...referenceTokens(row.description)]
        .some((r) => referenceTokens(t.description).has(r));
      return sharedWords || sharedRefs;
    });
    return hit
      ? { ...row, duplicate: 'existing-transfer', include: false }
      : row;
  });
}

/** True when a detected pair is already an existing Transfer. */
export function pairDuplicatesExistingTransfer(pair, outRow, inRow, existingTransfers) {
  return (existingTransfers || []).map(transferSides).some((t) => {
    if (String(t.fromAccountId) !== String(outRow.accountId)) return false;
    if (String(t.toAccountId) !== String(inRow.accountId)) return false;
    if (t.sentCents !== pair.sentCents) return false;
    if (t.receivedCents !== pair.receivedCents) return false;
    const nearOut = dayDiff(t.date, outRow.date);
    const nearIn = dayDiff(t.date, inRow.date);
    return (nearOut !== null && Math.abs(nearOut) <= 3)
      || (nearIn !== null && Math.abs(nearIn) <= 3);
  });
}

/* ------------------------------------------------------------------ */
/* Internal-transfer detection                                         */
/* ------------------------------------------------------------------ */

const TRANSFER_KEYWORDS = [
  'ueberweisung', 'uberweisung', 'überweisung', 'umbuchung', 'transfer',
  'eigenuebertrag', 'eigenübertrag', 'kontouebertrag', 'kontoübertrag',
  'sepa ueberweisung', 'instant payment', 'echtzeitueberweisung',
  'to savings', 'from savings', 'top up', 'top-up', 'aufladung',
  'geld senden', 'money sent', 'money received', 'sent to', 'received from',
];
const NON_TRANSFER_KEYWORDS = [
  // Salary / rent / recurring third-party payments: the classic
  // false positive when amounts happen to be equal.
  { re: /gehalt|lohn|salary|payroll|bezuege|bezüge|rente|pension|kindergeld/i, label: 'looks like salary/pension' },
  { re: /miete|warmmiete|kaltmiete|\brent\b|hausverwaltung|nebenkosten/i, label: 'looks like rent' },
  { re: /kartenzahlung|card payment|visa|mastercard|maestro|girocard/i, label: 'looks like a card payment' },
  { re: /lastschrift|direct debit|einzugsermaechtigung|einzugsermächtigung/i, label: 'looks like a direct debit' },
  { re: /bargeld|cash withdrawal|geldautomat|atm\b/i, label: 'looks like a cash withdrawal' },
];

const hasTransferKeyword = (text) => {
  const hay = lower(text);
  return TRANSFER_KEYWORDS.some((k) => hay.includes(k));
};

/** Does a description mention the counterpart account (name/bank/IBAN)? */
function mentionsAccount(description, account) {
  if (!account) return null;
  const text = lower(description);
  const folded = foldKey(description);
  const nameWords = [...significantWords(account.name)]
    .filter((w) => !['bank', 'konto', 'account', 'eur', 'usd'].includes(w));
  // Full account name, or a distinctive name word (e.g. "Revolut").
  if (account.name && folded.includes(foldKey(account.name))
    && foldKey(account.name).length >= 4) {
    return `mentions account "${account.name}"`;
  }
  const distinctive = nameWords.find((w) => w.length >= 4 && text.includes(w));
  if (distinctive) return `mentions "${distinctive}" (${account.name})`;
  for (const [bank, keywords] of Object.entries(BANK_KEYWORDS)) {
    if (containsKeyword(account.name, keywords)
      && keywords.some((k) => text.includes(k))) {
      return `mentions ${bankLabel(bank).split(' (')[0]}`;
    }
  }
  const descIbans = ibansIn(description);
  const hints = accountIbanHints(account);
  if (descIbans.some((i) => hints.has(i.slice(-4)))) {
    return 'IBAN last digits match the other account';
  }
  const tail = String(description)
    .match(/(?:iban|konto|account)[^\d]{0,12}(?:\*{2,}|x{2,}|…|\.\.\.)\s*(\d{4})\b/i);
  if (tail && hints.has(tail[1])) return 'IBAN last digits match the other account';
  return null;
}

/**
 * Explicit cross-currency hints in a description: a printed amount
 * in the other currency ("500,00 EUR") or a printed exchange rate
 * ("Kurs 1,0850", "exchange rate 0.92", "1 EUR = 1.08 USD").
 */
export function crossCurrencyHints(description) {
  const text = norm(description);
  const amounts = [];
  for (const m of text.matchAll(/(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{2})|\d+[.,]\d{2})\s*(EUR|USD|GBP|CHF|€|\$|£)/gi)) {
    const num = m[1].includes(',') && m[1].lastIndexOf(',') > m[1].lastIndexOf('.')
      ? m[1].replace(/\./g, '').replace(',', '.')
      : m[1].replace(/,/g, '');
    const cents = Math.round(Number(num) * 100);
    const currency = { '€': 'EUR', $: 'USD', '£': 'GBP' }[m[2]]
      || m[2].toUpperCase();
    if (Number.isFinite(cents) && cents > 0) amounts.push({ cents, currency });
  }
  let rate = null;
  const rateMatch = text.match(/(?:kurs|wechselkurs|exchange rate|rate)\D{0,12}?(\d+[.,]\d{2,6})/i)
    || text.match(/1\s*(?:EUR|USD|GBP|CHF)\s*=\s*(\d+[.,]\d{2,6})/i);
  if (rateMatch) {
    rate = Number(rateMatch[1].replace(',', '.'));
    if (!Number.isFinite(rate) || rate <= 0) rate = null;
  }
  return { amounts, rate };
}

/**
 * Score one outgoing/incoming pair. Returns null when the pair
 * cannot be an internal transfer at all (same account, same sign,
 * amounts differ in the same currency, dates more than 3 days
 * apart); otherwise { score, level, reasons, sentCents,
 * receivedCents, feeCents, crossCurrency }.
 *
 * Same currency: amounts must match to the cent, allowing an
 * explicit bank fee on either side (sent = received + fee).
 * Cross-currency: only scored as a real candidate when the
 * statement itself prints the other amount or a rate that fits;
 * without such a hint it can only ever be a low "possible" pair
 * (transfer keyword / own-account mention + close date), never
 * auto-matched.
 */
export function scoreTransferPair(outRow, inRow, accountsById = new Map()) {
  if (!outRow || !inRow) return null;
  if (!outRow.accountId || !inRow.accountId) return null;
  if (String(outRow.accountId) === String(inRow.accountId)) return null;
  if (!(outRow.signedCents < 0) || !(inRow.signedCents > 0)) return null;
  const diff = dayDiff(outRow.date, inRow.date);
  if (diff === null || Math.abs(diff) > 3) return null;

  const outAbs = Math.abs(outRow.signedCents);
  const inAbs = Math.abs(inRow.signedCents);
  const outFee = Math.abs(outRow.feeCents || 0);
  const inFee = Math.abs(inRow.feeCents || 0);
  const outCurrency = String(outRow.currency || '').toUpperCase();
  const inCurrency = String(inRow.currency || '').toUpperCase();
  const crossCurrency = Boolean(outCurrency && inCurrency
    && outCurrency !== inCurrency);

  const reasons = [];
  let score = 0;
  let sentCents = outAbs;
  let receivedCents = inAbs;
  let feeCents = 0;

  if (!crossCurrency) {
    if (outAbs === inAbs) {
      score += 35;
      reasons.push('exact opposite amount');
      feeCents = 0;
    } else if (outFee > 0 && outAbs - outFee === inAbs) {
      score += 35;
      sentCents = inAbs;
      feeCents = outFee;
      reasons.push('amounts match exactly after the explicit bank fee');
    } else if (inFee > 0 && outAbs === inAbs + inFee) {
      score += 35;
      feeCents = 0;
      reasons.push('amounts match exactly after the explicit bank fee');
    } else {
      return null; // different amounts, same currency: not one transfer
    }
  } else {
    const hints = [
      ...crossCurrencyHints(outRow.description).amounts
        .map((a) => ({ ...a, side: 'out' })),
      ...crossCurrencyHints(inRow.description).amounts
        .map((a) => ({ ...a, side: 'in' })),
    ];
    const amountHint = hints.some((h) => (h.side === 'out'
      ? h.currency === inCurrency && h.cents === inAbs
      : h.currency === outCurrency && h.cents === outAbs));
    const rate = crossCurrencyHints(outRow.description).rate
      || crossCurrencyHints(inRow.description).rate;
    const ratio = inAbs / outAbs;
    const rateFits = rate !== null
      && (Math.abs(ratio - rate) / rate <= 0.01
        || Math.abs(1 / ratio - rate) / rate <= 0.01);
    if (amountHint) {
      score += 35;
      reasons.push('statement prints the exact amount in the other currency');
    } else if (rateFits) {
      score += 25;
      reasons.push('statement prints an exchange rate that fits both amounts');
    } else {
      // No explicit hint: candidate warning only, capped low below.
      score += 5;
      reasons.push('different currencies and no printed rate/amount hint — check manually');
    }
    if (outFee > 0) {
      sentCents = outAbs - outFee;
      feeCents = outFee;
    }
  }

  // Date closeness: same day strongest, ±3 days weakest. Money
  // arriving before it was sent is possible (value dates) but weaker.
  if (diff === 0) { score += 25; reasons.push('same day'); }
  else if (diff === 1) { score += 18; reasons.push('received 1 day after sending'); }
  else if (diff === 2) { score += 10; reasons.push('received 2 days after sending'); }
  else if (diff === 3) { score += 5; reasons.push('received 3 days after sending'); }
  else { score += 2; reasons.push(`received ${Math.abs(diff)} day(s) before the outgoing booking`); }

  const outKeyword = hasTransferKeyword(outRow.description);
  const inKeyword = hasTransferKeyword(inRow.description);
  if (outKeyword && inKeyword) {
    score += 22;
    reasons.push('both bookings say transfer/Überweisung');
  } else if (outKeyword || inKeyword) {
    score += 15;
    reasons.push('one booking says transfer/Überweisung');
  }

  const outAccount = accountsById.get(String(outRow.accountId));
  const inAccount = accountsById.get(String(inRow.accountId));
  const mentionIn = mentionsAccount(outRow.description, inAccount);
  const mentionOut = mentionsAccount(inRow.description, outAccount);
  if (mentionIn || mentionOut) {
    score += 25;
    reasons.push(mentionIn || mentionOut);
  }

  const sharedRefs = [...referenceTokens(outRow.description)]
    .filter((r) => referenceTokens(inRow.description).has(r));
  if (sharedRefs.length) {
    score += 15;
    reasons.push('same payment reference');
  } else {
    const inWords = significantWords(inRow.description);
    const shared = [...significantWords(outRow.description)]
      .filter((w) => inWords.has(w));
    if (shared.length >= 2) {
      score += 10;
      reasons.push(`same wording ("${shared.slice(0, 3).join('", "')}")`);
    }
  }

  for (const { re, label } of NON_TRANSFER_KEYWORDS) {
    if (re.test(outRow.description) || re.test(inRow.description)) {
      score -= 35;
      reasons.push(`warning: ${label}`);
    }
  }

  score = Math.max(0, Math.min(100, score));
  let level = score >= 75 ? 'high' : score >= 50 ? 'medium' : 'low';
  // Cross-currency without an explicit printed hint is never more
  // than a possible match the user must confirm by hand.
  if (crossCurrency && !reasons.some((r) => r.startsWith('statement prints'))) {
    level = 'low';
    score = Math.min(score, 49);
  }
  if (level === 'low' && score < 20) return null; // pure noise
  return {
    score, level, reasons, sentCents, receivedCents, feeCents,
    crossCurrency, dateDiff: diff,
  };
}

/**
 * Detect transfer pairs in the whole batch. Eligible rows: assigned
 * to an account, included, not already imported. Greedy best-first
 * assignment so one booking is never in two pairs; when a booking
 * has two almost equally good partners the pair is downgraded to a
 * suggestion (ambiguous) instead of being auto-matched.
 *
 * Returns pairs: [{ key, outId, inId, score, level, state, reasons,
 * sentCents, receivedCents, feeCents, crossCurrency }] where state
 * is 'matched' (high confidence, automatic), 'suggested' (medium)
 * or 'possible' (low) — the last two only become transfers when the
 * user confirms them.
 */
export function detectTransferPairs(rows, accounts = []) {
  const accountsById = new Map((accounts || [])
    .map((a) => [String(a.id), a]));
  const eligible = (rows || []).filter((r) => r.accountId
    && r.include !== false && !r.imported && r.signedCents !== 0);
  const outs = eligible.filter((r) => r.signedCents < 0);
  const ins = eligible.filter((r) => r.signedCents > 0);

  const candidates = [];
  for (const outRow of outs) {
    for (const inRow of ins) {
      const scored = scoreTransferPair(outRow, inRow, accountsById);
      if (scored) candidates.push({ outRow, inRow, ...scored });
    }
  }
  // Ambiguity guard: two near-equal partners for one booking.
  const byRow = new Map();
  for (const c of candidates) {
    for (const id of [c.outRow.id, c.inRow.id]) {
      if (!byRow.has(id)) byRow.set(id, []);
      byRow.get(id).push(c);
    }
  }
  for (const c of candidates) {
    const rivals = [...(byRow.get(c.outRow.id) || []),
      ...(byRow.get(c.inRow.id) || [])]
      .filter((other) => other !== c && other.score >= c.score - 5
        && other.score >= 50);
    if (rivals.length && c.level === 'high') {
      c.level = 'medium';
      c.reasons = [...c.reasons,
        'another booking matches almost as well — please confirm which is right'];
    }
  }

  candidates.sort((a, b) => b.score - a.score
    || Math.abs(a.dateDiff) - Math.abs(b.dateDiff));
  const used = new Set();
  const pairs = [];
  for (const c of candidates) {
    if (used.has(c.outRow.id) || used.has(c.inRow.id)) continue;
    used.add(c.outRow.id);
    used.add(c.inRow.id);
    pairs.push({
      key: `${c.outRow.id}->${c.inRow.id}`,
      outId: c.outRow.id,
      inId: c.inRow.id,
      score: c.score,
      level: c.level,
      state: c.level === 'high' ? 'matched'
        : c.level === 'medium' ? 'suggested' : 'possible',
      reasons: c.reasons,
      sentCents: c.sentCents,
      receivedCents: c.receivedCents,
      feeCents: c.feeCents,
      crossCurrency: c.crossCurrency,
      dateDiff: c.dateDiff,
    });
  }
  return pairs.sort((a, b) => b.score - a.score);
}

/* ------------------------------------------------------------------ */
/* User overrides: unmatch, accept suggestion, manual match            */
/* ------------------------------------------------------------------ */

/**
 * Validate a manual match of two selected rows. The user may match
 * any two opposite bookings on different accounts (any date, any
 * currency, amounts may differ e.g. after fees/conversion) — the
 * sent/received amounts are taken exactly as printed.
 */
export function validateManualPair(rowA, rowB) {
  if (!rowA || !rowB) return { ok: false, error: 'Select two bookings to match.' };
  if (rowA.id === rowB.id) return { ok: false, error: 'Select two different bookings.' };
  if (!rowA.accountId || !rowB.accountId) {
    return { ok: false, error: 'Both files need an account first.' };
  }
  if (String(rowA.accountId) === String(rowB.accountId)) {
    return { ok: false, error: 'Both bookings are on the same account — a transfer needs two different accounts.' };
  }
  const outRow = rowA.signedCents < 0 ? rowA : rowB;
  const inRow = rowA.signedCents < 0 ? rowB : rowA;
  if (!(outRow.signedCents < 0) || !(inRow.signedCents > 0)) {
    return { ok: false, error: 'One booking must be money out (−) and the other money in (+).' };
  }
  const outFee = Math.abs(outRow.feeCents || 0);
  const sameCurrency = String(outRow.currency || '').toUpperCase()
    === String(inRow.currency || '').toUpperCase();
  const feeCents = sameCurrency && outFee > 0
    && Math.abs(outRow.signedCents) - outFee === Math.abs(inRow.signedCents)
    ? outFee : 0;
  return {
    ok: true,
    pair: {
      key: `${outRow.id}->${inRow.id}`,
      outId: outRow.id,
      inId: inRow.id,
      score: null,
      level: 'manual',
      state: 'matched',
      reasons: ['matched by you'],
      sentCents: Math.abs(outRow.signedCents) - feeCents,
      receivedCents: Math.abs(inRow.signedCents),
      feeCents,
      crossCurrency: !sameCurrency,
      dateDiff: dayDiff(outRow.date, inRow.date),
    },
  };
}

/**
 * Combine detected pairs with the user's overrides:
 *  - rejectedKeys: auto/suggested pairs the user unmatched/dismissed
 *  - acceptedKeys: suggested/possible pairs the user confirmed
 *  - manualPairs: pairs the user matched by hand (they win over
 *    detected pairs touching the same bookings)
 * Returns { matched, suggested, possible } pair lists; matched
 * pairs are the ones that become Transfer records.
 */
export function resolvePairs(detected, {
  rejectedKeys = new Set(), acceptedKeys = new Set(), manualPairs = [],
} = {}) {
  const manualRowIds = new Set(manualPairs.flatMap((p) => [p.outId, p.inId]));
  const matched = [...manualPairs];
  const suggested = [];
  const possible = [];
  for (const pair of detected || []) {
    if (rejectedKeys.has(pair.key)) continue;
    if (manualRowIds.has(pair.outId) || manualRowIds.has(pair.inId)) continue;
    if (pair.state === 'matched' || acceptedKeys.has(pair.key)) {
      matched.push({ ...pair, state: 'matched' });
    } else if (pair.state === 'suggested') suggested.push(pair);
    else possible.push(pair);
  }
  return { matched, suggested, possible };
}

/* ------------------------------------------------------------------ */
/* Transfer payload + batch runner                                     */
/* ------------------------------------------------------------------ */

/**
 * Transfer payload for the existing adapter API (POST /transfers).
 * `fromAccountId`/`toAccountId` may be overridden by the user in the
 * preview (direction/account correction); when the direction is
 * swapped against the statement signs, sent/received swap with it.
 * Fee is 0 unless the statement printed an explicit fee that
 * explains the amount difference.
 */
export function buildTransferPayload(pair, outRow, inRow, {
  accountsById = new Map(), fromAccountId, toAccountId, fileNames = {},
} = {}) {
  const swapped = fromAccountId !== undefined && toAccountId !== undefined
    && String(fromAccountId) === String(inRow.accountId)
    && String(toAccountId) === String(outRow.accountId);
  const fromId = fromAccountId ?? outRow.accountId;
  const toId = toAccountId ?? inRow.accountId;
  const sentCents = swapped ? pair.receivedCents : pair.sentCents;
  const receivedCents = swapped ? pair.sentCents : pair.receivedCents;
  const fromAccount = accountsById.get(String(fromId));
  const toAccount = accountsById.get(String(toId));
  const crossCurrency = Boolean(fromAccount?.currency && toAccount?.currency
    && fromAccount.currency !== toAccount.currency);
  const description = norm(outRow.description) && norm(outRow.description) !== 'Bank transaction'
    ? norm(outRow.description)
    : `Transfer ${fromAccount?.name || 'account'} to ${toAccount?.name || 'account'}`;
  const notes = [
    'Imported from bank statements as an internal transfer between your own accounts.',
    `Money out: ${outRow.date} ${norm(outRow.description)}`
      + `${fileNames[outRow.fileId] ? ` (${fileNames[outRow.fileId]})` : ''}.`,
    `Money in: ${inRow.date} ${norm(inRow.description)}`
      + `${fileNames[inRow.fileId] ? ` (${fileNames[inRow.fileId]})` : ''}.`,
    pair.level === 'manual'
      ? 'Matched by you in the import preview.'
      : `Match confidence ${pair.score}/100: ${pair.reasons.join('; ')}.`,
  ].join(' ');
  const payload = {
    from_account_id: Number(fromId) || fromId,
    to_account_id: Number(toId) || toId,
    category_id: null,
    amount: sentCents / 100,
    fee: (pair.feeCents || 0) / 100,
    date: swapped ? inRow.date : outRow.date,
    description: description.slice(0, 500),
    notes,
  };
  if (crossCurrency || receivedCents !== sentCents) {
    payload.to_amount = receivedCents / 100;
  }
  if (crossCurrency && sentCents > 0) {
    payload.exchange_rate = Math.round((receivedCents / sentCents) * 1e8) / 1e8;
  }
  return payload;
}

/**
 * Create the confirmed batch one item at a time: matched pairs via
 * createTransfer, unmatched rows via createTransaction. A failure
 * never stops the rest and is reported per item — partial imports
 * are reported honestly, never as full success.
 * prepared: [{ kind: 'transaction'|'transfer', row?, pair?, payload }]
 */
export async function importStatementBatch(prepared, {
  createTransaction, createTransfer,
}) {
  const created = [];
  const failed = [];
  for (const item of prepared || []) {
    try {
      const create = item.kind === 'transfer' ? createTransfer : createTransaction;
      // eslint-disable-next-line no-await-in-loop
      const result = await create(item.payload);
      created.push({ ...item, result });
    } catch (error) {
      failed.push({
        ...item,
        message: error?.message || String(error || 'Import failed.'),
      });
    }
  }
  return { created, failed };
}
