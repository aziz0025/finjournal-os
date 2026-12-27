// FinJournal OS v13.17.0 — trilingual EN/DE/FA.
// Exhaustive source-string coverage plus behaviour checks for the
// dictionary, DOM translator, locale formatters, CSV/PDF/email,
// profile-language persistence wiring, SQL delta and preservation
// of the strict M5 / RR>=3 / background / Telegram rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extractVisibleStrings, invariantReason }
  from '../scripts/extract-i18n-strings.mjs';
import { I18N_ENTRIES } from '../src/lib/i18n-dictionary.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

/* ---- minimal fake DOM (installed before importing i18n) ---- */
class FakeText {
  constructor(value, parent) {
    this.nodeType = 3; this.nodeValue = value; this.parentElement = parent;
  }
}
class FakeElement {
  constructor(tag, attrs = {}, parent = null) {
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.attrs = new Map(Object.entries(attrs));
    this.children = [];
    this.parentElement = parent;
    this.dataset = {};
    this.lang = ''; this.dir = '';
  }
  append(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  text(value) { return this.append(new FakeText(value, this)); }
  getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }
  setAttribute(name, value) { this.attrs.set(name, String(value)); }
  closest(selector) {
    const parts = selector.split(',').map((s) => s.trim());
    let el = this;
    while (el) {
      for (const part of parts) {
        if (part.startsWith('[')) {
          const m = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(part);
          if (m && el.getAttribute(m[1]) != null
            && (m[2] === undefined || el.getAttribute(m[1]) === m[2])) return el;
        } else if (part.startsWith('.')) {
          if ((el.getAttribute('class') || '').split(/\s+/).includes(part.slice(1))) return el;
        } else if (el.tagName === part.toUpperCase()) return el;
      }
      el = el.parentElement;
    }
    return null;
  }
  descendants(out = []) {
    for (const child of this.children) {
      if (child.nodeType === 1) { out.push(child); child.descendants(out); }
    }
    return out;
  }
  querySelectorAll(selector) {
    const attrs = [...selector.matchAll(/\[([\w-]+)\]/g)].map((m) => m[1]);
    return this.descendants().filter((el) => attrs.some(
      (a) => el.getAttribute(a) != null
        && (a !== 'label' || el.tagName === 'OPTGROUP')));
  }
}
const documentElement = new FakeElement('html');
const body = documentElement.append(new FakeElement('body'));
const heading = body.append(new FakeElement('h1'));
const headingText = heading.text('Settings');
const button = body.append(new FakeElement('button', { title: 'Save settings' }));
const buttonText = button.text('Save settings');
const input = body.append(new FakeElement('input', {
  placeholder: 'Search', value: 'Settings',
}));
const editable = body.append(new FakeElement('div', { contenteditable: 'true' }));
const editableText = editable.text('Settings');
const userRegion = body.append(new FakeElement('div', { 'data-no-translate': '' }));
const userText = userRegion.text('Settings');
const note = body.append(new FakeElement('p'));
const noteText = note.text('Ahmad paid the rent in Kabul');

const storageData = new Map();
globalThis.localStorage = {
  getItem: (k) => storageData.get(k) ?? null,
  setItem: (k, v) => storageData.set(k, String(v)),
};
let observerCallback = null;
globalThis.MutationObserver = class {
  constructor(cb) { observerCallback = cb; }
  observe() {}
};
globalThis.CustomEvent = class {
  constructor(type, init) { this.type = type; this.detail = init?.detail; }
};
const dispatched = [];
globalThis.dispatchEvent = (event) => { dispatched.push(event); return true; };
globalThis.document = {
  documentElement,
  body,
  title: 'FinJournal OS — Personal Finance & Trading Journal',
  createTreeWalker(root) {
    const texts = [];
    const walk = (node) => {
      for (const child of node.children || []) {
        if (child.nodeType === 3) texts.push(child);
        else walk(child);
      }
    };
    walk(root);
    let i = -1;
    return {
      currentNode: null,
      nextNode() {
        i += 1;
        this.currentNode = texts[i] || null;
        return Boolean(this.currentNode);
      },
    };
  },
};

const i18n = await import('../src/lib/i18n.js');
const utils = await import('../src/utils.js');
const money = await import('../src/lib/money.js');
const pdf = await import('../src/lib/adapter-pdf.js');

test('v13.17.0 coverage: every extracted visible string translated or invariant', () => {
  const entries = extractVisibleStrings();
  const have = new Map(I18N_ENTRIES.map(([en, de, fa]) => [en, { de, fa }]));
  const missing = entries.filter((e) => !have.has(e.s) && !invariantReason(e.s));
  assert.deepEqual(
    missing.map((e) => `${JSON.stringify(e.s)} (${e.src[0]})`), [],
    'untranslated visible strings remain',
  );
  assert.ok(entries.length > 5500, `extracted ${entries.length}`); // chart/SMC/signal strings removed v13.18.1
  assert.ok(I18N_ENTRIES.length > 4000, `dictionary ${I18N_ENTRIES.length}`);
});

