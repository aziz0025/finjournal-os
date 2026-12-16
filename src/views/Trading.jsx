import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Field, Empty, ConfirmDelete, CurrencySelect, SectionHead, Stat, toneOf,
  Icon, ErrorBox, NumericInput,
} from '../components/ui.jsx';
import { PageHead, FormModal, AddButton, RowActions, FxWarning, clean } from '../components/common.jsx';
import { BreakdownChart, MonthlyBars, TrendArea } from '../components/charts.jsx';
import { db, friendlyError } from '../lib/db.js';
import { supabase } from '../lib/supabase.js';
import {
  fmtMoney, fmtPct, fmtNum, fmtBytes, tradeAnalytics, toLocalInput, num, monthOf,
  today, convertToBase,
} from '../lib/money.js';
import {
  ORDER_TYPES, TRADE_STATUSES, TRADE_RESULTS, CLOSE_REASONS, RESULT_FILTERS,
  MOVEMENT_KINDS, LEVERAGE_PRESETS, fmtLeverage,
  orderTypeOf, orderTypeLabel, directionOfOrderType, tradeStatusOf, statusLabel,
  resultOf, resultLabel, closeReasonOf, closeReasonLabel, closeResultLabel,
  matchesResultFilter, movementSignedAmount, movementKindLabel, accountLabel,
} from '../lib/tradingMeta.js';
import { DEFAULT_SYMBOLS, normalizeSymbols, findSymbol, autoRiskAmount, autoPnl, rewardRiskRatio } from '../lib/symbols.js';
import { SESSION_NAMES, sessionForDateTime } from '../lib/sessions.js';
import { positionSize, pipValue, marginRequired, riskReward, drawdownRecovery, compoundGrowth } from '../lib/tradingTools.js';
import { parseNumber } from '../lib/numeric.js';

const MAX_FILE = 10 * 1024 * 1024;
const ALLOWED = /^(image\/(png|jpe?g|webp|gif)|application\/pdf)$/;
const TABS = [['accounts', 'Accounts'], ['journal', 'Journal'], ['analytics', 'Analytics'], ['tools', 'Tools']];

export const symbolsOf = (data) => {
  const own = normalizeSymbols(data.trading_symbols || []);
  return own.length ? own : DEFAULT_SYMBOLS;
};
export function tradingAccountBalance(account, movements, trades) {
  const moved = (movements || []).filter((m) => m.trading_account_id === account.id)
    .reduce((s, m) => s + movementSignedAmount(m), 0);
  const pnl = (trades || []).filter((t) => t.trading_account_id === account.id && tradeStatusOf(t) === 'closed')
    .reduce((s, t) => s + num(t.pnl), 0);
  return { moved, pnl, balance: num(account.initial_balance) + moved + pnl };
}

export default function Trading({ ctx, sub, onSubChange }) {
  const { data, base, rates } = ctx;
  const [tab, setTab] = useState(TABS.some(([k]) => k === sub) ? sub : 'accounts');
  const [modal, setModal] = useState(null);
  useEffect(() => { if (TABS.some(([k]) => k === sub)) setTab(sub); }, [sub]);
  const changeTab = (k) => { setTab(k); onSubChange?.(k); };
  const analytics = useMemo(() => tradeAnalytics(data.trades, base, rates), [data, base, rates]);

  return (
    <div>
      <PageHead title="Trading" sub={`Manual Forex journal · analytics in ${base} · no broker or MetaTrader connection`}
        action={<AddButton label="Add trade" onClick={() => setModal({})} />} />
      <FxWarning missing={analytics.missing} />
      <div className="tabs" role="tablist">
        {TABS.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k}
            className={tab === k ? 'active' : ''} onClick={() => changeTab(k)}>{label}</button>
        ))}
      </div>
      {tab === 'accounts' && <TradingAccounts ctx={ctx} />}
      {tab === 'journal' && <Journal ctx={ctx} modal={modal} setModal={setModal} />}
      {tab === 'analytics' && <TradingAnalytics ctx={ctx} analytics={analytics} />}
      {tab === 'tools' && <TradingTools ctx={ctx} />}
      {tab !== 'journal' && modal && <TradeForm ctx={ctx} record={modal.record} close={() => setModal(null)} />}
    </div>
  );
}

