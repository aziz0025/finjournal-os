/* FinJournal OS v13.18.2 — lazy Home charts.
 *
 * Recharts (via charts.jsx) is the heaviest part of first paint, so
 * Home no longer bundles it eagerly: numbers and text render first,
 * the chart chunk loads in parallel, and each chart swaps in over a
 * placeholder with the exact same card chrome and chart-box height
 * class (chart-box / chart-box-sm / chart-box-lg), so nothing moves.
 * The chart components, data and calculations are unchanged — this
 * file only changes WHEN their code is downloaded. Other pages keep
 * importing charts.jsx directly inside their own lazy chunks.
 */
import React, { useEffect, useState } from 'react';

let chartsPromise = null;
let chartsModule = null;

export function preloadCharts() {
  if (!chartsPromise) {
    chartsPromise = import('./charts.jsx')
      .then((mod) => { chartsModule = mod; return mod; })
      .catch((err) => { chartsPromise = null; throw err; });
  }
  return chartsPromise;
}

function useCharts() {
  const [mod, setMod] = useState(chartsModule);
  useEffect(() => {
    if (mod) return undefined;
    let alive = true;
    preloadCharts()
      .then((m) => { if (alive) setMod(m); })
      .catch(() => { /* stale-build recovery listens globally */ });
    return () => { alive = false; };
  }, [mod]);
  return mod;
}

/** Same card chrome + chart-box height as the real ChartCard. */
function ChartPlaceholder({ title, sub, size = '', legendRows = 0, foot = false }) {
  return (
    <div className="card chart-card chart-placeholder" aria-hidden="true">
      <div className="row chart-card-head">
        <div className="chart-card-titles">
          <h3>{title}</h3>
          <p className="card-sub">{sub || ' '}</p>
        </div>
        <span className="spacer" />
      </div>
      <div className={`chart-box chart-placeholder-box ${size}`} />
      {legendRows > 0 && (
        <div className="chart-legend chart-legend-rows">
          {Array.from({ length: legendRows }, (_, i) => (
            <span key={i} className="chart-legend-row"><span className="chart-legend-name">{' '}</span></span>
          ))}
        </div>
      )}
      {foot && <div className="chart-foot-stats"><span>{' '}</span></div>}
    </div>
  );
}

function lazyChart(name, size, opts = {}) {
  return function LazyChart(props) {
    const mod = useCharts();
    if (!mod) {
      const legendRows = opts.legend
        ? Math.min((props.rows || []).filter((r) => Math.abs(Number(r.amount ?? r.value ?? 0)) > 0).length, 8)
        : 0;
      return (
        <ChartPlaceholder
          title={props.title || opts.title}
          sub={props.sub || opts.sub}
          size={size}
          legendRows={legendRows}
          foot={Boolean(opts.foot)}
        />
      );
    }
    const Real = mod[name];
    return <Real {...props} />;
  };
}

export const CashFlowChart = lazyChart('CashFlowChart', 'chart-box-lg', { title: 'Cash flow' });
export const CompositionChart = lazyChart('CompositionChart', 'chart-box-sm', { title: 'Money composition' });
export const NetAreaChart = lazyChart('NetAreaChart', '', { title: 'Net cash flow', foot: true });
export const TrendArea = lazyChart('TrendArea', '', {
  title: 'Planned vs actual trend',
  sub: 'Your plan against reality, month by month.',
});
export const DonutChart = lazyChart('DonutChart', 'chart-box-sm', { legend: true });