test('v13.17.0 dictionary quality: unique, complete, placeholders preserved', () => {
  const seen = new Set();
  const placeholders = (s) => [...s.matchAll(/\{(\d+)\}/g)].map((m) => m[1]).sort();
  for (const [en, de, fa] of I18N_ENTRIES) {
    assert.ok(en && !seen.has(en), `duplicate/empty key ${JSON.stringify(en)}`);
    seen.add(en);
    assert.ok(de?.trim(), `missing German for ${JSON.stringify(en)}`);
    assert.ok(fa?.trim(), `missing Persian for ${JSON.stringify(en)}`);
    assert.deepEqual(placeholders(de), placeholders(en), `DE placeholders ${en}`);
    assert.deepEqual(placeholders(fa), placeholders(en), `FA placeholders ${en}`);
  }
});

test('v13.17.0 language state: English default, normalisation, persistence', async () => {
  assert.equal(i18n.getLanguage(), 'en');
  assert.equal(i18n.normalizeLanguage('DE'), 'de');
  assert.equal(i18n.normalizeLanguage('fa-AF'), 'fa');
  assert.equal(i18n.normalizeLanguage('fr'), null);
  assert.equal(i18n.normalizeLanguage(null), null);
  assert.equal(i18n.getDirection(), 'ltr');
  await i18n.setLanguage('de');
  assert.equal(storageData.get('fj-language'), 'de');
  assert.equal(documentElement.lang, 'de');
  assert.equal(documentElement.dir, 'ltr');
  assert.equal(dispatched.at(-1).detail, 'de');
  await i18n.setLanguage('fa');
  assert.equal(documentElement.lang, 'fa');
  assert.equal(documentElement.dir, 'rtl');
  assert.equal(i18n.isRtl(), true);
  await i18n.setLanguage('not-a-language');
  assert.equal(i18n.getLanguage(), 'en');
});

test('v13.17.0 translateText: exact, dynamic, unknown/user text unchanged', async () => {
  await i18n.setLanguage('de');
  assert.equal(i18n.translateText('Settings'), 'Einstellungen');
  assert.equal(i18n.translateText('Hello Ahmad,'), 'Hallo Ahmad,');
  assert.equal(i18n.translateText('Page 2 of 5'), 'Seite 2 von 5');
  assert.equal(i18n.translateText('Ahmad paid the rent in Kabul'),
    'Ahmad paid the rent in Kabul');
  assert.equal(i18n.translateText('Type DELETE to confirm'),
    'Geben Sie DELETE ein, um zu bestätigen');
  assert.equal(i18n.translateText('DELETE'), 'DELETE');
  assert.equal(i18n.translateText('RESTORE'), 'RESTORE');
  await i18n.setLanguage('fa');
  assert.equal(i18n.translateText('Settings'), 'تنظیمات');
  assert.equal(i18n.translateText('Hello Ahmad,'), 'سلام Ahmad،');
  assert.equal(i18n.translateText('Page 2 of 5'), 'صفحه ۲ از ۵');
  assert.equal(i18n.translateText('Ahmad paid the rent in Kabul'),
    'Ahmad paid the rent in Kabul');
  await i18n.setLanguage('en');
  assert.equal(i18n.translateText('Settings'), 'Settings');
});

test('v13.17.0 DOM translator: attributes, skipped regions, restore, observer', async () => {
  await i18n.setLanguage('de');
  assert.equal(headingText.nodeValue, 'Einstellungen');
  assert.equal(buttonText.nodeValue, 'Einstellungen speichern');
  assert.equal(button.getAttribute('title'), 'Einstellungen speichern');
  assert.equal(input.getAttribute('placeholder'), 'Suche');
  assert.equal(input.getAttribute('value'), 'Settings', 'input value untouched');
  assert.equal(editableText.nodeValue, 'Settings', 'contenteditable skipped');
  assert.equal(userText.nodeValue, 'Settings', 'data-no-translate skipped');
  assert.equal(noteText.nodeValue, 'Ahmad paid the rent in Kabul');

  // React writes new English into the same node: observer retranslates.
  headingText.nodeValue = 'Language';
  observerCallback([{ type: 'characterData', target: headingText }]);
  assert.equal(headingText.nodeValue, 'Sprache');

  await i18n.setLanguage('fa');
  assert.equal(headingText.nodeValue, 'زبان');
  assert.equal(buttonText.nodeValue, 'ذخیره تنظیمات');
  await i18n.setLanguage('en');
  assert.equal(headingText.nodeValue, 'Language', 'English restored exactly');
  assert.equal(buttonText.nodeValue, 'Save settings');
  assert.equal(button.getAttribute('title'), 'Save settings');
  assert.equal(input.getAttribute('placeholder'), 'Search');
});

