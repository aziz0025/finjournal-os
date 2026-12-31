import React, { useId, useMemo } from 'react';
import {
  chartDateLabel, clampPercent, countLabel, equityChartRows, fmtDate, fmtMoney, fmtPct,
  fxExcludedNote, fxMissingOf, normalizeBreakdown, payloadNetPnlBase,
  streakDisplay, streakLabel, tradeFxMissing, tradePnlBase,
} from '../utils.js';
import { Stat, toneOf } from './ui.jsx';
import { CLOSE_REASONS, closeReasonCountsOf, resultOf, tradeStatusOf } from '../tradingMeta.js';
import {
  CH, tick, axisMoney, moneyAxisWidth, niceMoneyAxis, ChartCard, ChartTooltip, DonutChart, BreakdownChart, NetAreaChart, MonthlyBars,
  chartDefs, signedBarShape, gridProps, xProps, yProps, cursorBar, cursorLine,
  AreaChart, Area, BarChart, Bar, Cell, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine,
} from './charts.jsx';
import { userText } from '../lib/userText.js';

/**
 * Trading -> Analytics. Split out of Trading.jsx (v9) so the chart
 * library only loads when this tab is actually opened — the journal
 * and Tools tabs stay light and instant.
 */

/* Base PnL only — FX-missing trades return null and are excluded from
   every derived base-currency stat (never counted 1:1). */
const pnlOf = (t, base, missing) => tradePnlBase(t, base, missing);
const isClosed = (t) => tradeStatusOf(t) === 'closed';

/** Signed CSS bars (no chart library) for hour / weekday breakdowns. */
function MiniBars({ title, sub, rows, base, emptyHint }) {
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.value)));
  return (
    <div className="card mini-bars-card">
      <h3>{title}</h3>
      <p className="card-sub">{sub}</p>
      {rows.length ? (
        <div className="mini-bars">
          {rows.map((r) => (
            <div className="mini-bar-row" key={r.label}>
              <span className="mini-bar-label" title={r.label}>{r.label}</span>
              <span className="mini-bar-track">
                <span className={`mini-bar-fill ${r.value < 0 ? 'neg-fill' : r.value > 0 ? 'pos-fill' : 'zero-fill'}`}
                  style={{ width: `${r.value === 0 ? 0 : Math.max(2, clampPercent(Math.abs(r.value) / max * 100))}%` }} />
              </span>
              <span className={`mini-bar-value ${toneOf(r.value)}`}>
                {fmtMoney(r.value, base)}
                {r.count != null && <small className="muted"> · {countLabel(r.count, 'trade')}</small>}
              </span>
            </div>
          ))}
        </div>
      ) : <p className="muted small">{emptyHint}</p>}
    </div>
  );
}

