import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, apiBlob, apiUpload, asList, describeError, saveBlob } from '../api.js';
import { fmtBytes, fmtDateTime } from '../utils.js';
import { createPortal } from 'react-dom';
import { Icon, useBodyScrollLock, useDialogLayer } from './ui.jsx';

/* ------------------------------------------------------------------ *
 * Trade attachments (v5)
 * Contract: GET/POST /trades/{id}/attachments (multipart field `file`,
 * optional `caption`), PATCH/DELETE /trades/{id}/attachments/{attId},
 * GET .../download (inline; ?download=1 for attachment disposition).
 * The api adapter stores files in Supabase Storage; files are
 * owner-only, so thumbnails/lightbox fetch blobs through the signed-in
 * session and render via object URLs.
 * Limits: 20 files/trade, 15 MB/file, 100 MB total,
 * png/jpg/jpeg/webp/gif/pdf. Large images are downscaled client-side.
 * ------------------------------------------------------------------ */

export const MAX_FILES = 20;
export const MAX_FILE_BYTES = 15 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 100 * 1024 * 1024;
export const ACCEPT = '.png,.jpg,.jpeg,.webp,.gif,.pdf,image/png,image/jpeg,image/webp,image/gif,application/pdf';
export const CAPTION_LABELS = ['Before', 'Entry', 'Exit', 'Analysis'];
const EXT_OK = /\.(png|jpe?g|webp|gif|pdf)$/i;

export const isPdf = (a) =>
  (a?.content_type || a?.type || '').includes('pdf') || /\.pdf$/i.test(a?.filename || a?.name || '');
export const isImage = (a) =>
  (a?.content_type || a?.type || '').startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(a?.filename || a?.name || '');

const attUrl = (tradeId, attId, download) =>
  `/trades/${tradeId}/attachments/${attId}/download${download ? '?download=1' : ''}`;

/** Fetch an attachment as an object URL (revoked on unmount / change). */
export function useAttachmentUrl(tradeId, att, enabled = true) {
  const [url, setUrl] = useState(null);
  const attId = att?.id;
  useEffect(() => {
    if (!enabled || !tradeId || !attId || isPdf(att)) { setUrl(null); return undefined; }
    let objectUrl = null; let cancelled = false;
    apiBlob(attUrl(tradeId, attId), att.filename || 'attachment')
      .then(({ blob }) => { if (!cancelled) { objectUrl = URL.createObjectURL(blob); setUrl(objectUrl); } })
      .catch(() => { if (!cancelled) setUrl(null); });
    return () => { cancelled = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tradeId, attId, enabled]);
  return url;
}

export async function downloadAttachment(tradeId, att) {
  const { blob, filename } = await apiBlob(attUrl(tradeId, att.id, true), att.filename || 'attachment');
  saveBlob(blob, filename || att.filename || 'attachment');
}

/* ---------------- client-side downscale ---------------- */

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That image could not be read.')); };
    img.src = url;
  });
}

function hasTransparency(ctx, w, h) {
  try {
    const step = Math.max(1, Math.floor(Math.min(w, h) / 40));
    const data = ctx.getImageData(0, 0, w, h).data;
    for (let y = 0; y < h; y += step) {
      for (let x = 0; x < w; x += step) {
        if (data[(y * w + x) * 4 + 3] < 250) return true;
      }
    }
  } catch { /* tainted/oversized canvas — assume opaque */ }
  return false;
}

/**
 * Downscale images whose longest side exceeds 2560px or that exceed
 * 2.5 MB: resize to max 2560px, JPEG quality 0.85. PNGs with real
 * transparency (or small PNGs, which are left untouched) stay PNG.
 * GIFs are left alone so animation survives. Returns {file, resized}.
 */
