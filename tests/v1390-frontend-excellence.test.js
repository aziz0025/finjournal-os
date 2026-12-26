import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/utils.js';
const read=(f)=>readFileSync(new URL(`../${f}`,import.meta.url),'utf8');
const css=read('src/styles.css');
const layer=css.slice(css.indexOf('v13.9.0 — frontend excellence'), css.indexOf('/* v13.17.3 — trilingual UI'));
test('v13.14.5 version',()=>{assert.equal(APP_VERSION,'13.19.12');assert.ok(read('package.json').includes('13.19.12'))});
test('v13.11.0 screen-only formal identity preserved',()=>{
  assert.ok(layer.includes('@media screen{'));assert.ok(!layer.includes('@media print'));
  assert.ok(!/linear-gradient|radial-gradient|backdrop-filter/.test(layer));});
test('v13.11.0 credits for new GitHub sources',()=>{
  for(const c of ['addyosmani/agent-skills','modern-web-guidance','impeccable','design-with-claude','dataink','awesome-agent-skills','emilkowalski','Kaivian','kpi-dashboard-design','CC BY 4.0','Apache-2.0']) assert.ok(layer.includes(c),c);});
test('v13.11.0 WCAG 2.2 focus, forced colors, contrast preference',()=>{
  for(const s of ['scroll-padding-top','forced-colors:active','prefers-contrast:more',':focus-visible','scroll-margin']) assert.ok(layer.includes(s),s);});
test('v13.11.0 forms, data ink, motion, container queries',()=>{
  for(const s of [':user-invalid','tabular-nums','container-type:inline-size','@container','scale(.985)','prefers-reduced-motion','text-wrap:balance','overscroll-behavior-x']) assert.ok(layer.includes(s),s);
  assert.ok(!/transition:all/.test(layer));});
test('v13.11.0 charts have accessible name from title/context',()=>{
  const charts=read('src/components/charts.jsx');
  assert.ok(charts.includes('role="img"'));assert.ok(charts.includes('aria-label={sub'));});
