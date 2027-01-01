import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildReportEmail, buildReportPdfBlob } from '../src/lib/adapter-pdf.js';
import { APP_VERSION } from '../src/utils.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const pdf = read('src/lib/adapter-pdf.js');
const reports = read('src/views/Reports.jsx');
const styles = read('src/styles.css');
const charts = read('src/components/charts.jsx');
const printCss = reports.slice(reports.indexOf('@media print{'));
const genericPrint = styles.slice(styles.indexOf('v13.3 — report colours only'));

// v13.3: every report colour at 40% -- main #00cdc6, Income
// #4DE58C, Expenses #DF2020, Saving #20dfcc, Debt #DF8F20.
// Print/email use rgba(..., .4); the PDF writer has no alpha, so
// it uses the exact blends on white. Small text, chart lines and
// progress indicators keep darkened readable variants.
const PALETTE = [
  // [name, source, rgba, blend, pdf rgb operator]
  ['main', '#00cdc6', 'rgba(0,205,198,.4)', '#99EBE8', '0.600 0.922 0.910'],
  ['income', '#4DE58C', 'rgba(77,229,140,.4)', '#B8F5D1', '0.722 0.961 0.820'],
  ['expenses', '#DF2020', 'rgba(223,32,32,.4)', '#F2A6A6', '0.949 0.651 0.651'],
  ['saving', '#20dfcc', 'rgba(32,223,204,.4)', '#A6F2EB', '0.651 0.949 0.922'],
  ['debt', '#DF8F20', 'rgba(223,143,32,.4)', '#F2D2A6', '0.949 0.824 0.651'],
];

const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

const report = {
  scope: 'combined', scope_label: 'Combined', base_currency: 'EUR',
  period: { label: 'December 2026', start: '2026-12-01', end: '2026-12-31' },
  prepared_for: { name: 'Test User' },
  finance: {
    income: 3200, expenses: 2100, expense: 2100, net: 1100, saving: 400,
    debt_received: 150, debt_paid: 80, debt_movement_abs: 230,
    transactions_count: 42, total_balance_base: 5000,
    monthly: [{
      month: '2026-12', income: 3200, expenses: 2100, expense: 2100,
      saving: 400, debt_received: 150, debt_paid: 80, debt_net: 70,
      debt_gross: 230, net: 1100, transactions_count: 42,
    }],
    spending_by_category: [
      { category_name: 'Food', amount: 900, count: 20 },
      { category_name: 'Rent', amount: 800, count: 1 },
      { category_name: 'Transport', amount: 400, count: 9 },
    ],
    by_type: [], by_subtype: [], by_direction: [], by_category: [],
    accounts: [],
  },
  trading: {
    total_trades: 4, closed_trades: 4, open_trades: 0, pending_trades: 0,
    cancelled_trades: 0, wins: 3, losses: 1, win_rate: 75, net_pnl: 120,
    profit_factor: 2.1, average_risk_reward: 1.8, max_drawdown: 30,
    monthly: [{ month: '2026-12', trades: 4, net_pnl: 120 }],
    by_instrument: [{ name: 'XAUUSD', trades: 4, win_rate: 75, net_pnl: 120 }],
    by_strategy: [], by_session: [], trades: [],
  },
  budgets: null, planning: null, work: null,
};

test('v13.14.5 version in every copy', () => {
  assert.equal(APP_VERSION, '15.0.2');
  for (const f of ['src/lib/money.js', 'src/lib/compute.js', 'src/utils.js',
    'package.json', 'package-lock.json',
    'edge-functions/admin-actions.ts', 'edge-functions/ai-assistant.ts',
    'edge-functions/delete-account.ts', 'edge-functions/send-email.ts']) {
    assert.ok(/13\.(?:18\.[1234]|19\.\d+|20\.\d+|21\.\d+)|1[45]\.\d+\.\d+/.test(read(f)), f); // frontend 13.18.2 / schema+Edge 13.18.1
    assert.ok(!read(f).includes('13.2.0'), `${f} has no stale version`);
  }
});