export async function prepareFile(file) {
  const type = file.type || '';
  if (!type.startsWith('image/') || type === 'image/gif') return { file, resized: false };
  let img;
  try { img = await loadImage(file); } catch { return { file, resized: false }; }
  const longest = Math.max(img.naturalWidth, img.naturalHeight);
  if (longest <= 2560 && file.size <= 2.5 * 1024 * 1024) return { file, resized: false };
  const scale = Math.min(1, 2560 / longest);
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);
  const keepPng = type === 'image/png' && hasTransparency(ctx, w, h);
  const outType = keepPng ? 'image/png' : 'image/jpeg';
  const blob = await new Promise((res) => canvas.toBlob(res, outType, 0.85));
  if (!blob || blob.size >= file.size) return { file, resized: false };
  const base = file.name.replace(/\.[^.]+$/, '') || 'screenshot';
  const out = new File([blob], `${base}.${keepPng ? 'png' : 'jpg'}`, { type: outType });
  return { file: out, resized: true, originalSize: file.size };
}

/** Validate one prepared file; returns a friendly error string or null. */
export function validateFile(file) {
  if (!EXT_OK.test(file.name) && !/^(image\/(png|jpeg|webp|gif)|application\/pdf)$/.test(file.type || '')) {
    return 'Only PNG, JPG, WebP, GIF or PDF files can be attached.';
  }
  if (file.size > MAX_FILE_BYTES) {
    return `File too large (${fmtBytes(file.size)}). Max 15 MB per file — please choose a smaller file.`;
  }
  if (file.size === 0) return 'That file is empty.';
  return null;
}

let queueSeq = 0;
export async function makeQueueItem(rawFile) {
  const { file, resized, originalSize } = await prepareFile(rawFile);
  queueSeq += 1;
  return {
    key: `q${queueSeq}-${Date.now()}`,
    file,
    captionChoice: '',
    customCaption: '',
    previewUrl: isImage(file) ? URL.createObjectURL(file) : null,
    status: 'queued', // queued | uploading | error
    progress: 0,
    error: validateFile(file),
    resized,
    originalSize,
  };
}
export const captionOf = (item) =>
  (item.captionChoice === 'custom' ? item.customCaption.trim() : item.captionChoice) || '';

/** Upload one queue item with progress. Throws a friendly Error. */
export async function uploadQueueItem(tradeId, item, onProgress) {
  const fd = new FormData();
  fd.append('file', item.file);
  const caption = captionOf(item);
  if (caption) fd.append('caption', caption);
  return apiUpload(`/trades/${tradeId}/attachments`, fd, onProgress);
}

/** Upload the waiting files of a trade that was just saved. Uploaded
    files leave the queue; returns how many could not be uploaded. */
export async function uploadQueue(tradeId, queue, setQueue) {
  let failed = 0;
  for (const q of queue.filter((x) => x.status !== 'uploading')) {
    const patch = (change) => setQueue((list) => list.map((x) => (x.key === q.key ? { ...x, ...change } : x)));
    const invalid = validateFile(q.file);
    if (invalid) {
      failed += 1;
      patch({ status: 'error', error: invalid });
      continue;
    }
    patch({ status: 'uploading', progress: 0, error: null });
    try {
      await uploadQueueItem(tradeId, q, (progress) => patch({ progress })); // eslint-disable-line no-await-in-loop
      setQueue((list) => list.filter((x) => x.key !== q.key));
      if (q.previewUrl) URL.revokeObjectURL(q.previewUrl);
    } catch (e) {
      failed += 1;
      patch({ status: 'error', progress: 0, error: describeError(e) });
    }
  }
  return failed;
}

/* ---------------- caption picker ---------------- */

function CaptionPicker({ choice, custom, onChange, disabled }) {
  return (
    <>
      <select value={choice} disabled={disabled} aria-label="Caption label"
        onChange={(e) => onChange({ choice: e.target.value, custom })}>
        <option value="">No label</option>
        {CAPTION_LABELS.map((l) => <option key={l} value={l}>{l}</option>)}
        <option value="custom">Custom caption…</option>
      </select>
      {choice === 'custom' && (
        <input value={custom} disabled={disabled} placeholder="Caption" maxLength={200}
          aria-label="Custom caption"
          onChange={(e) => onChange({ choice, custom: e.target.value })} />
      )}
    </>
  );
}
const choiceForCaption = (caption) => {
  if (!caption) return { choice: '', custom: '' };
  if (CAPTION_LABELS.includes(caption)) return { choice: caption, custom: '' };
  return { choice: 'custom', custom: caption };
};

