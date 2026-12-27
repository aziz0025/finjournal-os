import React, { useId, useState } from 'react';
import { isTargetKind, planTone } from '../lib/planTone.js';
import { savingsRates } from '../lib/savingsRate.js';
import {
  ResponsiveContainer, AreaChart, Area, BarChart, Bar, LineChart, Line, ComposedChart,
  PieChart, Pie, Cell, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ReferenceLine, LabelList,
} from 'recharts';
import {
  chartDateLabel, countLabel, fmtDate, fmtMoney,
  fmtPct, framedCandleLayout, monthLabel, normalizeZero,
} from '../utils.js';
import { Icon } from './ui.jsx';
import { getLocale, getNumberLocale, shortMonthName, shortMonthYear } from '../lib/i18n.js';

export { ProgressRing } from './progressRing.jsx';

/* ------------------------------------------------------------------ *
 * FinJournal OS chart design system (v12.1)
 * One accent leads: the lively teal marks the main series or the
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
  900: '#125f57', 800: '#14b4a4', 700: '#14bdac', 600: '#1ee0cc',
  500: '#00cdc6', 400: '#00cdc6', 300: '#8ea3c0', 200: '#a7b6ca', 100: '#cbd5e1',
};
export const SLATE = {
  700: '#334155', 600: '#475569', 500: '#64748b', 400: '#94a3b8', 300: '#cbd5e1',
};
export const POSITIVE = '#34c795';
export const NEGATIVE = '#f26d85';
/** Categorical scale: one teal lead, then neutral ink steps. */
/* Every step is >=3:1 on Jet Black #0A0A0A (the old SLATE[600]
   #475569 was 2.61:1 and SLATE[700] worse) and hues are distinct,
   so series separate by eye, not only by legend. */
export const BLUE_SCALE = [
  '#00cdc6', SLATE[400], '#38b2a5', SLATE[300], '#a78bfa',
  '#7c8da6', '#8ea3c0', '#df8f20', '#a7b6ca', SLATE[500],
  '#5fb4ac', '#c084fc',
];
export const PALETTE = BLUE_SCALE;