test('v13.3 blends are the exact 40%-on-white values', () => {
  for (const [name, source, , blend] of PALETTE) {
    const computed = '#' + [1, 3, 5].map((i) => Math
      .round(parseInt(source.slice(i, i + 2), 16) * 0.4 + 255 * 0.6)
      .toString(16).padStart(2, '0')).join('').toUpperCase();
    assert.equal(computed, blend, `${name} ${source} at 40% is ${blend}`);
  }
});

test('v13.3 PDF: 40% blends in header, KPIs, charts and legends', async () => {
  for (const [name, blend] of [['MAIN', '#99EBE8'],
    ['FILL_INCOME', '#B8F5D1'], ['FILL_EXPENSES', '#F2A6A6'],
    ['FILL_SAVING', '#A6F2EB'], ['FILL_DEBT', '#F2D2A6']]) {
    assert.ok(pdf.includes(`const ${name} = hex('${blend}')`),
      `${name} is the 40% blend ${blend}`);
  }
  for (const token of ["semantic: 'income'", "semantic: 'expenses'",
    "semantic: 'saving'", "semantic: 'debt'",
    "{ label: 'Income', color: FILL_INCOME",
    "label: 'Expenses', color: FILL_EXPENSES",
    "label: 'Saving', color: FILL_SAVING",
    "label: 'Debt paid', color: FILL_DEBT",
    "label: 'Debt received', color: FILL_DEBT",
    'v >= 0 ? FILL_INCOME : FILL_EXPENSES',
    'expenses: { fill: FILL_EXPENSES, text: NAVY }',
    'saving: { fill: FILL_SAVING, text: NAVY }']) {
    assert.ok(pdf.includes(token), `adapter-pdf wires ${token}`);
  }
  const raw = Buffer.from(await buildReportPdfBlob(report, null).arrayBuffer())
    .toString('latin1');
  for (const [name, , , blend, rgb] of PALETTE) {
    assert.ok(raw.includes(`${rgb} rg`),
      `PDF ${name} blend ${blend} operator ${rgb} rg`);
  }
});