/* ---------------- thumbnails / tiles ---------------- */

function AttachmentThumb({ tradeId, att, onOpen }) {
  const url = useAttachmentUrl(tradeId, att);
  const [imgError, setImgError] = useState(false);
  if (isPdf(att)) {
    return (
      <button type="button" className="attach-thumb-btn" onClick={onOpen}
        aria-label={`Open PDF ${att.filename || ''}`}>
        <span className="attach-pdf"><Icon name="file" size={18} />PDF</span>
      </button>
    );
  }
  return (
    <button type="button" className="attach-thumb-btn" onClick={onOpen}
      aria-label={`Open ${att.filename || 'attachment'}`}>
      {url && !imgError
        ? <img className="attach-thumb" src={url} alt={att.caption || att.filename || 'Trade attachment'}
            loading="lazy" onError={() => setImgError(true)} />
        : <span className="attach-file"><Icon name="image" size={18} /></span>}
    </button>
  );
}

/** Compact strip for the trade list: up to 3 thumbnails + count badge. */
export function AttachmentStrip({ trade, onOpen }) {
  const atts = Array.isArray(trade.attachments) ? trade.attachments : [];
  const count = trade.attachment_count ?? atts.length;
  if (!count) return <span className="muted small">—</span>;
  return (
    <span className="attach-strip">
      {atts.slice(0, 3).map((a) => (
        <StripThumb key={a.id} tradeId={trade.id} att={a} onOpen={() => onOpen(trade, a.id)} />
      ))}
      <button type="button" className="attach-count" onClick={() => onOpen(trade)}
        aria-label={`${count} attachment${count === 1 ? '' : 's'} — open gallery`}
        title={`${count} attachment${count === 1 ? '' : 's'} — open gallery`}>
        <Icon name="paperclip" size={16} />{count}
      </button>
    </span>
  );
}
function StripThumb({ tradeId, att, onOpen }) {
  const url = useAttachmentUrl(tradeId, att);
  if (isPdf(att) || !url) {
    return (
      <button type="button" className="attach-count" onClick={onOpen}
        aria-label={`Open ${att.filename || 'attachment'}`} title={att.filename || 'PDF attachment'}>
        <Icon name="file" size={16} />{isPdf(att) ? 'PDF' : '…'}
      </button>
    );
  }
  return (
    <button type="button" className="attach-thumb-btn attach-strip-thumb-btn" onClick={onOpen}
      aria-label={`Open ${att.caption || att.filename || 'attachment'}`}
      title={att.caption || att.filename || ''}>
      <img className="thumb" src={url} alt="" loading="lazy" decoding="async" />
    </button>
  );
}

/* ---------------- lightbox ---------------- */

