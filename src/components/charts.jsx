import React, { useId } from 'react';
import {
  ResponsiveContainer, AreaChart, Area, BarChart, Bar, LineChart, Line, ComposedChart,
  PieChart, Pie, Cell, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ReferenceLine, LabelList,
} from 'recharts';
import {
  chartDateLabel, countLabel, fmtDate, fmtMoney,
  fmtPct, monthLabel, nestedCandleOrder, normalizeZero,
} from '../utils.js';
import { Icon } from './ui.jsx';
import { getLocale, getNumberLocale } from '../lib/i18n.js';

export { ProgressRing } from './progressRing.jsx';

/* ------------------------------------------------------------------ *
 * FinJournal OS chart design system (v12.1)
 * One accent leads: the lively blue marks the main series or the
 * leading category; every other category is a neutral ink step.
 * Green/red/amber appear only where sign or status is the meaning
 * (income vs expense, profit vs loss, over/near plan).
 * Debt is ALWAYS plotted as a positive magnitude (never below zero):
 * received and paid are separate series, and a combined bar is
 * "Debt movement" (gross) — the net is never labelled received/paid.
 * Legacy keys (turquoise, amber, violet, ...) are kept so existing
 * callers keep working, but they now resolve inside the palette.
 * ------------------------------------------------------------------ */

export const BLUE = {
  900: '#123a5f', 800: '#1468b4', 700: '#1470bd', 600: '#1e8ae0',
  500: '#35a2f5', 400: '#35a2f5', 300: '#8ea3c0', 200: '#a7b6ca', 100: '#cbd5e1',
};
export const SLATE = {
  700: '#334155', 600: '#475569', 500: '#64748b', 400: '#94a3b8', 300: '#cbd5e1',
};
export const POSITIVE = '#34c795';
export const NEGATIVE = '#f26d85';
/** Categorical scale: one blue lead, then neutral ink steps. */
/* Every step is >=3:1 on Jet Black #0A0A0A (the old SLATE[600]
   #475569 was 2.61:1 and SLATE[700] worse) and hues are distinct,
   so series separate by eye, not only by legend. */
export const BLUE_SCALE = [
  '#35a2f5', SLATE[400], '#38b2ac', SLATE[300], '#a78bfa',
  '#7c8da6', '#8ea3c0', '#df8f20', '#a7b6ca', SLATE[500],
  '#5fb4ad', '#c084fc',
];
export const PALETTE = BLUE_SCALE;

export const CH = {
  // primary series
  blue: '#35a2f5', deepBlue: '#7c8da6', sky: SLATE[400],
  // legacy aliases, remapped to neutral steps (one blue only)
  turquoise: '#38b2ac', cyan: '#5fb4ad', teal: '#38b2ac', mint: SLATE[300],
  indigo: '#a78bfa', violet: '#a78bfa', amber: '#e8ba57',
  // sign colours — the only green/red in the system
  green: POSITIVE, red: NEGATIVE, rose: NEGATIVE,
  // chrome (mid-tone neutrals, legible on light and dark cards)
  grid: 'rgba(127,146,171,.14)', axis: 'rgba(127,146,171,.42)',
  muted: '#7f92ab', text: '#edf2f9', track: 'rgba(127,146,171,.22)',
  // semantic series
  planned: '#e8ba57', actual: '#35a2f5', over: NEGATIVE, near: '#e8ba57',
  income: POSITIVE, expense: NEGATIVE, saving: '#2080df', debt: '#df8f20', net: '#35a2f5',
};
export const CHART_COLORS = CH;
export const tick = { fontSize: 12, fill: '#7f92ab', fontFamily: 'ui-monospace, Consolas, monospace' };
export const tickSmall = { fontSize: 12, fill: '#7f92ab', fontFamily: 'ui-monospace, Consolas, monospace' };
export const tooltipStyle = {
  background: '#0A0A0A', border: '0.5px solid rgba(53,162,245,.5)',
  borderRadius: 8, color: '#edf2f9', boxShadow: 'none', fontSize: 13,
};

/**
 * Categorical colour guard: only semantic green/red caller colours
 * are honoured (win/loss, income/expense). Blue, neutral and any old
 * stored rainbow colour resolve to the neutral steps with the blue
 * reserved for the leading slice (index 0), so stored data can
 * never turn a chart into several shades of the accent.
 */
