import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pipValue } from '../src/lib/tradingTools.js';
import { FxContext, serializeBudget } from '../src/lib/compute.js';
const read=(r)=>readFileSync(new URL(r,import.meta.url),'utf8');

test('pip calculator: 100-pip move is a real number, never blank',()=>{
  const pip=pipValue({contractSize:100,pipSize:0.1,lots:1});
  assert.equal(pip.perLot,10); assert.equal(pip.total*100,1000);
  const tools=read('../src/components/TradingTools.jsx');
  assert.match(tools,/pipMove100 = pip.move100/);
  assert.match(tools,/value=\{money\(pipMove100, quote\)\}/);
  assert.match(tools,/parseNumber\(v\)/); // decimal-comma overrides
});

test('weekday labels: short Mon..Sun, no wrap',()=>{
  const a=read('../src/components/TradingAnalytics.jsx');
  assert.match(a,/\[r\.label, r\.name\]/);
  assert.match(a,/weekdayShort\[full\]/);
  assert.match(read('../src/styles.css'),/\.mini-bar-label\{[^}]*white-space:nowrap/);
});

test('older backup summaries: core counts backfilled/displayed',()=>{
  const api=read('../src/api.js');
  assert.match(api,/BACKUP_CORE_COUNTS = \['accounts', 'transactions', 'trades'\]/);
  assert.match(api,/data\.json/);
  assert.match(read('../src/components/MyBackup.jsx'),
    /\['accounts', 'transactions', 'trades'\]\.includes\(k\)/);
});

test('budget edit: account scope preserved and actual scoped',()=>{
  const ctx={transactions:[
    {id:'t1',account_id:'a1',type:'expense',direction:'payment',amount:30,currency:'EUR',date:'2026-12-05'},
    {id:'t2',account_id:'a2',type:'expense',direction:'payment',amount:70,currency:'EUR',date:'2026-12-05'}],
    trades:[],planLinks:new Map(),typesById:new Map(),subtypesById:new Map(),
    categoriesById:new Map(),categories:[]};
  const out=serializeBudget({id:'b1',kind:'expense',month:'2026-12',planned_amount:100,
    currency:'EUR',account_id:'a1',alert_threshold:80},ctx,new FxContext('EUR',[]),'2026-12-10');
  assert.equal(out.account_id,'a1');
  assert.equal(out.actual_amount,30);
  assert.match(read('../src/views/Budgets.jsx'),/account_id: idOrNull\(src\.account_id\)/);
});
