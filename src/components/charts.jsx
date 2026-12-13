import React, { useId } from 'react';
import {
  ResponsiveContainer, AreaChart, Area, BarChart, Bar, LineChart, Line, ComposedChart,
  PieChart, Pie, Cell, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ReferenceLine, LabelList,
} from 'recharts';
import { countLabel, fmtMoney, fmtPct, monthLabel } from '../lib/money.js';

/* ------------------------------------------------------------------ *
 * FinJournal OS chart design system (v4)
 * Premium turquoise-on-deep-navy, gradient fills, rounded bars,
 * rich custom tooltips, currency-aware ticks, graceful empty states.
 * Debt is ALWAYS plotted as a positive magnitude (never below zero)
 * and labelled "Debt paid" / "Debt received" in tooltips.
 * ------------------------------------------------------------------ */

export const CH = {
  turquoise: '#2dd4bf', cyan: '#22d3ee', blue: '#38bdf8', deepBlue: '#3b82f6',
  green: '#34d399', red: '#fb7185', rose: '#f43f5e', amber: '#fbbf24', violet: '#a78bfa',
  indigo: '#818cf8', teal: '#14b8a6', mint: '#5eead4', sky: '#7dd3fc',
  grid: 'rgba(94,200,220,.13)', axis: 'rgba(147,169,188,.35)',
  muted: '#93a9bc', text: '#eef7fa', track: 'rgba(56,100,140,.28)',
  planned: '#38bdf8', actual: '#2dd4bf', over: '#fb7185', near: '#fbbf24',
  income: '#34d399', expense: '#fb7185', saving: '#22d3ee', debt: '#fbbf24', net: '#38bdf8',
};
export const PALETTE = ['#2dd4bf', '#22d3ee', '#38bdf8', '#3b82f6', '#818cf8', '#a78bfa', '#34d399', '#fbbf24', '#fb7185', '#5eead4', '#7dd3fc', '#93c5fd'];
export const tick = { fontSize: 12, fill: '#93a9bc' };
export const tickSmall = { fontSize: 11, fill: '#7d97ab' };
export const tooltipStyle = {
  background: 'rgba(7,20,36,.96)', border: '1px solid rgba(45,212,191,.4)',
  borderRadius: 8, color: '#eef7fa', boxShadow: '0 8px 24px rgba(0,0,0,.4)', fontSize: 13,
};

const REDUCED = typeof window !== 'undefined'
  && typeof window.matchMedia === 'function'
  && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
export const ANIM = REDUCED
  ? { isAnimationActive: false }
  : { isAnimationActive: true, animationDuration: 750, animationEasing: 'ease-out' };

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
  const n = Number(v);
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

/* ---------------- gradients (unique ids per chart instance) ---------------- */
const useUid = () => useId().replace(/[^a-zA-Z0-9]/g, '');

/** Vertical area gradient. Signature kept from v3: areaGradient(id, color). */
export const areaGradient = (id, color, topOpacity = 0.3) => (
  <defs key={id}>
    <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stopColor={color} stopOpacity={topOpacity} />
      <stop offset="55%" stopColor={color} stopOpacity={topOpacity * 0.38} />
      <stop offset="100%" stopColor={color} stopOpacity={0.02} />
    </linearGradient>
  </defs>
);

/** Bar gradient: brighter at the value end, deeper at the base. */
export function barGradient(id, color, { horizontal = false, from = 1, to = 0.55 } = {}) {
  const coords = horizontal ? { x1: '0', y1: '0', x2: '1', y2: '0' } : { x1: '0', y1: '0', x2: '0', y2: '1' };
  const stops = horizontal
    ? [<stop key="a" offset="0%" stopColor={color} stopOpacity={to} />, <stop key="b" offset="100%" stopColor={color} stopOpacity={from} />]
    : [<stop key="a" offset="0%" stopColor={color} stopOpacity={from} />, <stop key="b" offset="100%" stopColor={color} stopOpacity={to} />];
  return <defs key={id}><linearGradient id={id} {...coords}>{stops}</linearGradient></defs>;
}
const barDefs = (uid, pairs, opts) => pairs.map(([key, color]) => barGradient(`${uid}-${key}`, color, opts));
const fillOf = (uid, key) => `url(#${uid}-${key})`;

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
            <div className="chart-empty-art" aria-hidden="true"><span /><span /><span /><span /></div>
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
  formatter: (value) => <span style={{ color: '#a9c0d2' }}>{value}</span>,
};
const gridProps = { stroke: CH.grid, strokeDasharray: '3 5', vertical: false };
const gridHProps = { stroke: CH.grid, strokeDasharray: '3 5', horizontal: false };
const xProps = { tick, axisLine: { stroke: CH.axis }, tickLine: false, tickMargin: 8, minTickGap: 18 };
const yProps = { tick, axisLine: false, tickLine: false, tickMargin: 6 };
const cursorBar = { fill: 'rgba(45,212,191,.06)' };
const cursorLine = { stroke: 'rgba(94,234,212,.35)', strokeDasharray: '4 4' };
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
            <i className="legend-dot" style={{ background: e.color || e.fill || e.payload?.fill || CH.turquoise }} />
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
/** Debt tooltip naming: signed raw value decides paid vs received; magnitude shown. */
const debtRename = (e, row) => {
  if (e.dataKey === 'debt') {
    if (row.debtRaw < 0) return 'Debt paid';
    if (row.debtRaw > 0) return 'Debt received';
    return 'Debt movement';
  }
  return e.name;
};