/** Caller colour if it is semantic green/red (sign is the meaning), else null. */
export function semanticColor(color) {
  if (!color || typeof color !== 'string') return null;
  const m = color.trim().match(/^#([0-9a-f]{6})$/i);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255; const g = (n >> 8) & 255; const b = n & 255;
  const max = Math.max(r, g, b); const min = Math.min(r, g, b);
  if (max - min < 28) return null; // neutral grey/slate
  let hue = 0;
  if (max === r) hue = ((g - b) / (max - min)) % 6;
  else if (max === g) hue = (b - r) / (max - min) + 2;
  else hue = (r - g) / (max - min) + 4;
  hue = (hue * 60 + 360) % 360;
  const semantic = (hue >= 110 && hue <= 165) // greens: sign is the meaning
    || hue <= 12 || hue >= 335; // reds
  return semantic ? color : null;
}
export function categoricalColor(color, index = 0) {
  const fallback = BLUE_SCALE[Math.abs(index) % BLUE_SCALE.length];
  if (!color || typeof color !== 'string') return fallback;
  const m = color.trim().match(/^#([0-9a-f]{6})$/i);
  if (!m) return fallback;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255; const g = (n >> 8) & 255; const b = n & 255;
  if (Math.max(r, g, b) - Math.min(r, g, b) < 28) return color; // neutral grey/slate
  return semanticColor(color) || fallback;
}
/* Donut palette: neutral ink steps with one quiet blue lead. The lead
   slice is often most of the ring (balance composition), so it is a
   low-alpha blue — never a large solid-blue arc. */
export const DONUT_LEAD_QUIET = 'rgba(53,162,245,.55)';
export const DONUT_NEUTRALS = [
  SLATE[400], '#38b2ac', SLATE[300], '#a78bfa',
  '#8ea3c0', '#7c8da6', '#a7b6ca', '#df8f20',
];

const REDUCED = typeof window !== 'undefined'
  && typeof window.matchMedia === 'function'
  && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
export const ANIM = {
  get isAnimationActive() {
    return !REDUCED && !(typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('print').matches);
  },
  animationDuration: 180, animationEasing: 'ease-out',
};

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
  if (abs >= 1e6) short = `${(n / 1e6).toLocaleString(getNumberLocale(), { maximumFractionDigits: 2 })}M`;
  else if (abs >= 1000) short = `${(n / 1000).toLocaleString(getNumberLocale(), { maximumFractionDigits: 1 })}k`;
  else short = n.toLocaleString(getNumberLocale(), { maximumFractionDigits: abs < 10 && abs % 1 !== 0 ? 1 : 0 });
  return base ? `${short} ${base}` : short;
};
export const axisHours = (v) => `${Number(v || 0).toLocaleString(getNumberLocale(), { maximumFractionDigits: 0 })}h`;

/** "Dec ’26" for axes; full monthLabel stays in tooltips. */
export function shortMonthLabel(m) {
  if (!m) return '';
  const [y, mo] = String(m).split('-').map(Number);
  if (!y || !mo) return String(m);
  // en-GB gives "Sept" (4 chars) — normalise so every month tick is
  // the same width and neighbouring labels never touch.
  const name = new Date(y, mo - 1, 1).toLocaleDateString(getLocale(), { month: 'short' }).replace('Sept', 'Sep');
  return `${name} ’${String(y).slice(2)}`;
}
const shortDate = (d) => {
  if (!d) return '';
  const dt = new Date(`${String(d).slice(0, 10)}T00:00:00`);
  return Number.isNaN(dt.getTime()) ? String(d)
    : dt.toLocaleDateString(getLocale(), { day: 'numeric', month: 'short' });
};
const fullDate = (d) => {
  if (!d) return '';
  const dt = new Date(`${String(d).slice(0, 10)}T00:00:00`);
  return Number.isNaN(dt.getTime()) ? String(d)
    : dt.toLocaleDateString(getLocale(), { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
};

/* ---------------- solid fills (v11: no gradients anywhere) ---------------- */
const useUid = () => useId().replace(/[^a-zA-Z0-9]/g, '');

/** Legacy export kept for callers; v11 area fills are solid low-alpha. */
export const areaGradient = () => null;
export function barGradient() { return null; }
const barDefs = () => null;
const FILL_COLORS = {
  income: CH.income, expense: CH.expense, saving: CH.saving, debt: CH.debt,
  // Distinct hues (all >=3:1 on #0A0A0A) so report print CSS can
  // recolour each series unambiguously by fill: saving teal ->
  // #2080DF at 40%, debt orange/violet -> #DF8F20 at 40%
  // (report print palette, v13.3).
  debtPaid: CH.debt, debtReceived: '#a78bfa',
  pos: CH.green, neg: CH.red, actual: CH.actual, over: CH.over, near: CH.near,
  planned: CH.planned, under: CH.blue, regular: CH.blue, overtime: '#e8ba57',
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
          <div className={['chart-empty', 'chart-empty-box', size, height ? 'chart-box-dynamic' : ''].filter(Boolean).join(' ')}
            style={height ? { '--chart-h': `${height}px` } : undefined} role="status">
            <div className="empty-art" aria-hidden="true"><Icon name="analytics" size={18} /></div>
            <p className="empty-title">{empty}</p>
            {emptyHint && <p className="muted">{emptyHint}</p>}
          </div>
        )
        : (
          <div className={['chart-box', 'chart-overflow-visible', size, height ? 'chart-box-dynamic' : ''].filter(Boolean).join(' ')}
            style={height ? { '--chart-h': `${height}px` } : undefined} role="img" aria-label={sub ? `${title}. ${sub}` : title}>
            <ResponsiveContainer>{children}</ResponsiveContainer>
          </div>
        )}
      {!empty && footer}
    </div>
  );
}

const legendProps = {
  iconType: 'circle', iconSize: 9,
  wrapperStyle: { fontSize: 13, paddingTop: 8 },
  formatter: (value) => <span style={{ color: '#a7b6ca' }}>{value}</span>,
};
const gridProps = { stroke: CH.grid, strokeDasharray: '3 5', vertical: false };
const gridHProps = { stroke: CH.grid, strokeDasharray: '3 5', horizontal: false };
const xProps = { tick, axisLine: { stroke: CH.axis }, tickLine: false, tickMargin: 8, minTickGap: 6 };
/* Category axes: preserveStartEnd + minTickGap lets Recharts drop
   ticks to fit the actual width (narrow card or phone) instead of
   forcing every label, and right padding keeps the last label's
   right half inside the SVG — "Dec ’26" clipped in the narrow
   Money composition card before this. */
const xCatProps = { ...xProps, interval: 'preserveStartEnd', minTickGap: 28, padding: { left: 4, right: 20 } };
const yProps = { tick, axisLine: false, tickLine: false, tickMargin: 6 };
const cursorBar = { fill: 'rgba(53,162,245,.06)' };
const cursorLine = { stroke: 'rgba(100,116,139,.45)', strokeDasharray: '4 4' };
const padTop = (max) => (max > 0 ? Math.ceil(max * 1.14) : 1);
/* Signed domains: negatives are inside the plot (never clipped
   under the axis) and zero is always in range for bar charts. */
export const signedDomain = ([min, max]) => [
  Math.min(0, Math.floor(min * 1.12)),
  Math.max(0, Math.ceil(max * 1.12) || 1),
];
/* Area/line domain: include zero when the series crosses or sits
   below it; otherwise pad around the range so a high balance
   trend is not flattened against a forced zero baseline. */
export const areaDomain = ([min, max]) => {
  const span = (max - min) || Math.abs(max) || 1;
  const lo = min < 0 ? Math.floor(min - span * 0.12) : Math.floor(min - span * 0.1);
  const hi = Math.ceil(max + span * 0.12) || 1;
  return [min < 0 && max > 0 ? Math.min(0, lo) : lo, max < 0 ? 0 : hi];
};
/** Y-axis width from the widest formatted tick (compact k/M money),
    so large currency labels are never cut by a fixed 76-78px axis. */
export const moneyAxisWidth = (values, base) => {
  const fmt = axisMoney(base);
  const widest = Math.max(0, ...(values || []).map((v) => fmt(v).length));
  return Math.min(104, Math.max(54, Math.ceil(widest * 7.4) + 14));
};
/* Category X axis: few labels sit flat and ALL show; many labels
   angle instead of silently dropping the middle ones. */
