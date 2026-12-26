import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api, describeError } from '../api.js';
import {
  COLOR_SWATCHES, DIRECTIONS, ICON_CHOICES, categoriesOf, defaultDirection, directionLabel,
  legacyTypeOf, loadHierarchy, normalizeDirection, sortSubtypes, subtypesOf, typeColor, typeKeyOf,
} from '../financeTypes.js';
import { countLabel } from '../utils.js';
import { Empty, ErrorBox, Field, Icon, Loading, Modal, useNotice } from './ui.jsx';
import { presetText } from '../lib/userText.js';

/**
 * Types & Subtypes manager: Type → Subtype → Category.
 * Used in Settings (primary home, as requested) and in the Finance Types tab.
 * CRUD against /finance/types, /finance/subtypes and /categories.
 */
/* Canonical system type/subtype names translate (Income → درآمد);
 * anything the user named themselves must not — a category called
 * "Settings" or "Delete" is user content, not UI text. */
const SYSTEM_NAMES = new Set([
  'Income', 'Expenses', 'Saving', 'Debt', 'Transfer', 'Fixed',
  'Variable', 'Needed', 'Wanted', 'Debt I Owe', 'Debt Owed To Me',
  'Internal Transfer',
]);
const userNameProps = (name) => (SYSTEM_NAMES.has(name)
  ? {} : { 'data-no-translate': '' });

