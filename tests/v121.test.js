import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION, TYPE_STRUCTURE, DEFAULT_CATEGORIES } from '../src/lib/compute.js';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

test('version is 13.14.5', () => {
  assert.equal(APP_VERSION, '14.25.0');
});

test('v12.1 seeds: glyphs and semantic palette, no emoji or rainbow', () => {
  const icons = [];
  const colors = new Set();
  for (const t of TYPE_STRUCTURE) {
    icons.push(t.icon); colors.add(t.color);
    for (const s of t.subtypes) { icons.push(s.icon); colors.add(s.color); }
  }
  for (const c of DEFAULT_CATEGORIES) { icons.push(c.icon); colors.add(c.color); }
  for (const icon of icons) {
    assert.ok(![...icon].some((ch) => ch.codePointAt(0) >= 0x1f000), `emoji seed ${icon}`);
  }
  assert.deepEqual([...colors].sort(),
    ['#00cdc6', '#34c795', '#64748b', '#94a3b8', '#f26d85']);
});

test('v12.1 shared UI guards match the Ubuntu edition', () => {
  const css = read('../src/styles.css');
  assert.match(css, /--shadow-lg:none/);
  assert.doesNotMatch(css, /text-transform:uppercase/);
  assert.doesNotMatch(css, /transition:[^;}]*\b(?:width|height|stroke-dashoffset)\b/);
  for (const m of css.matchAll(/font-weight:(\d+)/g)) {
    assert.ok([400, 500, 600].includes(Number(m[1])), `weight ${m[1]}`);
  }
  const charts = read('../src/components/charts.jsx');
  assert.match(charts, /animationDuration: 180/);
  const ui = read('../src/components/ui.jsx');
  assert.match(ui, /strokeWidth="1\.5"/);
  assert.doesNotMatch(ui, /spark:/);
});

/* v12.1 follow-up: the 4 remaining AFTER-checklist partials. */
test('v12.1 partials: neutral headers/switches, quiet donut, tick/sidebar/journal fit', () => {
  const css = read('../src/styles.css');
  assert.doesNotMatch(css, /\.page-section[^{]*\{[^}]*var\(--blue/);
  assert.doesNotMatch(css, /switch-track\{background:var\(--blue/);
  assert.match(css, /\.switch input:checked \+ \.switch-track\{background:var\(--surface-3\);border-color:var\(--border-strong\)\}/);
  assert.match(css, /@media \(min-width:861px\)\{[\s\S]*?\.nav-group-label\{padding:20px 12px 4px/);
  assert.match(css, /\.journal-table\{table-layout:fixed;width:100%;min-width:1080px\}/);
  const charts = read('../src/components/charts.jsx');
  assert.match(charts, /DONUT_LEAD_QUIET = 'rgba\(0,205,198,\.55\)'/);
  // v14: labels sit flat, the year shows only where it changes.
  assert.match(charts, /interval: !ticks && rows\.length > 8 \? 'preserveStartEnd' : 0/);
  assert.doesNotMatch(charts, /interval=\{data\.length > (?:8|10) \? 'preserveStartEnd' : 0\}/);
  const analytics = read('../src/components/TradingAnalytics.jsx');
  assert.match(analytics, /label: chartDateLabel\(p\.date\)/);
  assert.doesNotMatch(analytics, /label: fmtDate\(p\.date\)/);
  const settings = read('../src/views/Settings.jsx');
  assert.match(settings, /label: chartDateLabel\(r\.date\)/);
});