const xCatFor = (count) => (count > 8
  ? { ...xProps, interval: 'preserveStartEnd', minTickGap: 14, padding: { left: 8, right: 20 },
    angle: -28, textAnchor: 'end', height: 46, tickMargin: 4 }
  : { ...xCatProps, interval: 0, minTickGap: 4 });
/** Category tick with the full label in a <title> (hover/long-press)
    even when the visible text is ellipsised to fit its column. */
export function CategoryTick({ x, y, payload, maxChars = 30 }) {
  const full = String(payload?.value ?? '');
  return (
    <text x={x} y={y} dy={4} textAnchor="end" className="chart-category-tick"
      style={{ fontSize: 12, fill: '#a7b6ca' }}>
      <title>{full}</title>
      {truncate(full, maxChars)}
    </text>
  );
}
/* Rounded corner at the OUTER end of a signed bar only: positive
   bars round top/right, negative bars round bottom/left — never
   the zero end. Geometry is physical, so it stays correct in RTL
   (charts render LTR; see .chart-box direction rule). */
const roundedBarPath = (x, y, w, h, r, corners) => {
  const rr = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
  const [tl, tr, br, bl] = corners.map((c) => (c ? rr : 0));
  return `M${x + tl},${y} h${w - tl - tr} q${tr},0 ${tr},${tr} v${h - tr - br}`
    + ` q0,${br} ${-br},${br} h${-(w - br - bl)} q${-bl},0 ${-bl},${-bl}`
    + ` v${-(h - bl - tl)} q0,${-tl} ${tl},${-tl} Z`;
};
export const signedBarShape = (orientation) => (props) => {
  const { x, y, width, height, fill, value } = props;
  const v = Array.isArray(value) ? value[1] : value;
  const neg = Number(v) < 0;
  const corners = orientation === 'horizontal'
    ? (neg ? [true, false, false, true] : [false, true, true, false])
    : (neg ? [false, false, true, true] : [true, true, false, false]);
  return <path d={roundedBarPath(x, y, width, height, 4, corners)} fill={fill} />;
};

/* ---------------- mother candles (v13.19.3, user-approved sample) ----------------
 * Wherever several series share one category, the bars nest: the
 * largest value is the widest candle at the back (the mother),
 * each smaller value sits in front of it, narrower, all sharing
 * the same left edge and the same bottom baseline, rounded tops,
 * height proportional to the value. Sorting is per category
 * (descending, back to front) so every candle stays visible even
 * when the largest series changes from month to month. One dummy
 * Bar carries the category maximum and its shape draws every
 * series candle, because fixed JSX Bar order cannot re-layer per
 * category. Zero values draw nothing but stay in tooltip/legend;
 * debt values arrive as positive magnitudes, never negative. */
const motherCandleShape = (series) => (props) => {
  const { x, y, width, height, payload } = props;
  const max = Math.abs(num(payload?.__motherMax));
  if (!width || !height || !max) return null;
  const zeroY = y + height;
  const scale = height / max;
  const ordered = nestedCandleOrder(series.map((s) => ({
    key: s.key,
    value: s.value ? s.value(payload) : num(payload?.[s.key]),
    fill: typeof s.fill === 'function' ? s.fill(payload) : s.fill,
  })));
  return (
    <g>
      {ordered.map((e) => {
        const h = Math.abs(e.value) * scale;
        const w = Math.max(3, width * e.widthFraction);
        const top = e.value < 0 ? zeroY : zeroY - h;
        const corners = e.value < 0
          ? [false, false, true, true] : [true, true, false, false];
        return (
          <path key={e.key} fill={e.fill}
            d={roundedBarPath(x, top, w, h, Math.min(7, w / 2.6), corners)} />
        );
      })}
    </g>
  );
};
/** Tooltip for mother-candle charts: every series (zeros kept),
    plus any line entries Recharts passes (e.g. Net). */
