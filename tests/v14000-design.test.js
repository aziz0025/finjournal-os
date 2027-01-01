/* v14.0.0 — one design layer for phone, tablet and desktop. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as i18n from '../src/lib/i18n.js';
import { framedCandleLayout } from '../src/utils.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('design layer loads last, on screens only, with self-hosted fonts', () => {
  const main = read('src/main.jsx');
  assert.ok(main.indexOf("'./design.css'") > main.indexOf("'./styles.css'"));
  assert.match(main, /@fontsource-variable\/archivo/);
  assert.match(main, /@fontsource-variable\/vazirmatn/);
  const css = read('src/design.css');
  assert.match(css, /@media screen/);
  assert.equal((css.match(/\{/g) || []).length, (css.match(/\}/g) || []).length);
  assert.ok(!/https?:\/\//.test(css), 'nothing is fetched from another host');
});

test('chart bars stand on the axis and keep true proportions', () => {
  const series = [{ key: 'a', fill: '#fff' }, { key: 'b', fill: '#000' }];
  const box = { x: 0, y: 0, width: 100, height: 200, flush: true };
  const { bars } = framedCandleLayout([{ ...series[0], value: 100 }, { ...series[1], value: 50 }], box);
  assert.equal(bars[0].y + bars[0].height, 200);
  assert.equal(bars[0].height, 200);
  assert.equal(bars[1].height, 100);
});

test('Persian: joined labels, counts and figures read as one language', async () => {
  await i18n.setLanguage('fa');
  const fa = (s) => i18n.translateText(s, 'fa');
  assert.equal(fa('Income · All time'), 'درآمد · همه زمان‌ها');
  assert.equal(fa('3 of 6 checked · 3 remaining'), '۳ از ۶ تیک‌خورده · ۳ باقی‌مانده');
  assert.equal(fa('London → London–New York overlap'), 'لندن → هم‌پوشانی لندن–نیویورک');
  assert.equal(fa('192%'), '۱۹۲٪');
  assert.equal(fa('2.00R'), '۲٫۰۰R');
  // Years, prices, account numbers and the user's own text stay as typed.
  assert.equal(fa('50123'), '50123');
  assert.equal(fa('2668.22'), '2668.22');
  assert.equal(fa('\u206846\u2069'), '\u206846\u2069');
  await i18n.setLanguage('en');
  assert.equal(i18n.translateText('192%', 'en'), '192%');
});
