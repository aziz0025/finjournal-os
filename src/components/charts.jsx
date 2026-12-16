import React, { useId } from 'react';
import {
  ResponsiveContainer, AreaChart, Area, BarChart, Bar, LineChart, Line, ComposedChart,
  PieChart, Pie, Cell, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ReferenceLine, LabelList,
} from 'recharts';
import {
  chartDateLabel, chartTickInterval, clampPercent, countLabel, fmtDate, fmtMoney,
  fmtPct, monthLabel, normalizeZero,
} from '../lib/money.js';
import { Icon } from './ui.jsx';

/* ------------------------------------------------------------------ *
 * FinJournal OS chart design system (v11)
 * One restrained palette: a single blue family for series and
 * categories, green/red only where the sign itself is the meaning
 * (income vs expense, profit vs loss, over plan), neutral slate for
 * everything else (planned, debt, "Other"). No rainbow categorical
 * colours: categories walk the blue scale, light/dark interleaved so
 * neighbouring slices stay distinguishable.
 * Debt is ALWAYS plotted as a positive magnitude (never below zero):
 * received and paid are separate series, and a combined bar is
 * "Debt movement" (gross) — the net is never labelled received/paid.
 * Legacy keys (turquoise, amber, violet, ...) are kept so existing
 * callers keep working, but they now resolve inside the palette.
 * ------------------------------------------------------------------ */

export const BLUE = {
  900: '#172554', 800: '#1e40af', 700: '#1d4ed8', 600: '#2563eb',
  500: '#3b82f6', 400: '#60a5fa', 300: '#93c5fd', 200: '#bfdbfe', 100: '#dbeafe',
};
export const SLATE = {
  700: '#334155', 600: '#475569', 500: '#64748b', 400: '#94a3b8', 300: '#cbd5e1',
};
export const POSITIVE = '#28b586';
export const NEGATIVE = '#ef617c';
/** Categorical scale: blue family only, interleaved for contrast. */
export const BLUE_SCALE = [
  BLUE[600], BLUE[300], BLUE[800], BLUE[400], '#0ea5e9',
  BLUE[200], BLUE[500], BLUE[700], '#7dd3fc', SLATE[500],
  SLATE[400], SLATE[300],
];
export const PALETTE = BLUE_SCALE;

export const CH = {
  // primary series
  blue: '#2f9bf0', deepBlue: BLUE[800], sky: BLUE[400],
  // legacy aliases, remapped into the palette
  turquoise: BLUE[600], cyan: BLUE[500], teal: BLUE[500], mint: BLUE[300],
  indigo: BLUE[700], violet: SLATE[500], amber: SLATE[500],
  // sign colours — the only green/red in the system
  green: POSITIVE, red: NEGATIVE, rose: NEGATIVE,
  // chrome (mid-tone neutrals, legible on light and dark cards)
  grid: 'rgba(128,150,179,.14)', axis: 'rgba(128,150,179,.42)',
  muted: '#8096b3', text: '#eef3fb', track: 'rgba(128,150,179,.22)',
  // semantic series
  planned: SLATE[400], actual: '#2f9bf0', over: NEGATIVE, near: '#e0aa3e',
  income: POSITIVE, expense: NEGATIVE, saving: BLUE[400], debt: SLATE[500], net: '#2f9bf0',
};
export const CHART_COLORS = CH;
export const tick = { fontSize: 12, fill: '#8096b3' };
export const tickSmall = { fontSize: 11, fill: '#8096b3' };
export const tooltipStyle = {
  background: 'rgba(15,23,42,.96)', border: '1px solid rgba(148,163,184,.35)',
  borderRadius: 8, color: '#eef4fb', boxShadow: '0 8px 24px rgba(15,23,42,.28)', fontSize: 13,
};

/**
 * Categorical colour guard: a caller-supplied colour is honoured only
 * if it already sits in the blue / green / red / neutral families
 * (e.g. win/loss donuts, seeded type colours). Anything else — an old
 * stored rainbow colour, say — falls back to the blue scale, so a
 * chart can never turn into a fruit salad because of stored data.
 */
export function categoricalColor(color, index = 0) {
  const fallback = BLUE_SCALE[Math.abs(index) % BLUE_SCALE.length];
  if (!color || typeof color !== 'string') return fallback;
  const m = color.trim().match(/^#([0-9a-f]{6})$/i);
  if (!m) return fallback;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255; const g = (n >> 8) & 255; const b = n & 255;
  const max = Math.max(r, g, b); const min = Math.min(r, g, b);
  if (max - min < 28) return color; // neutral grey/slate
  let hue = 0;
  if (max === r) hue = ((g - b) / (max - min)) % 6;
  else if (max === g) hue = (b - r) / (max - min) + 2;
  else hue = (r - g) / (max - min) + 4;
  hue = (hue * 60 + 360) % 360;
  const inFamily = hue >= 185 && hue <= 248 // blues (incl. sky/indigo edge)
    || (hue >= 110 && hue <= 165) // greens
    || hue <= 12 || hue >= 335; // reds
  return inFamily ? color : fallback;
}

const REDUCED = typeof window !== 'undefined'
  && typeof window.matchMedia === 'function'
  && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
export const ANIM = REDUCED
  ? { isAnimationActive: false }
  : { isAnimationActive: true, animationDuration: 450, animationEasing: 'ease-out' };

const num = (v) => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};
const truncate = (s, max = 18) => {
  const str = String(s ?? '—');
  return str.length > max ? `${str.slice(0, max - 1)}…` : str;
};

/** Compact axis money: 950 EUR · 12.5k EUR · 1.24M EUR (sign preserved). */
export const axisMoney = (base) => (v) => {
  const n = normalizeZero(Number(v), 2);
  if (!Number.isFinite(n)) return '';
  const abs = Math.abs(n);
  let short;
  if (abs >= 1e6) short = `${(n / 1e6).toLocaleString('en-US', { maximumFractionDigits: 2 })}M`;
  else if (abs >= 1000) short = `${(n / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 })}k`;
  else short = n.toLocaleString('en-US', { maximumFractionDigits: abs < 10 && abs % 1 !== 0 ? 1 : 0 });
  return base ? `${short} ${base}` : short;
};
export const axisHours = (v) => `${Number(v || 0).toLocaleString('en-US', { maximumFractionDigits: 0 })}h`;