export function MotherTooltip({
  active, payload, base, series, formatValue, footer,
}) {
  if (!active || !payload?.length) return null;
  const row = payload[0]?.payload || {};
  const fmt = formatValue
    || ((v) => (base ? fmtMoney(v, base) : num(v).toLocaleString(getNumberLocale())));
  const lines = payload.filter((e) => e.dataKey !== '__mother'
    && e.value !== null && e.value !== undefined);
  const foot = typeof footer === 'function' ? footer(row) : footer;
  return (
    <div className="chart-tooltip" role="tooltip">
      {row.tooltipLabel && <p className="chart-tooltip-title">{row.tooltipLabel}</p>}
      {series.map((s) => (
        <div className="chart-tooltip-row" key={s.key}>
          <span className="chart-tooltip-name">
            <i className="legend-dot"
              style={{ background: typeof s.fill === 'function' ? s.fill(row) : s.fill }} />
            {s.name}
          </span>
          <strong>{fmt(s.value ? s.value(row) : num(row[s.key]), s, row)}</strong>
        </div>
      ))}
      {lines.map((e, i) => (
        <div className="chart-tooltip-row" key={`${e.dataKey}-${i}`}>
          <span className="chart-tooltip-name">
            <i className="legend-dot" style={{ background: e.color || e.fill || CH.blue }} />
            {e.name}
          </span>
          <strong>{fmt(e.value, e, row)}</strong>
        </div>
      ))}
      {Array.isArray(foot) && foot.length > 0 && (
        <div className="chart-tooltip-foot">
          {foot.map(([k, v]) => (
            <div className="chart-tooltip-row" key={k}>
              <span className="chart-tooltip-name muted">{k}</span><strong>{v}</strong>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
const MotherLegend = ({ series }) => (
  <div className="chart-legend mother-legend">
    {series.map((s) => (
      <span key={s.key}>
        <i className="legend-dot"
          style={{ background: typeof s.fill === 'function' ? s.fill(null) : s.fill }} />
        {' '}{s.name}
      </span>
    ))}
  </div>
);
/** Stamp each row with the category maximum the dummy Bar carries. */
const withMotherMax = (data, series) => data.map((r) => ({
  ...r,
  __mother: Math.max(0, ...series.map((s) => Math.abs(
    s.value ? s.value(r) : num(r[s.key]),
  ))),
  __motherMax: Math.max(0, ...series.map((s) => Math.abs(
    s.value ? s.value(r) : num(r[s.key]),
  ))),
}));

/**
 * Quiet tooltip: surface step + hairline, no shadow. Extra props (passed via Tooltip content):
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
  const fmt = formatValue || ((v) => (base ? fmtMoney(v, base) : Number(v).toLocaleString(getNumberLocale())));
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

/* ---------------- cash flow (existing export, upgraded) ---------------- */
/** Monthly income / expense / saving / debt bars + net line. rows: [{month,income,expense,saving?,debt?,debt_paid?,debt_received?,net}] */
export function CashFlowChart({ rows, base, title = 'Cash flow', sub }) {
  const raw = (rows || []).map((r) => {
    const income = Math.abs(num(r.income));
    const expense = Math.abs(num(r.expense));
    const dp = debtParts(r);
    return {
      ...r,
      label: shortMonthLabel(r.month),
      tooltipLabel: monthLabel(r.month),
      income, expense,
      // Saving is a positive movement in both cash-flow and
      // money-mix; the signed raw value stays for the tooltip so
      // a month of taking savings back is never hidden.
      saving: Math.abs(num(r.saving ?? r.savings ?? 0)),
      savingRaw: num(r.saving ?? r.savings ?? 0),
      debt: dp.gross, debtNet: dp.net,
      debt_paid: dp.paid,
      debt_received: dp.received,
      net: num(r.net ?? (income - expense)),
    };
  });
  const hasSaving = raw.some((r) => r.saving !== 0);
  const hasSplitDebt = raw.some((r) => r.debt_paid || r.debt_received);
  const hasDebt = !hasSplitDebt && raw.some((r) => r.debt !== 0);
  const hasAny = raw.some((r) => r.income || r.expense || r.saving || r.debt || r.debt_paid || r.debt_received || r.net);
  const subtitle = sub ?? ((hasSaving || hasDebt || hasSplitDebt)
    ? 'Income, expenses, saving and debt each month as nested candles — the largest is the mother candle behind, smaller candles in front — with the net result as a line. Saving and debt are positive movements — never below zero; the tooltip notes a month where savings were taken back.'
    : 'Monthly income and expenses as nested candles — the larger is the mother candle behind — with the net result as a line.');
  const series = [
    { key: 'income', name: 'Income', fill: CH.income },
    { key: 'expense', name: 'Expenses', fill: CH.expense },
    ...(hasSaving ? [{ key: 'saving', name: 'Saving', fill: CH.saving }] : []),
    ...(hasDebt ? [{ key: 'debt', name: 'Debt movement', fill: CH.debt }] : []),
    ...(hasSplitDebt ? [
      { key: 'debt_paid', name: 'Debt paid', fill: CH.debt },
      { key: 'debt_received', name: 'Debt received', fill: '#a78bfa' },
    ] : []),
  ];
  const data = withMotherMax(raw, series);
  return (
    <ChartCard title={title} sub={subtitle} size="chart-box-lg"
      empty={!hasAny ? 'No cash-flow data yet' : null}
      emptyHint="Record income and expenses and your monthly cash flow will chart here."
      footer={<MotherLegend series={series} />}>
      <ComposedChart data={data} margin={{ top: 8, right: 12, left: 4, bottom: 0 }} barCategoryGap="16%">
        <CartesianGrid {...gridProps} />
        <XAxis dataKey="label" {...xCatFor(data.length)} />
        <YAxis {...yProps} tickFormatter={axisMoney(base)} domain={signedDomain}
          width={moneyAxisWidth(data.flatMap((r) => [r.income, r.expense, r.saving, r.debt, r.net]), base)} />
        <Tooltip cursor={cursorBar} content={(
          <MotherTooltip base={base} series={series}
            footer={(row) => [
              ...(row.savingRaw < 0 ? [['Saving taken back', fmtMoney(Math.abs(row.savingRaw), base)]] : []),
              ...(row.debtNet != null && (row.debt_paid || row.debt_received)
                ? [['Debt net (received − paid)', `${row.debtNet > 0 ? '+' : row.debtNet < 0 ? '−' : ''}${fmtMoney(Math.abs(row.debtNet), base)}`]]
                : []),
            ]} />
        )} />
        <ReferenceLine y={0} stroke={CH.axis} />
        <Bar dataKey="__mother" name="Mother candle" shape={motherCandleShape(series)}
          maxBarSize={120} isAnimationActive={false} />
        <Line type="monotone" dataKey="net" name="Net" stroke={CH.net} strokeWidth={2.6}
          dot={data.length <= 14 ? { r: 3.2, fill: '#ffffff', stroke: CH.net, strokeWidth: 2 } : false}
          activeDot={{ r: 5.5, fill: CH.net, stroke: '#ffffff', strokeWidth: 1.6 }} {...ANIM} />
      </ComposedChart>
    </ChartCard>
  );
}

/** Composition of money movement per month — every segment positive, net as a line. */
export function CompositionChart({ rows, base, title = 'Money composition', sub = 'How each month is made up. Saving and debt are positive movements, shown separately from income and expenses.' }) {
  const raw = (rows || []).map((r) => {
    const income = Math.abs(num(r.income));
    const expense = Math.abs(num(r.expense));
    const dp = debtParts(r);
    return {
      label: shortMonthLabel(r.month), tooltipLabel: monthLabel(r.month),
      income, expense,
      saving: Math.abs(num(r.saving ?? r.savings ?? 0)),
      savingRaw: num(r.saving ?? r.savings ?? 0),
      debt: dp.hasSplit ? 0 : dp.gross, debtNet: dp.net,
      debt_paid: dp.paid, debt_received: dp.received,
      net: num(r.net ?? (income - expense)),
    };
  });
  const has = (k) => raw.some((r) => r[k] !== 0);
  const hasAny = raw.some((r) => r.income || r.expense || r.saving || r.debt || r.debt_paid || r.debt_received);
  const series = [
    ...(has('income') ? [{ key: 'income', name: 'Income', fill: CH.income }] : []),
    ...(has('expense') ? [{ key: 'expense', name: 'Expenses', fill: CH.expense }] : []),
    ...(has('saving') ? [{ key: 'saving', name: 'Saving', fill: CH.saving }] : []),
    ...(has('debt_received') ? [{ key: 'debt_received', name: 'Debt received', fill: '#a78bfa' }] : []),
    ...(has('debt_paid') ? [{ key: 'debt_paid', name: 'Debt paid', fill: CH.debt }] : []),
    ...(has('debt') ? [{ key: 'debt', name: 'Debt movement', fill: CH.debt }] : []),
  ];
  const data = withMotherMax(raw, series);
  return (
    <ChartCard title={title} sub={sub} size="chart-box-sm"
      empty={!hasAny ? 'No composition data yet' : null}
      emptyHint="Once transactions are recorded, each month’s make-up will nest here as mother candles."
      footer={<MotherLegend series={series} />}>
      <ComposedChart data={data} margin={{ top: 8, right: 12, left: 4, bottom: 0 }} barCategoryGap="18%">
        <CartesianGrid {...gridProps} />
        <XAxis dataKey="label" {...xCatFor(data.length)} />
        <YAxis {...yProps} tickFormatter={axisMoney(base)} domain={[0, padTop]}
          width={moneyAxisWidth(data.map((r) => r.__motherMax), base)} />
        <Tooltip cursor={cursorBar} content={(
          <MotherTooltip base={base} series={series}
            footer={(row) => (row.savingRaw < 0
              ? [['Saving taken back', fmtMoney(Math.abs(row.savingRaw), base)]] : null)} />
        )} />
        <ReferenceLine y={0} stroke={CH.axis} />
        <Bar dataKey="__mother" name="Mother candle" shape={motherCandleShape(series)}
          maxBarSize={120} isAnimationActive={false} />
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
      <AreaChart data={data} margin={{ top: 8, right: 16, left: 4, bottom: angled ? 8 : 4 }}>
        {areaGradient(`${uid}-net`, CH.blue)}
        <CartesianGrid {...gridProps} />
        <XAxis dataKey="label" {...xProps} tick={tickSmall}
          interval="preserveStartEnd" minTickGap={24} padding={{ left: 16, right: 16 }}
          angle={angled ? -28 : 0} textAnchor={angled ? 'end' : 'middle'}
          height={angled ? 48 : 30} tickMargin={6} />
        <YAxis {...yProps} tickFormatter={axisMoney(base)} domain={areaDomain}
          width={moneyAxisWidth(data.map((r) => r.net), base)} />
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

/** Planned (dashed line) vs actual (solid low-alpha area) over months. rows: [{month,planned,actual}] */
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
      <ComposedChart data={data} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
        {areaGradient(`${uid}-actual`, CH.blue)}
        {areaGradient(`${uid}-planned`, CH.planned, 0.12)}
        <CartesianGrid {...gridProps} />
        <XAxis dataKey="label" {...xCatFor(data.length)} />
        <YAxis {...yProps} tickFormatter={axisMoney(base)} domain={areaDomain}
          width={moneyAxisWidth(data.flatMap((r) => [r.planned, r.actual]), base)} />
        <Tooltip cursor={cursorLine} content={(
          <ChartTooltip base={base} footer={(row) => [[
            'Difference', `${row.actual - row.planned >= 0 ? '+' : '−'}${fmtMoney(Math.abs(row.actual - row.planned), base)}`,
          ]]} />
        )} />
        <Legend {...legendProps} />
        <ReferenceLine y={0} stroke={CH.axis} />
        {hasPlanned && (
          <Area type="monotone" dataKey="planned" name={plannedName} stroke={CH.planned} strokeWidth={2}
            strokeDasharray="6 5" fill="rgba(232,186,87,.10)" dot={false}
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
    .map((r) => ({
      name: r.name ?? r.category ?? '—',
      value: Math.abs(num(r.amount ?? r.value ?? 0)),
      rawColor: r.color,
    }))
    .filter((r) => r.value > 0)
    .sort((a, b) => b.value - a.value);
  const grouped = raw.length > 8
    ? [...raw.slice(0, 7), { name: 'Other', value: raw.slice(7).reduce((s, r) => s + r.value, 0), rawColor: null, isOther: true }]
    : raw;
  /* Colours are assigned after sorting: semantic green/red keep their
     meaning, the first non-semantic slice is the quiet blue lead and
     every other slice is a neutral step — a dominant balance slice
     is never a large solid-blue arc. */
  let leadUsed = false;
  let neutralIdx = 0;
  const data = grouped.map((r) => {
    const semantic = semanticColor(r.rawColor);
    if (semantic) return { ...r, color: semantic };
    if (!leadUsed && !r.isOther) { leadUsed = true; return { ...r, color: DONUT_LEAD_QUIET }; }
    const color = DONUT_NEUTRALS[neutralIdx % DONUT_NEUTRALS.length];
    neutralIdx += 1;
    return { ...r, color };
  });
  const total = data.reduce((s, r) => s + r.value, 0);
  const fmtVal = (v) => (base ? fmtMoney(v, base) : num(v).toLocaleString(getNumberLocale()));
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
                  paddingAngle={1.5} cornerRadius={4} stroke="rgba(148,163,184,.35)" strokeWidth={2} {...ANIM}>
                  {data.map((r, i) => <Cell key={`${r.name}-${i}`} fill={r.color} />)}
                </Pie>
              </PieChart>
            </ResponsiveContainer></div>
            <div className="chart-donut-center" aria-hidden="true">
              <span>{centerLabel}</span>
              <strong className="chart-donut-total" title={fmtVal(total)}>{fmtVal(total)}</strong>
            </div>
          </div>
          <div className="chart-legend chart-legend-rows">
            {data.map((r) => (
              <span key={r.name} className="chart-legend-row">
                <i className="legend-dot" style={{ background: r.color }} />
                <span className="chart-legend-name" title={r.name}>{r.name}</span>
                <span className="muted">{pctOf(r.value).toFixed(1)}%</span>
                <strong>{fmtVal(r.value)}</strong>
              </span>
            ))}
          </div>
        </>
      ) : (
        <div className="chart-empty chart-empty-box chart-box-sm" role="status">
          <div className="empty-art" aria-hidden="true"><Icon name="analytics" size={18} /></div>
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
  const height = Math.max(150, Math.min(460, data.length * 42 + 56));
  const labelW = Math.min(220, Math.max(84, ...data.map((r) => String(r.name).length * 7.4 + 12)));
  return (
    <div className="card chart-card">
      <div className="chart-card-head"><div className="chart-card-titles">
        <h3>{title}</h3>{sub && <p className="card-sub">{sub}</p>}
      </div></div>
      {data.length ? (
        <>
          <div className="chart-box chart-overflow-visible chart-box-dynamic" style={{ '--chart-h': `${height}px` }}><ResponsiveContainer>
            <BarChart data={data} layout="vertical" margin={{ top: 4, right: 32, left: 4, bottom: 4 }} barCategoryGap="30%">
              {barDefs(uid, [['pos', CH.green], ['neg', CH.red]], { horizontal: true })}
              <CartesianGrid {...gridHProps} />
              <XAxis type="number" {...xProps} tickFormatter={axisMoney(base)} />
              <YAxis type="category" dataKey="name" width={labelW} axisLine={false} tickLine={false}
                tick={<CategoryTick maxChars={Math.floor(labelW / 7)} />} />
              <Tooltip cursor={cursorBar} content={(
                <ChartTooltip base={base} rename={() => valueName}
                  footer={(row) => [
                    ...(row.trades != null ? [['Trades', countLabel(row.trades, 'trade')]] : []),
                    ...(row.win_rate != null ? [['Win rate', fmtPct(row.win_rate)]] : []),
                  ]} />
              )} />
              <ReferenceLine x={0} stroke={CH.axis} />
              <Bar dataKey="value" name={valueName} shape={signedBarShape('horizontal')} maxBarSize={26} {...ANIM}>
                {data.map((r) => <Cell key={r.name} fill={fillOf(uid, r.value >= 0 ? 'pos' : 'neg')} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer></div>
          {data.map((r) => (
            <div className="list-item breakdown-list-item" key={r.name}>
              <span title={r.name}>{r.name}
                {r.trades != null && <span className="muted small"> · {countLabel(r.trades, 'trade')}</span>}
                {r.win_rate != null && <span className="muted small"> · {fmtPct(r.win_rate)} win</span>}
              </span>
              <strong className={r.value > 0 ? 'pos' : r.value < 0 ? 'neg' : ''}>{fmtMoney(r.value, base)}</strong>
            </div>
          ))}
        </>
      ) : (
        <div className="chart-empty chart-empty-box" role="status">
          <div className="empty-art" aria-hidden="true"><Icon name="analytics" size={18} /></div>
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
      <BarChart data={data} margin={{ top: 8, right: 12, left: 4, bottom: 0 }} barCategoryGap="30%">
        {barDefs(uid, [['pos', CH.green], ['neg', CH.red]])}
        <CartesianGrid {...gridProps} />
        <XAxis dataKey="label" {...xCatFor(data.length)} />
        <YAxis {...yProps} tickFormatter={axisMoney(base)} domain={signedDomain}
          width={moneyAxisWidth(data.map((r) => r.value), base)} />
        <Tooltip cursor={cursorBar} content={(
          <ChartTooltip base={base} rename={() => valueName}
            footer={(row) => (row.trades != null ? [['Trades', countLabel(row.trades, 'trade')]] : null)} />
        )} />
        <ReferenceLine y={0} stroke={CH.axis} />
        <Bar dataKey="value" name={valueName} shape={signedBarShape('vertical')} maxBarSize={42} {...ANIM}>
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
  const labelW = Math.min(200, Math.max(76, ...data.map((r) => String(r.label).length * 7.2 + 12)));
  return (
    <ChartCard title={title} sub={sub} height={data.length ? height : undefined}
      empty={!data.length ? emptyTitle : null} emptyHint={emptyHint}>
      <BarChart data={data} layout="vertical" margin={{ top: 4, right: 56, left: 4, bottom: 4 }}
        barCategoryGap="34%" barGap="-100%">
        {barDefs(uid, [['actual', CH.blue], ['over', CH.red], ['near', CH.near]], { horizontal: true })}
        <CartesianGrid {...gridHProps} />
        <XAxis type="number" {...xProps} tickFormatter={axisMoney(base)}
          domain={[(min) => Math.min(0, min), padTop]} />
        <YAxis type="category" dataKey="label" width={labelW} axisLine={false} tickLine={false}
          tick={<CategoryTick maxChars={Math.floor(labelW / 7)} />} />
        <Tooltip cursor={cursorBar} content={<ChartTooltip base={base} footer={paFooter(base)} />} />
        <Legend {...legendProps} />
        <ReferenceLine x={0} stroke={CH.axis} />
        <Bar dataKey="planned" name="Planned" fill="rgba(232,186,87,.16)" stroke="rgba(232,186,87,.55)"
          strokeWidth={1} radius={[0, 3, 3, 0]} maxBarSize={30} {...ANIM} />
        <Bar dataKey="actual" name="Actual" fill={CH.blue} shape={signedBarShape('horizontal')} maxBarSize={30} {...ANIM}>
          {data.map((r, i) => (
            <Cell key={i} fill={fillOf(uid, r.actual < 0 || r.progress > 100 ? 'over' : r.progress >= 85 ? 'near' : 'actual')} />
          ))}
          {/* True percent: >100% and negative actuals read as they
              are; only the bar itself is bounded by the plot. */}
          <LabelList dataKey="progress" content={({ x, y, width, height: h, value, index }) => (
            <text x={data[index]?.actual < 0 ? x - 8 : x + width + 8} y={y + h / 2} dy={4}
              textAnchor={data[index]?.actual < 0 ? 'end' : 'start'}
              style={{ fill: '#a7b6ca', fontSize: 12, fontWeight: 500 }}>
              {`${Math.round(num(value))}%`}
            </text>
          )} />
        </Bar>
      </BarChart>
    </ChartCard>
  );
}

/** Planned vs actual as nested mother candles: the larger of the
    two is the widest candle behind, the smaller in front.
    rows: [{label|name|kind, planned, actual, …}] */
export function PlannedActualChart({ rows, base, title = 'Planned vs actual', sub = 'What you planned against what really happened.', emptyTitle = 'Nothing planned yet', emptyHint = 'Add a budget or plan and planned vs actual will chart here.' }) {
  const raw = (rows || []).map(paRow).filter((r) => r.planned || r.actual)
    .map((r) => ({ ...r, tooltipLabel: r.label }));
  const angled = raw.length > 6;
  const series = [
    { key: 'planned', name: 'Planned', fill: CH.planned },
    {
      key: 'actual', name: 'Actual',
      fill: (row) => (row && row.actual > row.planned && row.planned > 0
        ? CH.over : CH.actual),
    },
  ];
  const data = withMotherMax(raw, series);
  return (
    <ChartCard title={title} sub={sub}
      empty={!data.length ? emptyTitle : null} emptyHint={emptyHint}
      footer={<MotherLegend series={series} />}>
      <BarChart data={data} margin={{ top: 8, right: 12, left: 4, bottom: angled ? 8 : 0 }} barCategoryGap="16%">
        <CartesianGrid {...gridProps} />
        <XAxis dataKey="label" {...xProps} padding={{ left: 12, right: 8 }}
          interval={angled ? 'preserveStartEnd' : 0} minTickGap={angled ? 20 : 6}
          tickFormatter={(v) => truncate(v, angled ? 14 : 22)}
          angle={angled ? -32 : 0} textAnchor={angled ? 'end' : 'middle'} height={angled ? 52 : 30} />
        <YAxis {...yProps} tickFormatter={axisMoney(base)} domain={signedDomain}
          width={moneyAxisWidth(data.flatMap((r) => [r.planned, r.actual]), base)} />
        <Tooltip cursor={cursorBar} content={(
          <MotherTooltip base={base} series={series} footer={paFooter(base)} />
        )} />
        <ReferenceLine y={0} stroke={CH.axis} />
        <Bar dataKey="__mother" name="Mother candle" shape={motherCandleShape(series)}
          maxBarSize={120} isAnimationActive={false} />
      </BarChart>
    </ChartCard>
  );
}

/** Diverging variance bars (actual − planned). rows: [{label, planned, actual, difference?}] */
export function VarianceChart({ rows, base, title = 'Variance', sub = 'How far actual is from plan — right is over plan, left is under plan.', emptyTitle = 'No variance to show', emptyHint = 'Plans with activity will show their variance here.' }) {
  const uid = useUid();
  const data = (rows || []).map(paRow).filter((r) => r.planned || r.actual);
  const height = Math.max(210, Math.min(520, data.length * 50 + 64));
  const labelW = Math.min(200, Math.max(76, ...data.map((r) => String(r.label).length * 7.2 + 12)));
  return (
    <ChartCard title={title} sub={sub} height={data.length ? height : undefined}
      empty={!data.length ? emptyTitle : null} emptyHint={emptyHint}>
      <BarChart data={data} layout="vertical" margin={{ top: 4, right: 32, left: 4, bottom: 4 }} barCategoryGap="34%">
        {barDefs(uid, [['over', CH.red], ['under', CH.blue]], { horizontal: true })}
        <CartesianGrid {...gridHProps} />
        <XAxis type="number" {...xProps} tickFormatter={axisMoney(base)} domain={[(min) => Math.min(0, min), (max) => Math.max(0, max)]} />
        <YAxis type="category" dataKey="label" width={labelW} axisLine={false} tickLine={false}
          tick={<CategoryTick maxChars={Math.floor(labelW / 7)} />} />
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
        <Bar dataKey="difference" name="Variance" shape={signedBarShape('horizontal')} maxBarSize={28} {...ANIM}>
          {data.map((r, i) => <Cell key={i} fill={fillOf(uid, r.difference >= 0 ? 'over' : 'under')} />)}
        </Bar>
      </BarChart>
    </ChartCard>
  );
}

/** Ranked horizontal bars with value labels.
    rows: [{name|category|label, amount|value, color?,
            needed?, wanted?, other?}]
    When rows carry the expense-subtype split (v13.19.3), each bar
    splits into a pale Needed segment + a bold Wanted segment of
    the same red hue family (custom subtypes, if any, a neutral
    Other segment), with a Needed/Wanted legend. */
export const NEEDED_FILL = '#f4a9ba';
export const WANTED_FILL = '#e83e5f';
export function RankedBars({ rows, base, title = 'Top categories', sub, limit = 8, emptyTitle = 'Nothing to rank yet', emptyHint = 'Categorised activity will rank here, largest first.' }) {
  const all = (rows || [])
    .map((r) => {
      const needed = Math.abs(num(r.needed ?? 0));
      const wanted = Math.abs(num(r.wanted ?? 0));
      const other = Math.abs(num(r.other ?? 0));
      const split = needed + wanted + other;
      return {
        label: r.label ?? r.name ?? r.category ?? r.category_name ?? '—',
        value: split > 0 ? split : Math.abs(num(r.amount ?? r.value ?? r.total ?? 0)),
        needed, wanted, other, __labelAnchor: 0,
        rawColor: r.color,
      };
    })
    .filter((r) => r.value > 0)
    .sort((a, b) => b.value - a.value)
    // Colour AFTER sorting: the leader always gets the lead blue
    // (unless its colour is semantic green/red).
    .map((r, i) => ({
      ...r,
      color: i === 0 && !semanticColor(r.rawColor) ? CH.blue : categoricalColor(r.rawColor, i),
    }));
  const data = all.slice(0, limit);
  const total = all.reduce((s, r) => s + r.value, 0);
  const hasSplit = data.some((r) => r.needed + r.wanted + r.other > 0);
  const hasOther = data.some((r) => r.other > 0);
  const height = Math.max(200, Math.min(480, data.length * 46 + 58));
  // Label column wide enough for the full category name: the old
  // 7.2px/char estimate clipped the first letter ("Internet &
  // Wifi" lost its I). 7.9px/char + padding, capped, and the tick
  // truncates only beyond what the column can truly hold.
  const labelW = Math.min(224, Math.max(88, ...data.map((r) => String(r.label).length * 7.9 + 18)));
  const splitLegend = hasSplit ? (
    <div className="chart-legend ranked-split-legend">
      <span><i className="legend-dot" style={{ background: NEEDED_FILL }} /> Needed</span>
      <span><i className="legend-dot" style={{ background: WANTED_FILL }} /> Wanted</span>
      {hasOther && (
        <span><i className="legend-dot" style={{ background: SLATE[400] }} /> Other</span>
      )}
    </div>
  ) : null;
  return (
    <ChartCard title={title} sub={sub} height={data.length ? height : undefined}
      empty={!data.length ? emptyTitle : null} emptyHint={emptyHint}
      footer={(
        <>
          {splitLegend}
          {all.length > data.length
            && <p className="muted small chart-foot-note">Showing top {data.length} of {all.length}.</p>}
        </>
      )}>
      <BarChart data={data} layout="vertical" margin={{ top: 4, right: 72, left: 8, bottom: 4 }} barCategoryGap="32%">
        <CartesianGrid {...gridHProps} />
        <XAxis type="number" {...xProps} tickFormatter={axisMoney(base)} domain={[0, padTop]} />
        <YAxis type="category" dataKey="label" width={labelW} axisLine={false} tickLine={false}
          tickMargin={8}
          tick={<CategoryTick maxChars={Math.floor((labelW - 10) / 7.4)} />} />
        <Tooltip cursor={cursorBar} content={(
          <ChartTooltip base={base} rename={(e) => (hasSplit ? e.name : 'Amount')}
            hideZero={hasSplit}
            footer={(row) => [
              ...(hasSplit ? [['Total', fmtMoney(row.value, base)]] : []),
              ['Share', total ? `${((row.value / total) * 100).toFixed(1)}% of total` : '—'],
            ]} />
        )} />
        {hasSplit ? (
          <>
            <Bar dataKey="needed" name="Needed" stackId="split" fill={NEEDED_FILL}
              maxBarSize={28} {...ANIM} />
            <Bar dataKey="wanted" name="Wanted" stackId="split" fill={WANTED_FILL}
              radius={hasOther ? [0, 0, 0, 0] : [0, 3, 3, 0]}
              maxBarSize={28} {...ANIM} />
            {hasOther && (
              <Bar dataKey="other" name="Other" stackId="split" fill={SLATE[400]}
                radius={[0, 3, 3, 0]} maxBarSize={28} {...ANIM} />
            )}
            {/* Total label at the end of the whole split bar. */}
            <Bar dataKey="__labelAnchor" name="Total" stackId="split" fill="transparent"
              maxBarSize={28} isAnimationActive={false}>
              <LabelList dataKey="value" position="right" offset={8}
                formatter={(v) => axisMoney(base)(v)}
                style={{ fill: '#7f92ab', fontSize: 12, fontWeight: 500 }} />
            </Bar>
          </>
        ) : (
          <Bar dataKey="value" name="Amount" radius={[0, 3, 3, 0]} maxBarSize={28} {...ANIM}>
            {data.map((r, i) => <Cell key={i} fill={r.color} />)}
            <LabelList dataKey="value" position="right" offset={8}
              formatter={(v) => axisMoney(base)(v)}
              style={{ fill: '#7f92ab', fontSize: 12, fontWeight: 500 }} />
          </Bar>
        )}
      </BarChart>
    </ChartCard>
  );
}

/* ---------------- v4: work hours ---------------- */
/**
 * Weekly (or daily) hours as nested mother candles: regular and
 * overtime nest (larger behind, smaller in front); the tooltip
 * footer keeps the exact total. rows: [{week_start|date, hours,
 * overtime_hours}] · contractHours draws a target line.
 */
export function WorkHoursChart({
  rows, title = 'Hours per week', sub = 'Regular and overtime hours as nested candles — the larger behind, the smaller in front.',
  contractHours, emptyTitle = 'No hours recorded yet',
  emptyHint = 'Log a shift and your weekly hours will chart here.',
}) {
  const raw = (rows || []).map((r) => {
    const hours = num(r.hours ?? r.total_hours ?? 0);
    const overtime = Math.min(hours, Math.abs(num(r.overtime_hours ?? (r.overtime_minutes ? num(r.overtime_minutes) / 60 : 0))));
    const when = r.week_start || r.date || r.label;
    return {
      label: r.label && !r.week_start && !r.date ? r.label : shortDate(when),
      tooltipLabel: r.week_start ? `Week of ${fullDate(r.week_start)}` : fullDate(when),
      regular: Math.max(0, hours - overtime), overtime, hours,
    };
  });
  const hasAny = raw.some((r) => r.hours > 0);
  const hasOvertime = raw.some((r) => r.overtime > 0);
  const series = [
    { key: 'regular', name: 'Regular', fill: CH.blue },
    ...(hasOvertime ? [{ key: 'overtime', name: 'Overtime', fill: '#e8ba57' }] : []),
  ];
  const data = withMotherMax(raw, series);
  // Contract line always inside the plot: the domain covers the
  // tallest candle and the contract line, with headroom for its
  // label, and Y ticks land on even hours.
  const contract = num(contractHours);
  const topRaw = Math.max(1, ...data.map((r) => r.__motherMax), contract) * 1.14;
  const tickStep = Math.max(2, Math.ceil(topRaw / 5 / 2) * 2);
  const yTop = Math.ceil(topRaw / tickStep) * tickStep;
  const yTicks = Array.from({ length: yTop / tickStep + 1 }, (_, i) => i * tickStep);
  const fmtH = (v) => `${num(v).toLocaleString(getNumberLocale(), { maximumFractionDigits: 2 })} h`;
  return (
    <ChartCard title={title} sub={sub}
      empty={!hasAny ? emptyTitle : null} emptyHint={emptyHint}
      footer={<MotherLegend series={series} />}>
      <BarChart data={data} margin={{ top: 28, right: 12, left: 4, bottom: 0 }} barCategoryGap="16%">
        <CartesianGrid {...gridProps} />
        <XAxis dataKey="label" {...xCatFor(data.length)} />
        <YAxis {...yProps} tickFormatter={axisHours} width={46} domain={[0, yTop]}
          ticks={yTicks} allowDecimals={false} />
        <Tooltip cursor={cursorBar} content={(
          <MotherTooltip series={series} formatValue={fmtH}
            footer={(row) => [['Total', fmtH(row.hours)]]} />
        )} />
        {contract > 0 && (
          <ReferenceLine y={contract} stroke="#a7b6ca" strokeDasharray="6 5" strokeWidth={1.6}
            label={{ value: `Contract ${fmtH(contract)}`, position: 'insideTopRight', offset: 6, fill: '#a7b6ca', fontSize: 12, fontWeight: 500 }} />
        )}
        <Bar dataKey="__mother" name="Mother candle" shape={motherCandleShape(series)}
          maxBarSize={120} isAnimationActive={false} />
      </BarChart>
    </ChartCard>
  );
}

export {
  AreaChart, Area, BarChart, Bar, LineChart, Line, ComposedChart, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend, ReferenceLine, ResponsiveContainer, LabelList,
};