export default function TypesManager({ onChanged, compact = false }) {
  const [hierarchy, setHierarchy] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useNotice();
  const [showArchived, setShowArchived] = useState(false);
  const [editing, setEditing] = useState(null); // {kind:'type'|'subtype'|'category', item, presetTypeId, presetSubtypeId}
  const [deleting, setDeleting] = useState(null); // {kind, item, label}
  const [busyId, setBusyId] = useState('');
  const [collapsedTypes, setCollapsedTypes] = useState(() => new Set());
  const toggleType = (id) => setCollapsedTypes((prev) => {
    const next = new Set(prev);
    if (next.has(String(id))) next.delete(String(id)); else next.add(String(id));
    return next;
  });
  const [deleteError, setDeleteError] = useState('');

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const h = await loadHierarchy();
      if (h.synthetic) {
        setError('Your types could not be loaded yet, so the standard structure is shown read-only. Reload the page to try again.');
      }
      setHierarchy(h);
    } catch (e) { setError(describeError(e)); } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const refresh = useCallback(async (message) => {
    setEditing(null); setDeleting(null);
    await load();
    await onChanged?.();
    if (message) setNotice(message);
  }, [load, onChanged]);

  const visible = (item) => showArchived || !item.archived;
  const types = useMemo(() => (hierarchy?.types || []).filter(visible), [hierarchy, showArchived]); // eslint-disable-line react-hooks/exhaustive-deps
  const archivedCount = useMemo(() => {
    if (!hierarchy) return 0;
    return [...hierarchy.types, ...hierarchy.subtypes, ...hierarchy.categories].filter((x) => x.archived).length;
  }, [hierarchy]);

  async function toggleArchive(kind, item) {
    setBusyId(`${kind}-${item.id}`); setError(''); setNotice('');
    try {
      if (kind === 'category') {
        await api(`/categories/${item.id}`, {
          method: 'PUT',
          body: {
            name: item.name, type: item.type || 'expense', subtype_id: item.subtype_id ?? null,
            parent_id: item.parent_id ?? null, color: item.color || '#00cdc6', icon: item.icon || '',
            archived: !item.archived,
          },
        });
      } else {
        await api(`/finance/${kind === 'type' ? 'types' : 'subtypes'}/${item.id}`, {
          method: 'PATCH', body: { archived: !item.archived },
        });
      }
      await refresh(`${presetText(item.name)} ${item.archived ? 'restored' : 'archived'}.`);
    } catch (e) { setError(describeError(e)); } finally { setBusyId(''); }
  }

  async function doDelete() {
    const { kind, item } = deleting;
    setBusyId(`delete-${item.id}`); setDeleteError('');
    const previous = hierarchy;
    // Optimistic removal; restored below if the server refuses.
    setHierarchy((h) => {
      if (!h) return h;
      if (kind === 'category') return { ...h, categories: h.categories.filter((c) => String(c.id) !== String(item.id)) };
      if (kind === 'subtype') return { ...h, subtypes: h.subtypes.filter((s) => String(s.id) !== String(item.id)) };
      const subIds = new Set(h.subtypes.filter((s) => String(s.type_id) === String(item.id)).map((s) => String(s.id)));
      return {
        ...h,
        types: h.types.filter((t) => String(t.id) !== String(item.id)),
        subtypes: h.subtypes.filter((s) => !subIds.has(String(s.id))),
        categories: h.categories.filter((c) => !subIds.has(String(c.subtype_id))),
      };
    });
    try {
      const path = kind === 'category' ? `/categories/${item.id}` : `/finance/${kind === 'type' ? 'types' : 'subtypes'}/${item.id}`;
      await api(path, { method: 'DELETE' });
      await refresh(`${presetText(item.name)} deleted.`);
    } catch (e) {
      setHierarchy(previous);
      // The server refuses while children/transactions still use it —
      // keep the dialog open and show its words inside it.
      setDeleteError(describeError(e));
    } finally { setBusyId(''); }
  }

  const actions = (kind, item, label) => (
    <span className="type-actions">
      <button className="btn btn-ghost btn-sm" disabled={busyId === `${kind}-${item.id}` || hierarchy?.synthetic}
        onClick={() => toggleArchive(kind, item)} title={item.archived ? `Restore ${label}` : `Archive ${label}`}>
        <Icon name="archive" size={16} />{item.archived ? 'Restore' : 'Archive'}
      </button>
      <button className="btn btn-ghost btn-sm" disabled={hierarchy?.synthetic}
        onClick={() => setEditing({ kind, item })}>Edit</button>
      <button className="btn btn-ghost btn-sm" disabled={hierarchy?.synthetic}
        onClick={() => { setDeleteError(''); setDeleting({ kind, item, label }); }}>Delete</button>
    </span>
  );

  if (loading && !hierarchy) return <div className="card"><Loading label="Loading types…" /></div>;

  return (
    <div>
      <div className="row" style={{ marginBottom: 16 }}>
        <p className="muted small" style={{ flex: '1 1 320px', lineHeight: 1.55 }}>
          Every transaction is filed as <strong style={{ color: 'var(--text)' }}>Type → Subtype → Category</strong>,
          with a direction: <span className="pos"><strong>Receive (+)</strong></span> or{' '}
          <span className="neg"><strong>Payment (−)</strong></span>. Saving and Debt movements are reported
          separately — never as income or expenses — and transfers are never double-counted.
        </p>
        <label className="check-row">
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
          Show archived{archivedCount ? ` (${archivedCount})` : ''}
        </label>
        <button className="btn btn-ghost btn-sm"
          onClick={() => setCollapsedTypes(new Set(types.map((t) => String(t.id))))}>
          Collapse all
        </button>
        <button className="btn btn-ghost btn-sm" onClick={() => setCollapsedTypes(new Set())}>
          Expand all
        </button>
        <button className="btn btn-gold btn-sm" disabled={hierarchy?.synthetic}
          onClick={() => setEditing({ kind: 'type', item: null })}>
          <Icon name="plus" size={16} />Add type
        </button>
      </div>

      <ErrorBox message={error} onRetry={load} />
      {notice && <div className="alert alert-ok" role="status">{notice}</div>}

      {!types.length ? (
        <div className="card"><Empty title="No types yet"
          hint="Add a type (for example Income), then subtypes and categories under it." /></div>
      ) : (
        <div className={compact ? 'stack' : 'grid grid-2'}>
          {types.map((type) => {
            const subs = subtypesOf(hierarchy, type.id).filter(visible);
            const unassigned = categoriesOf(hierarchy, type, null)
              .filter((c) => c.subtype_id == null && visible(c));
            const allSubs = subtypesOf(hierarchy, type.id);
            const archivedSubs = allSubs.filter((s) => s.archived).length;
            const allCats = categoriesOf(hierarchy, type, null);
            const catCount = allCats.filter(visible).length;
            const archivedCats = allCats.filter((c) => c.archived).length;
            return (
              <div className={`card type-card ${type.archived ? 'is-archived' : ''}`} key={type.id}>
                <div className="row" style={{ alignItems: 'flex-start' }}>
                  <span className="cat-icon" style={{ background: typeColor(type) }} aria-hidden="true">
                    {type.icon || type.name?.trim()?.[0]?.toUpperCase() || '?'}
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <strong style={{ fontSize: '1rem' }} {...userNameProps(type.name)}>{type.name}</strong>
                    <div className="row" style={{ gap: 8, marginTop: 4 }}>
                      <span className="badge">{countLabel(subs.length, 'subtype')}{archivedSubs ? ` (${archivedSubs} archived)` : ''}</span>
                      <span className="badge">{countLabel(catCount, 'category', 'categories')}{archivedCats ? ` (${archivedCats} archived)` : ''}</span>
                      {type.archived && <span className="badge badge-archived">archived</span>}
                    </div>
                  </div>
                  <span className="spacer" />
                  <button type="button" className="btn btn-ghost btn-sm type-collapse-btn"
                    aria-expanded={!collapsedTypes.has(String(type.id))}
                    onClick={() => toggleType(type.id)}>
                    <Icon name={collapsedTypes.has(String(type.id)) ? 'chevronDown' : 'chevronUp'} size={16} />
                    {collapsedTypes.has(String(type.id)) ? 'Show subtypes' : 'Hide subtypes'}
                  </button>
                  {actions('type', type, 'type')}
                </div>

                <div className="type-tree" hidden={collapsedTypes.has(String(type.id))}>
                  {subs.map((sub) => {
                    const cats = categoriesOf(hierarchy, type, sub).filter(visible);
                    const dir = defaultDirection(type, sub);
                    return (
                      <div className={`subtype-block ${sub.archived ? 'is-archived' : ''}`} key={sub.id}>
                        <div className="row" style={{ alignItems: 'flex-start' }}>
                          <span className="cat-icon cat-icon-sm"
                            style={{ background: sub.color || typeColor(type) }} aria-hidden="true">
                            {sub.icon || sub.name?.trim()?.[0]?.toUpperCase() || '?'}
                          </span>
                          <div style={{ minWidth: 0 }}>
                            <strong {...userNameProps(sub.name)}>{sub.name}</strong>
                            <div className="row" style={{ gap: 8, marginTop: 4 }}>
                              <span className={`badge ${dir === 'receive' ? 'badge-receive' : 'badge-payment'}`}>
                                {directionLabel(dir)} by default
                              </span>
                              {sub.archived && <span className="badge badge-archived">archived</span>}
                            </div>
                          </div>
                          <span className="spacer" />
                          {actions('subtype', sub, 'subtype')}
                        </div>
                        {cats.length ? cats.map((c) => (
                          <div className={`cat-row is-sub ${c.archived ? 'is-archived' : ''}`} key={c.id}>
                            <span className="cat-main">
                              <span className="cat-icon cat-icon-sm"
                                style={c.color ? { background: c.color } : undefined} aria-hidden="true">
                                {c.icon || c.name?.trim()?.[0]?.toUpperCase() || '?'}
                              </span>
                              <strong data-no-translate>{c.name}</strong>
                              {c.archived && <span className="badge badge-archived">archived</span>}
                            </span>
                            {actions('category', c, 'category')}
                          </div>
                        )) : (
                          <p className="muted small" style={{ marginTop: 8, marginBottom: 2, marginInlineStart: 46 }}>
                            No categories under <span {...userNameProps(sub.name)}>{sub.name}</span> yet.
                          </p>
                        )}
                        <div style={{ marginTop: 8, marginBottom: 2, marginInlineStart: 46 }}>
                          <button className="btn btn-ghost btn-sm" disabled={hierarchy?.synthetic}
                            onClick={() => setEditing({ kind: 'category', item: null, presetTypeId: type.id, presetSubtypeId: sub.id })}>
                            <Icon name="plus" size={16} />Add category
                          </button>
                        </div>
                      </div>
                    );
                  })}
                  {!subs.length && (
                    <p className="muted small" style={{ marginTop: 12 }}>
                      No subtypes under <span {...userNameProps(type.name)}>{type.name}</span> yet — add one, then categories under it.
                    </p>
                  )}
                  {unassigned.length > 0 && (
                    <div className="subtype-block">
                      <strong className="small">Not in a subtype yet</strong>
                      <p className="muted small" style={{ marginTop: 4 }}>
                        Older categories — edit one and choose a subtype to file it properly.
                      </p>
                      {unassigned.map((c) => (
                        <div className={`cat-row is-sub ${c.archived ? 'is-archived' : ''}`} key={c.id}>
                          <span className="cat-main">
                            <span className="cat-icon cat-icon-sm"
                              style={c.color ? { background: c.color } : undefined} aria-hidden="true">
                              {c.icon || c.name?.trim()?.[0]?.toUpperCase() || '?'}
                            </span>
                            <strong data-no-translate>{c.name}</strong>
                            {c.archived && <span className="badge badge-archived">archived</span>}
                          </span>
                          {actions('category', c, 'category')}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="row" style={{ marginTop: 16 }}>
                  <button className="btn btn-sm" disabled={hierarchy?.synthetic}
                    onClick={() => setEditing({ kind: 'subtype', item: null, presetTypeId: type.id })}>
                    <Icon name="plus" size={16} />Add subtype
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <p className="muted small" style={{ marginTop: 16, lineHeight: 1.55 }}>
        Archiving hides a type, subtype or category from pickers without deleting its history.
        Deleting is permanent and may be refused while subtypes, categories or transactions
        still use it — archive instead if you only want it out of the way.
      </p>

      {editing && hierarchy && (
        <TypeForm
          key={`${editing.kind}-${editing.item?.id || 'new'}-${editing.presetSubtypeId || ''}`}
          editing={editing} hierarchy={hierarchy}
          onClose={() => setEditing(null)}
          onSaved={(msg) => refresh(msg)}
        />
      )}
      {deleting && (
        <Modal title={`Delete ${deleting.label}`} dismissible={busyId !== `delete-${deleting.item.id}`}
          onClose={() => { if (busyId !== `delete-${deleting.item.id}`) setDeleting(null); }}>
          <p style={{ lineHeight: 1.6 }}>
            Delete <strong {...userNameProps(deleting.item.name)}>{deleting.item.name}</strong>? This cannot be undone.
            {deleting.kind !== 'category' && ' Anything filed under it may block the deletion — archive it instead to keep history.'}
          </p>
          <ErrorBox message={deleteError} />
          <div className="form-actions">
            <button className="btn btn-ghost" disabled={busyId === `delete-${deleting.item.id}`}
              onClick={() => setDeleting(null)}>Cancel</button>
            <button className="btn btn-danger" disabled={busyId === `delete-${deleting.item.id}`} onClick={doDelete}>
              {busyId === `delete-${deleting.item.id}` ? 'Deleting…' : 'Delete'}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function ColourIconFields({ form, setForm }) {
  return (
    <>
      <Field label="Colour">
        <div className="swatch-row">
          {COLOR_SWATCHES.map((c) => (
            <button key={c} type="button" aria-label={`Colour ${c}`} aria-pressed={form.color === c}
              className={`swatch ${form.color === c ? 'active' : ''}`}
              style={{ background: c }} onClick={() => setForm({ ...form, color: c })} />
          ))}
          <input type="color" value={form.color || '#00cdc6'} aria-label="Custom colour"
            onChange={(e) => setForm({ ...form, color: e.target.value })}
            style={{ width: 44, height: 34, padding: 3 }} />
        </div>
      </Field>
      <Field label="Icon (optional)">
        <div className="swatch-row">
          {ICON_CHOICES.map((i) => (
            <button key={i} type="button" aria-label={`Icon ${i}`} aria-pressed={form.icon === i}
              className={`icon-choice ${form.icon === i ? 'active' : ''}`}
              onClick={() => setForm({ ...form, icon: form.icon === i ? '' : i })}>{i}</button>
          ))}
          <input value={form.icon} maxLength={8} placeholder="or type a symbol" aria-label="Custom icon symbol"
            onChange={(e) => setForm({ ...form, icon: e.target.value })} style={{ width: 130 }} />
        </div>
      </Field>
    </>
  );
}

function TypeForm({ editing, hierarchy, onClose, onSaved }) {
  const { kind, item } = editing;
  const isEdit = Boolean(item?.id);
  const firstType = hierarchy.types.find((t) => !t.archived) || hierarchy.types[0];
  const [form, setForm] = useState(() => {
    const typeId = item?.type_id
      ?? (kind === 'category' && item?.subtype_id != null
        ? hierarchy.subtypes.find((s) => String(s.id) === String(item.subtype_id))?.type_id
        : undefined)
      ?? editing.presetTypeId ?? firstType?.id ?? '';
    const subtypeId = item?.subtype_id ?? editing.presetSubtypeId
      ?? sortSubtypes(hierarchy.subtypes.filter((s) => String(s.type_id) === String(typeId)))[0]?.id ?? '';
    const parentType = hierarchy.types.find((t) => String(t.id) === String(typeId));
    const parentSub = hierarchy.subtypes.find((s) => String(s.id) === String(subtypeId));
    return {
      name: item?.name || '',
      type_id: typeId,
      subtype_id: subtypeId,
      color: item?.color || parentSub?.color || parentType?.color || '#00cdc6',
      icon: item?.icon || '',
      archived: Boolean(item?.archived),
      default_direction: normalizeDirection(item?.default_direction ?? item?.direction)
        || defaultDirection(parentType, parentSub),
    };
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const typeOptions = hierarchy.types.filter((t) => !t.archived || String(t.id) === String(form.type_id));
  const subtypeOptions = sortSubtypes(hierarchy.subtypes.filter((s) =>
    String(s.type_id) === String(form.type_id) && (!s.archived || String(s.id) === String(form.subtype_id))));

  function changeType(typeId) {
    const subs = sortSubtypes(hierarchy.subtypes.filter((s) => String(s.type_id) === String(typeId) && !s.archived));
    const type = hierarchy.types.find((t) => String(t.id) === String(typeId));
    setForm({
      ...form, type_id: typeId, subtype_id: subs[0]?.id ?? '',
      default_direction: defaultDirection(type, subs[0]),
    });
  }

  async function submit(e) {
    e.preventDefault();
    if (!form.name.trim()) { setError('Give it a name first.'); return; }
    if (kind === 'category' && !form.subtype_id) {
      setError('Choose a subtype for this category — add a subtype under the type first if there is none.');
      return;
    }
    setBusy(true); setError('');
    try {
      if (kind === 'type') {
        const body = { name: form.name.trim(), color: form.color || '#00cdc6', icon: form.icon.trim(), archived: form.archived };
        if (isEdit) await api(`/finance/types/${item.id}`, { method: 'PATCH', body });
        else await api('/finance/types', { method: 'POST', body });
      } else if (kind === 'subtype') {
        const body = {
          name: form.name.trim(), type_id: Number(form.type_id) || form.type_id,
          color: form.color || '#00cdc6', icon: form.icon.trim(), archived: form.archived,
          default_direction: form.default_direction, direction: form.default_direction,
        };
        if (isEdit) await api(`/finance/subtypes/${item.id}`, { method: 'PATCH', body });
        else await api('/finance/subtypes', { method: 'POST', body });
      } else {
        const type = hierarchy.types.find((t) => String(t.id) === String(form.type_id));
        const body = {
          name: form.name.trim(),
          type: legacyTypeOf(typeKeyOf(type)) || 'expense',
          subtype_id: form.subtype_id ? (Number(form.subtype_id) || form.subtype_id) : null,
          parent_id: item?.parent_id ?? null,
          color: form.color || '#00cdc6', icon: form.icon.trim(), archived: form.archived,
        };
        if (isEdit) await api(`/categories/${item.id}`, { method: 'PUT', body });
        else await api('/categories', { method: 'POST', body });
      }
      onSaved(`${presetText(form.name.trim())} ${isEdit ? 'saved' : 'added'}.`);
    } catch (err) { setError(describeError(err)); } finally { setBusy(false); }
  }

  const titles = { type: 'type', subtype: 'subtype', category: 'category' };
  return (
    <Modal title={`${isEdit ? 'Edit' : 'Add'} ${titles[kind]}`} onClose={onClose} dismissible={!busy}>
      <form onSubmit={submit}>
        <ErrorBox message={error} />
        <div className="stack">
          <Field label="Name">
            <input required value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder={kind === 'type' ? 'e.g. Income' : kind === 'subtype' ? 'e.g. Fixed' : 'e.g. Salary, Rent, Groceries'} />
          </Field>
          {kind === 'subtype' && (
            <Field label="Type">
              <select required value={form.type_id} onChange={(e) => changeType(e.target.value)}>
                {typeOptions.map((t) => <option key={t.id} value={t.id} {...userNameProps(t.name)}>{t.name}</option>)}
              </select>
            </Field>
          )}
          {kind === 'category' && (
            <div className="form-grid">
              <Field label="Type">
                <select required value={form.type_id} onChange={(e) => changeType(e.target.value)}>
                  {typeOptions.map((t) => <option key={t.id} value={t.id} {...userNameProps(t.name)}>{t.name}</option>)}
                </select>
              </Field>
              <Field label="Subtype">
                <select value={form.subtype_id} onChange={(e) => setForm({ ...form, subtype_id: e.target.value })}>
                  {subtypeOptions.length
                    ? subtypeOptions.map((s) => <option key={s.id} value={s.id} {...userNameProps(s.name)}>{s.name}</option>)
                    : <option value="">No subtypes yet — add one first</option>}
                </select>
              </Field>
            </div>
          )}
          {kind === 'subtype' && (
            <Field label="Default direction">
              <div className="segmented direction-toggle" role="group" aria-label="Default direction">
                {DIRECTIONS.map((d) => (
                  <button key={d.id} type="button"
                    className={form.default_direction === d.id ? `active dir-${d.id}` : ''}
                    aria-pressed={form.default_direction === d.id}
                    onClick={() => setForm({ ...form, default_direction: d.id })}>
                    {d.sign} {d.label}
                  </button>
                ))}
              </div>
              <span className="muted small">New transactions under this subtype start as {directionLabel(form.default_direction)} — always changeable per transaction.</span>
            </Field>
          )}
          <ColourIconFields form={form} setForm={setForm} />
          <label className="check-row">
            <input type="checkbox" checked={form.archived}
              onChange={(e) => setForm({ ...form, archived: e.target.checked })} />
            Archived — hide from pickers, keep history
          </label>
        </div>
        <div className="form-actions">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>Cancel</button>
          <button className="btn btn-gold" disabled={busy}>{busy ? 'Saving…' : isEdit ? 'Save changes' : `Add ${titles[kind]}`}</button>
        </div>
      </form>
    </Modal>
  );
}