/* ---------------- Accounts + deposit/withdrawal ledger ---------------- */
function TradingAccounts({ ctx }) {
  const { data, userId, reload } = ctx;
  const [modal, setModal] = useState(null);
  const [movementFor, setMovementFor] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [deletingMovement, setDeletingMovement] = useState(null);
  const accounts = data.trading_accounts || [];
  const movements = data.trading_cash_movements || [];
  const missing = data.missing_tables?.includes('trading_accounts');

  if (missing) {
    return <div className="card"><Empty title="Trading accounts are not set up yet"
      hint="This feature needs the trading_accounts table. Ask the administrator to run the latest upgrade SQL, then reload. The journal keeps working without it." /></div>;
  }
  return (
    <div className="stack">
      <div className="row"><span className="spacer" />
        <AddButton label="Add trading account" onClick={() => setModal({})} /></div>
      {!accounts.length && <div className="card"><Empty title="No trading accounts yet"
        hint="Add a manual account record (broker name and number only — never a trading password) and track deposits, withdrawals and closed PnL." /></div>}
      <div className="grid grid-2">
        {accounts.map((a) => {
          const { moved, pnl, balance } = tradingAccountBalance(a, movements, data.trades);
          const own = movements.filter((m) => m.trading_account_id === a.id)
            .sort((x, y) => String(y.occurred_on || y.created_at).localeCompare(String(x.occurred_on || x.created_at)));
          return (
            <div className="card" key={a.id}>
              <div className="row">
                <strong style={{ flex: 1 }}>{accountLabel(a)}</strong>
                {a.is_default && <span className="badge badge-open">Default</span>}
                {a.archived && <span className="badge">Archived</span>}
                <RowActions onEdit={() => setModal({ record: a })}
                  onDelete={() => setDeleting(a)} />
              </div>
              <p className="muted small">{a.account_type || 'real'} · {a.platform || ''}{a.server_name ? ` · ${a.server_name}` : ''} · leverage {fmtLeverage(a.leverage)} · {a.currency}</p>
              <p className={`stat-value ${toneOf(balance)}`} style={{ marginTop: 8 }}>{fmtMoney(balance, a.currency || 'USD')}</p>
              <p className="muted small">
                Deposits − withdrawals {fmtMoney(moved, a.currency || 'USD')} · closed PnL {fmtMoney(pnl, a.currency || 'USD')}
                {a.initial_balance ? ` · initial ${fmtMoney(a.initial_balance, a.currency || 'USD')}` : ''}
              </p>
              <div className="row" style={{ marginTop: 10 }}>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setMovementFor(a)}>
                  <Icon name="plus" size={14} /> Deposit / withdrawal</button>
                {!a.is_default && (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={async () => {
                    for (const other of accounts.filter((x) => x.is_default)) {
                      await db.update('trading_accounts', other.id, { is_default: false });
                    }
                    await db.update('trading_accounts', a.id, { is_default: true });
                    await reload();
                  }}>Make default</button>
                )}
              </div>
              {!!own.length && (
                <div className="table-wrap" style={{ marginTop: 12 }}><table>
                  <thead><tr><th>Date</th><th>Kind</th><th>Amount</th><th>Note</th><th aria-label="Actions" /></tr></thead>
                  <tbody>{own.slice(0, 12).map((m) => (
                    <tr key={m.id}><td>{String(m.occurred_on || m.created_at || '').slice(0, 10)}</td>
                      <td>{movementKindLabel(m.kind)}</td>
                      <td className={toneOf(movementSignedAmount(m))}>{fmtMoney(movementSignedAmount(m), m.currency || a.currency || 'USD')}</td>
                      <td className="muted">{m.note || ''}</td>
                      <td><RowActions onDelete={() => setDeletingMovement(m)} /></td></tr>
                  ))}</tbody>
                </table></div>
              )}
            </div>
          );
        })}
      </div>

      {modal && (
        <FormModal title={modal.record ? 'Edit trading account' : 'Add trading account'} wide
          initial={modal.record || { broker_name: '', account_number: '', account_type: 'real', platform: 'MT5', server_name: '', currency: 'USD', leverage: 100, initial_balance: 0, notes: '', is_default: false, archived: false }}
          onClose={() => setModal(null)}
          onSubmit={async (v) => {
            const row = clean(v, ['leverage', 'initial_balance']);
            const { id, created_at, updated_at, user_id, ...rest } = row;
            if (id) await db.update('trading_accounts', id, rest);
            else await db.insert('trading_accounts', { ...rest, user_id: userId });
            await reload();
          }}>
          {(v, set) => (
            <div className="form-grid">
              <Field label="Broker"><input required value={v.broker_name || ''} onChange={(e) => set('broker_name', e.target.value)} placeholder="Broker name" /></Field>
              <Field label="Account number (label only)"><input value={v.account_number || ''} onChange={(e) => set('account_number', e.target.value)} /></Field>
              <Field label="Account type"><select value={v.account_type || 'real'} onChange={(e) => set('account_type', e.target.value)}>
                {[['real', 'Real'], ['demo', 'Demo'], ['prop', 'Prop'], ['other', 'Other']].map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
              <Field label="Platform"><select value={v.platform || 'MT5'} onChange={(e) => set('platform', e.target.value)}>
                {['MT5', 'MT4', 'Other'].map((t) => <option key={t} value={t}>{t}</option>)}</select></Field>
              <Field label="Server name"><input value={v.server_name || ''} onChange={(e) => set('server_name', e.target.value)} /></Field>
              <Field label="Currency"><CurrencySelect value={v.currency || 'USD'} onChange={(c) => set('currency', c)} /></Field>
              <Field label="Leverage"><select value={v.leverage || 100} onChange={(e) => set('leverage', e.target.value)}>
                {LEVERAGE_PRESETS.map((l) => <option key={l} value={l}>1:{l}</option>)}</select></Field>
              <Field label="Initial balance"><NumericInput signed value={v.initial_balance ?? ''} onChange={(x) => set('initial_balance', x)} /></Field>
              <Field label="Notes"><input value={v.notes || ''} onChange={(e) => set('notes', e.target.value)} /></Field>
              <Field label="Default account"><select value={v.is_default ? 'yes' : 'no'} onChange={(e) => set('is_default', e.target.value === 'yes')}>
                <option value="no">No</option><option value="yes">Yes</option></select></Field>
              <p className="muted small field-span">Manual record only. Never enter a broker or MetaTrader password — this app never connects to a broker.</p>
            </div>
          )}
        </FormModal>
      )}
      {movementFor && (
        <FormModal title={`Deposit / withdrawal — ${accountLabel(movementFor)}`}
          initial={{ kind: 'deposit', amount: '', currency: movementFor.currency || 'USD', occurred_on: today(), note: '' }}
          onClose={() => setMovementFor(null)} submitLabel="Save movement"
          onSubmit={async (v) => {
            if (!(parseNumber(v.amount) > 0) && v.kind !== 'adjustment') throw new Error('Enter an amount greater than zero.');
            await db.insert('trading_cash_movements', {
              ...clean(v, ['amount']), user_id: userId, trading_account_id: movementFor.id,
            });
            await reload();
          }}>
          {(v, set) => (
            <div className="form-grid">
              <Field label="Kind"><select value={v.kind} onChange={(e) => set('kind', e.target.value)}>
                {MOVEMENT_KINDS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select></Field>
              <Field label="Amount"><NumericInput signed={v.kind === 'adjustment'} value={v.amount} onChange={(x) => set('amount', x)} /></Field>
              <Field label="Currency"><CurrencySelect value={v.currency} onChange={(c) => set('currency', c)} /></Field>
              <Field label="Date"><input type="date" required value={v.occurred_on} onChange={(e) => set('occurred_on', e.target.value)} /></Field>
              <Field label="Note" span><input value={v.note} onChange={(e) => set('note', e.target.value)} /></Field>
            </div>
          )}
        </FormModal>
      )}
      {deleting && <ConfirmDelete name={accountLabel(deleting)} onCancel={() => setDeleting(null)}
        onConfirm={async () => { await db.remove('trading_accounts', deleting.id); setDeleting(null); await reload(); }} />}
      {deletingMovement && <ConfirmDelete name="this movement" onCancel={() => setDeletingMovement(null)}
        onConfirm={async () => { await db.remove('trading_cash_movements', deletingMovement.id); setDeletingMovement(null); await reload(); }} />}
    </div>
  );
}

/* ---------------- Journal ---------------- */
function Journal({ ctx, modal, setModal }) {
  const { data, base, reload } = ctx;
  const [deleting, setDeleting] = useState(null);
  const [status, setStatus] = useState('all');
  const [result, setResult] = useState('');
  const trades = data.trades.filter((t) =>
    (status === 'all' || tradeStatusOf(t) === status) && matchesResultFilter(t, result));
  const accountName = (id) => {
    const a = (data.trading_accounts || []).find((x) => x.id === id);
    return a ? accountLabel(a) : '—';
  };
  return (
    <div className="card">
      <SectionHead title="Trade journal" sub="Pending, open, closed and cancelled manual trades."
        action={<span className="row">
          <select aria-label="Result filter" value={result} onChange={(e) => setResult(e.target.value)} style={{ maxWidth: 170 }}>
            <option value="">All results</option>
            {RESULT_FILTERS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
          <AddButton label="Add trade" onClick={() => setModal({})} />
        </span>} />
      <div className="tabs">
        {[['all', 'All'], ...TRADE_STATUSES].map(([k, label]) => (
          <button key={k} type="button" className={status === k ? 'active' : ''} onClick={() => setStatus(k)}>{label}</button>
        ))}
      </div>
      {!trades.length && <Empty title="No trades yet" hint="Record a position with entry, stop loss, take profit, risk and your notes." />}
      {!!trades.length && (
        <div className="table-wrap"><table>
          <thead><tr><th>Instrument</th><th>Order</th><th>Status</th><th>Result</th><th>Account</th><th>Opened</th><th>Entry → Exit</th><th>Lot</th><th>Risk</th><th>PnL</th><th>Strategy / Session</th><th>Files</th><th aria-label="Actions" /></tr></thead>
          <tbody>{trades.map((t) => (
            <tr key={t.id}>
              <td><strong>{t.instrument}</strong></td>
              <td><span className={`badge ${directionOfOrderType(orderTypeOf(t)) === 'buy' ? 'badge-open' : 'badge-closed'}`}>{orderTypeLabel(orderTypeOf(t))}</span></td>
              <td><span className={`badge badge-${tradeStatusOf(t) === 'open' ? 'pending' : 'closed'}`}>{statusLabel(tradeStatusOf(t))}</span></td>
              <td className="muted small">{closeResultLabel(t) || '—'}</td>
              <td className="muted small">{accountName(t.trading_account_id)}</td>
              <td className="muted small">{String(t.opened_at || '').slice(0, 16).replace('T', ' ')}</td>
              <td>{t.entry_price ?? '—'} → {t.exit_price ?? '—'}<span className="muted small"> SL {t.stop_loss ?? '—'} TP {t.take_profit ?? '—'}</span></td>
              <td>{t.lot_size ?? '—'}</td>
              <td>{t.risk_amount != null ? fmtMoney(t.risk_amount, t.currency || base) : '—'}{t.risk_percent != null ? <span className="muted small"> ({t.risk_percent}%)</span> : ''}</td>
              <td className={toneOf(t.pnl)}><strong>{t.pnl != null ? fmtMoney(t.pnl, t.currency || base) : '—'}</strong></td>
              <td className="muted small">{t.strategy || '—'} · {t.session || '—'}</td>
              <td>{data.trade_attachments.filter((a) => a.trade_id === t.id).length}</td>
              <td><RowActions onEdit={() => setModal({ record: t })} onDelete={() => setDeleting(t)} /></td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {modal && <TradeForm ctx={ctx} record={modal.record} close={() => setModal(null)} />}
      {deleting && <ConfirmDelete name={`${deleting.instrument} trade`} onCancel={() => setDeleting(null)}
        onConfirm={async () => {
          const files = data.trade_attachments.filter((a) => a.trade_id === deleting.id);
          if (files.length && supabase) await supabase.storage.from('trade-attachments').remove(files.map((f) => f.storage_path)).catch(() => {});
          await db.remove('trades', deleting.id);
          setDeleting(null); await reload();
        }} />}
    </div>
  );
}

function TradeForm({ ctx, record, close }) {
  const { data, base, userId, reload, timezone } = ctx;
  const [tradeId, setTradeId] = useState(record?.id || null);
  const symbols = symbolsOf(data);
  const accounts = (data.trading_accounts || []).filter((a) => !a.archived);
  const initial = record ? {
    ...record,
    order_type: orderTypeOf(record), status: tradeStatusOf(record),
    result: resultOf(record) || '', close_reason: closeReasonOf(record) || '',
    trading_account_id: record.trading_account_id || '',
    opened_at: toLocalInput(record.opened_at), closed_at: toLocalInput(record.closed_at),
  } : {
    instrument: symbols[0]?.name || 'XAUUSD', order_type: 'buy', status: 'open',
    trading_account_id: '', // v11.1: starts on "Choose account", never preselected
    opened_at: toLocalInput(new Date().toISOString()), closed_at: '',
    entry_price: '', exit_price: '', stop_loss: '', take_profit: '', lot_size: '',
    risk_amount: '', risk_percent: '', pnl: '', currency: 'USD', strategy: '', session: '',
    result: '', close_reason: '',
    notes: '', emotion_before: '', emotion_during: '', emotion_after: '', mistakes: '', lessons: '',
  };
  const numeric = ['entry_price', 'exit_price', 'stop_loss', 'take_profit', 'lot_size', 'risk_amount', 'risk_percent', 'pnl'];
  return (
    <FormModal title={record ? 'Edit trade' : 'Add trade'} wide initial={initial} onClose={close}
      submitLabel="Save trade"
      onSubmit={async (v) => {
        const symbol = findSymbol(symbols, { name: v.instrument });
        const direction = directionOfOrderType(v.order_type);
        const autoRisk = autoRiskAmount({ symbol, entry: v.entry_price, stopLoss: v.stop_loss, lots: v.lot_size });
        const autoSession = v.opened_at ? sessionForDateTime(v.opened_at, timezone).primary : v.session;
        const closed = v.status === 'closed';
        const row = clean({
          ...v,
          direction,
          symbol_id: symbol?.id || null,
          session: v.session || autoSession,
          risk_amount: v.risk_amount === '' || v.risk_amount == null ? autoRisk : v.risk_amount,
          pnl: closed
            ? (v.pnl === '' || v.pnl == null
              ? autoPnl({ symbol, entry: v.entry_price, exit: v.exit_price, lots: v.lot_size, direction })
              : v.pnl)
            : null,
          closed_at: closed ? v.closed_at : null,
          result: v.status === 'cancelled' ? 'cancel' : closed ? (v.result || null) : null,
          close_reason: closed ? (v.close_reason || null) : null,
        }, numeric);
        const { id, created_at, updated_at, user_id, ...rest } = row;
        if (id) { await db.update('trades', id, rest); setTradeId(id); }
        else { const created = await db.insert('trades', { ...rest, user_id: userId }); setTradeId(created.id); }
        await reload();
        if (!record) throw new Error('__saved__');
      }}>
      {(v, set) => {
        const symbol = findSymbol(symbols, { name: v.instrument });
        const direction = directionOfOrderType(v.order_type);
        const autoRisk = autoRiskAmount({ symbol, entry: v.entry_price, stopLoss: v.stop_loss, lots: v.lot_size });
        const rr = rewardRiskRatio({ entry: v.entry_price, stopLoss: v.stop_loss, takeProfit: v.take_profit, direction });
        const autoSession = v.opened_at ? sessionForDateTime(v.opened_at, timezone) : null;
        const numField = (label, key, opts = {}) => (
          <Field label={label}><NumericInput value={v[key] ?? ''} onChange={(x) => set(key, x)} {...opts} /></Field>
        );
        return (
          <div className="stack">
            <div className="form-grid">
              <Field label="Trading account">
                <select value={v.trading_account_id || ''} onChange={(e) => set('trading_account_id', e.target.value)}>
                  <option value="">Choose account</option>
                  {accounts.map((a) => <option key={a.id} value={a.id}>{accountLabel(a)} ({a.currency})</option>)}
                </select></Field>
              <Field label="Symbol">
                <select value={v.instrument} onChange={(e) => set('instrument', e.target.value)}>
                  {symbols.filter((s) => !s.archived || s.name === v.instrument)
                    .map((s) => <option key={s.id || s.name} value={s.name}>{s.name}</option>)}
                  {!symbols.some((s) => s.name === v.instrument) && v.instrument
                    && <option value={v.instrument}>{v.instrument}</option>}
                </select></Field>
              <Field label="Order type"><select value={v.order_type} onChange={(e) => set('order_type', e.target.value)}>
                {ORDER_TYPES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select></Field>
              <Field label="Status"><select value={v.status} onChange={(e) => set('status', e.target.value)}>
                {TRADE_STATUSES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select></Field>
              <Field label="Currency"><CurrencySelect value={v.currency || base} onChange={(c) => set('currency', c)} /></Field>
              <Field label="Opened at"><input type="datetime-local" required value={v.opened_at || ''} onChange={(e) => set('opened_at', e.target.value)} /></Field>
              {v.status === 'closed' && <Field label="Closed at"><input type="datetime-local" value={v.closed_at || ''} onChange={(e) => set('closed_at', e.target.value)} /></Field>}
              {numField('Entry price', 'entry_price')}
              {numField('Exit price', 'exit_price')}
              {numField('Stop loss', 'stop_loss')}
              {numField('Take profit', 'take_profit')}
              {numField('Lot size', 'lot_size')}
              {numField(autoRisk != null ? `Risk amount (auto ${fmtMoney(autoRisk, v.currency || base)})` : 'Risk amount', 'risk_amount')}
              {numField('Risk %', 'risk_percent')}
              {v.status === 'closed' && numField('PnL (blank = auto from prices)', 'pnl', { signed: true })}
              {v.status === 'closed' && (
                <Field label="Result"><select value={v.result || ''} onChange={(e) => set('result', e.target.value)}>
                  <option value="">From PnL</option>
                  {TRADE_RESULTS.filter(([k]) => k !== 'cancel').map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                </select></Field>
              )}
              {v.status === 'closed' && (
                <Field label="Close reason"><select value={v.close_reason || ''} onChange={(e) => set('close_reason', e.target.value)}>
                  <option value="">Not recorded</option>
                  {CLOSE_REASONS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                </select></Field>
              )}
              <Field label="Strategy"><input value={v.strategy || ''} onChange={(e) => set('strategy', e.target.value)} /></Field>
              <Field label={autoSession ? `Session (auto: ${autoSession.primary})` : 'Session'}>
                <select value={v.session || ''} onChange={(e) => set('session', e.target.value)}>
                  <option value="">Auto from opened time</option>
                  {SESSION_NAMES.map((s) => <option key={s} value={s}>{s}</option>)}
                </select></Field>
              <Field label="Emotion before"><input value={v.emotion_before || ''} onChange={(e) => set('emotion_before', e.target.value)} /></Field>
              <Field label="Emotion during"><input value={v.emotion_during || ''} onChange={(e) => set('emotion_during', e.target.value)} /></Field>
              <Field label="Emotion after"><input value={v.emotion_after || ''} onChange={(e) => set('emotion_after', e.target.value)} /></Field>
              <Field label="Notes" span><textarea value={v.notes || ''} onChange={(e) => set('notes', e.target.value)} /></Field>
              <Field label="Mistakes" span><textarea value={v.mistakes || ''} onChange={(e) => set('mistakes', e.target.value)} /></Field>
              <Field label="Lessons" span><textarea value={v.lessons || ''} onChange={(e) => set('lessons', e.target.value)} /></Field>
            </div>
            <p className="muted small">
              {rr != null ? `Risk-to-reward 1 : ${fmtNum(rr)} · ` : ''}
              {autoRisk != null ? `Auto risk ${fmtMoney(autoRisk, v.currency || base)} from entry, stop loss and lot size · ` : ''}
              Symbols are editable in Settings → Trading symbols.
            </p>
            {tradeId
              ? <Attachments ctx={ctx} tradeId={tradeId} />
              : <p className="muted small">Save the trade first, then attach screenshots here (the dialog stays open).</p>}
            {tradeId && !record && <p className="alert alert-ok">Trade saved. Attach screenshots below, then close this dialog.</p>}
          </div>
        );
      }}
    </FormModal>
  );
}

/* ---------------- Analytics ---------------- */
function TradingAnalytics({ ctx, analytics }) {
  const { data, base, rates } = ctx;
  const monthly = useMemo(() => {
    const map = new Map();
    for (const t of data.trades.filter((x) => tradeStatusOf(x) === 'closed')) {
      const m = monthOf(String(t.closed_at || '').slice(0, 10));
      if (!m) continue;
      if (!map.has(m)) map.set(m, { month: m, net_pnl: 0, trades: 0 });
      const r = map.get(m);
      const v = convertToBase(num(t.pnl), t.currency || base, base, rates, String(t.closed_at).slice(0, 10));
      if (v !== null) r.net_pnl += v;
      r.trades += 1;
    }
    return [...map.values()].sort((a, b) => a.month.localeCompare(b.month));
  }, [data, base, rates]);
  return (
    <div className="stack">
      <div className="kpi-grid">
        <Stat label="Net PnL (closed)" value={fmtMoney(analytics.netPnl, base)} tone={toneOf(analytics.netPnl)} />
        <Stat label="Win rate" value={fmtPct(analytics.winRate)}
          sub={`${analytics.wins} wins · ${analytics.losses} losses · ${analytics.breakEvenCount} break-even`} />
        <Stat label="Profit factor" value={analytics.profitFactor === Infinity ? '∞' : fmtNum(analytics.profitFactor)} />
        <Stat label="Max drawdown" value={fmtMoney(analytics.maxDrawdown, base)} tone={analytics.maxDrawdown ? 'neg' : ''} />
        <Stat label="Average RR" value={analytics.avgRR === null ? '—' : `1 : ${fmtNum(analytics.avgRR)}`} />
        <Stat label="Avg win / loss" value={`${fmtMoney(analytics.avgWin, base)} / ${fmtMoney(analytics.avgLoss, base)}`} />
        <Stat label="Open / pending" value={`${analytics.openCount} / ${analytics.pendingCount}`}
          sub={`${analytics.cancelledCount} cancelled · ${analytics.manualCloseCount} manual closes`} />
      </div>
      <div className="grid grid-2">
        <TrendArea rows={analytics.equityCurve.map((p) => ({ month: p.date.slice(0, 7), label: p.date, value: Math.round(p.equity * 100) / 100 }))}
          base={base} title="Equity curve" sub="Cumulative closed-trade PnL." plannedKey="value" actualKey="value" plannedName="Equity" actualName="Equity" />
        <MonthlyBars rows={monthly} base={base} title="Monthly PnL" />
      </div>
      <div className="grid grid-3">
        <BreakdownChart title="By strategy" rows={analytics.byStrategy} base={base} />
        <BreakdownChart title="By instrument" rows={analytics.byInstrument} base={base} />
        <BreakdownChart title="By session" rows={analytics.bySession} base={base} />
      </div>
    </div>
  );
}

/* ---------------- Tools calculators ---------------- */
function TradingTools({ ctx }) {
  const symbols = symbolsOf(ctx.data);
  const [symbolName, setSymbolName] = useState(symbols[0]?.name || 'XAUUSD');
  const symbol = findSymbol(symbols, { name: symbolName }) || symbols[0];
  const [f, setF] = useState({ balance: '10000', riskPct: '1', entry: '', stopLoss: '', takeProfit: '', lots: '0.10', leverage: '100', lossPct: '10', start: '1000', growthPct: '5', periods: '12' });
  const set = (k, v) => setF((s) => ({ ...s, [k]: v }));
  const contractSize = symbol?.contract_size || 100;
  const pipSize = symbol?.pip_size || 0.1;
  const size = positionSize({ balance: f.balance, riskPct: f.riskPct, entry: f.entry, stopLoss: f.stopLoss, contractSize, pipSize, leverage: f.leverage });
  const pip = pipValue({ contractSize, pipSize, lots: f.lots });
  const margin = marginRequired({ entry: f.entry, lots: f.lots, contractSize, leverage: f.leverage });
  const rr = riskReward({ entry: f.entry, stopLoss: f.stopLoss, takeProfits: [f.takeProfit], lots: f.lots, contractSize });
  const recovery = drawdownRecovery(parseNumber(f.lossPct) || 0);
  const growth = compoundGrowth(parseNumber(f.start) || 0, parseNumber(f.growthPct) || 0, parseNumber(f.periods) || 0);
  const growthFinal = growth?.endBalance ?? null;
  const field = (label, key, opts = {}) => (
    <Field label={label}><NumericInput value={f[key]} onChange={(x) => set(key, x)} {...opts} /></Field>
  );
  return (
    <div className="stack">
      <div className="card">
        <SectionHead title="Position size, pip value, margin & risk-to-reward"
          sub="Manual calculators only — nothing is sent to a broker." />
        <div className="form-grid">
          <Field label="Symbol"><select value={symbolName} onChange={(e) => setSymbolName(e.target.value)}>
            {symbols.map((s) => <option key={s.id || s.name} value={s.name}>{s.name}</option>)}</select></Field>
          {field('Account balance', 'balance')}
          {field('Risk (%)', 'riskPct')}
          {field('Entry price', 'entry')}
          {field('Stop loss', 'stopLoss')}
          {field('Take profit', 'takeProfit')}
          {field('Lot size', 'lots')}
          {field('Leverage (1:x)', 'leverage')}
        </div>
        <p className="muted small" style={{ marginTop: 8 }}>
          {symbolName}: contract {contractSize} · pip {pipSize} · pip value {fmtMoney(pip.perLot, symbol?.currency || 'USD')} per lot
          ({fmtMoney(pip.total, symbol?.currency || 'USD')} for {f.lots || 0} lots). Edit symbols in Settings.
        </p>
        {!!size.errors?.length && f.entry && f.stopLoss && (
          <div className="alert alert-error" role="alert">{size.errors.join(' ')}</div>)}
        {!!size.warnings?.length && size.valid && (
          <div className="fx-warning-box" role="alert" style={{ marginTop: 10 }}>{size.warnings.join(' ')}</div>)}
        <div className="kpi-grid" style={{ marginTop: 14 }}>
          <Stat label="Position size" value={size.valid ? `${fmtNum(size.lots)} lots` : '—'}
            sub={size.valid ? `Actual risk ${fmtMoney(size.actualRisk, symbol?.currency || 'USD')} (${fmtPct(size.actualRiskPct)})` : 'Enter entry and stop loss'} />
          <Stat label="Risk amount" value={fmtMoney(size.riskAmount || 0, symbol?.currency || 'USD')} />
          <Stat label="Margin required" value={fmtMoney(margin.margin || 0, symbol?.currency || 'USD')}
            sub={`Notional ${fmtMoney(margin.notional || 0, symbol?.currency || 'USD')}`} />
          <Stat label="Risk-to-reward" value={rr.valid ? `1 : ${fmtNum(rr.rr)}` : '—'}
            sub={rr.breakEvenWinRate != null ? `Break-even win rate ${fmtPct(rr.breakEvenWinRate * 100)}` : ''} />
        </div>
      </div>
      <div className="grid grid-2">
        <div className="card">
          <SectionHead title="Drawdown recovery" sub="Gain needed to get back to break-even." />
          <div className="form-grid">{field('Loss (%)', 'lossPct')}</div>
          <p style={{ marginTop: 12 }}>After losing {f.lossPct || 0}%, you need
            {' '}<strong>+{fmtPct(recovery.recoveryPct ?? recovery.requiredGainPct ?? recovery.gainNeededPct ?? 0)}</strong> to recover.</p>
        </div>
        <div className="card">
          <SectionHead title="Compound growth" sub="Steady percent growth per period." />
          <div className="form-grid">
            {field('Starting amount', 'start')}
            {field('Growth per period (%)', 'growthPct')}
            {field('Periods', 'periods', { integer: true })}
          </div>
          <p style={{ marginTop: 12 }}>Final amount:
            {' '}<strong>{growthFinal != null ? fmtMoney(growthFinal, ctx.base) : '—'}</strong></p>
        </div>
      </div>
    </div>
  );
}

/* ---------------- Attachments (unchanged behaviour) ---------------- */
function Attachments({ ctx, tradeId }) {
  const { data, userId, reload } = ctx;
  const [urls, setUrls] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [lightbox, setLightbox] = useState(null);
  const files = data.trade_attachments.filter((a) => a.trade_id === tradeId);

  useEffect(() => {
    if (!supabase) return undefined;
    let alive = true;
    (async () => {
      const next = {};
      for (const f of files) {
        const { data: signed } = await supabase.storage.from('trade-attachments')
          .createSignedUrl(f.storage_path, 3600);
        if (signed?.signedUrl) next[f.id] = signed.signedUrl;
      }
      if (alive) setUrls(next);
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files.map((f) => f.id).join(',')]);

  useEffect(() => {
    if (!lightbox) return undefined;
    const fn = (e) => { if (e.key === 'Escape') setLightbox(null); };
    window.addEventListener('keydown', fn);
    return () => window.removeEventListener('keydown', fn);
  }, [lightbox]);

  async function upload(fileList) {
    const chosen = [...fileList];
    if (!chosen.length || busy) return;
    if (!supabase) { setError('Attachments need a configured Supabase project (not available in demo mode).'); return; }
    setBusy(true); setError('');
    try {
      for (const file of chosen) {
        if (!ALLOWED.test(file.type)) throw new Error(`"${file.name}" is not supported. Use PNG, JPG, WebP, GIF or PDF.`);
        if (file.size > MAX_FILE) throw new Error(`"${file.name}" is larger than 10 MB.`);
        const safe = file.name.replace(/[^\w.\-]+/g, '_');
        const path = `${userId}/${tradeId}/${Date.now()}-${safe}`;
        const { error: upErr } = await supabase.storage.from('trade-attachments')
          .upload(path, file, { contentType: file.type, upsert: false });
        if (upErr) throw upErr;
        await db.insert('trade_attachments', {
          user_id: userId, trade_id: tradeId, storage_path: path, file_name: file.name,
          content_type: file.type, size_bytes: file.size, caption: null, label: null,
        });
      }
      await reload();
    } catch (err) { setError(friendlyError(err)); } finally { setBusy(false); }
  }

  async function remove(f) {
    setBusy(true); setError('');
    try {
      await supabase.storage.from('trade-attachments').remove([f.storage_path]);
      await db.remove('trade_attachments', f.id);
      await reload();
    } catch (err) { setError(friendlyError(err)); } finally { setBusy(false); }
  }

  return (
    <div>
      <SectionHead title="Screenshots & files" sub="PNG, JPG, WebP, GIF or PDF · up to 10 MB each · stored privately" />
      <ErrorBox message={error} />
      <label className="btn btn-ghost" style={{ cursor: 'pointer' }}>
        <Icon name="paperclip" size={15} /> {busy ? 'Uploading…' : 'Attach files'}
        <input type="file" multiple accept="image/png,image/jpeg,image/webp,image/gif,application/pdf"
          style={{ display: 'none' }} disabled={busy} onChange={(e) => { upload(e.target.files); e.target.value = ''; }} />
      </label>
      {!files.length && <p className="muted small" style={{ marginTop: 10 }}>No attachments yet.</p>}
      {!!files.length && (
        <div className="attach-grid" style={{ marginTop: 12 }}>
          {files.map((f) => (
            <div key={f.id}>
              {f.content_type?.startsWith('image/') && urls[f.id]
                ? <button type="button" onClick={() => setLightbox(f)} style={{ background: 'none', border: 'none', padding: 0, cursor: 'zoom-in', width: '100%' }}>
                    <img className="attach-thumb" src={urls[f.id]} alt={f.caption || f.file_name} /></button>
                : <div className="attach-thumb" style={{ display: 'grid', placeItems: 'center' }}><Icon name="file" size={26} /></div>}
              <p className="small" style={{ overflowWrap: 'anywhere' }}>{f.file_name}</p>
              <p className="muted small">{fmtBytes(f.size_bytes)}</p>
              <div className="row">
                {urls[f.id] && <a className="btn btn-ghost btn-sm" href={urls[f.id]} target="_blank" rel="noreferrer">Open</a>}
                <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => remove(f)}>Delete</button>
              </div>
            </div>
          ))}
        </div>
      )}
      {lightbox && createPortal(
        <div className="lightbox-backdrop" role="dialog" aria-modal="true" aria-label={lightbox.file_name}
          onClick={() => setLightbox(null)}
          style={{ position: 'fixed', inset: 0, display: 'grid', placeItems: 'center', padding: 18 }}>
          <figure style={{ margin: 0, maxWidth: 'min(1100px,100%)' }} onClick={(e) => e.stopPropagation()}>
            <img className="lightbox-img" src={urls[lightbox.id]} alt={lightbox.caption || lightbox.file_name}
              style={{ maxWidth: '100%', maxHeight: '82dvh', borderRadius: 8 }} />
            <figcaption className="row" style={{ marginTop: 10 }}>
              <span style={{ flex: 1 }}>{lightbox.file_name}</span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLightbox(null)}>Close (Esc)</button>
            </figcaption>
          </figure>
        </div>, document.body)}
    </div>
  );
}