/** "Dec ’26" for axes; full monthLabel stays in tooltips. */
export function shortMonthLabel(m) {
  if (!m) return '';
  const [y, mo] = String(m).split('-').map(Number);
  if (!y || !mo) return String(m);
  const name = new Date(y, mo - 1, 1).toLocaleDateString('en-GB', { month: 'short' });
  return `${name} ’${String(y).slice(2)}`;
}
const shortDate = (d) => {
  if (!d) return '';
  const dt = new Date(`${String(d).slice(0, 10)}T00:00:00`);
  return Number.isNaN(dt.getTime()) ? String(d)
    : dt.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
};
const fullDate = (d) => {
  if (!d) return '';
  const dt = new Date(`${String(d).slice(0, 10)}T00:00:00`);
  return Number.isNaN(dt.getTime()) ? String(d)
    : dt.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
};

/* ---------------- solid fills (v11: no gradients anywhere) ---------------- */
const useUid = () => useId().replace(/[^a-zA-Z0-9]/g, '');

/** Legacy export kept for callers; v11 area fills are solid low-alpha. */
export const areaGradient = () => null;
export function barGradient() { return null; }
const barDefs = () => null;
const FILL_COLORS = {
  income: CH.income, expense: CH.expense, saving: CH.saving, debt: CH.debt,
  debtPaid: SLATE[600], debtReceived: SLATE[300],
  pos: CH.green, neg: CH.red, actual: CH.actual, over: CH.over, near: CH.near,
  planned: CH.planned, under: CH.blue, regular: CH.blue, overtime: BLUE[300],
};
const fillOf = (uid, key) => FILL_COLORS[key] || CH.blue;

/* ---------------- shared chrome ---------------- */
export function ChartCard({ title, sub, children, empty, emptyHint, size = '', action, footer, height }) {
  return (
    <div className="card chart-card">
      <div className="row chart-card-head">
        <div className="chart-card-titles">
          <h3>{title}</h3>
          {sub && <p className="card-sub">{sub}</p>}
        </div>
        <span className="spacer" />{action}
      </div>
      {empty
        ? (
          <div className="chart-empty" role="status">
            <div className="empty-art" aria-hidden="true"><Icon name="analytics" size={26} /></div>
            <p className="empty-title">{empty}</p>
            {emptyHint && <p className="muted">{emptyHint}</p>}
          </div>
        )
        : (
          <div className={`chart-box ${size}`} style={height ? { height } : undefined}>
            <ResponsiveContainer>{children}</ResponsiveContainer>
          </div>
        )}
      {!empty && footer}
    </div>
  );
}

const legendProps = {
  iconType: 'circle', iconSize: 9,
  wrapperStyle: { fontSize: 12.5, paddingTop: 8 },
  formatter: (value) => <span style={{ color: '#7c8da0' }}>{value}</span>,
};
const gridProps = { stroke: CH.grid, strokeDasharray: '3 5', vertical: false };
const gridHProps = { stroke: CH.grid, strokeDasharray: '3 5', horizontal: false };
const xProps = { tick, axisLine: { stroke: CH.axis }, tickLine: false, tickMargin: 8, minTickGap: 18 };
const yProps = { tick, axisLine: false, tickLine: false, tickMargin: 6 };
const cursorBar = { fill: 'rgba(37,99,235,.06)' };
const cursorLine = { stroke: 'rgba(100,116,139,.45)', strokeDasharray: '4 4' };
const padTop = (max) => (max > 0 ? Math.ceil(max * 1.14) : 1);

/**
 * Rich glass tooltip. Extra props (passed via Tooltip content):
 *  base, formatValue(value, entry, row), rename(entry, row),
 *  footer(row) -> [[label, value], …] | string, hideZero
 */