/* ---------------- progress ring ---------------- */
export function ProgressRing({
  value, max, percent, size = 92, stroke = 9, color, label, sub, tone,
}) {
  const pctRaw = percent !== undefined && percent !== null && percent !== ''
    ? num(percent)
    : (num(max) > 0 ? (num(value) / num(max)) * 100 : 0);
  const pct = Math.max(0, pctRaw);
  const clamped = Math.min(100, pct);
  const uid = useUid();
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const auto = pct > 100 ? CH.red : pct >= 85 ? CH.amber : CH.turquoise;
  const ringColor = color || (tone === 'over' ? CH.red : tone === 'near' ? CH.amber : tone === 'done' ? CH.green : auto);
  return (
    <div className="progress-ring" style={{ width: size, height: size }} role="img"
      aria-label={`${Math.round(pct)} percent${sub ? ` — ${sub}` : ''}`}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <defs>
          <linearGradient id={`${uid}-ring`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={ringColor} />
            <stop offset="100%" stopColor={ringColor === CH.turquoise ? CH.blue : ringColor} stopOpacity={0.75} />
          </linearGradient>
        </defs>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={CH.track} strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none"
          stroke={`url(#${uid}-ring)`} strokeWidth={stroke} strokeLinecap="round"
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
    const debtRaw = r.debt_net != null ? num(r.debt_net) : (r.debt_paid != null || r.debt_received != null ? Math.abs(num(r.debt_received)) - Math.abs(num(r.debt_paid)) : -Math.abs(num(r.debt)));
    return {
      ...r,
      label: shortMonthLabel(r.month),
      tooltipLabel: monthLabel(r.month),
      income, expense,
      saving: num(r.saving ?? r.savings ?? 0),
      debt: Math.abs(debtRaw), debtRaw,
      debt_paid: Math.abs(num(r.debt_paid ?? r.debt_out ?? 0)),
      debt_received: Math.abs(num(r.debt_received ?? r.debt_in ?? 0)),
      net: num(r.net ?? (income - expense)),
    };
  });
  const hasSaving = data.some((r) => r.saving !== 0);
  const hasSplitDebt = data.some((r) => r.debt_paid || r.debt_received);
  const hasDebt = !hasSplitDebt && data.some((r) => r.debt !== 0);
  const hasAny = data.some((r) => r.income || r.expense || r.saving || r.debt || r.debt_paid || r.debt_received || r.net);
  const subtitle = sub ?? ((hasSaving || hasDebt || hasSplitDebt)
    ? 'Income, expenses, saving and debt each month, with the net result as a line. Debt is shown as a positive amount — paid or received — never below zero.'
    : 'Monthly income and expenses, with the net result as a line.');
  const many = data.length > 8;
  return (
    <ChartCard title={title} sub={subtitle}
      empty={!hasAny ? 'No cash-flow data yet' : null}
      emptyHint="Record income and expenses and your monthly cash flow will chart here.">
      <ComposedChart data={data} margin={{ top: 8, right: 10, left: 2, bottom: 0 }} barCategoryGap="26%" barGap={3}>
        {barDefs(uid, [['income', CH.income], ['expense', CH.expense], ['saving', CH.saving], ['debt', CH.debt], ['debtPaid', '#f59e0b'], ['debtReceived', '#fde68a']])}
        <CartesianGrid {...gridProps} />
        <XAxis dataKey="label" {...xProps} interval={many ? 'preserveStartEnd' : 0} />
        <YAxis {...yProps} tickFormatter={axisMoney(base)} width={78} />
        <Tooltip cursor={cursorBar} content={(
          <ChartTooltip base={base} rename={debtRename}
            footer={(row) => (row.debt ? [['Debt direction', row.debtRaw < 0 ? 'Paid out' : row.debtRaw > 0 ? 'Received in' : '—']] : null)} />
        )} />
        <Legend {...legendProps} />
        <ReferenceLine y={0} stroke={CH.axis} />
        <Bar dataKey="income" name="Income" fill={fillOf(uid, 'income')} radius={[3, 3, 0, 0]} maxBarSize={30} {...ANIM} />
        <Bar dataKey="expense" name="Expenses" fill={fillOf(uid, 'expense')} radius={[3, 3, 0, 0]} maxBarSize={30} {...ANIM} />
        {hasSaving && <Bar dataKey="saving" name="Saving" fill={fillOf(uid, 'saving')} radius={[3, 3, 0, 0]} maxBarSize={30} {...ANIM} />}
        {hasDebt && <Bar dataKey="debt" name="Debt" fill={fillOf(uid, 'debt')} radius={[3, 3, 0, 0]} maxBarSize={30} {...ANIM} />}
        {hasSplitDebt && <Bar dataKey="debt_paid" name="Debt paid" fill={fillOf(uid, 'debtPaid')} radius={[3, 3, 0, 0]} maxBarSize={30} {...ANIM} />}
        {hasSplitDebt && <Bar dataKey="debt_received" name="Debt received" fill={fillOf(uid, 'debtReceived')} radius={[3, 3, 0, 0]} maxBarSize={30} {...ANIM} />}
        <Line type="monotone" dataKey="net" name="Net" stroke={CH.net} strokeWidth={2.6}
          dot={data.length <= 14 ? { r: 3.2, fill: '#082f3f', stroke: CH.net, strokeWidth: 2 } : false}
          activeDot={{ r: 5.5, fill: CH.net, stroke: '#e0f7ff', strokeWidth: 1.6 }} {...ANIM} />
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
    const debtRaw = r.debt_net != null ? num(r.debt_net) : (r.debt_paid != null || r.debt_received != null ? Math.abs(num(r.debt_received)) - Math.abs(num(r.debt_paid)) : -Math.abs(num(r.debt)));
    return {
      label: shortMonthLabel(r.month), tooltipLabel: monthLabel(r.month),
      income, expense,
      saving: Math.abs(num(r.saving ?? r.savings ?? 0)),
      debt: Math.abs(debtRaw), debtRaw,
      net: num(r.net ?? (income - expense)),
    };
  });
  const has = (k) => data.some((r) => r[k] !== 0);
  const hasAny = data.some((r) => r.income || r.expense || r.saving || r.debt);
  return (
    <ChartCard title={title} sub={sub}
      empty={!hasAny ? 'No composition data yet' : null}
      emptyHint="Once transactions are recorded, each month’s make-up will stack up here.">
      <ComposedChart data={data} margin={{ top: 8, right: 10, left: 2, bottom: 0 }} barCategoryGap="34%">
        {barDefs(uid, [['income', CH.income], ['expense', CH.expense], ['saving', CH.saving], ['debt', CH.debt]])}
        <CartesianGrid {...gridProps} />
        <XAxis dataKey="label" {...xProps} interval={data.length > 8 ? 'preserveStartEnd' : 0} />
        <YAxis {...yProps} tickFormatter={axisMoney(base)} width={78} domain={[0, padTop]} />
        <Tooltip cursor={cursorBar} content={<ChartTooltip base={base} rename={debtRename} hideZero />} />
        <Legend {...legendProps} />
        {has('income') && <Bar dataKey="income" name="Income" stackId="mix" fill={fillOf(uid, 'income')} maxBarSize={42} {...ANIM} />}
        {has('expense') && <Bar dataKey="expense" name="Expenses" stackId="mix" fill={fillOf(uid, 'expense')} maxBarSize={42} {...ANIM} />}
        {has('saving') && <Bar dataKey="saving" name="Saving" stackId="mix" fill={fillOf(uid, 'saving')} maxBarSize={42} {...ANIM} />}
        {has('debt') && <Bar dataKey="debt" name="Debt" stackId="mix" fill={fillOf(uid, 'debt')} radius={[3, 3, 0, 0]} maxBarSize={42} {...ANIM} />}
        <Line type="monotone" dataKey="net" name="Net" stroke="#e0f7ff" strokeWidth={2.2} strokeDasharray="1 0"
          dot={false} activeDot={{ r: 5, fill: CH.net, stroke: '#e0f7ff', strokeWidth: 1.5 }} {...ANIM} />
      </ComposedChart>
    </ChartCard>
  );
}