test('v13.3 print: rgba .4 in header, KPIs, charts, legends, badges', () => {
  assert.ok(printCss.includes('background:rgba(0,205,198,.4);color:#104641'),
    'print header band main at 40%');
  assert.ok(printCss.includes('background:rgba(0,205,198,.4)!important'),
    'print table headers main at 40%');
  assert.ok(genericPrint.includes('th{background:rgba(0,205,198,.4)!important'),
    'generic print table headers main at 40%');
  for (const token of [
    '.stat-semantic-income{background:rgba(77,229,140,.4)!important;border-color:rgba(77,229,140,.4)!important}',
    '.stat-semantic-expenses{background:rgba(223,32,32,.4)!important;border-color:rgba(223,32,32,.4)!important}',
    '.stat-semantic-saving{background:rgba(32,223,204,.4)!important;border-color:rgba(32,223,204,.4)!important}',
    '.stat-semantic-debt{background:rgba(223,143,32,.4)!important;border-color:rgba(223,143,32,.4)!important}',
    'path[fill="#34c795"]{fill:rgba(77,229,140,.4)!important}',
    'path[fill="#f26d85"]{fill:rgba(223,32,32,.4)!important}',
    'path[fill="#20dfcc"]{fill:rgba(32,223,204,.4)!important}',
    'path[fill="#df8f20"]{fill:rgba(223,143,32,.4)!important}',
    'path[fill="#a78bfa"]{fill:rgba(223,143,32,.4)!important}',
    '.recharts-pie-sector:nth-child(1) path{fill:rgba(0,205,198,.4)!important}',
    '.recharts-pie-sector:nth-child(2) path{fill:rgba(223,32,32,.4)!important}',
    '.recharts-pie-sector:nth-child(3) path{fill:rgba(32,223,204,.4)!important}',
    '.recharts-pie-sector:nth-child(4) path{fill:rgba(223,143,32,.4)!important}',
    '.recharts-pie-sector:nth-child(5) path{fill:rgba(77,229,140,.4)!important}',
    '.chart-legend-row:nth-child(1) .legend-dot{background:rgba(0,205,198,.4)!important}',
    '.chart-legend-row:nth-child(2) .legend-dot{background:rgba(223,32,32,.4)!important}',
    '.chart-legend-row:nth-child(3) .legend-dot{background:rgba(32,223,204,.4)!important}',
    '.chart-legend-row:nth-child(4) .legend-dot{background:rgba(223,143,32,.4)!important}',
    '.chart-legend-row:nth-child(5) .legend-dot{background:rgba(77,229,140,.4)!important}',
    '.badge-income{background:rgba(77,229,140,.4)!important;color:#104641!important;border-color:rgba(77,229,140,.4)!important}',
    '.badge-expenses,.fj-doc .badge-expense{background:rgba(223,32,32,.4)!important;color:#104641!important;border-color:rgba(223,32,32,.4)!important}',
    '.badge-saving{background:rgba(32,223,204,.4)!important;color:#104641!important;border-color:rgba(32,223,204,.4)!important}',
    '.badge-debt{background:rgba(223,143,32,.4)!important;color:#104641!important;border-color:rgba(223,143,32,.4)!important}',
    "semantic: 'income'", "semantic: 'expenses'",
    "semantic: 'saving'", "semantic: 'debt'"]) {
    assert.ok(reports.includes(token), `Reports print wires ${token}`);
  }
  // Navy text on every semantic KPI card (no white/near-black left).
  assert.ok(!printCss.includes('color:#FFFFFF!important'),
    'no white text on pale 40% fills');
  assert.ok(!printCss.includes('#081f1c'), 'no near-black saving text left');
  // Debt received keeps a distinct screen fill from saving, so the
  // print selectors above can tell the two series apart.
  assert.ok(charts.includes("debtReceived: '#a78bfa'"), 'debt received violet, distinct from saving blue');
  assert.ok(charts.includes("saving: '#3d8fe8'"), 'saving blue, clearly apart from income green, >=3:1 on black');
  assert.ok(reports.includes('path[fill="#3d8fe8"]{fill:rgba(32,223,204,.4)!important}'), 'print palette unchanged for saving');
  assert.ok(charts.includes("debt: '#df8f20'"), 'debt orange >=3:1 on Jet Black');
  assert.ok(charts.includes('saving: CH.saving'));
  // Generic print chart/legend recolour at 40%; strokes and
  // progress indicators keep darkened readable variants.
  for (const token of [
    'path[fill="#00cdc6"]{fill:rgba(0,205,198,.4)!important}',
    'path[fill="#34c795"]{fill:rgba(77,229,140,.4)!important}',
    'path[fill="#f26d85"]{fill:rgba(223,32,32,.4)!important}',
    'path[fill="#e8ba57"]{fill:rgba(223,143,32,.4)!important}',
    'path[fill="rgba(0,205,198,.55)"]{fill:rgba(0,205,198,.4)!important}',
    '.legend-dot[style*="rgb(52, 199, 149)"]{background:rgba(77,229,140,.4)!important}',
    '.legend-dot[style*="rgb(242, 109, 133)"]{background:rgba(223,32,32,.4)!important}',
    '.legend-dot[style*="rgb(232, 186, 87)"]{background:rgba(223,143,32,.4)!important}',
    'path[stroke="#f26d85"]{stroke:#C91D1D!important}',
    '.progress-fill{background:#017c70!important',
    '.progress-fill.over,.progress-fill.danger{background:#C91D1D!important}',
    '.progress-fill.warn{background:#915D15!important}']) {
    assert.ok(genericPrint.includes(token), `generic print wires ${token}`);
  }
});