export function ChartTooltip({ active, payload, label, base, formatValue, rename, footer, hideZero }) {
  if (!active || !payload?.length) return null;
  const row = payload[0]?.payload || {};
  const seen = new Set();
  const entries = payload.filter((e) => {
    if (e.value === null || e.value === undefined) return false;
    if (hideZero && Number(e.value) === 0) return false;
    const k = `${e.dataKey}:${e.name}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (!entries.length) return null;
  const fmt = formatValue || ((v) => (base ? fmtMoney(v, base) : Number(v).toLocaleString('en-US')));
  const foot = typeof footer === 'function' ? footer(row) : footer;
  return (
    <div className="chart-tooltip" role="tooltip">
      {(row.tooltipLabel || label) && <p className="chart-tooltip-title">{row.tooltipLabel || label}</p>}
      {entries.map((e, i) => (
        <div className="chart-tooltip-row" key={`${e.dataKey}-${i}`}>
          <span className="chart-tooltip-name">
            <i className="legend-dot" style={{ background: e.color || e.fill || e.payload?.fill || CH.blue }} />
            {rename ? rename(e, row) : e.name}
          </span>
          <strong>{fmt(e.value, e, row)}</strong>
        </div>
      ))}
      {Array.isArray(foot) && foot.length > 0 && (
        <div className="chart-tooltip-foot">
          {foot.map(([k, v]) => (
            <div className="chart-tooltip-row" key={k}><span className="chart-tooltip-name muted">{k}</span><strong>{v}</strong></div>
          ))}
        </div>
      )}
      {typeof foot === 'string' && foot && <p className="chart-tooltip-note">{foot}</p>}
    </div>
  );
}
/** Debt tooltip naming: a combined bar is gross movement, never a direction. */
const debtRename = (e) => (e.dataKey === 'debt' ? 'Debt movement' : e.name);
/** Split a monthly row's debt into received / paid / net / gross. */
const debtParts = (r) => {
  const received = Math.abs(num(r.debt_received ?? r.debt_in ?? 0));
  const paid = Math.abs(num(r.debt_paid ?? r.debt_out ?? 0));
  const hasSplit = r.debt_paid != null || r.debt_received != null
    || r.debt_in != null || r.debt_out != null;
  const net = hasSplit ? received - paid
    : r.debt_net != null ? num(r.debt_net) : null;
  const gross = hasSplit ? received + paid
    : Math.abs(num(r.debt ?? (net ?? 0)));
  return { received, paid, net, gross, hasSplit };
};

/* ---------------- progress ring ---------------- */
export function ProgressRing({
  value, max, percent, size = 92, stroke = 9, color, label, sub, tone,
}) {
  const pctRaw = percent !== undefined && percent !== null && percent !== ''
    ? num(percent)
    : (num(max) > 0 ? (num(value) / num(max)) * 100 : 0);
  const pct = Math.max(0, pctRaw); // negative actual -> 0% ring, never a positive arc
  const clamped = Math.min(100, pct);
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const auto = pct > 100 ? CH.red : pct >= 85 ? CH.near : CH.blue;
  const ringColor = color || (tone === 'over' ? CH.red : tone === 'near' ? CH.near : tone === 'done' ? CH.green : auto);
  return (
    <div className="progress-ring" style={{ width: size, height: size }} role="img"
      aria-label={`${Math.round(pct)} percent${sub ? ` — ${sub}` : ''}`}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={CH.track} strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none"
          stroke={ringColor} strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c - (clamped / 100) * c}
          transform={`rotate(-90 ${size / 2} ${size / 2})`} className="progress-ring-arc" />
      </svg>
      <div className="progress-ring-center">
        <strong style={{ fontSize: Math.max(13, size * 0.21) }}>{label ?? `${Math.round(pct)}%`}</strong>
        {sub && <span>{sub}</span>}
      </div>
    </div>
  );
}

/* ---------------- cash flow (existing export, upgraded) ---------------- */
/** Monthly income / expense / saving / debt bars + net line. rows: [{month,income,expense,saving?,debt?,debt_paid?,debt_received?,net}] */
export function CashFlowChart({ rows, base, title = 'Cash flow', sub }) {
  const uid = useUid();
  const data = (rows || []).map((r) => {
    const income = Math.abs(num(r.income));
    const expense = Math.abs(num(r.expense));
    const dp = debtParts(r);
    return {
      ...r,
      label: shortMonthLabel(r.month),
      tooltipLabel: monthLabel(r.month),
      income, expense,
      saving: num(r.saving ?? r.savings ?? 0),
      debt: dp.gross, debtNet: dp.net,
      debt_paid: dp.paid,
      debt_received: dp.received,
      net: num(r.net ?? (income - expense)),
    };
  });
  const hasSaving = data.some((r) => r.saving !== 0);
  const hasSplitDebt = data.some((r) => r.debt_paid || r.debt_received);
  const hasDebt = !hasSplitDebt && data.some((r) => r.debt !== 0);
  const hasAny = data.some((r) => r.income || r.expense || r.saving || r.debt || r.debt_paid || r.debt_received || r.net);
  const subtitle = sub ?? ((hasSaving || hasDebt || hasSplitDebt)
    ? 'Income, expenses, saving and debt each month, with the net result as a line. Debt received and debt paid are separate positive bars — never below zero.'
    : 'Monthly income and expenses, with the net result as a line.');
  const many = data.length > 8;
  return (
    <ChartCard title={title} sub={subtitle}
      empty={!hasAny ? 'No cash-flow data yet' : null}
      emptyHint="Record income and expenses and your monthly cash flow will chart here.">
      <ComposedChart data={data} margin={{ top: 8, right: 10, left: 2, bottom: 0 }} barCategoryGap="26%" barGap={3}>
        {barDefs(uid, [['income', CH.income], ['expense', CH.expense], ['saving', CH.saving], ['debt', CH.debt], ['debtPaid', SLATE[600]], ['debtReceived', SLATE[300]]])}
        <CartesianGrid {...gridProps} />
        <XAxis dataKey="label" {...xProps} interval={many ? 'preserveStartEnd' : 0} />
        <YAxis {...yProps} tickFormatter={axisMoney(base)} width={78} />
        <Tooltip cursor={cursorBar} content={(
          <ChartTooltip base={base} rename={debtRename}
            footer={(row) => (row.debtNet != null && (row.debt_paid || row.debt_received)
              ? [['Debt net (received − paid)', `${row.debtNet > 0 ? '+' : row.debtNet < 0 ? '−' : ''}${fmtMoney(Math.abs(row.debtNet), base)}`]]
              : null)} />
        )} />
        <Legend {...legendProps} />
        <ReferenceLine y={0} stroke={CH.axis} />
        <Bar dataKey="income" name="Income" fill={fillOf(uid, 'income')} radius={[3, 3, 0, 0]} maxBarSize={30} {...ANIM} />
        <Bar dataKey="expense" name="Expenses" fill={fillOf(uid, 'expense')} radius={[3, 3, 0, 0]} maxBarSize={30} {...ANIM} />
        {hasSaving && <Bar dataKey="saving" name="Saving" fill={fillOf(uid, 'saving')} radius={[3, 3, 0, 0]} maxBarSize={30} {...ANIM} />}
        {hasDebt && <Bar dataKey="debt" name="Debt movement" fill={fillOf(uid, 'debt')} radius={[3, 3, 0, 0]} maxBarSize={30} {...ANIM} />}
        {hasSplitDebt && <Bar dataKey="debt_paid" name="Debt paid" fill={fillOf(uid, 'debtPaid')} radius={[3, 3, 0, 0]} maxBarSize={30} {...ANIM} />}
        {hasSplitDebt && <Bar dataKey="debt_received" name="Debt received" fill={fillOf(uid, 'debtReceived')} radius={[3, 3, 0, 0]} maxBarSize={30} {...ANIM} />}
        <Line type="monotone" dataKey="net" name="Net" stroke={CH.net} strokeWidth={2.6}
          dot={data.length <= 14 ? { r: 3.2, fill: '#ffffff', stroke: CH.net, strokeWidth: 2 } : false}
          activeDot={{ r: 5.5, fill: CH.net, stroke: '#ffffff', strokeWidth: 1.6 }} {...ANIM} />
      </ComposedChart>
    </ChartCard>
  );
}

/** Composition of money movement per month — every segment positive, net as a line. */
export function CompositionChart({ rows, base, title = 'Money composition', sub = 'How each month is made up. Saving and debt are positive movements, shown separately from income and expenses.' }) {
  const uid = useUid();
  const data = (rows || []).map((r) => {
    const income = Math.abs(num(r.income));
    const expense = Math.abs(num(r.expense));
    const dp = debtParts(r);
    return {
      label: shortMonthLabel(r.month), tooltipLabel: monthLabel(r.month),
      income, expense,
      saving: Math.abs(num(r.saving ?? r.savings ?? 0)),
      debt: dp.hasSplit ? 0 : dp.gross, debtNet: dp.net,
      debt_paid: dp.paid, debt_received: dp.received,
      net: num(r.net ?? (income - expense)),
    };
  });
  const has = (k) => data.some((r) => r[k] !== 0);
  const hasAny = data.some((r) => r.income || r.expense || r.saving || r.debt || r.debt_paid || r.debt_received);
  return (
    <ChartCard title={title} sub={sub}
      empty={!hasAny ? 'No composition data yet' : null}
      emptyHint="Once transactions are recorded, each month’s make-up will stack up here.">
      <ComposedChart data={data} margin={{ top: 8, right: 10, left: 2, bottom: 0 }} barCategoryGap="34%">
        {barDefs(uid, [['income', CH.income], ['expense', CH.expense], ['saving', CH.saving], ['debt', CH.debt], ['debtPaid', SLATE[600]], ['debtReceived', SLATE[300]]])}
        <CartesianGrid {...gridProps} />
        <XAxis dataKey="label" {...xProps} interval={data.length > 8 ? 'preserveStartEnd' : 0} />
        <YAxis {...yProps} tickFormatter={axisMoney(base)} width={78} domain={[0, padTop]} />
        <Tooltip cursor={cursorBar} content={<ChartTooltip base={base} rename={debtRename} hideZero />} />
        <Legend {...legendProps} />
        {has('income') && <Bar dataKey="income" name="Income" stackId="mix" fill={fillOf(uid, 'income')} maxBarSize={42} {...ANIM} />}
        {has('expense') && <Bar dataKey="expense" name="Expenses" stackId="mix" fill={fillOf(uid, 'expense')} maxBarSize={42} {...ANIM} />}
        {has('saving') && <Bar dataKey="saving" name="Saving" stackId="mix" fill={fillOf(uid, 'saving')} maxBarSize={42} {...ANIM} />}
        {has('debt_received') && <Bar dataKey="debt_received" name="Debt received" stackId="mix" fill={fillOf(uid, 'debtReceived')} maxBarSize={42} {...ANIM} />}
        {has('debt_paid') && <Bar dataKey="debt_paid" name="Debt paid" stackId="mix" fill={fillOf(uid, 'debtPaid')} maxBarSize={42} {...ANIM} />}
        {has('debt') && <Bar dataKey="debt" name="Debt movement" stackId="mix" fill={fillOf(uid, 'debt')} radius={[3, 3, 0, 0]} maxBarSize={42} {...ANIM} />}
      </ComposedChart>
    </ChartCard>
  );
}

export function NetAreaChart({
  rows, base, title = 'Net cash flow', sub = 'What is left each month after expenses.',
  emptyTitle = 'No data yet',
  emptyHint = 'Monthly net results will appear here once you record transactions.',
  minPoints = 1, valueName = 'Net',
}) {
  const uid = useUid();
  const data = (rows || []).map((r) => ({
    label: r.label || chartDateLabel(r.date || r.month),
    tooltipLabel: r.tooltipLabel || (r.date ? fmtDate(r.date) : monthLabel(r.month)),
    net: num(r.net ?? (num(r.income) - num(r.expense))),
  }));
  const angled = data.length > 8;
  const nonZero = data.filter((r) => r.net !== 0);
  const best = nonZero.length ? nonZero.reduce((a, b) => (b.net > a.net ? b : a)) : null;
  const worst = nonZero.length ? nonZero.reduce((a, b) => (b.net < a.net ? b : a)) : null;
  return (
    <ChartCard title={title} sub={sub}
      empty={nonZero.length < minPoints ? emptyTitle : null}
      emptyHint={emptyHint}
      footer={best && worst && best !== worst ? (
        <div className="chart-foot-stats">
          <span>Best <strong className="pos">{best.tooltipLabel} · {fmtMoney(best.net, base)}</strong></span>
          <span>Lowest <strong className={worst.net < 0 ? 'neg' : ''}>{worst.tooltipLabel} · {fmtMoney(worst.net, base)}</strong></span>
        </div>
      ) : null}>
      <AreaChart data={data} margin={{ top: 8, right: 16, left: 2, bottom: angled ? 8 : 2 }}>
        {areaGradient(`${uid}-net`, CH.blue)}
        <CartesianGrid {...gridProps} />
        <XAxis dataKey="label" {...xProps} tick={tickSmall}
          interval={chartTickInterval(data.length, 7)}
          angle={angled ? -28 : 0} textAnchor={angled ? 'end' : 'middle'}
          height={angled ? 48 : 30} tickMargin={6} />
        <YAxis {...yProps} tickFormatter={axisMoney(base)} width={78} domain={['auto', 'auto']} />
        <Tooltip cursor={cursorLine} content={<ChartTooltip base={base} />} />
        <ReferenceLine y={0} stroke={CH.axis} />
        <Area type="monotone" dataKey="net" name={valueName} stroke={CH.blue} strokeWidth={2.6}
          fill="rgba(53,162,245,.15)"
          dot={data.length <= 14 ? { r: 3.2, fill: '#ffffff', stroke: CH.blue, strokeWidth: 2 } : false}
          activeDot={{ r: 5.5, fill: CH.blue, stroke: '#ffffff', strokeWidth: 1.6 }} {...ANIM} />
      </AreaChart>
    </ChartCard>
  );
}

/** Planned (dashed line) vs actual (gradient area) over months. rows: [{month,planned,actual}] */
export function TrendArea({
  rows, base, title = 'Planned vs actual trend',
  sub = 'Your plan against reality, month by month.',
  plannedKey = 'planned', actualKey = 'actual', plannedName = 'Planned', actualName = 'Actual',
}) {
  const uid = useUid();
  const data = (rows || []).map((r) => ({
    label: r.month ? shortMonthLabel(r.month) : (r.label || ''),
    tooltipLabel: r.month ? monthLabel(r.month) : (r.label || ''),
    planned: num(r[plannedKey]), actual: num(r[actualKey]),
  }));
  const hasAny = data.some((r) => r.planned || r.actual);
  const hasPlanned = data.some((r) => r.planned !== 0);
  return (
    <ChartCard title={title} sub={sub}
      empty={!hasAny ? 'No trend yet' : null}
      emptyHint="As months pass with budgets or plans in place, the trend will draw itself here.">
      <ComposedChart data={data} margin={{ top: 8, right: 10, left: 2, bottom: 0 }}>
        {areaGradient(`${uid}-actual`, CH.blue)}
        {areaGradient(`${uid}-planned`, CH.planned, 0.12)}
        <CartesianGrid {...gridProps} />
        <XAxis dataKey="label" {...xProps} interval={data.length > 8 ? 'preserveStartEnd' : 0} />
        <YAxis {...yProps} tickFormatter={axisMoney(base)} width={78} domain={[0, padTop]} />
        <Tooltip cursor={cursorLine} content={(
          <ChartTooltip base={base} footer={(row) => [[
            'Difference', `${row.actual - row.planned >= 0 ? '+' : '−'}${fmtMoney(Math.abs(row.actual - row.planned), base)}`,
          ]]} />
        )} />
        <Legend {...legendProps} />
        {hasPlanned && (
          <Area type="monotone" dataKey="planned" name={plannedName} stroke={CH.planned} strokeWidth={2}
            strokeDasharray="6 5" fill="rgba(148,163,184,.10)" dot={false}
            activeDot={{ r: 4.5, fill: CH.planned, stroke: '#ffffff', strokeWidth: 1.4 }} {...ANIM} />
        )}
        <Area type="monotone" dataKey="actual" name={actualName} stroke={CH.blue} strokeWidth={2.7}
          fill="rgba(53,162,245,.15)"
          dot={data.length <= 14 ? { r: 3.2, fill: '#ffffff', stroke: CH.blue, strokeWidth: 2 } : false}
          activeDot={{ r: 5.5, fill: CH.blue, stroke: '#ffffff', strokeWidth: 1.6 }} {...ANIM} />
      </ComposedChart>
    </ChartCard>
  );
}

/* ---------------- donut (existing export, upgraded) ---------------- */
/** Donut for [{name|category, amount|value, color?}] — top 8 + “Other”, centre total. */
export function DonutChart({ rows, base, title, sub, emptyTitle = 'Nothing to chart yet', emptyHint, centerLabel = 'Total' }) {
  const raw = (rows || [])
    .map((r, i) => ({
      name: r.name ?? r.category ?? '—',
      value: Math.abs(num(r.amount ?? r.value ?? 0)),
      color: categoricalColor(r.color, i),
    }))
    .filter((r) => r.value > 0)
    .sort((a, b) => b.value - a.value);
  const data = raw.length > 8
    ? [...raw.slice(0, 7), { name: 'Other', value: raw.slice(7).reduce((s, r) => s + r.value, 0), color: SLATE[400] }]
    : raw;
  const total = data.reduce((s, r) => s + r.value, 0);
  const fmtVal = (v) => (base ? fmtMoney(v, base) : num(v).toLocaleString('en-US'));
  const pctOf = (v) => (total ? (v / total) * 100 : 0);
  return (
    <div className="card chart-card">
      <div className="chart-card-head"><div className="chart-card-titles">
        <h3>{title}</h3>{sub && <p className="card-sub">{sub}</p>}
      </div></div>
      {data.length ? (
        <>
          <div className="chart-donut-wrap">
            <div className="chart-box-sm"><ResponsiveContainer>
              <PieChart>
                <Tooltip content={(
                  <ChartTooltip formatValue={(v) => `${fmtVal(v)} · ${pctOf(v).toFixed(1)}%`} />
                )} />
                <Pie data={data} dataKey="value" nameKey="name" innerRadius="62%" outerRadius="92%"
                  paddingAngle={1.5} cornerRadius={3} stroke="rgba(148,163,184,.35)" strokeWidth={2} {...ANIM}>
                  {data.map((r, i) => <Cell key={`${r.name}-${i}`} fill={r.color} />)}
                </Pie>
              </PieChart>
            </ResponsiveContainer></div>
            <div className="chart-donut-center" aria-hidden="true">
              <span>{centerLabel}</span>
              <strong>{base ? axisMoney(base)(total) : fmtVal(total)}</strong>
            </div>
          </div>
          <div className="chart-legend chart-legend-rows">
            {data.map((r) => (
              <span key={r.name} className="chart-legend-row">
                <i className="legend-dot" style={{ background: r.color }} />
                <span className="chart-legend-name">{r.name}</span>
                <span className="muted">{pctOf(r.value).toFixed(1)}%</span>
                <strong>{fmtVal(r.value)}</strong>
              </span>
            ))}
          </div>
        </>
      ) : (
        <div className="chart-empty" role="status">
          <div className="empty-art" aria-hidden="true"><Icon name="analytics" size={26} /></div>
          <p className="empty-title">{emptyTitle}</p>
          {emptyHint && <p className="muted">{emptyHint}</p>}
        </div>
      )}
    </div>
  );
}

/* ---------------- horizontal breakdown (existing export, upgraded) ---------------- */
/** Horizontal signed bars for breakdown rows [{name, value, trades?, win_rate?}] */
export function BreakdownChart({ title, sub, rows, base, emptyHint = 'Close some trades to see this breakdown.', valueName = 'Net PnL' }) {
  const uid = useUid();
  const data = (rows || [])
    .map((r) => ({ ...r, name: r.name ?? '—', value: num(r.value ?? r.net_pnl ?? r.amount ?? 0) }))
    .sort((a, b) => b.value - a.value);
  const height = Math.max(196, Math.min(460, data.length * 42 + 56));
  const labelW = Math.min(132, Math.max(76, ...data.map((r) => String(r.name).length * 7.2)));
  return (
    <div className="card chart-card">
      <div className="chart-card-head"><div className="chart-card-titles">
        <h3>{title}</h3>{sub && <p className="card-sub">{sub}</p>}
      </div></div>
      {data.length ? (
        <>
          <div className="chart-box" style={{ height }}><ResponsiveContainer>
            <BarChart data={data} layout="vertical" margin={{ top: 2, right: 18, left: 2, bottom: 2 }} barCategoryGap="30%">
              {barDefs(uid, [['pos', CH.green], ['neg', CH.red]], { horizontal: true })}
              <CartesianGrid {...gridHProps} />
              <XAxis type="number" {...xProps} tickFormatter={axisMoney(base)} />
              <YAxis type="category" dataKey="name" width={labelW} tick={tick} axisLine={false} tickLine={false}
                tickFormatter={(v) => truncate(v, 19)} />
              <Tooltip cursor={cursorBar} content={(
                <ChartTooltip base={base} rename={() => valueName}
                  footer={(row) => [
                    ...(row.trades != null ? [['Trades', countLabel(row.trades, 'trade')]] : []),
                    ...(row.win_rate != null ? [['Win rate', fmtPct(row.win_rate)]] : []),
                  ]} />
              )} />
              <ReferenceLine x={0} stroke={CH.axis} />
              <Bar dataKey="value" name={valueName} radius={[0, 3, 3, 0]} maxBarSize={26} {...ANIM}>
                {data.map((r) => <Cell key={r.name} fill={fillOf(uid, r.value >= 0 ? 'pos' : 'neg')} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer></div>
          {data.map((r) => (
            <div className="list-item" key={r.name}>
              <span>{r.name}
                {r.trades != null && <span className="muted small"> · {countLabel(r.trades, 'trade')}</span>}
                {r.win_rate != null && <span className="muted small"> · {fmtPct(r.win_rate)} win</span>}
              </span>
              <strong className={r.value > 0 ? 'pos' : r.value < 0 ? 'neg' : ''}>{fmtMoney(r.value, base)}</strong>
            </div>
          ))}
        </>
      ) : (
        <div className="chart-empty" role="status">
          <div className="empty-art" aria-hidden="true"><Icon name="analytics" size={26} /></div>
          <p className="empty-title">No data yet</p><p className="muted">{emptyHint}</p>
        </div>
      )}
    </div>
  );
}

/** Generic signed monthly bars: rows [{month, net_pnl|value, trades?}] */
export function MonthlyBars({ rows, base, title = 'Monthly PnL', sub, valueKey = 'net_pnl', valueName = 'Net PnL' }) {
  const uid = useUid();
  const data = (rows || []).map((r) => ({
    label: shortMonthLabel(r.month), tooltipLabel: monthLabel(r.month),
    value: num(r[valueKey] ?? r.value ?? r.net ?? 0), trades: r.trades,
  }));
  return (
    <ChartCard title={title} sub={sub}
      empty={!data.some((r) => r.value !== 0) ? 'No monthly data yet' : null}
      emptyHint="Monthly results will chart here once there is activity to report.">
      <BarChart data={data} margin={{ top: 8, right: 10, left: 2, bottom: 0 }} barCategoryGap="30%">
        {barDefs(uid, [['pos', CH.green], ['neg', CH.red]])}
        <CartesianGrid {...gridProps} />
        <XAxis dataKey="label" {...xProps} interval={data.length > 8 ? 'preserveStartEnd' : 0} />
        <YAxis {...yProps} tickFormatter={axisMoney(base)} width={78} />
        <Tooltip cursor={cursorBar} content={(
          <ChartTooltip base={base} rename={() => valueName}
            footer={(row) => (row.trades != null ? [['Trades', countLabel(row.trades, 'trade')]] : null)} />
        )} />
        <ReferenceLine y={0} stroke={CH.axis} />
        <Bar dataKey="value" name={valueName} radius={[3, 3, 0, 0]} maxBarSize={42} {...ANIM}>
          {data.map((r, i) => <Cell key={i} fill={fillOf(uid, r.value >= 0 ? 'pos' : 'neg')} />)}
        </Bar>
      </BarChart>
    </ChartCard>
  );
}

/* ---------------- v4: budgets & planning ---------------- */
const paRow = (r) => {
  const planned = Math.abs(num(r.planned ?? r.planned_amount ?? r.planned_base ?? 0));
  // Actual keeps its sign (v10.3): a negative actual (debt/trading)
  // must never be drawn as a positive bar.
  const actual = num(r.actual ?? r.actual_amount ?? 0);
  return {
    ...r,
    label: r.label ?? r.name ?? r.title ?? r.kindLabel ?? r.kind ?? '—',
    planned, actual,
    remaining: r.remaining !== undefined && r.remaining !== null ? num(r.remaining) : planned - actual,
    difference: r.difference !== undefined && r.difference !== null ? num(r.difference) : actual - planned,
    progress: r.progress_percent !== undefined && r.progress_percent !== null
      ? num(r.progress_percent) : (planned > 0 ? (actual / planned) * 100 : 0),
    progressClamped: clampPercent(r.progress_percent !== undefined && r.progress_percent !== null
      ? num(r.progress_percent) : (planned > 0 ? (actual / planned) * 100 : 0)),
  };
};
const paFooter = (base) => (row) => [
  ['Remaining', fmtMoney(row.remaining, base)],
  ['Progress', `${Math.round(row.progress)}% of plan`],
];

/**
 * Budget progress bars: planned as a soft track, actual overlaid on top
 * (rose once it passes the plan). rows: [{label|name|kind, planned, actual, remaining?, progress_percent?}]
 */
export function BudgetBars({ rows, base, title = 'Budget progress', sub = 'Actual against the planned amount — the pale bar is the plan, the bright bar is where you are.', emptyTitle = 'No budgets yet', emptyHint = 'Create a budget and its progress will chart here.' }) {
  const uid = useUid();
  const data = (rows || []).map(paRow).filter((r) => r.planned || r.actual);
  const height = Math.max(210, Math.min(520, data.length * 52 + 64));
  const labelW = Math.min(108, Math.max(64, ...data.map((r) => String(r.label).length * 7.2)));
  return (
    <ChartCard title={title} sub={sub} height={data.length ? height : undefined}
      empty={!data.length ? emptyTitle : null} emptyHint={emptyHint}>
      <BarChart data={data} layout="vertical" margin={{ top: 4, right: 20, left: 2, bottom: 2 }}
        barCategoryGap="34%" barGap="-100%">
        {barDefs(uid, [['actual', CH.blue], ['over', CH.red], ['near', CH.near]], { horizontal: true })}
        <CartesianGrid {...gridHProps} />
        <XAxis type="number" {...xProps} tickFormatter={axisMoney(base)}
          domain={[(min) => Math.min(0, min), padTop]} />
        <YAxis type="category" dataKey="label" width={labelW} tick={tick} axisLine={false} tickLine={false}
          tickFormatter={(v) => truncate(v, 20)} />
        <Tooltip cursor={cursorBar} content={<ChartTooltip base={base} footer={paFooter(base)} />} />
        <Legend {...legendProps} />
        <Bar dataKey="planned" name="Planned" fill="rgba(100,116,139,.18)" stroke="rgba(100,116,139,.45)"
          strokeWidth={1} radius={[0, 3, 3, 0]} maxBarSize={30} {...ANIM} />
        <Bar dataKey="actual" name="Actual" radius={[0, 3, 3, 0]} maxBarSize={30} {...ANIM}>
          {data.map((r, i) => (
            <Cell key={i} fill={fillOf(uid, r.actual < 0 || r.progress > 100 ? 'over' : r.progress >= 85 ? 'near' : 'actual')} />
          ))}
          <LabelList dataKey="progressClamped" position="right" offset={8}
            formatter={(v) => `${Math.round(num(v))}%`}
            style={{ fill: '#8096b3', fontSize: 11.5, fontWeight: 650 }} />
        </Bar>
      </BarChart>
    </ChartCard>
  );
}

/** Grouped planned vs actual columns. rows: [{label|name|kind, planned, actual, …}] */
export function PlannedActualChart({ rows, base, title = 'Planned vs actual', sub = 'What you planned against what really happened.', emptyTitle = 'Nothing planned yet', emptyHint = 'Add a budget or plan and planned vs actual will chart here.' }) {
  const uid = useUid();
  const data = (rows || []).map(paRow).filter((r) => r.planned || r.actual);
  const angled = data.length > 6;
  return (
    <ChartCard title={title} sub={sub}
      empty={!data.length ? emptyTitle : null} emptyHint={emptyHint}>
      <BarChart data={data} margin={{ top: 8, right: 10, left: 2, bottom: angled ? 6 : 0 }} barCategoryGap="28%" barGap={4}>
        {barDefs(uid, [['planned', CH.planned], ['actual', CH.actual], ['over', CH.red]])}
        <CartesianGrid {...gridProps} />
        <XAxis dataKey="label" {...xProps} interval={0}
          tickFormatter={(v) => truncate(v, angled ? 13 : 18)}
          angle={angled ? -22 : 0} textAnchor={angled ? 'end' : 'middle'} height={angled ? 52 : 30} />
        <YAxis {...yProps} tickFormatter={axisMoney(base)} width={78}
          domain={[(min) => Math.min(0, min), padTop]} />
        <Tooltip cursor={cursorBar} content={<ChartTooltip base={base} footer={paFooter(base)} />} />
        <Legend {...legendProps} />
        <ReferenceLine y={0} stroke={CH.axis} />
        <Bar dataKey="planned" name="Planned" fill={fillOf(uid, 'planned')} radius={[3, 3, 0, 0]} maxBarSize={34} {...ANIM} />
        <Bar dataKey="actual" name="Actual" radius={[3, 3, 0, 0]} maxBarSize={34} {...ANIM}>
          {data.map((r, i) => <Cell key={i} fill={fillOf(uid, r.actual > r.planned && r.planned > 0 ? 'over' : 'actual')} />)}
        </Bar>
      </BarChart>
    </ChartCard>
  );
}

/** Diverging variance bars (actual − planned). rows: [{label, planned, actual, difference?}] */
export function VarianceChart({ rows, base, title = 'Variance', sub = 'How far actual is from plan — right is over plan, left is under plan.', emptyTitle = 'No variance to show', emptyHint = 'Plans with activity will show their variance here.' }) {
  const uid = useUid();
  const data = (rows || []).map(paRow).filter((r) => r.planned || r.actual);
  const height = Math.max(210, Math.min(520, data.length * 50 + 64));
  const labelW = Math.min(108, Math.max(64, ...data.map((r) => String(r.label).length * 7.2)));
  return (
    <ChartCard title={title} sub={sub} height={data.length ? height : undefined}
      empty={!data.length ? emptyTitle : null} emptyHint={emptyHint}>
      <BarChart data={data} layout="vertical" margin={{ top: 4, right: 20, left: 2, bottom: 2 }} barCategoryGap="34%">
        {barDefs(uid, [['over', CH.red], ['under', CH.blue]], { horizontal: true })}
        <CartesianGrid {...gridHProps} />
        <XAxis type="number" {...xProps} tickFormatter={axisMoney(base)} domain={[(min) => Math.min(0, min), (max) => Math.max(0, max)]} />
        <YAxis type="category" dataKey="label" width={labelW} tick={tick} axisLine={false} tickLine={false}
          tickFormatter={(v) => truncate(v, 20)} />
        <Tooltip cursor={cursorBar} content={(
          <ChartTooltip base={base} rename={() => 'Variance'}
            formatValue={(v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${fmtMoney(Math.abs(v), base)}`}
            footer={(row) => [
              ['Planned', fmtMoney(row.planned, base)],
              ['Actual', fmtMoney(row.actual, base)],
              ['Progress', `${Math.round(row.progress)}% of plan`],
            ]} />
        )} />
        <ReferenceLine x={0} stroke={CH.axis} />
        <Bar dataKey="difference" name="Variance" radius={[0, 3, 3, 0]} maxBarSize={28} {...ANIM}>
          {data.map((r, i) => <Cell key={i} fill={fillOf(uid, r.difference >= 0 ? 'over' : 'under')} />)}
        </Bar>
      </BarChart>
    </ChartCard>
  );
}