export const CH = {
  // primary series
  blue: '#00cdc6', deepBlue: '#7c8da6', sky: SLATE[400],
  // legacy aliases, remapped to neutral steps (one teal only)
  turquoise: '#38b2a5', cyan: '#5fb4ac', teal: '#38b2a5', mint: SLATE[300],
  indigo: '#a78bfa', violet: '#a78bfa', amber: '#e8ba57',
  // sign colours — the only green/red in the system
  green: POSITIVE, red: NEGATIVE, rose: NEGATIVE,
  // chrome (mid-tone neutrals, legible on light and dark cards)
  grid: 'rgba(148,170,190,.13)', axis: 'rgba(148,170,190,.34)',
  muted: '#93a7bd', text: '#edf2f9', track: 'rgba(127,146,171,.22)',
  // semantic series
  planned: '#e8ba57', actual: '#00cdc6', over: NEGATIVE, near: '#e8ba57',
  income: POSITIVE, expense: NEGATIVE, saving: '#3d8fe8', debt: '#df8f20', net: '#e6edf5',
};
export const CHART_COLORS = CH;
export const tick = { fontSize: 12, fill: '#93a7bd', fontFamily: 'inherit' };
export const tickSmall = { fontSize: 12, fill: '#93a7bd', fontFamily: 'inherit' };
export const tooltipStyle = {
  background: '#0A0A0A', border: '0.5px solid rgba(0,205,198,.5)',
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
export const DONUT_LEAD_QUIET = 'rgba(0,205,198,.55)';
export const DONUT_NEUTRALS = [
  SLATE[400], '#38b2a5', SLATE[300], '#a78bfa',
  '#8ea3c0', '#7c8da6', '#a7b6ca', '#df8f20',
];
/* Slice colours: eight hues of equal weight, checked as a set for
   lightness, chroma, colour-blind separation (worst neighbour
   dE 11.9) and >=3:1 contrast on the black card. Fixed order, never
   cycled: a ninth slice is folded into "Other" (neutral ink). */
export const CATEGORY_COLORS = [
  '#00a8a2', '#d08a1e', '#5b8def', '#c25fa8',
  '#8f9e2a', '#8d6be0', '#d9704a', '#3a9bd1',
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
export const axisHours = (v) => `${Number(v || 0).toLocaleString(getNumberLocale(), { maximumFractionDigits: 0 })}${getLocale().startsWith('fa') ? '' : 'h'}`;

/** "Dec ’26" for axes; full monthLabel stays in tooltips. */
export function shortMonthLabel(m) {
  if (!m) return '';
  const [y, mo] = String(m).split('-').map(Number);
  if (!y || !mo) return String(m);
  // First three letters only (v13.20.3), same width every tick.
  return `${shortMonthName(new Date(y, mo - 1, 1))} ’${(y % 100).toLocaleString(getNumberLocale(), { minimumIntegerDigits: 2 })}`;
}
const shortDate = (d) => {
  if (!d) return '';
  const dt = new Date(`${String(d).slice(0, 10)}T00:00:00`);
  if (Number.isNaN(dt.getTime())) return String(d);
  const day = new Intl.DateTimeFormat(getLocale(), { day: 'numeric' }).format(dt);
  return `${day} ${shortMonthName(dt)}`;
};
const fullDate = (d) => {
  if (!d) return '';
  const dt = new Date(`${String(d).slice(0, 10)}T00:00:00`);
  if (Number.isNaN(dt.getTime())) return String(d);
  const weekday = dt.toLocaleDateString(getLocale(), { weekday: 'short' });
  const day = new Intl.DateTimeFormat(getLocale(), { day: 'numeric' }).format(dt);
  return `${weekday}, ${day} ${shortMonthYear(dt.getFullYear(), dt.getMonth() + 1)}`;
};

/* ---------------- light and depth (v14.16.0) ----------------
 * Every series keeps its own solid colour (its meaning, and what the
 * print styles match on); a transparent sheen over the bars and a
 * fading area under the lines give the depth. Lines run from teal over
 * blue to violet, so a neutral series is never green or red. The ids
 * are per chart: a hidden chart must not hold the paint of another. */
const useUid = () => useId().replace(/[^a-zA-Z0-9]/g, '');
const gid = (uid, part) => `${uid}-${part}`;
const LINE_STOPS = [['0%', '#00cdc6'], ['55%', '#5b8def'], ['100%', '#a78bfa']];
const fade = (id, color, top = 0.38) => (
  <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
    <stop offset="0%" stopColor={color} stopOpacity={top} />
    <stop offset="100%" stopColor={color} stopOpacity={0.02} />
  </linearGradient>
);
const sheen = (id, [x1, y1, x2, y2]) => (
  <linearGradient id={id} x1={x1} y1={y1} x2={x2} y2={y2}>
    <stop offset="0%" stopColor="#ffffff" stopOpacity={0.22} />
    <stop offset="35%" stopColor="#ffffff" stopOpacity={0} />
    <stop offset="100%" stopColor="#000000" stopOpacity={0.5} />
  </linearGradient>
);
/** A plain element, not a component: Recharts only draws those. */
export const chartDefs = (uid) => (
  <defs>
    {/* User space: a perfectly flat line has no box to paint in. */}
    <linearGradient id={gid(uid, 'line')} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="100%" y2="0">
      {LINE_STOPS.map(([offset, color]) => <stop key={offset} offset={offset} stopColor={color} />)}
    </linearGradient>
    {fade(gid(uid, 'area'), '#2fa8d8')}
    {fade(gid(uid, 'area-planned'), CH.planned, 0.16)}
    {/* A drawdown hangs from zero: strongest at the bottom. */}
    <linearGradient id={gid(uid, 'area-red')} x1="0" y1="1" x2="0" y2="0">
      <stop offset="0%" stopColor={NEGATIVE} stopOpacity={0.4} />
      <stop offset="100%" stopColor={NEGATIVE} stopOpacity={0.02} />
    </linearGradient>
    {sheen(gid(uid, 'up'), [0, 0, 0, 1])}
    {sheen(gid(uid, 'down'), [0, 1, 0, 0])}
    {sheen(gid(uid, 'right'), [1, 0, 0, 0])}
    {sheen(gid(uid, 'left'), [0, 0, 1, 0])}
  </defs>
);
const Sheen = ({ d, uid, to }) => (uid
  ? <path className="chart-sheen" d={d} fill={`url(#${uid}-${to})`} /> : null);
/** A legend dot cannot wear a gradient: those lines show their blue. */
const inkOf = (color) => (!color || String(color).startsWith('url(') ? CH.blue : color);
/** Dots while they can be told apart; the newest point always shines. */
const lineDot = (count, color = CH.blue) => ({ cx, cy, index, key }) => {
  if (cx == null || cy == null) return <g key={key} />;
  const last = index === count - 1;
  if (!last && count > 14) return <g key={key} />;
  return (
    <g key={key}>
      {last && <circle className="chart-halo" cx={cx} cy={cy} r={8} fill={color} fillOpacity={0.22} />}
      <circle cx={cx} cy={cy} r={last ? 4 : 3} fill={last ? '#ffffff' : '#000000'} stroke={color} strokeWidth={1.6} />
    </g>
  );
};
const FILL_COLORS = {
  income: CH.income, expense: CH.expense, saving: CH.saving, debt: CH.debt,
  // Distinct hues (all >=3:1 on #0A0A0A) so report print CSS can
  // recolour each series unambiguously by fill: saving teal ->
  // #20dfcc at 40%, debt orange/violet -> #DF8F20 at 40%
  // (report print palette, v13.3).
  debtPaid: CH.debt, debtReceived: '#a78bfa',
  pos: CH.green, neg: CH.red, actual: CH.actual, over: CH.over, near: CH.near,
  planned: CH.planned, under: CH.blue, regular: CH.blue, overtime: '#e8ba57',
};
const fillOf = (uid, key) => FILL_COLORS[key] || CH.blue;

/* ---------------- shared chrome ---------------- */
/** Currency of the axis, once per chart instead of on every tick. */
const ChartUnit = ({ unit }) => (unit
  ? <span className="chart-unit" data-no-translate>{unit}</span> : null);
export function ChartCard({ title, sub, children, empty, emptyHint, size = '', action, footer, height, unit }) {
  return (
    <div className="card chart-card">
      <div className="row chart-card-head">
        <div className="chart-card-titles">
          <h3>{title}</h3>
          {sub && <p className="card-sub">{sub}</p>}
        </div>
        <span className="spacer" />{action}{!empty && <ChartUnit unit={unit} />}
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
export const gridProps = { stroke: CH.grid, vertical: false };
const gridHProps = { stroke: CH.grid, horizontal: false };
export const xProps = { tick, axisLine: { stroke: CH.axis }, tickLine: false, tickMargin: 8, minTickGap: 6 };
export const yProps = { tick, axisLine: false, tickLine: false, tickMargin: 6 };
export const cursorBar = { fill: 'rgba(0,205,198,.06)' };
export const cursorLine = { stroke: 'rgba(148,170,190,.5)' };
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
/** Money axis with round steps (0 · 1k · 2k …) that always holds the
    data: 1/2/2.5/5 × 10ⁿ steps, at most five intervals. */
export function niceMoneyAxis(values, { zero = true } = {}) {
  const list = (values || []).map(num);
  let lo = Math.min(...(list.length ? list : [0]));
  let hi = Math.max(...(list.length ? list : [0]));
  if (zero || lo < 0 || lo < (hi - lo) * 1.5) { lo = Math.min(0, lo); hi = Math.max(0, hi); }
  if (hi === lo) hi = lo + (Math.abs(lo) * 0.1 || 1);
  const raw = (hi - lo) / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = mag * [1, 2, 2.5, 5, 10].find((m) => m * mag >= raw * 0.999);
  const first = Math.floor(lo / step + 1e-9);
  const last = Math.ceil(hi / step - 1e-9);
  const ticks = Array.from({ length: last - first + 1 },
    (_, i) => Number(((first + i) * step).toPrecision(12)));
  return { ticks, domain: [ticks[0], ticks[ticks.length - 1]], interval: 0 };
}
/** Y-axis width from the widest formatted tick (compact k/M money),
    so large currency labels are never cut by a fixed 76-78px axis. */
export const moneyAxisWidth = (values, base) => {
  const fmt = axisMoney(base);
  const widest = Math.max(0, ...(values || []).map((v) => fmt(v).length));
  return Math.min(104, Math.max(36, Math.ceil(widest * 7) + 12));
};
/* Category X axis: labels always sit flat. Month labels carry the
   year only where it is news (first tick, each new year), so a
   whole year of months fits a phone; Recharts drops a tick only
   when two would really touch. */
const yearOf = (label) => /^(\S+)\s’(\S+)$/.exec(String(label ?? ''));
/** The ticks of a long axis (v14.6.0), at an even step so no two
    labels touch: every third day up to the last one of the month;
    January, April … for more than a year of months. */
export function axisTicks(rows) {
  const n = rows.length;
  if (rows[0]?.date) {
    if (!rows.every((r) => r.month === rows[0].month) || n <= 12) return null;
    return rows.filter((r, i) => i === 0 || (i > 1 && (n - 1 - i) % 3 === 0)).map((r) => r.label);
  }
  if (n <= 12 || !rows.every((r) => /^\d{4}-\d{2}$/.test(r.month))) return null;
  const step = n <= 24 ? 3 : n <= 48 ? 6 : 12 * Math.ceil(n / 96);
  return rows.filter((r) => (Number(r.month.slice(0, 4)) * 12 + Number(r.month.slice(5)) - 1) % step === 0)
    .map((r) => r.label);
}
const xCatFor = (rows) => {
  const ticks = axisTicks(rows);
  const shown = ticks || rows.map((r) => r.label);
  return {
    ...xProps,
    ...(ticks ? { ticks } : {}),
    interval: !ticks && rows.length > 8 ? 'preserveStartEnd' : 0,
    minTickGap: 6,
    padding: { left: 4, right: 8 },
    tickFormatter: (v) => {
      const at = yearOf(v);
      if (!at) return v;
      const i = shown.indexOf(v);
      const before = yearOf(shown[i - 1]);
      return i > 0 && before && before[2] === at[2] ? at[1] : v;
    },
  };
};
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
export const signedBarShape = (orientation, uid) => (props) => {
  const { fill, value } = props;
  // Recharts measures a negative bar backwards from zero.
  const width = Math.abs(props.width); const height = Math.abs(props.height);
  const x = Math.min(props.x, props.x + props.width);
  const y = Math.min(props.y, props.y + props.height);
  const v = Array.isArray(value) ? value[1] : value;
  const neg = Number(v) < 0;
  const corners = orientation === 'horizontal'
    ? (neg ? [true, false, false, true] : [false, true, true, false])
    : (neg ? [false, false, true, true] : [true, true, false, false]);
  const d = roundedBarPath(x, y, width, height, 5, corners);
  const to = orientation === 'horizontal' ? (neg ? 'left' : 'right') : (neg ? 'down' : 'up');
  return <g><path d={d} fill={fill} /><Sheen d={d} uid={uid} to={to} /></g>;
};

/** One segment of a split bar; only the last one is rounded. */
const segmentShape = (uid, end) => ({ x, y, width, height, fill }) => {
  if (!(width > 0)) return null;
  const d = roundedBarPath(x, y, width, height, 5, [false, end, end, false]);
  return <g><path d={d} fill={fill} /><Sheen d={d} uid={uid} to="right" /></g>;
};

/* ---------------- mother candles (v13.19.6, user's chosen sample) ----------------
 * Wherever several series share one category, each category gets
 * ONE big framed mother candle: a tall sharp-cornered rectangle
 * (bright blue #00cdc6 border, fill #00cdc6 at 15% transparency)
 * whose height is the largest series value, with the series bars
 * side by side inside it in series order, bottom-aligned,
 * rounded tops, heights proportional to values. One dummy Bar
 * carries the category maximum and its shape draws frame + inner
 * bars. Zero values draw no inner bar but stay in tooltip/legend;
 * debt values arrive as positive magnitudes, never negative. */
const motherCandleShape = (series, uid) => (props) => {
  const { x, y, width, height, payload } = props;
  /* flush: bars stand on the zero line and reach their true value. */
  const box = { x, y, width, height, flush: true };
  /* Narrow candles (a year on a phone): a month's zero series gives
     its slot to the others, so bars stay thick enough to read. */
  const valueOf = (s) => (s.value ? s.value(payload) : num(payload?.[s.key]));
  const narrow = width < 48;
  const shown = narrow ? series.filter((s) => valueOf(s) !== 0) : series;
  const layout = framedCandleLayout(shown.map((s) => ({
    key: s.key,
    value: valueOf(s),
    fill: typeof s.fill === 'function' ? s.fill(payload) : s.fill,
    // Income and expenses take the room, the small ones stay slim.
    weight: narrow && ['income', 'expense'].includes(s.key) ? 4 : 1,
  })), { ...box, tight: narrow });
  if (!layout) return null;
  const f = layout.frame;
  return (
    <g>
      <rect x={f.x} y={f.y} width={f.width} height={f.height}
        rx={0} ry={0}
        fill="rgba(0,205,198,0.15)" stroke="none" />
      {layout.bars.map((b) => {
        const d = roundedBarPath(b.x, b.y, b.width, b.height, Math.min(5, b.width / 2.6),
          b.negative ? [false, false, true, true] : [true, true, false, false]);
        return (
          <g key={b.key}>
            <path fill={b.fill} d={d} />
            <Sheen d={d} uid={uid} to={b.negative ? 'down' : 'up'} />
          </g>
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
        <div key={s.key}
          className={`chart-tooltip-row${(s.value ? s.value(row) : num(row[s.key])) === 0 ? ' is-zero' : ''}`}>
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
            <i className="legend-dot" style={{ background: inkOf(e.color || e.fill) }} />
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
const MotherLegend = ({ series, extra = [] }) => (
  <div className="chart-legend mother-legend">
    {series.map((s) => (
      <span key={s.key}>
        <i className="legend-dot"
          style={{ background: typeof s.fill === 'function' ? s.fill(null) : s.fill }} />
        {' '}{s.name}
      </span>
    ))}
    {extra.map(([name, color]) => (
      <span key={name}><i className="legend-dot" style={{ background: color }} />{' '}{name}</span>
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
            <i className="legend-dot" style={{ background: inkOf(e.color || e.fill || e.payload?.fill) }} />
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
  const uid = useUid();
  // A one-month report sends a row per day (r.date), v14.6.0.
  const daily = Boolean(rows?.[0]?.date);
  const oneMonth = daily && rows.every((r) => r.month === rows[0].month);
  const raw = (rows || []).map((r) => {
    const income = Math.abs(num(r.income));
    const expense = Math.abs(num(r.expense));
    const dp = debtParts(r);
    return {
      ...r,
      label: !daily ? shortMonthLabel(r.month) : oneMonth
        ? Number(r.date.slice(8)).toLocaleString(getNumberLocale()) : shortDate(r.date),
      tooltipLabel: daily ? fmtDate(r.date) : monthLabel(r.month),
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
  const allKinds = hasSaving || hasDebt || hasSplitDebt;
  const subtitle = sub ?? (daily
    ? (allKinds ? 'Income, expenses, saving and debt per day. The line is the net result.'
      : 'Income and expenses per day. The line is the net result.')
    : (allKinds ? 'Income, expenses, saving and debt per month. The line is the net result.'
      : 'Income and expenses per month. The line is the net result.'));
  const series = [
    { key: 'income', name: 'Income', fill: CH.income },
    { key: 'expense', name: 'Expenses', fill: CH.expense },
    ...(hasSaving ? [{ key: 'saving', name: 'Saving', fill: CH.saving }] : []),
    ...(hasDebt ? [{ key: 'debt', name: 'Debt movement', fill: CH.debt }] : []),
    ...(hasSplitDebt ? [
      ...(raw.some((r) => r.debt_paid) ? [{ key: 'debt_paid', name: 'Debt paid', fill: CH.debt }] : []),
      ...(raw.some((r) => r.debt_received) ? [{ key: 'debt_received', name: 'Debt received', fill: '#a78bfa' }] : []),
    ] : []),
  ];
  const data = withMotherMax(raw, series);
  return (
    <ChartCard title={title} sub={subtitle} unit={base} size="chart-box-lg"
      empty={!hasAny ? 'No cash-flow data yet' : null}
      emptyHint="Record income and expenses and your monthly cash flow will chart here."
      footer={<MotherLegend series={series} />}>
      <ComposedChart data={data} margin={{ top: 8, right: 12, left: 4, bottom: 0 }} barCategoryGap="16%">
        {chartDefs(uid)}
        <CartesianGrid {...gridProps} />
        <XAxis dataKey="label" {...xCatFor(data)} />
        <YAxis {...yProps} tickFormatter={axisMoney()} {...niceMoneyAxis(data.flatMap((r) => [r.income, r.expense, r.saving, r.debt, r.net]))}
          width={moneyAxisWidth(niceMoneyAxis(data.flatMap((r) => [r.income, r.expense, r.saving, r.debt, r.net])).ticks)} />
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
        <Bar dataKey="__mother" name="Mother candle" shape={motherCandleShape(series, uid)}
          maxBarSize={120} isAnimationActive={false} />
        <Line type="linear" dataKey="net" name="Net" stroke={CH.net} strokeWidth={2} strokeLinejoin="round"
          dot={data.length <= 14 ? { r: 3, fill: '#000000', stroke: CH.net, strokeWidth: 1.6 } : false}
          activeDot={{ r: 5.5, fill: CH.net, stroke: '#ffffff', strokeWidth: 1.6 }} {...ANIM} />
      </ComposedChart>
    </ChartCard>
  );
}

/** Composition of money movement per month — every segment positive, net as a line. */
export function CompositionChart({ rows, base, title = 'Money composition', sub = 'Every movement of the month, side by side.' }) {
  const uid = useUid();
  const raw = (rows || []).map((r) => {
    const income = Math.abs(num(r.income));
    const expense = Math.abs(num(r.expense));
    const dp = debtParts(r);
    return {
      month: r.month, label: shortMonthLabel(r.month), tooltipLabel: monthLabel(r.month),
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
    <ChartCard title={title} sub={sub} unit={base} size="chart-box-sm"
      empty={!hasAny ? 'No composition data yet' : null}
      emptyHint="Once transactions are recorded, each month’s make-up will stand here inside mother candles."
      footer={<MotherLegend series={series} />}>
      <ComposedChart data={data} margin={{ top: 8, right: 12, left: 4, bottom: 0 }} barCategoryGap="18%">
        {chartDefs(uid)}
        <CartesianGrid {...gridProps} />
        <XAxis dataKey="label" {...xCatFor(data)} />
        <YAxis {...yProps} tickFormatter={axisMoney()} {...niceMoneyAxis(data.map((r) => r.__motherMax))}
          width={moneyAxisWidth(niceMoneyAxis(data.map((r) => r.__motherMax)).ticks)} />
        <Tooltip cursor={cursorBar} content={(
          <MotherTooltip base={base} series={series}
            footer={(row) => (row.savingRaw < 0
              ? [['Saving taken back', fmtMoney(Math.abs(row.savingRaw), base)]] : null)} />
        )} />
        <ReferenceLine y={0} stroke={CH.axis} />
        <Bar dataKey="__mother" name="Mother candle" shape={motherCandleShape(series, uid)}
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
  const nonZero = data.filter((r) => r.net !== 0);
  const best = nonZero.length ? nonZero.reduce((a, b) => (b.net > a.net ? b : a)) : null;
  const worst = nonZero.length ? nonZero.reduce((a, b) => (b.net < a.net ? b : a)) : null;
  return (
    <ChartCard title={title} sub={sub} unit={base}
      empty={nonZero.length < minPoints ? emptyTitle : null}
      emptyHint={emptyHint}
      footer={best && worst && best !== worst ? (
        <div className="chart-foot-stats">
          <span>Best <strong className="pos">{best.tooltipLabel} · {fmtMoney(best.net, base)}</strong></span>
          <span>Lowest <strong className={worst.net < 0 ? 'neg' : ''}>{worst.tooltipLabel} · {fmtMoney(worst.net, base)}</strong></span>
        </div>
      ) : null}>
      <AreaChart data={data} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
        {chartDefs(uid)}
        <CartesianGrid {...gridProps} />
        <XAxis dataKey="label" {...xCatFor(data)} tick={tickSmall}
          interval="preserveStartEnd" minTickGap={14} padding={{ left: 8, right: 12 }} />
        <YAxis {...yProps} tickFormatter={axisMoney()} {...niceMoneyAxis(data.map((r) => r.net), { zero: false })}
          width={moneyAxisWidth(niceMoneyAxis(data.map((r) => r.net), { zero: false }).ticks)} />
        <Tooltip cursor={cursorLine} content={<ChartTooltip base={base} />} />
        <ReferenceLine y={0} stroke={CH.axis} />
        <Area type="linear" dataKey="net" name={valueName} stroke={`url(#${uid}-line)`} strokeWidth={2.4}
          strokeLinejoin="round" fill={`url(#${uid}-area)`} dot={lineDot(data.length)}
          activeDot={{ r: 5.5, fill: CH.blue, stroke: '#ffffff', strokeWidth: 1.6 }} {...ANIM} />
      </AreaChart>
    </ChartCard>
  );
}

const ratePct = (v, digits = 1) => new Intl.NumberFormat(getNumberLocale(), {
  style: 'percent', minimumFractionDigits: digits, maximumFractionDigits: digits,
}).format((Math.abs(v) < 0.05 ? 0 : v) / 100);
/** What share of each month's income was left. rows: [{month,income,expense}] */
export function SavingsRateChart({ rows, base, title = 'Savings rate' }) {
  const uid = useUid();
  const { months, average } = savingsRates(rows);
  // One month far below zero would flatten all others: drawn at -100%.
  const data = months.map((r) => ({
    ...r, label: shortMonthLabel(r.month), tooltipLabel: monthLabel(r.month),
    shown: r.rate === null ? null : Math.max(-100, r.rate),
  }));
  const rated = data.filter((r) => r.rate !== null);
  const best = rated.length > 1 ? rated.reduce((a, b) => (b.rate > a.rate ? b : a)) : null;
  const worst = rated.length > 1 ? rated.reduce((a, b) => (b.rate < a.rate ? b : a)) : null;
  const axis = niceMoneyAxis(rated.map((r) => r.shown));
  return (
    <ChartCard title={title} sub="How much of each month's income was left after expenses." unit="%"
      empty={!rated.length ? 'No income recorded yet' : null}
      emptyHint="Record income and expenses and your savings rate will chart here."
      footer={(
        <>
          <div className="chart-foot-stats">
            <span><i className="legend-dash" aria-hidden="true" />Average <strong>{ratePct(average ?? 0)}</strong></span>
            {best && best !== worst && (
              <>
                <span>Best <strong className={best.rate < 0 ? 'neg' : 'pos'}>{best.tooltipLabel} · {ratePct(best.rate)}</strong></span>
                <span>Lowest <strong className={worst.rate < 0 ? 'neg' : ''}>{worst.tooltipLabel} · {ratePct(worst.rate)}</strong></span>
              </>
            )}
          </div>
          {rated.some((r) => r.rate < -100) && (
            <p className="muted small chart-foot-note">Months below −100% are drawn at −100%.</p>
          )}
        </>
      )}>
      <BarChart data={data} margin={{ top: 8, right: 12, left: 4, bottom: 0 }} barCategoryGap="30%">
        {chartDefs(uid)}
        <CartesianGrid {...gridProps} />
        <XAxis dataKey="label" {...xCatFor(data)} />
        <YAxis {...yProps} {...axis} tickFormatter={(v) => ratePct(v, 0)} width={50} />
        <Tooltip cursor={cursorBar} content={(
          <ChartTooltip rename={() => 'Savings rate'} formatValue={(v, e, row) => ratePct(row.rate)}
            footer={(row) => [
              ['Income', fmtMoney(row.income, base)], ['Expenses', fmtMoney(row.expense, base)],
              ['Left over', fmtMoney(row.left, base)],
            ]} />
        )} />
        <ReferenceLine y={0} stroke={CH.axis} />
        <Bar dataKey="shown" name="Savings rate" shape={signedBarShape('vertical', uid)} maxBarSize={28} {...ANIM}>
          {data.map((r) => <Cell key={r.month} fill={fillOf(uid, (r.rate ?? 0) >= 0 ? 'pos' : 'neg')} />)}
        </Bar>
        {average !== null && average >= -100 && (
          <ReferenceLine y={average} stroke="#e6edf5" strokeDasharray="5 5" strokeWidth={1.4} />
        )}
      </BarChart>
    </ChartCard>
  );
}

const TREND_KINDS = [
  ['expense', 'Expense'], ['category', 'Category'], ['income', 'Income'], ['saving', 'Saving'],
  ['investment', 'Investment'], ['debt', 'Debt'], ['debt_repayment', 'Debt repayment'],
  ['trading', 'Trading'], ['monthly', 'Monthly'], ['yearly', 'Yearly'],
];
/** Planned (dashed line) vs actual (solid low-alpha area) over months. rows: [{month,planned,actual}] */
export function TrendArea({
  rows, base, title = 'Planned vs actual trend',
  sub = 'Your plan against reality, month by month.',
  plannedKey = 'planned', actualKey = 'actual', plannedName = 'Planned', actualName = 'Actual',
}) {
  const uid = useUid();
  /* Income, spending and saving are never added up into one line: with
     `kinds` on the rows the reader picks which plan to follow. */
  const kinds = TREND_KINDS.filter(([id]) => (rows || []).some((r) => (r.kinds || [])
    .some((k) => k.kind === id && (num(k.planned) || num(k.actual)))));
  const [picked, setPicked] = useState('');
  const kind = kinds.some(([id]) => id === picked) ? picked : kinds[0]?.[0];
  const source = !kind ? (rows || [])
    : rows.map((r) => ({ ...r, planned: 0, actual: 0, ...(r.kinds || []).find((k) => k.kind === kind), month: r.month }));
  // Months before the first plan are no plan of zero: start where it starts.
  const first = source.findIndex((r) => num(r[plannedKey]) || num(r[actualKey]));
  const data = source.slice(Math.max(0, first)).map((r) => ({
    label: r.month ? shortMonthLabel(r.month) : (r.label || ''),
    tooltipLabel: r.month ? monthLabel(r.month) : (r.label || ''),
    planned: num(r[plannedKey]), actual: num(r[actualKey]),
  }));
  const hasAny = data.some((r) => r.planned || r.actual);
  const hasPlanned = data.some((r) => r.planned !== 0);
  return (
    <ChartCard title={title} sub={sub} unit={base}
      action={kinds.length > 1 ? (
        <select className="chart-kind no-print" aria-label="Kind shown" value={kind}
          onChange={(e) => setPicked(e.target.value)}>
          {kinds.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      ) : kinds.length ? <span className="chart-unit">{kinds[0][1]}</span> : null}
      empty={!hasAny ? 'No trend yet' : null}
      emptyHint="As months pass with budgets or plans in place, the trend will draw itself here.">
      <ComposedChart data={data} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
        {chartDefs(uid)}
        <CartesianGrid {...gridProps} />
        <XAxis dataKey="label" {...xCatFor(data)} />
        <YAxis {...yProps} tickFormatter={axisMoney()} {...niceMoneyAxis(data.flatMap((r) => [r.planned, r.actual]))}
          width={moneyAxisWidth(niceMoneyAxis(data.flatMap((r) => [r.planned, r.actual])).ticks)} />
        <Tooltip cursor={cursorLine} content={(
          <ChartTooltip base={base} footer={(row) => [[
            'Difference', `${row.actual - row.planned >= 0 ? '+' : '−'}${fmtMoney(Math.abs(row.actual - row.planned), base)}`,
          ]]} />
        )} />
        <Legend {...legendProps} />
        <ReferenceLine y={0} stroke={CH.axis} />
        {hasPlanned && (
          <Area type="linear" dataKey="planned" name={plannedName} stroke={CH.planned} strokeWidth={2}
            strokeDasharray="6 5" fill={`url(#${uid}-area-planned)`} dot={false}
            activeDot={{ r: 4.5, fill: CH.planned, stroke: '#ffffff', strokeWidth: 1.4 }} {...ANIM} />
        )}
        <Area type="linear" dataKey="actual" name={actualName} stroke={`url(#${uid}-line)`} strokeWidth={2.4}
          strokeLinejoin="round" fill={`url(#${uid}-area)`} dot={lineDot(data.length)}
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
  /* Semantic green/red keep their meaning; every other slice takes
     the next categorical hue in fixed order, "Other" stays neutral. */
  let hue = 0;
  // Six spending slices in one red say nothing: the semantic colour
  // is used only when it still tells the slices apart.
  const semantics = grouped.map((r) => semanticColor(r.rawColor)).filter(Boolean);
  const semanticOk = new Set(semantics).size === semantics.length;
  const data = grouped.map((r) => {
    const semantic = semanticOk ? semanticColor(r.rawColor) : null;
    if (semantic) return { ...r, color: semantic };
    if (r.isOther) return { ...r, color: SLATE[500] };
    const color = CATEGORY_COLORS[hue % CATEGORY_COLORS.length];
    hue += 1;
    return { ...r, color };
  });
  const total = data.reduce((s, r) => s + r.value, 0);
  const fmtVal = (v) => (base ? fmtMoney(v, base) : num(v).toLocaleString(getNumberLocale()));
  const pctOf = (v) => (total ? (v / total) * 100 : 0);
  return (
    <div className="card chart-card donut-card">
      <div className="chart-card-head"><div className="chart-card-titles">
        <h3>{title}</h3>{sub && <p className="card-sub">{sub}</p>}
      </div></div>
      {data.length ? (
        <>
          <div className="chart-donut-wrap">
            <div className="chart-box-sm"><ResponsiveContainer>
              <PieChart>
                <Tooltip content={(
                  <ChartTooltip formatValue={(v) => `${fmtVal(v)} · ${fmtPct(pctOf(v))}`} />
                )} />
                <Pie data={data} dataKey="value" nameKey="name" innerRadius="72%" outerRadius="96%"
                  paddingAngle={data.length > 1 ? 2 : 0} cornerRadius={7} stroke="none" isAnimationActive={false}>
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
                <span className="muted">{fmtPct(pctOf(r.value))}</span>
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
      <div className="row chart-card-head"><div className="chart-card-titles">
        <h3>{title}</h3>{sub && <p className="card-sub">{sub}</p>}
      </div><span className="spacer" />{data.length > 0 && <ChartUnit unit={base} />}</div>
      {data.length ? (
        <>
          <div className="chart-box chart-overflow-visible chart-box-dynamic" style={{ '--chart-h': `${height}px` }}><ResponsiveContainer>
            <BarChart data={data} layout="vertical" margin={{ top: 4, right: 32, left: 4, bottom: 4 }} barCategoryGap="30%">
              {chartDefs(uid)}
              <CartesianGrid {...gridHProps} />
              <XAxis type="number" {...xProps} tickFormatter={axisMoney()} {...niceMoneyAxis(data.map((r) => r.value))} />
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
              <Bar dataKey="value" name={valueName} shape={signedBarShape('horizontal', uid)} maxBarSize={20} {...ANIM}>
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
    month: r.month, label: shortMonthLabel(r.month), tooltipLabel: monthLabel(r.month),
    value: num(r[valueKey] ?? r.value ?? r.net ?? 0), trades: r.trades,
  }));
  return (
    <ChartCard title={title} sub={sub} unit={base}
      empty={!data.some((r) => r.value !== 0) ? 'No monthly data yet' : null}
      emptyHint="Monthly results will chart here once there is activity to report.">
      <BarChart data={data} margin={{ top: 8, right: 12, left: 4, bottom: 0 }} barCategoryGap="30%">
        {chartDefs(uid)}
        <CartesianGrid {...gridProps} />
        <XAxis dataKey="label" {...xCatFor(data)} />
        <YAxis {...yProps} tickFormatter={axisMoney()} {...niceMoneyAxis(data.map((r) => r.value))}
          width={moneyAxisWidth(niceMoneyAxis(data.map((r) => r.value)).ticks)} />
        <Tooltip cursor={cursorBar} content={(
          <ChartTooltip base={base} rename={() => valueName}
            footer={(row) => (row.trades != null ? [['Trades', countLabel(row.trades, 'trade')]] : null)} />
        )} />
        <ReferenceLine y={0} stroke={CH.axis} />
        <Bar dataKey="value" name={valueName} shape={signedBarShape('vertical', uid)} maxBarSize={28} {...ANIM}>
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
const planLegend = (rows) => {
  const tones = rows.map(planTone);
  return [
    ...(tones.includes('pos') ? [['Target passed', CH.green]] : []),
    ...(tones.includes('over') ? [['Over the limit', CH.over]] : []),
  ];
};
const paFooter = (base) => (row) => [
  ['Remaining', fmtMoney(row.remaining, base)],
  ['Progress', `${Math.round(row.progress)}% of plan`],
];

/**
 * Budget progress bars: planned as a soft track, actual overlaid on top
 * (rose once it passes the plan). rows: [{label|name|kind, planned, actual, remaining?, progress_percent?}]
 */
export function BudgetBars({ rows, base, title = 'Budget progress', sub = 'The pale bar is the plan, the bright bar is what you spent.', emptyTitle = 'No budgets yet', emptyHint = 'Create a budget and its progress will chart here.' }) {
  const uid = useUid();
  const data = (rows || []).map(paRow).filter((r) => r.planned || r.actual);
  const height = Math.max(210, Math.min(520, data.length * 52 + 64));
  const labelW = Math.min(200, Math.max(76, ...data.map((r) => String(r.label).length * 7.2 + 12)));
  return (
    <ChartCard title={title} sub={sub} unit={base} height={data.length ? height : undefined}
      empty={!data.length ? emptyTitle : null} emptyHint={emptyHint}
      footer={<MotherLegend series={[{ key: 'planned', name: 'Planned', fill: CH.planned }, { key: 'actual', name: 'Actual', fill: CH.actual }]}
        extra={planLegend(data)} />}>
      <BarChart data={data} layout="vertical" margin={{ top: 4, right: 56, left: 4, bottom: 4 }}
        barCategoryGap="34%" barGap={-18}>
        {chartDefs(uid)}
        <CartesianGrid {...gridHProps} />
        <XAxis type="number" {...xProps} tickFormatter={axisMoney()}
          {...niceMoneyAxis(data.flatMap((r) => [r.planned, r.actual]))} />
        <YAxis type="category" dataKey="label" width={labelW} axisLine={false} tickLine={false}
          tick={<CategoryTick maxChars={Math.floor(labelW / 7)} />} />
        <Tooltip cursor={cursorBar} content={<ChartTooltip base={base} footer={paFooter(base)} />} />
        <ReferenceLine x={0} stroke={CH.axis} />
        <Bar dataKey="actual" name="Actual" fill={CH.blue} shape={signedBarShape('horizontal', uid)} barSize={18} {...ANIM}>
          {data.map((r, i) => (
            <Cell key={i} fill={fillOf(uid, r.actual < 0 ? 'over' : planTone(r) !== 'actual' ? planTone(r)
              : r.progress >= 85 && r.progress <= 100 && !isTargetKind(r.kind) ? 'near' : 'actual')} />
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
        {/* On top, so the plan stays visible when it is passed. */}
        <Bar dataKey="planned" name="Planned" fill={CH.planned} fillOpacity={0} stroke={CH.planned}
          strokeWidth={1} radius={[0, 5, 5, 0]} barSize={18} {...ANIM} />
      </BarChart>
    </ChartCard>
  );
}

/** Planned vs actual as framed mother candles: the frame is the
    larger of the two, both bars stand side by side inside it.
    rows: [{label|name|kind, planned, actual, …}] */
export function PlannedActualChart({ rows, base, title = 'Planned vs actual', sub = 'What you planned against what really happened.', emptyTitle = 'Nothing planned yet', emptyHint = 'Add a budget or plan and planned vs actual will chart here.' }) {
  const uid = useUid();
  const raw = (rows || []).map(paRow).filter((r) => r.planned || r.actual)
    .map((r) => ({ ...r, tooltipLabel: r.label }));
  const angled = raw.length > 6;
  const series = [
    { key: 'planned', name: 'Planned', fill: CH.planned },
    {
      key: 'actual', name: 'Actual',
      fill: (row) => FILL_COLORS[planTone(row)],
    },
  ];
  const data = withMotherMax(raw, series);
  return (
    <ChartCard title={title} sub={sub} unit={base}
      empty={!data.length ? emptyTitle : null} emptyHint={emptyHint}
      footer={<MotherLegend series={series} extra={planLegend(raw)} />}>
      <BarChart data={data} margin={{ top: 8, right: 12, left: 4, bottom: angled ? 8 : 0 }} barCategoryGap="16%">
        {chartDefs(uid)}
        <CartesianGrid {...gridProps} />
        <XAxis dataKey="label" {...xProps} padding={{ left: 12, right: 8 }}
          interval={angled ? 'preserveStartEnd' : 0} minTickGap={angled ? 20 : 6}
          tickFormatter={(v) => truncate(v, angled ? 14 : 22)}
          angle={angled ? -32 : 0} textAnchor={angled ? 'end' : 'middle'} height={angled ? 52 : 30} />
        <YAxis {...yProps} tickFormatter={axisMoney()} {...niceMoneyAxis(data.flatMap((r) => [r.planned, r.actual]))}
          width={moneyAxisWidth(niceMoneyAxis(data.flatMap((r) => [r.planned, r.actual])).ticks)} />
        <Tooltip cursor={cursorBar} content={(
          <MotherTooltip base={base} series={series} footer={paFooter(base)} />
        )} />
        <ReferenceLine y={0} stroke={CH.axis} />
        <Bar dataKey="__mother" name="Mother candle" shape={motherCandleShape(series, uid)}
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
    <ChartCard title={title} sub={sub} unit={base} height={data.length ? height : undefined}
      empty={!data.length ? emptyTitle : null} emptyHint={emptyHint}>
      <BarChart data={data} layout="vertical" margin={{ top: 4, right: 32, left: 4, bottom: 4 }} barCategoryGap="34%">
        {chartDefs(uid)}
        <CartesianGrid {...gridHProps} />
        <XAxis type="number" {...xProps} tickFormatter={axisMoney()} {...niceMoneyAxis(data.map((r) => r.difference))} />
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
        <Bar dataKey="difference" name="Variance" shape={signedBarShape('horizontal', uid)} maxBarSize={20} {...ANIM}>
          {data.map((r, i) => <Cell key={i} fill={fillOf(uid, planTone(r))} />)}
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
  const uid = useUid();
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
    // One measure, one colour: length ranks, the label names. Only
    // semantic green/red (sign is the meaning) differs.
    .map((r) => ({
      ...r,
      color: semanticColor(r.rawColor) || CH.blue,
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
    <ChartCard title={title} sub={sub} unit={base} height={data.length ? height : undefined}
      empty={!data.length ? emptyTitle : null} emptyHint={emptyHint}
      footer={(
        <>
          {splitLegend}
          {all.length > data.length
            && <p className="muted small chart-foot-note">Showing top {data.length} of {all.length}.</p>}
        </>
      )}>
      <BarChart data={data} layout="vertical" margin={{ top: 4, right: 72, left: 8, bottom: 4 }} barCategoryGap="32%">
        {chartDefs(uid)}
        <CartesianGrid {...gridHProps} />
        <XAxis type="number" {...xProps} tickFormatter={axisMoney()} {...niceMoneyAxis(data.map((r) => r.value))} />
        <YAxis type="category" dataKey="label" width={labelW} axisLine={false} tickLine={false}
          tickMargin={8}
          tick={<CategoryTick maxChars={Math.floor((labelW - 10) / 7.4)} />} />
        <Tooltip cursor={cursorBar} content={(
          <ChartTooltip base={base} rename={(e) => (hasSplit ? e.name : 'Amount')}
            hideZero={hasSplit}
            footer={(row) => [
              ...(hasSplit ? [['Total', fmtMoney(row.value, base)]] : []),
              ['Share', total ? `${fmtPct((row.value / total) * 100)} of total` : '—'],
            ]} />
        )} />
        {hasSplit ? (
          <>
            <Bar dataKey="needed" name="Needed" stackId="split" fill={NEEDED_FILL} shape={segmentShape(uid, false)}
              maxBarSize={20} {...ANIM} />
            <Bar dataKey="wanted" name="Wanted" stackId="split" fill={WANTED_FILL}
              shape={segmentShape(uid, !hasOther)}
              maxBarSize={20} {...ANIM} />
            {hasOther && (
              <Bar dataKey="other" name="Other" stackId="split" fill={SLATE[400]}
                shape={segmentShape(uid, true)} maxBarSize={20} {...ANIM} />
            )}
            {/* Total label at the end of the whole split bar. */}
            <Bar dataKey="__labelAnchor" name="Total" stackId="split" fill="transparent"
              maxBarSize={20} isAnimationActive={false}>
              <LabelList dataKey="value" position="right" offset={8}
                formatter={(v) => axisMoney()(v)}
                style={{ fill: '#93a7bd', fontSize: 12, fontWeight: 500 }} />
            </Bar>
          </>
        ) : (
          <Bar dataKey="value" name="Amount" shape={segmentShape(uid, true)} maxBarSize={20} {...ANIM}>
            {data.map((r, i) => <Cell key={i} fill={r.color} />)}
            <LabelList dataKey="value" position="right" offset={8}
              formatter={(v) => axisMoney()(v)}
              style={{ fill: '#93a7bd', fontSize: 12, fontWeight: 500 }} />
          </Bar>
        )}
      </BarChart>
    </ChartCard>
  );
}

/* ---------------- v4: work hours ---------------- */
/**
 * Weekly (or daily) hours as framed mother candles: regular and
 * overtime stand side by side inside the frame; the tooltip
 * footer keeps the exact total. rows: [{week_start|date, hours,
 * overtime_hours}] · contractHours draws a target line.
 */
export function WorkHoursChart({
  rows, title = 'Hours per week', sub = 'Regular and overtime hours, side by side.',
  contractHours, emptyTitle = 'No hours recorded yet',
  emptyHint = 'Log a shift and your weekly hours will chart here.',
}) {
  const uid = useUid();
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
  const fmtH = (v) => `${num(v).toLocaleString(getNumberLocale(), { maximumFractionDigits: 2 })} ${getLocale().startsWith('fa') ? 'ساعت' : 'h'}`;
  return (
    <ChartCard title={title} sub={sub}
      empty={!hasAny ? emptyTitle : null} emptyHint={emptyHint}
      footer={<MotherLegend series={series} />}>
      <BarChart data={data} margin={{ top: 28, right: 12, left: 4, bottom: 0 }} barCategoryGap="16%">
        {chartDefs(uid)}
        <CartesianGrid {...gridProps} />
        <XAxis dataKey="label" {...xCatFor(data)} />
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
        <Bar dataKey="__mother" name="Mother candle" shape={motherCandleShape(series, uid)}
          maxBarSize={120} isAnimationActive={false} />
      </BarChart>
    </ChartCard>
  );
}

export {
  AreaChart, Area, BarChart, Bar, LineChart, Line, ComposedChart, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend, ReferenceLine, ResponsiveContainer, LabelList,
};