test('v13.17.0 locale formatters: EN unchanged, DE/FA localised, Gregorian FA', async () => {
  await i18n.setLanguage('en');
  assert.equal(utils.fmtMoney(1234.56, 'EUR'), '1,234.56 EUR');
  assert.equal(utils.fmtDate('2026-01-02'), '02/Jan/2026');
  assert.equal(utils.fmtPct(0.62), '62.0%');
  assert.equal(money.fmtPct(62), '62%');

  await i18n.setLanguage('de');
  assert.equal(utils.fmtMoney(1234.56, 'EUR'), '1.234,56 EUR');
  assert.equal(utils.fmtDate('2026-01-02'), '02.01.2026');
  assert.match(utils.fmtPct(0.62), /^62,0\s%$/);
  assert.match(utils.monthLabelLong('2026-01'), /^Jan 2026$/); // first three letters (v13.19.9)

  await i18n.setLanguage('fa');
  const faMoney = utils.fmtMoney(1234.56, 'EUR');
  assert.match(faMoney, /[۰-۹]/, 'Persian digits');
  assert.ok(faMoney.endsWith(' EUR'), 'currency code unchanged');
  const faDate = utils.fmtDate('2026-01-02');
  assert.match(faDate, /۲۰۲۶/, 'Gregorian year retained in Persian digits');
  assert.doesNotMatch(faDate, /۱۴۰/, 'not Jalali');
  assert.match(utils.fmtPct(0.62), /۶۲/);
  await i18n.setLanguage('en');
});

test('v13.17.0 CSV: headers/direction/totals translated, amounts machine-readable', async () => {
  const rows = [{
    date: '2026-01-02', description: 'Ahmad salary', direction: 'receive',
    amount: 1234.56, currency: 'EUR',
  }, {
    date: '2026-01-03', description: 'Rent', direction: 'payment',
    amount: 400, currency: 'EUR',
  }];
  await i18n.setLanguage('de');
  const de = utils.buildCsv(rows);
  assert.match(de, /Datum,Datum \(ISO\),Beschreibung,Richtung,Betrag,Währung/);
  assert.match(de, /02\.01\.2026,2026-01-02,Ahmad salary,Erhalten \(\+\),1234\.56,EUR/);
  assert.match(de, /Gesamt,,Nettosumme \(EUR\),Netto,834\.56,EUR/);
  await i18n.setLanguage('fa');
  const fa = utils.buildCsv(rows);
  assert.match(fa, /تاریخ/);
  assert.match(fa, /دریافت \(\+\)/);
  assert.match(fa, /1234\.56,EUR/, 'numeric amount unchanged');
  assert.match(fa, /2026-01-02/, 'ISO date unchanged');
  await i18n.setLanguage('en');
});

const report = {
  scope: 'combined', scope_label: 'Combined', base_currency: 'EUR',
  period: { label: '2026-01-01 to 2026-01-31', start: '2026-01-01', end: '2026-01-31' },
  prepared_for: { name: 'Test User' },
  finance: {
    income: 1234.56, expenses: 400, net: 834.56, saving: 50,
    debt_label: 'Debt movement (net)', debt_movement_abs: 20,
    transactions_count: 3, total_balance_base: 1231.27,
    by_type: [], spending_by_category: [], monthly: [], accounts: [],
  },
  trading: {
    total_trades: 2, closed_trades: 1, wins: 1, losses: 0,
    win_rate: 100, net_pnl: 32.89, by_instrument: [], by_strategy: [],
    by_session: [], monthly: [], trades: [],
  },
  budgets: null, planning: null, work: null,
};

async function pdfText(blob) {
  const raw = Buffer.from(await blob.arrayBuffer()).toString('latin1');
  return raw.replace(/\\([0-7]{3})/g, (m, oct) => String.fromCharCode(parseInt(oct, 8)))
    .replace(/\\([()\\])/g, '$1');
}