export function NetAreaChart({ rows, base, title = 'Net cash flow', sub = 'What is left each month after expenses.' }) {
  const uid = useUid();
  const data = (rows || []).map((r) => ({
    label: shortMonthLabel(r.month), tooltipLabel: monthLabel(r.month),
    net: num(r.net ?? (num(r.income) - num(r.expense))),
  }));
  const nonZero = data.filter((r) => r.net !== 0);
  const best = nonZero.length ? nonZero.reduce((a, b) => (b.net > a.net ? b : a)) : null;
  const worst = nonZero.length ? nonZero.reduce((a, b) => (b.net < a.net ? b : a)) : null;
  return (
    <ChartCard title={title} sub={sub}
      empty={!nonZero.length ? 'No data yet' : null}
      emptyHint="Monthly net results will appear here once you record transactions."
      footer={best && worst && best !== worst ? (
        <div className="chart-foot-stats">
          <span>Best <strong className="pos">{best.tooltipLabel} · {fmtMoney(best.net, base)}</strong></span>
          <span>Lowest <strong className={worst.net < 0 ? 'neg' : ''}>{worst.tooltipLabel} · {fmtMoney(worst.net, base)}</strong></span>
        </div>
      ) : null}>
      <AreaChart data={data} margin={{ top: 8, right: 10, left: 2, bottom: 0 }}>
        {areaGradient(`${uid}-net`, CH.cyan)}
        <CartesianGrid {...gridProps} />
        <XAxis dataKey="label" {...xProps} interval={data.length > 8 ? 'preserveStartEnd' : 0} />
        <YAxis {...yProps} tickFormatter={axisMoney(base)} width={78} domain={['auto', 'auto']} />
        <Tooltip cursor={cursorLine} content={<ChartTooltip base={base} />} />
        <ReferenceLine y={0} stroke={CH.axis} />
        <Area type="monotone" dataKey="net" name="Net" stroke={CH.cyan} strokeWidth={2.6}
          fill={`url(#${uid}-net)`}
          dot={data.length <= 14 ? { r: 3.2, fill: '#082f3f', stroke: CH.cyan, strokeWidth: 2 } : false}
          activeDot={{ r: 5.5, fill: CH.cyan, stroke: '#e0f7ff', strokeWidth: 1.6 }} {...ANIM} />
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
        {areaGradient(`${uid}-actual`, CH.turquoise)}
        {areaGradient(`${uid}-planned`, CH.blue, 0.16)}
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
          <Area type="monotone" dataKey="planned" name={plannedName} stroke={CH.blue} strokeWidth={2}
            strokeDasharray="6 5" fill={`url(#${uid}-planned)`} dot={false}
            activeDot={{ r: 4.5, fill: CH.blue, stroke: '#e0f7ff', strokeWidth: 1.4 }} {...ANIM} />
        )}
        <Area type="monotone" dataKey="actual" name={actualName} stroke={CH.turquoise} strokeWidth={2.7}
          fill={`url(#${uid}-actual)`}
          dot={data.length <= 14 ? { r: 3.2, fill: '#04302b', stroke: CH.turquoise, strokeWidth: 2 } : false}
          activeDot={{ r: 5.5, fill: CH.turquoise, stroke: '#e0f7ff', strokeWidth: 1.6 }} {...ANIM} />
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
      color: r.color || PALETTE[i % PALETTE.length],
    }))
    .filter((r) => r.value > 0)
    .sort((a, b) => b.value - a.value);
  const data = raw.length > 8
    ? [...raw.slice(0, 7), { name: 'Other', value: raw.slice(7).reduce((s, r) => s + r.value, 0), color: '#64748b' }]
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
                  paddingAngle={1.5} cornerRadius={3} stroke="rgba(5,11,20,.92)" strokeWidth={2} {...ANIM}>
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
          <div className="chart-empty-art" aria-hidden="true"><span /><span /><span /><span /></div>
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
              {barDefs(uid, [['pos', CH.turquoise], ['neg', CH.red]], { horizontal: true })}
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
          <div className="chart-empty-art" aria-hidden="true"><span /><span /><span /><span /></div>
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
        {barDefs(uid, [['pos', CH.turquoise], ['neg', CH.red]])}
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
  const actual = Math.abs(num(r.actual ?? r.actual_amount ?? 0));
  return {
    ...r,
    label: r.label ?? r.name ?? r.title ?? r.kindLabel ?? r.kind ?? '—',
    planned, actual,
    remaining: r.remaining !== undefined && r.remaining !== null ? num(r.remaining) : planned - actual,
    difference: r.difference !== undefined && r.difference !== null ? num(r.difference) : actual - planned,
    progress: r.progress_percent !== undefined && r.progress_percent !== null
      ? num(r.progress_percent) : (planned > 0 ? (actual / planned) * 100 : 0),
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
        {barDefs(uid, [['actual', CH.turquoise], ['over', CH.red], ['near', CH.amber]], { horizontal: true })}
        <CartesianGrid {...gridHProps} />
        <XAxis type="number" {...xProps} tickFormatter={axisMoney(base)} domain={[0, padTop]} />
        <YAxis type="category" dataKey="label" width={labelW} tick={tick} axisLine={false} tickLine={false}
          tickFormatter={(v) => truncate(v, 20)} />
        <Tooltip cursor={cursorBar} content={<ChartTooltip base={base} footer={paFooter(base)} />} />
        <Legend {...legendProps} />
        <Bar dataKey="planned" name="Planned" fill="rgba(56,189,248,.30)" stroke="rgba(56,189,248,.55)"
          strokeWidth={1} radius={[0, 3, 3, 0]} maxBarSize={30} {...ANIM} />
        <Bar dataKey="actual" name="Actual" radius={[0, 3, 3, 0]} maxBarSize={30} {...ANIM}>
          {data.map((r, i) => (
            <Cell key={i} fill={fillOf(uid, r.progress > 100 ? 'over' : r.progress >= 85 ? 'near' : 'actual')} />
          ))}
          <LabelList dataKey="progress" position="right" offset={8}
            formatter={(v) => `${Math.round(num(v))}%`}
            style={{ fill: '#a9c0d2', fontSize: 11.5, fontWeight: 650 }} />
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
        <YAxis {...yProps} tickFormatter={axisMoney(base)} width={78} domain={[0, padTop]} />
        <Tooltip cursor={cursorBar} content={<ChartTooltip base={base} footer={paFooter(base)} />} />
        <Legend {...legendProps} />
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
        {barDefs(uid, [['over', CH.amber], ['under', CH.cyan]], { horizontal: true })}
        <CartesianGrid {...gridHProps} />
        <XAxis type="number" {...xProps} tickFormatter={axisMoney(base)} />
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
      color: r.color || PALETTE[i % PALETTE.length],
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
        {data.map((r, i) => barGradient(`${uid}-r${i}`, r.color, { horizontal: true }))}
        <CartesianGrid {...gridHProps} />
        <XAxis type="number" {...xProps} tickFormatter={axisMoney(base)} domain={[0, padTop]} />
        <YAxis type="category" dataKey="label" width={labelW} tick={tick} axisLine={false} tickLine={false}
          tickFormatter={(v) => truncate(v, 20)} />
        <Tooltip cursor={cursorBar} content={(
          <ChartTooltip base={base} rename={() => 'Amount'}
            footer={(row) => [['Share', total ? `${((row.value / total) * 100).toFixed(1)}% of total` : '—']]} />
        )} />
        <Bar dataKey="value" name="Amount" radius={[0, 3, 3, 0]} maxBarSize={28} {...ANIM}>
          {data.map((r, i) => <Cell key={i} fill={`url(#${uid}-r${i})`} />)}
          <LabelList dataKey="value" position="right" offset={8}
            formatter={(v) => axisMoney(base)(v)}
            style={{ fill: '#c7dbe8', fontSize: 11.5, fontWeight: 650 }} />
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
        {barDefs(uid, [['regular', CH.turquoise], ['overtime', CH.amber]])}
        <CartesianGrid {...gridProps} />
        <XAxis dataKey="label" {...xProps} interval={data.length > 10 ? 'preserveStartEnd' : 0} />
        <YAxis {...yProps} tickFormatter={axisHours} width={46} domain={[0, padTop]} />
        <Tooltip cursor={cursorBar} content={(
          <ChartTooltip formatValue={fmtH} hideZero
            footer={(row) => [['Total', fmtH(row.hours)]]} />
        )} />
        <Legend {...legendProps} />
        {num(contractHours) > 0 && (
          <ReferenceLine y={num(contractHours)} stroke={CH.violet} strokeDasharray="6 5" strokeWidth={1.6}
            label={{ value: `Contract ${fmtH(contractHours)}`, position: 'insideTopRight', fill: '#c4b5fd', fontSize: 11.5, fontWeight: 650 }} />
        )}
        <Bar dataKey="regular" name="Regular" stackId="hours" fill={fillOf(uid, 'regular')}
          radius={hasOvertime ? [0, 0, 0, 0] : [7, 7, 2, 2]} maxBarSize={44} {...ANIM} />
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