test('v13.3 email: rgba .4 header and KPI rows, navy text', () => {
  const { html } = buildReportEmail(report, 'Test User', 'report.pdf');
  assert.ok(html.includes('background:rgba(0,205,198,.4);color:#104641'),
    'email header band main at 40%');
  for (const [, , rgba] of PALETTE.slice(1)) {
    assert.ok(html.includes(`background:${rgba}`), `email KPI fill ${rgba}`);
  }
  assert.ok(!html.includes('color:#FFFFFF'), 'no white text on pale fills');
  assert.ok(!html.includes('#081f1c'), 'no near-black saving text left');
});

test('v13.3 no top accent lines on boxes/cards, no heading underline accent', () => {
  assert.ok(!pdf.includes('top + 1, x + cardW - pad'),
    'no KPI top accent line in PDF');
  assert.ok(!pdf.includes('MARGIN + 36'), 'no heading underline accent segment in PDF');
  assert.ok(pdf.includes('No heading underline accent segment'));
  assert.ok(pdf.includes('NO top accent'));
  assert.ok(printCss.includes('border-top:1.5px solid #DCE5EC!important'));
  assert.ok(printCss.includes('.fj-doc .section-head::after{display:none}'));
  assert.ok(printCss.includes('border-bottom:1.5px solid rgba(0,205,198,.4)'),
    'header band bottom border is the 40% band colour itself');
  assert.ok(genericPrint.includes('.stat::before,.hero::before{display:none!important}'));
  const { html } = buildReportEmail(report, 'Test User', 'report.pdf');
  assert.ok(!html.includes('border-bottom:2px'), 'no email header accent line');
});

test('v13.3 report text contrast is readable (>= 4.5:1)', () => {
  const pairs = [
    // Navy on every 40% blend (header, table headers, KPI cards,
    // badges, email KPI rows).
    ...PALETTE.map(([, , , blend]) => ['#104641', blend]),
    ['#015f56', '#99EBE8'], // main-dark label on header band
    ['#145c55', '#99EBE8'], // blue sub-label on header band
    ['#202C39', '#FFFFFF'], ['#202C39', '#F0F4F7'],
    ['#5D6B7A', '#FFFFFF'], ['#5D6B7A', '#F0F4F7'],
    ['#2A7E4D', '#FFFFFF'], ['#2A7E4D', '#F0F4F7'], // Income text
    ['#C91D1D', '#FFFFFF'], ['#C91D1D', '#F0F4F7'], // Expenses text
    ['#0b6e66', '#FFFFFF'], ['#0b6e66', '#F0F4F7'], // Saving text
    ['#915D15', '#FFFFFF'], ['#915D15', '#F0F4F7'], // Debt text
    ['#017c70', '#FFFFFF'], // net line / main-colour text
  ];
  for (const [fg, bg] of pairs) {
    assert.ok(contrast(fg, bg) >= 4.5,
      `${fg} on ${bg} is ${contrast(fg, bg).toFixed(2)}:1`);
  }
});

test('v13.3 colours only: sizes, layout and pagination values unchanged', () => {
  for (const token of ['const PAGE_W = 595.28', 'const PAGE_H = 841.89',
    'const MARGIN = 38', 'const BOTTOM = PAGE_H - 48',
    'const PAGE_TOP = 50', 'CONTENT_W, 34, 3, MAIN',
    'const rowH = Math.max(this.sp(36)']) {
    assert.ok(pdf.includes(token), `adapter-pdf keeps ${token}`);
  }
  for (const token of ['.fj-print-title{font-size:14.5pt',
    'font-size:8.8pt;line-height:1.36', 'padding:5px 7px!important',
    'border-top:1.5px solid #DCE5EC!important',
    '.fj-doc .chart-box-lg{height:160px!important}']) {
    assert.ok(printCss.includes(token), `Reports print CSS keeps ${token}`);
  }
});