export default function TradingAnalytics({ analytics, trades, base }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const equity = equityChartRows(analytics?.equity_curve || []);
  let drawdown = (analytics?.drawdown_curve || []).map((p) => ({
    label: chartDateLabel(p.date), tooltipLabel: fmtDate(p.date),
    value: -Math.abs(Number(p.drawdown ?? p.value ?? 0)),
  }));
  if (!drawdown.length && equity.length) {
    // Fallback: derive drawdown from the equity curve's running peak.
    let peak = -Infinity;
    drawdown = equity.map((p) => {
      peak = Math.max(peak, p.net);
      return { label: p.label, tooltipLabel: p.tooltipLabel, value: Math.min(0, p.net - peak) };
    });
  }
  const drawdownAxis = niceMoneyAxis(drawdown.map((r) => r.value));
  const derivedMaxDrawdown = drawdown.length
    ? Math.abs(Math.min(0, ...drawdown.map((p) => p.value))) : null;
  const monthlyPnl = analytics?.monthly_pnl || analytics?.monthly || [];
  const winLoss = analytics?.win_loss || {
    wins: analytics?.wins ?? 0, losses: analytics?.losses ?? 0, breakeven: analytics?.breakeven ?? 0,
  };
  const winLossRows = [
    { name: 'Wins', amount: Number(winLoss.wins || 0), color: CH.green },
    { name: 'Losses', amount: Number(winLoss.losses || 0), color: CH.red },
    { name: 'Breakeven', amount: Number(winLoss.breakeven || 0), color: '#94a3b8' },
  ].filter((r) => r.amount > 0);
  const pnlSummary = payloadNetPnlBase(analytics);
  const netPnl = pnlSummary.value;
  const fxMissing = fxMissingOf(analytics);
  const fxExcludedTrades = (trades || []).filter(
    (t) => isClosed(t) && tradeFxMissing(t, base, fxMissing)).length;
  const fxExcluded = Math.max(pnlSummary.excluded, fxExcludedTrades);

  /* Extra stats: prefer backend fields when present, otherwise derive
     from the journal trades already loaded (no extra requests). */
  const extra = useMemo(() => {
    const closed = (trades || []).filter(isClosed)
      .filter((t) => pnlOf(t, base, fxMissing) != null)
      .sort((a, b) => String(a.closed_at || a.opened_at || '')
        .localeCompare(String(b.closed_at || b.opened_at || '')));
    const pnls = closed.map((t) => pnlOf(t, base, fxMissing));
    const wins = pnls.filter((p) => p > 0);
    const losses = pnls.filter((p) => p < 0);

    let streak = 0; let longestWin = 0; let longestLoss = 0; let run = 0;
    for (const p of pnls) {
      if (p > 0) { run = run > 0 ? run + 1 : 1; longestWin = Math.max(longestWin, run); }
      else if (p < 0) { run = run < 0 ? run - 1 : -1; longestLoss = Math.max(longestLoss, -run); }
      else run = 0;
    }
    streak = run;

    const a = analytics || {};
    const pick = (...vals) => vals.find((v) => v !== undefined && v !== null);
    const best = pick(
      a.best_trade && !tradeFxMissing(a.best_trade, base, fxMissing)
        ? tradePnlBase(a.best_trade, base, fxMissing) : null,
      a.best_trade_pnl, pnls.length ? Math.max(...pnls) : null);
    const worst = pick(
      a.worst_trade && !tradeFxMissing(a.worst_trade, base, fxMissing)
        ? tradePnlBase(a.worst_trade, base, fxMissing) : null,
      a.worst_trade_pnl, pnls.length ? Math.min(...pnls) : null);
    const expectancyValue = pick(a.expectancy_per_trade, a.expectancy,
      pnls.length ? pnls.reduce((s, p) => s + p, 0) / pnls.length : null);

    // Signed R: planned risk_reward is unsigned, so sign it by PnL.
    const signedR = (t) => {
      const pnl = pnlOf(t, base, fxMissing);
      if (t.risk_reward != null && Number.isFinite(Number(t.risk_reward)) && Number(t.risk_reward) !== 0) {
        return pnl === 0 ? 0 : Math.sign(pnl) * Math.abs(Number(t.risk_reward));
      }
      return Number(t.risk_amount) > 0 ? pnl / Number(t.risk_amount) : NaN;
    };
    const rValues = closed.map(signedR).filter(Number.isFinite);
    const averageRr = rValues.length ? rValues.reduce((s, r) => s + r, 0) / rValues.length : null;

    // R distribution: backend buckets first, else derive from RR / risk.
    let rrRows = (a.rr_distribution || a.r_distribution || []).map((r) => ({
      // "-1R to 0R" would turn round in Persian text.
      bucket: String(r.bucket ?? r.label ?? '—').replace(' to ', ' – '), count: Number(r.count ?? r.trades ?? 0),
    }));
    if ((!rrRows.length || rrRows.every((r) => !(r.count > 0))) && closed.length) {
      const buckets = [
        { bucket: '< −1R', test: (r) => r < -1 },
        { bucket: '−1–0R', test: (r) => r >= -1 && r < 0 },
        { bucket: '0–1R', test: (r) => r >= 0 && r < 1 },
        { bucket: '1–2R', test: (r) => r >= 1 && r < 2 },
        { bucket: '2–3R', test: (r) => r >= 2 && r < 3 },
        { bucket: '3R+', test: (r) => r >= 3 },
      ].map((b) => ({ ...b, count: 0 }));
      let counted = 0;
      for (const t of closed) {
        const r = signedR(t);
        if (!Number.isFinite(r)) continue;
        const bucket = buckets.find((b) => b.test(r));
        if (bucket) { bucket.count += 1; counted += 1; }
      }
      if (counted) rrRows = buckets.map(({ bucket, count }) => ({ bucket, count }));
    }

    const group = (backendRows, keyOf, order) => {
      if (Array.isArray(backendRows) && backendRows.length) {
        const weekdayShort = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
        return backendRows.map((r) => ({
          // Prefer a real name/label over a numeric weekday/hour.
          label: (() => {
            // Short label first: full names (Wednesday) wrap/clip in
            // the narrow mini-bar label column.
            const raw = [r.label, r.name].find((v) => v != null && String(v).trim() !== '' && !/^\d+$/.test(String(v).trim()));
            if (raw != null) {
              const full = ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday']
                .indexOf(String(raw).trim());
              return full >= 0 ? weekdayShort[full] : String(raw).trim();
            }
            return r.hour != null ? `${String(r.hour).padStart(2, '0')}:00`
              : r.weekday != null ? (weekdayShort[Number(r.weekday)] ?? r.weekday)
                : r.day ?? '—';
          })(),
          value: Number(r.value ?? r.net_pnl ?? r.pnl ?? r.profit_loss ?? 0),
          count: r.count ?? r.trades ?? null,
        }));
      }
      const map = new Map();
      for (const t of closed) {
        const key = keyOf(t);
        if (key == null) continue;
        const row = map.get(key) || { label: key, value: 0, count: 0 };
        row.value += pnlOf(t, base, fxMissing); row.count += 1;
        map.set(key, row);
      }
      return [...map.values()]
        .sort((x, y) => (order ? order.indexOf(x.label) - order.indexOf(y.label)
          : String(x.label).localeCompare(String(y.label), undefined, { numeric: true })));
    };
    const byHour = group(a.by_hour, (t) => {
      const d = new Date(t.opened_at || t.closed_at || '');
      return Number.isNaN(d.getTime()) ? null : `${String(d.getHours()).padStart(2, '0')}:00`;
    });
    const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const byWeekday = group(a.by_weekday, (t) => {
      const d = new Date(t.opened_at || t.closed_at || '');
      return Number.isNaN(d.getTime()) ? null : weekdays[(d.getDay() + 6) % 7];
    }, weekdays);

    return {
      closedCount: closed.length, wins: wins.length, losses: losses.length,
      avgWin: wins.length ? wins.reduce((s, p) => s + p, 0) / wins.length : null,
      avgLoss: losses.length ? losses.reduce((s, p) => s + p, 0) / losses.length : null,
      best, worst, expectancyValue, rrRows, byHour, byWeekday, averageRr,
      // Backend streaks: {current, best_win, worst_loss} (v10.3).
      ...(() => {
        const sd = streakDisplay(a, {
          current: closed.length ? streak : 0,
          longestWin: closed.length ? longestWin : 0,
          longestLoss: closed.length ? longestLoss : 0,
        });
        return {
          currentStreak: sd.current,
          longestWinStreak: sd.longestWin,
          longestLossStreak: sd.longestLoss,
        };
      })(),
    };
  }, [analytics, trades, base, fxMissing.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps

  const countStatus = (status) => (trades || []).filter((t) => tradeStatusOf(t) === status).length;
  const pendingCount = analytics?.pending_trades ?? analytics?.planned_trades ?? countStatus('pending');
  const openCount = analytics?.open_trades ?? countStatus('open');
  const cancelledCount = analytics?.cancelled_trades ?? analytics?.cancelled
    ?? analytics?.cancels ?? analytics?.result_counts?.cancel ?? countStatus('cancelled');
  // How closed trades closed (separate from Win/Loss): backend
  // close_reason_counts first, else derived from the loaded trades.
  const closeReasonCounts = closeReasonCountsOf(analytics, trades);
  const closeReasonTotal = CLOSE_REASONS
    .reduce((sum, [v]) => sum + (closeReasonCounts[v] || 0), 0);
  const resultCounts = {
    win: analytics?.result_counts?.win ?? analytics?.wins
      ?? (trades || []).filter((t) => resultOf(t) === 'win').length,
    loss: analytics?.result_counts?.loss ?? analytics?.losses
      ?? (trades || []).filter((t) => resultOf(t) === 'loss').length,
    breakEven: analytics?.result_counts?.break_even ?? analytics?.breakeven
      ?? (trades || []).filter((t) => resultOf(t) === 'break_even').length,
    cancel: analytics?.result_counts?.cancel ?? cancelledCount,
  };

  return (
    <section className="section-box analytics-section-box" aria-label="Trading analytics">
      {fxMissing.length > 0 && (
        <div className="alert alert-info fx-warning" role="alert" style={{ marginBottom: 16 }}>
          <span><strong>Exchange rate missing for {fxMissing.join(', ')}.</strong>{' '}
            {fxExcluded ? `${countLabel(fxExcluded, 'closed trade')} in those currencies ${fxExcluded === 1 ? 'is' : 'are'} excluded from the ${base} figures below (shown in its own currency in the journal) — never converted 1:1.`
              : `PnL in those currencies is excluded from the ${base} figures below — never converted 1:1.`}{' '}
            Add a dated rate in Settings → Exchange rates.</span>
        </div>
      )}
      {analytics && (
        <div className="grid grid-4 analytics-kpis kpi-cards analytics-kpis-reserve">
          <Stat accent="trading" label="Total trades" value={analytics.total_trades ?? trades.length}
            sub={`${countLabel(analytics.closed_trades ?? extra.closedCount, 'closed trade')} · ${openCount} open · ${pendingCount} pending · ${cancelledCount} cancelled`} />
          <Stat accent="saving" label="Win rate (excl. cancelled)" value={fmtPct(analytics.win_rate)}
            sub={`${countLabel(resultCounts.win, 'win')} · ${countLabel(resultCounts.loss, 'loss', 'losses')} · ${resultCounts.breakEven} break-even · ${countLabel(resultCounts.cancel, 'cancel')}`} />
          <Stat accent="income" label="Profit factor" value={analytics.profit_factor == null ? '—' : Number(analytics.profit_factor).toFixed(2)} />
          <Stat accent="trading" label={`Net PnL · ${base}`}
            value={netPnl === null ? '—' : fmtMoney(netPnl, base)} tone={toneOf(netPnl)}
            sub={fxExcludedNote(fxMissing, fxExcluded, base) || 'Converted to base currency'} />
          <Stat accent="expense" label="Max drawdown"
            value={(analytics.max_drawdown ?? derivedMaxDrawdown) == null ? '—' : fmtMoney(-Math.abs(Number(analytics.max_drawdown ?? derivedMaxDrawdown) || 0), base)}
            tone={Number(analytics.max_drawdown ?? derivedMaxDrawdown) > 0 ? 'neg' : ''} />
          <Stat accent="trading" label="Average RR" value={(analytics.average_rr ?? extra.averageRr) == null ? '—' : `${Number(analytics.average_rr ?? extra.averageRr).toFixed(2)}R`} />
          <Stat accent="income" label="Wins" value={resultCounts.win} tone="pos"
            sub={`${resultCounts.breakEven} break-even`} />
          <Stat accent="expense" label="Losses" value={resultCounts.loss} tone="neg"
            sub={`${countLabel(resultCounts.cancel, 'cancel')} (excluded from win rate)`} />
          {Boolean(analytics.commission_total || analytics.swap_total) && (
            <Stat accent="expense" label="Broker costs"
              value={fmtMoney((analytics.commission_total || 0) + (analytics.swap_total || 0), base)}
              tone={toneOf((analytics.commission_total || 0) + (analytics.swap_total || 0))}
              sub={`Commission ${fmtMoney(analytics.commission_total || 0, base)} · Swap ${fmtMoney(analytics.swap_total || 0, base)} · already in the net PnL`} />
          )}
        </div>
      )}

      <div className="grid grid-3 close-reason-stats analytics-kpis kpi-cards analytics-kpis-reserve" style={{ marginTop: 16 }}>
        {CLOSE_REASONS.map(([value, label]) => (
          <Stat key={value}
            accent={value === 'take_profit' ? 'income' : value === 'stop_loss' ? 'expense' : 'trading'}
            label={value === 'manual_close' ? 'Manual Close' : `Closed by ${label}`}
            value={closeReasonCounts[value] || 0}
            sub={closeReasonTotal > 0
              ? `${fmtPct((closeReasonCounts[value] || 0) / closeReasonTotal)} of closed trades with a recorded close reason`
              : 'No close reason recorded yet — choose Take Profit, Stop Loss or Manual Close when closing a trade'} />
        ))}
      </div>

      {analytics && (
        <div className="grid grid-4 analytics-kpis kpi-cards analytics-kpis-reserve" style={{ marginTop: 16 }}>
          <Stat accent="trading" label="Expectancy / trade"
            value={extra.expectancyValue == null ? '—' : fmtMoney(extra.expectancyValue, base)}
            tone={toneOf(extra.expectancyValue)} sub="Average closed-trade result" />
          <Stat accent="income" label="Best trade"
            value={extra.best == null ? '—' : fmtMoney(extra.best, base)} tone="pos"
            sub={extra.avgWin == null ? undefined : `avg win ${fmtMoney(extra.avgWin, base)}`} />
          <Stat accent="expense" label="Worst trade"
            value={extra.worst == null ? '—' : fmtMoney(extra.worst, base)} tone="neg"
            sub={extra.avgLoss == null ? undefined : `avg loss ${fmtMoney(extra.avgLoss, base)}`} />
          <Stat accent="saving" label="Current streak" value={streakLabel(extra.currentStreak)}
            tone={Number(extra.currentStreak) > 0 ? 'pos' : Number(extra.currentStreak) < 0 ? 'neg' : ''}
            sub={`best run ${extra.longestWinStreak ?? 0} wins · worst run ${extra.longestLossStreak ?? 0} losses`} />
        </div>
      )}

      <div style={{ marginTop: 16 }}>
        <NetAreaChart
          rows={equity}
          base={base} title="Equity curve"
          sub={`Cumulative profit and loss from closed trades, in ${base}.`} />
      </div>

      <div className="chart-pair chart-pair-equal" style={{ marginTop: 16 }}>
        <ChartCard title="Drawdown" unit={base} sub="How far below the equity peak you were, trade by trade."
          empty={!drawdown.length ? 'No drawdown data yet' : null}
          emptyHint="Drawdown appears once you have closed trades with a peak to fall from.">
          <AreaChart data={drawdown} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
            {chartDefs(uid)}
            <CartesianGrid {...gridProps} />
            <XAxis dataKey="label" {...xProps} axisLine={false} interval="preserveStartEnd" minTickGap={36}
              padding={{ left: 16, right: 16 }} />
            <YAxis {...yProps} tickFormatter={axisMoney()} {...drawdownAxis} width={moneyAxisWidth(drawdownAxis.ticks)} />
            <Tooltip cursor={cursorLine} content={<ChartTooltip formatValue={(v) => fmtMoney(Math.abs(v), base)} />} />
            <ReferenceLine y={0} stroke={CH.axis} />
            <Area type="linear" dataKey="value" name="Drawdown" stroke={CH.red} strokeWidth={2.2} strokeLinejoin="round"
              baseValue={0} fill={`url(#${uid}-area-red)`} dot={false}
              activeDot={{ r: 5, fill: CH.red, stroke: '#ffffff', strokeWidth: 1.6 }} />
          </AreaChart>
        </ChartCard>
        <MonthlyBars rows={monthlyPnl} base={base} title="Monthly PnL"
          sub="Net profit or loss per month, with trade counts." />
      </div>

      <div className="chart-pair chart-pair-equal" style={{ marginTop: 16 }}>
        <div>
          <DonutChart rows={winLossRows} base="" title="Wins, losses & breakeven"
            sub="Share of closed trades by outcome — cancelled trades are excluded from win rate."
            emptyTitle="No closed trades yet" emptyHint="Close trades to see your win/loss balance." />
          {winLossRows.length > 0 && (
            <p className="muted small" style={{ marginTop: 12 }}>
              {Number(winLoss.wins || 0)} wins · {Number(winLoss.losses || 0)} losses · {Number(winLoss.breakeven || 0)} breakeven
              {analytics?.win_rate != null ? ` · ${fmtPct(analytics.win_rate)} win rate` : ''}
            </p>
          )}
        </div>
        <ChartCard title="R distribution" sub="How many closed trades landed in each risk-multiple bucket."
          empty={!extra.rrRows.length ? 'No R data yet' : null}
          emptyHint="Log trades with stop loss, risk amount or RR so R can be calculated.">
          <BarChart data={extra.rrRows} margin={{ top: 6, right: 8, left: 4, bottom: 0 }}>
            {chartDefs(uid)}
            <CartesianGrid {...gridProps} />
            <XAxis dataKey="bucket" tick={tick} axisLine={false} tickLine={false} tickMargin={8}
              interval={0} minTickGap={4} padding={{ left: 8, right: 8 }}
              angle={extra.rrRows.length > 5 ? -24 : 0}
              textAnchor={extra.rrRows.length > 5 ? 'end' : 'middle'}
              height={extra.rrRows.length > 5 ? 44 : 30} />
            <YAxis tick={tick} axisLine={false} tickLine={false} allowDecimals={false} width={40}
              {...niceMoneyAxis([4, ...extra.rrRows.map((r) => r.count)])} />
            <Tooltip cursor={cursorBar} content={<ChartTooltip formatValue={(v) => countLabel(v, 'trade')} />} />
            <Bar dataKey="count" name="Trades" shape={signedBarShape('vertical', uid)} maxBarSize={44}>
              {extra.rrRows.map((r, i) => <Cell key={i} fill={String(r.bucket).trim().startsWith('-') || String(r.bucket).includes('−') || String(r.bucket).includes('<') ? CH.red : CH.green} />)}
            </Bar>
          </BarChart>
        </ChartCard>
      </div>

      <div className="grid grid-3 breakdown-grid" style={{ marginTop: 16 }}>
        <BreakdownChart title="PnL by instrument" rows={normalizeBreakdown(analytics?.by_instrument)} base={base} />
        <BreakdownChart title="PnL by strategy" rows={normalizeBreakdown(analytics?.by_strategy)
          .map((r) => ({ ...r, name: userText(r.name) }))} base={base} />
        <BreakdownChart title="PnL by session" rows={normalizeBreakdown(analytics?.by_session)} base={base} />
      </div>

      <div className="chart-pair chart-pair-equal" style={{ marginTop: 16 }}>
        <MiniBars title="PnL by hour" sub="When you open trades — spot your best and worst hours."
          rows={extra.byHour} base={base}
          emptyHint="Close trades to see performance by hour of day." />
        <MiniBars title="PnL by weekday" sub="Which days actually pay you."
          rows={extra.byWeekday} base={base}
          emptyHint="Close trades to see performance by weekday." />
      </div>
    </section>
  );
}