/** Ranked horizontal bars with value labels. rows: [{name|category|label, amount|value, color?}] */
export function RankedBars({ rows, base, title = 'Top categories', sub, limit = 8, emptyTitle = 'Nothing to rank yet', emptyHint = 'Categorised activity will rank here, largest first.' }) {
  const uid = useUid();
  const all = (rows || [])
    .map((r, i) => ({
      label: r.label ?? r.name ?? r.category ?? r.category_name ?? '—',
      value: Math.abs(num(r.amount ?? r.value ?? r.total ?? 0)),
      color: categoricalColor(r.color, i),
    }))
    .filter((r) => r.value > 0)
    .sort((a, b) => b.value - a.value);
  const data = all.slice(0, limit);
  const total = all.reduce((s, r) => s + r.value, 0);
  const height = Math.max(200, Math.min(480, data.length * 46 + 58));
  const labelW = Math.min(108, Math.max(64, ...data.map((r) => String(r.label).length * 7.2)));
  return (
    <ChartCard title={title} sub={sub} height={data.length ? height : undefined}
      empty={!data.length ? emptyTitle : null} emptyHint={emptyHint}
      footer={all.length > data.length
        ? <p className="muted small chart-foot-note">Showing top {data.length} of {all.length}.</p> : null}>
      <BarChart data={data} layout="vertical" margin={{ top: 4, right: 56, left: 2, bottom: 2 }} barCategoryGap="32%">
        <CartesianGrid {...gridHProps} />
        <XAxis type="number" {...xProps} tickFormatter={axisMoney(base)} domain={[0, padTop]} />
        <YAxis type="category" dataKey="label" width={labelW} tick={tick} axisLine={false} tickLine={false}
          tickFormatter={(v) => truncate(v, 20)} />
        <Tooltip cursor={cursorBar} content={(
          <ChartTooltip base={base} rename={() => 'Amount'}
            footer={(row) => [['Share', total ? `${((row.value / total) * 100).toFixed(1)}% of total` : '—']]} />
        )} />
        <Bar dataKey="value" name="Amount" radius={[0, 3, 3, 0]} maxBarSize={28} {...ANIM}>
          {data.map((r, i) => <Cell key={i} fill={r.color} />)}
          <LabelList dataKey="value" position="right" offset={8}
            formatter={(v) => axisMoney(base)(v)}
            style={{ fill: '#8096b3', fontSize: 11.5, fontWeight: 650 }} />
        </Bar>
      </BarChart>
    </ChartCard>
  );
}

