import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { optionalId } from '../src/utils.js';
import { matchesItemFilters } from '../src/lib/compute.js';

const FOOD = '3f2b8c1e-0a4d-4b7e-9c11-5d6e7f8a9b0c';
const CAR = '00000000-0000-4000-8000-000000000002';

test('a UUID id is kept for saving, an empty or seed id is null', () => {
  assert.equal(optionalId(FOOD), FOOD);
  assert.equal(optionalId(7), '7');
  for (const v of ['', ' ', null, undefined, 'seed-type-income']) assert.equal(optionalId(v), null);
});

test('budget and plan forms send all tags through optionalId', () => {
  for (const f of ['Budgets', 'Planning']) {
    const src = readFileSync(new URL(`../src/views/${f}.jsx`, import.meta.url), 'utf8');
    assert.match(src, /const idOrNull = optionalId;/);
    for (const k of ['category_id', 'type_id', 'subtype_id', 'account_id']) assert.ok(src.includes(`${k}: idOrNull(src.${k})`), `${f} ${k}`);
  }
});

test('a Food item matches Food spending only', () => {
  const categories = [{ id: FOOD, name: 'Food', subtype_id: 's' }, { id: CAR, name: 'Car', subtype_id: 's' }];
  const ctx = { categories, categoriesById: new Map(categories.map((c) => [c.id, c])), typesById: new Map(), subtypesById: new Map([['s', { id: 's', name: 'Needed' }]]) };
  const item = { category_id: optionalId(FOOD) };
  assert.equal(matchesItemFilters(item, { category_id: FOOD }, ctx), true);
  assert.equal(matchesItemFilters(item, { category_id: CAR }, ctx), false);
});

test('archived plans are returned but stay out of every total', () => {
  const api = readFileSync(new URL('../src/api.js', import.meta.url), 'utf8');
  const fn = api.slice(api.indexOf('async function planningOverview'), api.indexOf('async function planLinksGet'));
  assert.match(fn, /plans, items: plans,/);
  assert.match(fn, /const payloads = inPeriod\.filter\(\(p\) => !p\.archived\)/);
  assert.match(fn, /totalsByKind\(payloads\)/);
  assert.match(fn, /itemKindTotals\(payloads\)/);
});