export function AttachmentLightbox({ tradeId, items, index, onIndex, onClose, onDelete }) {
  useBodyScrollLock();
  const isTop = useDialogLayer();
  const att = items[index];
  const url = useAttachmentUrl(tradeId, att, Boolean(att) && !isPdf(att));
  const [pdfUrl, setPdfUrl] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [imgError, setImgError] = useState(false);
  useEffect(() => { setConfirmingDelete(false); setImgError(false); }, [index, att?.id]);

  useEffect(() => {
    setError(''); setPdfUrl(null);
    if (!att || !isPdf(att)) return undefined;
    let objectUrl = null; let cancelled = false;
    apiBlob(attUrl(tradeId, att.id), att.filename || 'attachment.pdf')
      .then(({ blob }) => { if (!cancelled) { objectUrl = URL.createObjectURL(blob); setPdfUrl(objectUrl); } })
      .catch((e) => { if (!cancelled) setError(describeError(e)); });
    return () => { cancelled = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [tradeId, att]);

  useEffect(() => {
    const fn = (e) => {
      if (!isTop()) return;
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight' && index < items.length - 1) onIndex(index + 1);
      if (e.key === 'ArrowLeft' && index > 0) onIndex(index - 1);
    };
    window.addEventListener('keydown', fn);
    return () => window.removeEventListener('keydown', fn);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, items.length, onClose, onIndex]);

  if (!att) return null;
  return createPortal(
    <div className="lightbox-backdrop" role="dialog" aria-modal="true" aria-label="Attachment viewer"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="lightbox-head lightbox-head-actions">
        <div className="lightbox-title">
          <strong title={att.filename}>{att.filename || 'Attachment'}</strong>
          <span className="muted small">
            {att.caption ? `${att.caption} · ` : ''}{fmtBytes(att.size_bytes)}
            {att.created_at ? ` · ${fmtDateTime(att.created_at)}` : ''}
            {items.length > 1 ? ` · ${index + 1} of ${items.length}` : ''}
          </span>
        </div>
        <span className="lightbox-actions">
        <button type="button" className="btn btn-ghost btn-sm lightbox-action-btn" disabled={busy}
          onClick={async () => { setBusy(true); try { await downloadAttachment(tradeId, att); } catch (e) { setError(describeError(e)); } finally { setBusy(false); } }}>
          <Icon name="download" size={16} />Download
        </button>
        {onDelete && !confirmingDelete && (
          <button type="button" className="btn btn-danger btn-sm" disabled={busy}
            onClick={() => setConfirmingDelete(true)}>
            <Icon name="trash" size={16} />Delete
          </button>
        )}
        {onDelete && confirmingDelete && (
          <>
            <span className="small" role="alert">Delete this file permanently?</span>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy}
              onClick={() => setConfirmingDelete(false)}>Keep file</button>
            <button type="button" className="btn btn-danger btn-sm" disabled={busy}
              onClick={async () => {
                setBusy(true);
                try { await onDelete(att); }
                catch (e) { setError(describeError(e)); setConfirmingDelete(false); }
                finally { setBusy(false); }
              }}>
              {busy ? 'Deleting…' : 'Yes, delete'}
            </button>
          </>
        )}
        <button type="button" className="icon-btn lightbox-action-btn lightbox-close-btn" onClick={onClose} aria-label="Close viewer">
          <Icon name="x" size={18} />
        </button>
        </span>
      </div>
      {error && <div className="alert alert-error" role="alert" style={{ maxWidth: 1100, margin: '12px auto 0', width: '100%' }}>{error}</div>}
      <div className="lightbox-stage lightbox-stage-reserved" aria-busy={!url && !pdfUrl && !imgError && !error || undefined}>
        <button type="button" className="lightbox-nav" aria-label="Previous attachment"
          disabled={index <= 0} onClick={() => onIndex(index - 1)}><Icon name="chevronLeft" size={18} /></button>
        {isPdf(att)
          ? (pdfUrl
            ? <iframe className="lightbox-pdf lightbox-media-reserved" src={pdfUrl} title={att.filename || 'PDF attachment'} />
            : <p className="muted lightbox-loading" role="status">Loading PDF…</p>)
          : (url && !imgError
            ? <img className="lightbox-img lightbox-media-reserved" src={url} alt={att.caption || att.filename || 'Trade attachment'}
                onError={() => setImgError(true)} />
            : imgError
              ? <p className="muted lightbox-error">This image could not be loaded. Try Download above, or close and reopen the viewer.</p>
              : <p className="muted lightbox-loading" role="status">Loading image…</p>)}
        <button type="button" className="lightbox-nav" aria-label="Next attachment"
          disabled={index >= items.length - 1} onClick={() => onIndex(index + 1)}><Icon name="chevronRight" size={18} /></button>
      </div>
      {att.caption && <div className="lightbox-foot"><span className="attach-caption">{att.caption}</span></div>}
    </div>,
    document.body,
  );
}

/* ---------------- main panel (add / edit trade) ---------------- */

/**
 * tradeId null  -> new trade: files queue locally, parent uploads after
 *                  the trade is created (queue state lives in parent).
 * tradeId set   -> existing trade: gallery loads from the API and new
 *                  files upload immediately, one by one, with progress.
 */
export function AttachmentsPanel({ tradeId, queue, setQueue, onChanged }) {
  const [existing, setExisting] = useState([]);
  const [loading, setLoading] = useState(Boolean(tradeId));
  const [error, setError] = useState('');
  const [drag, setDrag] = useState(false);
  const [lightbox, setLightbox] = useState(null); // index into existing
  const [captionEdits, setCaptionEdits] = useState({});
  const [adding, setAdding] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [busyAttId, setBusyAttId] = useState(null);
  const inputRef = useRef(null);
  // Revoke queued preview object URLs when the panel goes away
  // (e.g. the trade form is cancelled with files still queued).
  const queueRef = useRef(queue);
  queueRef.current = queue;
  useEffect(() => () => {
    queueRef.current.forEach((q) => { if (q.previewUrl) URL.revokeObjectURL(q.previewUrl); });
  }, []);

  const load = useCallback(async () => {
    if (!tradeId) { setExisting([]); return; }
    setLoading(true);
    try {
      const data = await api(`/trades/${tradeId}/attachments`);
      setExisting(asList(data));
      setError('');
    } catch (e) { setError(describeError(e)); } finally { setLoading(false); }
  }, [tradeId]);
  useEffect(() => { load(); }, [load]);

  const totalBytes = existing.reduce((n, a) => n + Number(a.size_bytes || 0), 0)
    + queue.reduce((n, q) => n + q.file.size, 0);
  const totalCount = existing.length + queue.length;

  const patchQueue = (key, patch) =>
    setQueue((list) => list.map((q) => (q.key === key ? { ...q, ...patch } : q)));

  const uploadOne = useCallback(async (item) => {
    if (!tradeId || item.error) return false;
    patchQueue(item.key, { status: 'uploading', progress: 0, error: null });
    try {
      await uploadQueueItem(tradeId, item, (pct) => patchQueue(item.key, { progress: pct }));
      setQueue((list) => list.filter((q) => q.key !== item.key));
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      await load();
      onChanged?.();
      return true;
    } catch (e) {
      patchQueue(item.key, { status: 'error', error: describeError(e), progress: 0 });
      return false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tradeId, load]);

  async function addFiles(fileList) {
    const files = [...(fileList || [])];
    if (!files.length || adding) return;
    setAdding(true);
    try {
      await addFilesInner(files);
    } finally {
      setAdding(false);
    }
  }

  async function addFilesInner(files) {
    setError('');
    const room = MAX_FILES - totalCount;
    if (room <= 0) { setError(`This trade already has the maximum of ${MAX_FILES} attachments.`); return; }
    const accepted = files.slice(0, room);
    if (files.length > room) {
      setError(`Only ${room} more file${room === 1 ? '' : 's'} can be added (max ${MAX_FILES} per trade); the rest were skipped.`);
    }
    const items = [];
    for (const f of accepted) items.push(await makeQueueItem(f));
    let running = totalBytes;
    for (const item of items) {
      if (!item.error && running + item.file.size > MAX_TOTAL_BYTES) {
        item.error = 'This trade would exceed the 100 MB total attachment limit.';
      } else if (!item.error) running += item.file.size;
    }
    setQueue((list) => [...list, ...items]);
    if (tradeId) {
      // Edit flow: upload immediately, sequentially, so progress and
      // per-file errors stay clear. Caption can be edited afterwards.
      for (const item of items) {
        if (!item.error) await uploadOne(item); // eslint-disable-line no-await-in-loop
      }
    }
  }

  // A chart screenshot from the clipboard (Ctrl+V / ⌘V). An open dialog
  // takes it before a panel behind it.
  const panelRef = useRef(null);
  const addFilesRef = useRef(addFiles);
  addFilesRef.current = addFiles;
  useEffect(() => {
    const onPaste = (e) => {
      const files = [...(e.clipboardData?.files || [])];
      // Text with a picture of it (Word, Excel) stays a text paste.
      if (!files.length || !panelRef.current || e.clipboardData.getData('text/plain')) return;
      const dialog = [...document.querySelectorAll('[role="dialog"]')].pop();
      if (dialog && !dialog.contains(panelRef.current)) return;
      e.preventDefault();
      addFilesRef.current(files);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, []);

  async function removeExisting(att) {
    setBusyAttId(att.id);
    try {
      await api(`/trades/${tradeId}/attachments/${att.id}`, { method: 'DELETE' });
      setExisting((list) => list.filter((a) => a.id !== att.id));
      setLightbox(null);
      setConfirmDeleteId(null);
      onChanged?.();
    } finally {
      setBusyAttId(null);
    }
  }

  async function saveCaption(att) {
    const edit = captionEdits[att.id];
    if (!edit || busyAttId === att.id) return;
    setBusyAttId(att.id);
    const caption = edit.choice === 'custom' ? edit.custom.trim() : edit.choice;
    try {
      const updated = await api(`/trades/${tradeId}/attachments/${att.id}`, {
        method: 'PATCH', body: { caption: caption || null },
      });
      setExisting((list) => list.map((a) => (a.id === att.id ? { ...a, ...(updated || {}), caption } : a)));
      setCaptionEdits((m) => { const next = { ...m }; delete next[att.id]; return next; });
      onChanged?.();
    } catch (e) { setError(describeError(e)); } finally { setBusyAttId(null); }
  }

  return (
    <div className="attach-panel" ref={panelRef}>
      <div className="attach-panel-head">
        <div style={{ minWidth: 0, flex: 1 }}>
          <h4>Attachments{totalCount ? ` (${totalCount} of ${MAX_FILES})` : ''}</h4>
          <p className="attach-hint">
            Chart screenshots and documents for this trade. Large photos are resized to max
            2560px to save storage. Max 15 MB per file, 20 files per trade.
            {tradeId
              ? ' Files upload immediately; captions can be changed afterwards.'
              : ' Files upload after the trade is saved.'}
          </p>
        </div>
        {totalBytes > 0 && <span className="muted small">{fmtBytes(totalBytes)} of 100 MB</span>}
      </div>

      {error && <div className="alert alert-error" role="alert">{error}</div>}

      <div className={`drop-zone ${drag ? 'is-drag' : ''}`} role="button" tabIndex={0}
        aria-label="Add attachment files" aria-disabled={adding || undefined}
        onClick={() => { if (!adding) inputRef.current?.click(); }}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inputRef.current?.click(); } }}
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); addFiles(e.dataTransfer.files); }}>
        <strong><Icon name="paperclip" size={16} /> {adding ? 'Preparing files…' : 'Drop files here or click to choose'}</strong>
        <span className="small">PNG, JPG, WebP, GIF or PDF — select several at once</span>
        <span className="small attach-paste">You can also paste a screenshot with Ctrl+V.</span>
        <input ref={inputRef} type="file" multiple accept={ACCEPT}
          onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
      </div>

      {loading && <p className="muted small" style={{ marginTop: 12 }}>Loading attachments…</p>}

      {existing.length > 0 && (
        <div className="attach-grid">
          {existing.map((att, i) => {
            const edit = captionEdits[att.id] || choiceForCaption(att.caption);
            const dirty = Boolean(captionEdits[att.id]);
            return (
              <div className="attach-tile" key={att.id}>
                <AttachmentThumb tradeId={tradeId} att={att} onOpen={() => setLightbox(i)} />
                <div className="attach-meta">
                  <span className="attach-name" title={att.filename}>{att.filename || 'Attachment'}</span>
                  <span className="attach-size">{fmtBytes(att.size_bytes)}{att.created_at ? ` · ${fmtDateTime(att.created_at)}` : ''}</span>
                  <CaptionPicker choice={edit.choice} custom={edit.custom}
                    onChange={(v) => setCaptionEdits((m) => ({ ...m, [att.id]: v }))} />
                  <div className="attach-actions attach-actions-row">
                    {dirty && (
                      <button type="button" className="btn btn-gold" disabled={busyAttId === att.id}
                        onClick={() => saveCaption(att)}>
                        {busyAttId === att.id ? 'Saving…' : 'Save caption'}
                      </button>
                    )}
                    <button type="button" className="btn" disabled={busyAttId === att.id}
                      onClick={async () => {
                        setBusyAttId(att.id);
                        try { await downloadAttachment(tradeId, att); }
                        catch (e) { setError(describeError(e)); }
                        finally { setBusyAttId(null); }
                      }}>Download</button>
                    {confirmDeleteId === att.id ? (
                      <>
                        <button type="button" className="btn btn-ghost" disabled={busyAttId === att.id}
                          onClick={() => setConfirmDeleteId(null)}>Keep</button>
                        <button type="button" className="btn btn-danger" disabled={busyAttId === att.id}
                          onClick={() => removeExisting(att).catch((e) => setError(describeError(e)))}>
                          {busyAttId === att.id ? 'Deleting…' : 'Confirm delete'}
                        </button>
                      </>
                    ) : (
                      <button type="button" className="btn btn-danger" disabled={busyAttId === att.id}
                        onClick={() => setConfirmDeleteId(att.id)}>Delete</button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {queue.length > 0 && (
        <div className="attach-grid" aria-label="Files waiting to upload">
          {queue.map((item) => (
            <div className="attach-tile" key={item.key}>
              {item.previewUrl
                ? <img className="attach-thumb" src={item.previewUrl} alt={item.file.name} loading="lazy" decoding="async" />
                : <span className={isPdf(item.file) ? 'attach-pdf' : 'attach-file'}>
                    <Icon name="file" size={18} />{isPdf(item.file) ? 'PDF' : ''}
                  </span>}
              <div className="attach-meta">
                <span className="attach-name" title={item.file.name}>{item.file.name}</span>
                <span className="attach-size">
                  {fmtBytes(item.file.size)}
                  {item.resized ? ` · resized from ${fmtBytes(item.originalSize)}` : ''}
                  {item.status === 'uploading' ? ` · uploading ${item.progress}%` : ''}
                </span>
                {item.status === 'uploading' && (
                  <div className="attach-progress" role="progressbar" aria-valuenow={item.progress}
                    aria-valuemin="0" aria-valuemax="100"><div style={{ width: `${item.progress}%` }} /></div>
                )}
                <CaptionPicker choice={item.captionChoice} custom={item.customCaption}
                  disabled={item.status === 'uploading'}
                  onChange={({ choice, custom }) => patchQueue(item.key, { captionChoice: choice, customCaption: custom })} />
                {item.error && <p className="attach-error" role="alert">{item.error}</p>}
                <div className="attach-actions attach-actions-row">
                  {item.status === 'error' && tradeId && (
                    <button type="button" className="btn btn-gold"
                      onClick={() => {
                        const v = validateFile(item.file);
                        if (v) patchQueue(item.key, { error: v });
                        else uploadOne({ ...item, error: null });
                      }}>
                      Retry upload
                    </button>
                  )}
                  <button type="button" className="btn btn-ghost" disabled={item.status === 'uploading'}
                    onClick={() => {
                      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
                      setQueue((list) => list.filter((q) => q.key !== item.key));
                    }}>
                    Remove
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {lightbox !== null && existing[lightbox] && (
        <AttachmentLightbox tradeId={tradeId} items={existing} index={lightbox}
          onIndex={setLightbox} onClose={() => setLightbox(null)} onDelete={removeExisting} />
      )}
    </div>
  );
}