/* ---------------- v4: work hours ---------------- */
/**
 * Weekly (or daily) hours: regular stacked under overtime.
 * rows: [{week_start|date, hours, overtime_hours}] · contractHours draws a target line.
 */
export function WorkHoursChart({
  rows, title = 'Hours per week', sub = 'Regular hours with overtime stacked on top.',
  contractHours, emptyTitle = 'No hours recorded yet',
  emptyHint = 'Log a shift and your weekly hours will chart here.',
}) {
  const uid = useUid();
  const data = (rows || []).map((r) => {
    const hours = num(r.hours ?? r.total_hours ?? 0);
    const overtime = Math.min(hours, Math.abs(num(r.overtime_hours ?? (r.overtime_minutes ? num(r.overtime_minutes) / 60 : 0))));
    const when = r.week_start || r.date || r.label;
    return {
      label: r.label && !r.week_start && !r.date ? r.label : shortDate(when),
      tooltipLabel: r.week_start ? `Week of ${fullDate(r.week_start)}` : fullDate(when),
      regular: Math.max(0, hours - overtime), overtime, hours,
    };
  });
  const hasAny = data.some((r) => r.hours > 0);
  const hasOvertime = data.some((r) => r.overtime > 0);
  const fmtH = (v) => `${num(v).toLocaleString('en-US', { maximumFractionDigits: 2 })} h`;
  return (
    <ChartCard title={title} sub={sub}
      empty={!hasAny ? emptyTitle : null} emptyHint={emptyHint}>
      <BarChart data={data} margin={{ top: 14, right: 10, left: 2, bottom: 0 }} barCategoryGap="30%">
        {barDefs(uid, [['regular', CH.blue], ['overtime', BLUE[300]]])}
        <CartesianGrid {...gridProps} />
        <XAxis dataKey="label" {...xProps} interval={data.length > 10 ? 'preserveStartEnd' : 0} />
        <YAxis {...yProps} tickFormatter={axisHours} width={46} domain={[0, padTop]} />
        <Tooltip cursor={cursorBar} content={(
          <ChartTooltip formatValue={fmtH} hideZero
            footer={(row) => [['Total', fmtH(row.hours)]]} />
        )} />
        <Legend {...legendProps} />
        {num(contractHours) > 0 && (
          <ReferenceLine y={num(contractHours)} stroke={SLATE[500]} strokeDasharray="6 5" strokeWidth={1.6}
            label={{ value: `Contract ${fmtH(contractHours)}`, position: 'insideTopRight', fill: '#7c8da0', fontSize: 11.5, fontWeight: 650 }} />
        )}
        <Bar dataKey="regular" name="Regular" stackId="hours" fill={fillOf(uid, 'regular')}
          radius={hasOvertime ? [0, 0, 0, 0] : [3, 3, 0, 0]} maxBarSize={44} {...ANIM} />
        {hasOvertime && (
          <Bar dataKey="overtime" name="Overtime" stackId="hours" fill={fillOf(uid, 'overtime')}
            radius={[3, 3, 0, 0]} maxBarSize={44} {...ANIM} />
        )}
      </BarChart>
    </ChartCard>
  );
}

export {
  AreaChart, Area, BarChart, Bar, LineChart, Line, ComposedChart, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend, ReferenceLine, ResponsiveContainer, LabelList,
};