test('v13.17.0 report email/PDF: DE localised, FA email RTL, PDF English without the font', async () => {
  await i18n.setLanguage('de');
  const deEmail = pdf.buildReportEmail(report, 'Test User', 'report.pdf');
  assert.match(deEmail.subject, /Kombinierter Bericht/);
  assert.match(deEmail.text, /Hallo Test User,/);
  assert.match(deEmail.text, /Einkommen: 1\.234,56 EUR/);
  assert.match(deEmail.html, /dir="ltr" lang="de"/);
  assert.equal(pdf.formatReportDate('2026-03-02'), '02/Mär/2026');
  assert.equal(pdf.sanitizePdfText('Income'), 'Einkommen');
  const dePdf = await pdfText(pdf.buildReportPdfBlob(report, null));
  assert.match(dePdf, /FINANZBERICHT|Einkommen/);
  assert.match(dePdf, /Seite 1 von/);

  await i18n.setLanguage('fa');
  const faEmail = pdf.buildReportEmail(report, 'Test User', 'report.pdf');
  assert.match(faEmail.html, /dir="rtl" lang="fa"/);
  assert.match(faEmail.text, /سلام Test User،/);
  assert.match(faEmail.text, /درآمد:/);
  // Until the Persian typeface is loaded (tests/v14700-*), labels
  // stay English instead of becoming question marks.
  assert.equal(pdf.sanitizePdfText('Income'), 'Income');
  const faPdf = await pdfText(pdf.buildReportPdfBlob(report, null));
  assert.match(faPdf, /FINANCIAL REPORT/);
  assert.doesNotMatch(faPdf, /\?\?\?/);
  await i18n.setLanguage('en');
  assert.equal(pdf.formatReportDate('2026-03-02'), '02/Mar/2026');
});

test('v13.17.0 selector + profile persistence wiring', () => {
  const selector = read('src/components/LanguageSelector.jsx');
  assert.match(selector, /English/);
  assert.match(selector, /Deutsch/);
  assert.match(selector, /فارسی/);
  assert.match(selector, /data-no-translate/);
  assert.match(read('src/views/Auth.jsx'), /<LanguageSelector compact/);
  assert.match(read('src/views/Settings.jsx'), /<LanguageSelector hideLabel/);
  assert.match(read('src/main.jsx'), /initI18n\(\)/);
  const api = read('src/api.js');
  assert.match(api, /language: normalizeLanguage\(profile\.language\)/);
  assert.match(api, /Please choose English, Deutsch or فارسی\./);
  assert.match(api, /updates\.language = requestedLanguage/);
  assert.match(api, /language: normalizeLanguage\(ctx\.profile\.language\)/,
    'personal backup carries language');
  assert.match(api, /profileUpdates\.language = normalizeLanguage\(parsed\.profile\.language\)/,
    'restore applies language');
  assert.match(read('src/App.jsx'), /applyProfileLanguage\(user\)/);
});

test('v13.17.0 SQL delta: language column/check/default, idempotent, identical files', () => {
  const migration = read('supabase/migrations/0022_v13_17_0_trilingual.sql');
  const upgrade = read('upgrade-v13.17.0.sql');
  assert.equal(upgrade, migration);
  assert.match(migration, /add column if not exists language text not null default 'en'/);
  assert.match(migration, /check \(language in \('en', 'de', 'fa'\)\)/);
  assert.match(migration, /raw_user_meta_data ->> 'language'/);
  assert.match(migration, /'schema_version','13\.17\.0'/);
  assert.doesNotMatch(migration, /drop table|delete from public\.market|truncate/i);
  assert.match(read('setup.sql'), /v13\.17\.0 delta \(0022\)/);
  assert.match(read('upgrade.sql'), /v13\.17\.0 delta \(0022\)/);
});

test('v13.17.0 Edge email localisation wiring, JWT guidance preserved (Telegram removed v13.18.1)', () => {
  const email = read('supabase/functions/_shared/email.ts');
  assert.match(email, /uiLanguage\(target\.language\)/);
  assert.match(email, /dir="\$\{dir\}"/);
  const send = read('supabase/functions/send-email/index.ts');
  assert.match(send, /extraEmails/);
  assert.match(send, /uiLanguage/);
  const market = read('supabase/functions/market-prices/index.ts');
  assert.doesNotMatch(market, /ownerTelegramLanguage|formatTelegramSignalMessage/);
  assert.match(read('edge-functions/market-prices.ts'), /v13.18.1/);
  assert.match(read('README.md'), /Verify JWT OFF for\s+`market-prices` only/);
});

test('v13.17.0 preservation: design, navigation, strict M5 RR>=3 background', () => {
  const css = read('src/styles.css');
  assert.match(css, /#000000/);
  assert.match(css, /#0A0A0A/i);
  assert.match(css, /#00cdc6/i);
  assert.match(css, /\[dir="rtl"\]/);
  assert.match(css, /overflow-wrap|hyphens/);
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.version, '14.18.0');
  assert.equal(JSON.parse(read('public/version.json')).version, '14.18.0');
  assert.match(read('src/utils.js'), /APP_VERSION = '14.18.0'/);
});
