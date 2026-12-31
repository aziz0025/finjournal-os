import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
const charts = readFileSync(new URL('../src/components/charts.jsx', import.meta.url), 'utf8');

/* v13.19.9 regression: the v13.19.3 alignment layer made paired
   chart cards flex columns and their chart boxes flex:1;height:auto.
   Empty/sm/lg/dynamic boxes got min-heights, the default-size
   .chart-box did not — ResponsiveContainer (height:100%) then
   collapsed to 0 and Net cash flow / Balance trend rendered blank.
   Every chart-box variant inside paired/flex cards must reserve a
   non-zero min-height. */
test('default chart-box in paired cards cannot collapse', () => {
  assert.match(css, /v13\.19\.4 — plain chart-box collapse fix/);
  const plain = css.match(
    /\.chart-pair \.chart-box:not\(\.chart-box-sm\):not\(\.chart-box-lg\):not\(\.chart-box-dynamic\)[\s\S]*?min-height:280px\}/,
  );
  assert.ok(plain, 'plain chart-box in chart-pair reserves 280px');
  for (const scope of ['.dash-main-grid', '.grid>.chart-card', '.report-charts', '.report-breakdown-charts']) {
    assert.ok(
      css.includes(`${scope} .chart-box:not(.chart-box-sm):not(.chart-box-lg):not(.chart-box-dynamic)`),
      `${scope} plain chart-box covered`,
    );
  }
  assert.match(css, /@media\(max-width:640px\)\{[\s\S]*?min-height:240px\}/, 'phone floor 240px');
});

test('every other chart-box variant in paired cards keeps its floor', () => {
  assert.match(css, /\.chart-pair \.chart-empty-box[^{]*\{[^}]*min-height:280px\}/);
  assert.match(css, /\.chart-pair \.chart-box-sm[^{]*\{[^}]*min-height:224px\}/);
  assert.match(css, /\.chart-pair \.chart-box-lg[^{]*\{[^}]*min-height:320px\}/);
  assert.match(css, /\.chart-pair \.chart-box-dynamic[^{]*\{[^}]*min-height:var\(--chart-h\)\}/);
  /* Donut (chart-box-sm) and breakdown (dynamic) keep base heights. */
  assert.match(charts, /className="chart-box-sm"><ResponsiveContainer>/);
  assert.match(charts, /chart-box chart-overflow-visible chart-box-dynamic/);
});

test('default-size chart components still use plain ChartCard', () => {
  for (const name of ['NetAreaChart', 'TrendArea', 'MonthlyBars', 'PlannedActualChart', 'WorkHoursChart']) {
    assert.match(charts, new RegExp(`export function ${name}\\(`), name);
  }
  assert.match(css, /--fj-css-version:"14\.25\.0"/);
});

test('mother candles are wider (user request)', () => {
  const mothers = charts.match(/maxBarSize=\{120\} isAnimationActive=\{false\}/g) || [];
  assert.equal(mothers.length, 4, 'Cash flow, Money composition, Planned vs actual, Work hours');
  assert.ok(!charts.includes('maxBarSize={64}'), 'old narrow width gone');
  assert.match(charts, /barCategoryGap="16%"/);
  assert.match(charts, /barCategoryGap="18%"/);
});
