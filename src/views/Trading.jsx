import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Field, Empty, ConfirmDelete, CurrencySelect, SectionHead, Stat, toneOf, Icon, ErrorBox } from '../components/ui.jsx';
import { PageHead, FormModal, AddButton, RowActions, FxWarning, clean } from '../components/common.jsx';
import { BreakdownChart, MonthlyBars, TrendArea } from '../components/charts.jsx';
import { db, friendlyError } from '../lib/db.js';
import { supabase } from '../lib/supabase.js';
import {
  fmtMoney, fmtPct, fmtNum, fmtBytes, tradeAnalytics, toLocalInput, num, monthOf,
} from '../lib/money.js';

const SESSIONS = ['Sydney', 'Tokyo', 'London', 'New York', 'London/New York overlap', 'Other'];
const MAX_FILE = 10 * 1024 * 1024;
const ALLOWED = /^(image\/(png|jpe?g|webp|gif)|application\/pdf)$/;

export default function Trading({ ctx }) {
  const { data, base, rates, userId, reload } = ctx;
  const [modal, setModal] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [filter, setFilter] = useState('all');
  const analytics = useMemo(() => tradeAnalytics(data.trades, base, rates), [data, base, rates]);
  const trades = data.trades.filter((t) => filter === 'all' || t.status === filter);
  const monthly = useMemo(() => {
    const map = new Map();
    for (const t of data.trades.filter((x) => x.status === 'closed')) {
      const m = monthOf(String(t.closed_at || '').slice(0, 10));
      if (!m) continue;
      if (!map.has(m)) map.set(m, { month: m, net_pnl: 0, trades: 0 });
      const r = map.get(m);
      r.net_pnl += num(t.pnl); r.trades += 1;
    }
    return [...map.values()].sort((a, b) => a.month.localeCompare(b.month));
  }, [data]);

  return (
    <div>
      <PageHead title="Trading" sub={`Manual Forex journal · analytics in ${base} · no automated trading`}
        action={<AddButton label="Add trade" onClick={() => setModal({})} />} />
      <FxWarning missing={analytics.missing} />
      <div className="kpi-grid" style={{ marginBottom: 14 }}>
        <Stat label="Net PnL (closed)" value={fmtMoney(analytics.netPnl, base)} tone={toneOf(analytics.netPnl)} />
        <Stat label="Win rate" value={fmtPct(analytics.winRate)} sub={`${analytics.wins} wins · ${analytics.losses} losses · ${analytics.openCount} open`} />
        <Stat label="Profit factor" value={analytics.profitFactor === Infinity ? '∞' : fmtNum(analytics.profitFactor)} />
        <Stat label="Max drawdown" value={fmtMoney(analytics.maxDrawdown, base)} tone={analytics.maxDrawdown ? 'neg' : ''} />
        <Stat label="Average RR" value={analytics.avgRR === null ? '—' : `1 : ${fmtNum(analytics.avgRR)}`} />
        <Stat label="Avg win / loss" value={`${fmtMoney(analytics.avgWin, base)} / ${fmtMoney(analytics.avgLoss, base)}`} />
      </div>

      <div className="grid grid-2">
        <TrendArea rows={analytics.equityCurve.map((p) => ({ month: p.date.slice(0, 7), label: p.date, value: Math.round(p.equity * 100) / 100 }))}
          base={base} title="Equity curve" sub="Cumulative closed-trade PnL." plannedKey="value" actualKey="value" plannedName="Equity" actualName="Equity" />
        <MonthlyBars rows={monthly} base={base} title="Monthly PnL" />
      </div>
      <div className="grid grid-3" style={{ marginTop: 14 }}>
        <BreakdownChart title="By strategy" rows={analytics.byStrategy} base={base} />
        <BreakdownChart title="By instrument" rows={analytics.byInstrument} base={base} />
        <BreakdownChart title="By session" rows={analytics.bySession} base={base} />
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <SectionHead title="Trades" action={(
          <div className="tabs" style={{ margin: 0 }}>
            {['all', 'open', 'closed'].map((f) => (
              <button key={f} type="button" className={filter === f ? 'active' : ''} onClick={() => setFilter(f)}>{f}</button>
            ))}
          </div>
        )} />
        {!trades.length && <Empty title="No trades yet" hint="Record a position with entry, stop loss, take profit, risk and your notes." />}
        {!!trades.length && (
          <div className="table-wrap"><table>
            <thead><tr><th>Instrument</th><th>Direction</th><th>Status</th><th>Opened</th><th>Entry → Exit</th><th>Lot</th><th>Risk</th><th>PnL</th><th>Strategy / Session</th><th>Files</th><th aria-label="Actions" /></tr></thead>
            <tbody>{trades.map((t) => (
              <tr key={t.id}>
                <td><strong>{t.instrument}</strong></td>
                <td><span className={`badge ${t.direction === 'long' ? 'badge-open' : 'badge-closed'}`}>{t.direction}</span></td>
                <td><span className={`badge badge-${t.status === 'open' ? 'pending' : 'closed'}`}>{t.status}</span></td>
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
      </div>

      {modal && <TradeForm ctx={ctx} record={modal.record} close={() => setModal(null)} />}
      {deleting && <ConfirmDelete name={`${deleting.instrument} trade`} onCancel={() => setDeleting(null)}
        onConfirm={async () => {
          const files = data.trade_attachments.filter((a) => a.trade_id === deleting.id);
          if (files.length) await supabase.storage.from('trade-attachments').remove(files.map((f) => f.storage_path)).catch(() => {});
          await db.remove('trades', deleting.id);
          setDeleting(null); await reload();
        }} />}
    </div>
  );
}

function TradeForm({ ctx, record, close }) {
  const { data, base, userId, reload } = ctx;
  const [tradeId, setTradeId] = useState(record?.id || null);
  const initial = record ? {
    ...record,
    opened_at: toLocalInput(record.opened_at), closed_at: toLocalInput(record.closed_at),
  } : {
    instrument: '', direction: 'long', status: 'open', opened_at: toLocalInput(new Date().toISOString()),
    closed_at: '', entry_price: '', exit_price: '', stop_loss: '', take_profit: '', lot_size: '',
    risk_amount: '', risk_percent: '', pnl: '', currency: base, strategy: '', session: 'London',
    notes: '', emotion_before: '', emotion_during: '', emotion_after: '', mistakes: '', lessons: '',
  };
  const numeric = ['entry_price', 'exit_price', 'stop_loss', 'take_profit', 'lot_size', 'risk_amount', 'risk_percent', 'pnl'];
  return (
    <FormModal title={record ? 'Edit trade' : 'Add trade'} wide initial={initial} onClose={close}
      submitLabel={record ? 'Save trade' : 'Save trade'}
      onSubmit={async (v) => {
        const row = clean({ ...v, closed_at: v.status === 'closed' ? v.closed_at : null,
          pnl: v.status === 'closed' ? v.pnl : null }, numeric);
        const { id, created_at, updated_at, user_id, ...rest } = row;
        if (id) { await db.update('trades', id, rest); setTradeId(id); }
        else { const created = await db.insert('trades', { ...rest, user_id: userId }); setTradeId(created.id); }
        await reload();
        if (!record) throw new Error('__saved__'); // keep dialog open to attach files
      }}>
      {(v, set) => (
        <div className="stack">
          <div className="form-grid">
            <Field label="Instrument"><input required value={v.instrument} onChange={(e) => set('instrument', e.target.value)} placeholder="EURUSD, XAUUSD…" /></Field>
            <Field label="Direction"><select value={v.direction} onChange={(e) => set('direction', e.target.value)}>
              <option value="long">Long</option><option value="short">Short</option></select></Field>
            <Field label="Status"><select value={v.status} onChange={(e) => set('status', e.target.value)}>
              <option value="open">Open</option><option value="closed">Closed</option></select></Field>
            <Field label="Currency"><CurrencySelect value={v.currency || base} onChange={(c) => set('currency', c)} /></Field>
            <Field label="Opened at"><input type="datetime-local" required value={v.opened_at || ''} onChange={(e) => set('opened_at', e.target.value)} /></Field>
            {v.status === 'closed' && <Field label="Closed at"><input type="datetime-local" value={v.closed_at || ''} onChange={(e) => set('closed_at', e.target.value)} /></Field>}
            <Field label="Entry price"><input type="number" step="any" value={v.entry_price ?? ''} onChange={(e) => set('entry_price', e.target.value)} /></Field>
            <Field label="Exit price"><input type="number" step="any" value={v.exit_price ?? ''} onChange={(e) => set('exit_price', e.target.value)} /></Field>
            <Field label="Stop loss"><input type="number" step="any" value={v.stop_loss ?? ''} onChange={(e) => set('stop_loss', e.target.value)} /></Field>
            <Field label="Take profit"><input type="number" step="any" value={v.take_profit ?? ''} onChange={(e) => set('take_profit', e.target.value)} /></Field>
            <Field label="Lot size"><input type="number" step="any" value={v.lot_size ?? ''} onChange={(e) => set('lot_size', e.target.value)} /></Field>
            <Field label="Risk amount"><input type="number" step="any" value={v.risk_amount ?? ''} onChange={(e) => set('risk_amount', e.target.value)} /></Field>
            <Field label="Risk %"><input type="number" step="any" value={v.risk_percent ?? ''} onChange={(e) => set('risk_percent', e.target.value)} /></Field>
            {v.status === 'closed' && <Field label="PnL"><input type="number" step="any" value={v.pnl ?? ''} onChange={(e) => set('pnl', e.target.value)} /></Field>}
            <Field label="Strategy"><input value={v.strategy || ''} onChange={(e) => set('strategy', e.target.value)} /></Field>
            <Field label="Session"><select value={v.session || 'London'} onChange={(e) => set('session', e.target.value)}>
              {SESSIONS.map((s) => <option key={s} value={s}>{s}</option>)}</select></Field>
            <Field label="Emotion before"><input value={v.emotion_before || ''} onChange={(e) => set('emotion_before', e.target.value)} /></Field>
            <Field label="Emotion during"><input value={v.emotion_during || ''} onChange={(e) => set('emotion_during', e.target.value)} /></Field>
            <Field label="Emotion after"><input value={v.emotion_after || ''} onChange={(e) => set('emotion_after', e.target.value)} /></Field>
            <Field label="Notes" span><textarea value={v.notes || ''} onChange={(e) => set('notes', e.target.value)} /></Field>
            <Field label="Mistakes" span><textarea value={v.mistakes || ''} onChange={(e) => set('mistakes', e.target.value)} /></Field>
            <Field label="Lessons" span><textarea value={v.lessons || ''} onChange={(e) => set('lessons', e.target.value)} /></Field>
          </div>
          {tradeId
            ? <Attachments ctx={ctx} tradeId={tradeId} />
            : <p className="muted small">Save the trade first, then attach screenshots here (the dialog stays open).</p>}
          {tradeId && !record && <p className="alert alert-ok">Trade saved. Attach screenshots below, then close this dialog.</p>}
        </div>
      )}
    </FormModal>
  );
}

function Attachments({ ctx, tradeId }) {
  const { data, userId, reload } = ctx;
  const [urls, setUrls] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [lightbox, setLightbox] = useState(null);
  const files = data.trade_attachments.filter((a) => a.trade_id === tradeId);

  useEffect(() => {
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
