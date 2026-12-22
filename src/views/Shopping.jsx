import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, asList, describeError } from '../api.js';
import { countLabel, fmtDate, parseNumber, today } from '../utils.js';
import {
  ConfirmDelete, DateInput, Empty, ErrorBox, Field, Icon, Loading,
  Modal, NumericInput, Progress, Stat, useNotice, useQuickAdd,
} from '../components/ui.jsx';
import {
  SHOPPING_UNITS, classificationLabel, classificationOptions,
  formatQuantity, isTemplateList, listNameFromTemplate, shoppingTotals,
  sortShoppingItems, templateListName,
} from '../lib/shopping.js';

/**
 * Shopping lists / checklist / reusable templates (v13.5.0).
 * Multiple lists (name, date, store), each a checklist of items
 * (name, quantity, unit, editable type/subtype/category, note) that
 * can be checked off. Type/subtype/category offer sensible defaults
 * (Food, Drink, Household, Personal care, …) and accept any custom
 * value, which is saved on the item and offered again. A list can be
 * saved as a reusable template, a fresh unchecked list created from
 * a template, any list duplicated, or a list reset (all unchecked)
 * for the next shop. No prices and no money totals — progress is
 * counted in items, unchecked items always come first.
 */
export default function Shopping() {
  const [lists, setLists] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useNotice();
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState('all'); // all | remaining | checked
  const [typeFilter, setTypeFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [listForm, setListForm] = useState(null); // {id|null, name, date, store, notes}
  const [itemForm, setItemForm] = useState(null); // {id|null, ...}
  const [deletingList, setDeletingList] = useState(null);
  const [deletingItem, setDeletingItem] = useState(null);
  const [clearing, setClearing] = useState(false);
  const [resetting, setResetting] = useState(false);
  // {mode: 'save-template'|'from-template', name, date, store}
  const [templateForm, setTemplateForm] = useState(null);
  const [quick, setQuick] = useState({
    name: '', quantity: '1', unit: 'pcs', type: '', subtype: '', category: '',
  });
  const quickNameRef = useRef(null);

  useQuickAdd('shopping', () => setListForm({
    id: null, name: '', date: today(), store: '', notes: '', is_template: false,
  }));

  const load = useCallback(async (keepId) => {
    setLoading(true); setError('');
    try {
      const res = await api('/shopping/lists');
      const rows = asList(res?.lists ? res : res);
      setLists(rows);
      setSelectedId((prev) => {
        const wanted = keepId ?? prev;
        if (wanted && rows.some((list) => String(list.id) === String(wanted))) {
          return wanted;
        }
        return rows[0]?.id ?? null;
      });
    } catch (e) {
      setLists([]);
      setError(describeError(e));
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const selected = lists.find((list) => String(list.id) === String(selectedId)) || null;
  const regularLists = lists.filter((list) => !isTemplateList(list));
  const templates = lists.filter(isTemplateList);
  const allItems = useMemo(
    () => lists.flatMap((list) => list.items || []), [lists]);
  const items = useMemo(
    () => sortShoppingItems(selected?.items || []), [selected]);
  const totals = useMemo(() => shoppingTotals(items), [items]);
  // Templates are starting points, not shopping in progress, so the
  // headline counts cover regular lists only.
  const overall = useMemo(
    () => shoppingTotals(regularLists.flatMap((list) => list.items || [])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lists]);
  const typeOptions = useMemo(
    () => classificationOptions('type', allItems), [allItems]);
  const usedTypes = useMemo(
    () => [...new Set(items.map((item) => (item.type || '').trim()).filter(Boolean))],
    [items]);
  const visibleItems = items.filter((item) => {
    if (filter === 'remaining' && item.checked) return false;
    if (filter === 'checked' && !item.checked) return false;
    if (typeFilter !== 'all' && (item.type || '').trim() !== typeFilter) return false;
    const q = search.trim().toLowerCase();
    return !q || [item.name, item.type, item.subtype, item.category,
      item.note, item.unit]
      .some((value) => String(value || '').toLowerCase().includes(q));
  });

  async function act(fn, okMessage) {
    setBusy(true); setError('');
    try {
      const result = await fn();
      if (okMessage) setNotice(okMessage);
      return result;
    } catch (e) {
      setError(describeError(e));
      throw e;
    } finally { setBusy(false); }
  }

  async function saveList(event) {
    event.preventDefault();
    const body = {
      name: listForm.name.trim(),
      date: listForm.date || null,
      store: listForm.store.trim(),
      notes: listForm.notes.trim(),
      is_template: Boolean(listForm.is_template),
    };
    if (!body.name) { setError('Please give the list a name.'); return; }
    try {
      const saved = await act(
        () => (listForm.id
          ? api(`/shopping/lists/${listForm.id}`, { method: 'PATCH', body })
          : api('/shopping/lists', { method: 'POST', body })),
        listForm.id ? 'Shopping list saved.'
          : body.is_template ? 'Template created.' : 'Shopping list created.',
      );
      setListForm(null);
      await load(saved?.id || listForm.id);
      quickNameRef.current?.focus();
    } catch { /* error already shown */ }
  }

  async function saveItem(event) {
    event.preventDefault();
    const quantity = parseNumber(itemForm.quantity);
    if (!itemForm.name.trim()) { setError('Please give the item a name.'); return; }
    if (!Number.isFinite(quantity) || quantity <= 0) {
      setError('Quantity must be greater than zero.');
      return;
    }
    const body = {
      name: itemForm.name.trim(),
      quantity,
      unit: itemForm.unit.trim(),
      type: itemForm.type.trim(),
      subtype: itemForm.subtype.trim(),
      category: itemForm.category.trim(),
      note: itemForm.note.trim(),
      checked: itemForm.checked,
    };
    try {
      await act(
        () => (itemForm.id
          ? api(`/shopping/items/${itemForm.id}`, { method: 'PATCH', body })
          : api(`/shopping/lists/${selected.id}/items`, { method: 'POST', body })),
        itemForm.id ? 'Item saved.' : 'Item added.',
      );
      setItemForm(null);
      await load(selected.id);
    } catch { /* error already shown */ }
  }

  async function quickAdd(event) {
    event.preventDefault();
    if (!selected || !quick.name.trim()) return;
    const quantity = parseNumber(quick.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      setError('Quantity must be greater than zero.');
      return;
    }
    try {
      await act(() => api(`/shopping/lists/${selected.id}/items`, {
        method: 'POST',
        body: {
          name: quick.name.trim(), quantity, unit: quick.unit.trim(),
          type: quick.type.trim(), subtype: quick.subtype.trim(),
          category: quick.category.trim(),
        },
      }));
      setQuick((prev) => ({ ...prev, name: '', quantity: '1' }));
      await load(selected.id);
      quickNameRef.current?.focus();
    } catch { /* error already shown */ }
  }

  async function toggleItem(item) {
    // Optimistic check/uncheck (the row moves below the unchecked
    // items straight away); rolled back if the request fails.
    const checked = !item.checked;
    setLists((rows) => rows.map((list) => (String(list.id) === String(selected.id)
      ? {
        ...list,
        items: (list.items || []).map((row) => (row.id === item.id
          ? { ...row, checked } : row)),
      }
      : list)));
    try {
      await api(`/shopping/items/${item.id}/toggle`, {
        method: 'POST', body: { checked },
      });
    } catch (e) {
      setError(describeError(e));
      await load(selected.id);
    }
  }

  async function duplicateList() {
    try {
      const copy = await act(
        () => api(`/shopping/lists/${selected.id}/duplicate`, {
          method: 'POST', body: {},
        }),
        isTemplateList(selected)
          ? 'Template duplicated — its items start unchecked.'
          : 'List duplicated — its items start unchecked.',
      );
      await load(copy?.id);
    } catch { /* error already shown */ }
  }

  async function submitTemplateForm(event) {
    event.preventDefault();
    if (!selected || !templateForm.name.trim()) {
      setError('Please give it a name.');
      return;
    }
    const fromTemplate = templateForm.mode === 'from-template';
    try {
      const saved = await act(
        () => api(
          `/shopping/lists/${selected.id}/${fromTemplate
            ? 'create-from-template' : 'save-as-template'}`,
          {
            method: 'POST',
            body: {
              name: templateForm.name.trim(),
              date: templateForm.date || null,
              store: templateForm.store.trim(),
            },
          },
        ),
        fromTemplate
          ? 'List created from template — every item starts unchecked.'
          : 'Saved as a reusable template. This list is unchanged.',
      );
      setTemplateForm(null);
      await load(saved?.id);
    } catch { /* error already shown */ }
  }

  function renderListButton(list) {
    const listTotals = shoppingTotals(list.items || []);
    const active = String(list.id) === String(selectedId);
    return (
      <button
        key={list.id}
        type="button"
        className={`shopping-list-card${active ? ' active' : ''}`}
        aria-current={active ? 'true' : undefined}
        onClick={() => {
          setSelectedId(list.id); setFilter('all');
          setTypeFilter('all'); setSearch('');
        }}
      >
        <span className="shopping-list-name">
          {list.name}
          {isTemplateList(list) && (
            <span className="badge badge-pending" style={{ marginLeft: 8 }}>Template</span>
          )}
        </span>
        <span className="muted small">
          {[list.date ? fmtDate(list.date) : null, list.store || null]
            .filter(Boolean).join(' · ') || 'No date or store'}
        </span>
        <Progress
          value={listTotals.checked_items}
          max={Math.max(listTotals.total_items, 1)}
          label={`${list.name} progress`}
        />
        <span className="muted small">
          {listTotals.total_items
            ? `${listTotals.checked_items} of ${listTotals.total_items} checked`
              + (listTotals.complete ? ' · complete' : ` · ${listTotals.remaining_items} remaining`)
            : 'No items yet'}
        </span>
      </button>
    );
  }

  return (
    <div className="shopping-view">
      <div className="page-head row">
        <div>
          <h2>Shopping</h2>
          <p>Shopping lists, checklists and reusable templates — quantity, unit, type, subtype and category for every item, checked off as you shop.</p>
        </div>
        <span className="spacer" />
        <button className="btn btn-gold" onClick={() => setListForm({
          id: null, name: '', date: today(), store: '', notes: '', is_template: false,
        })}>
          <Icon name="plus" size={16} />New list
        </button>
      </div>

      <ErrorBox message={error} onRetry={() => load(selectedId)} />
      {notice && (
        <div className="alert alert-ok" role="status"><span>{notice}</span>
          <button className="btn btn-ghost btn-sm" onClick={() => setNotice('')}>Dismiss</button></div>
      )}

      {loading ? <Loading label="Loading your shopping lists…" /> : !lists.length ? (
        <div className="card">
          <Empty
            title="No shopping lists yet"
            hint="Create your first list — for example “Weekly shop” — then add items with a quantity and unit and check them off in the store."
            action={(
              <button className="btn btn-gold" onClick={() => setListForm({
                id: null, name: '', date: today(), store: '', notes: '', is_template: false,
              })}>
                <Icon name="plus" size={16} />Create a shopping list
              </button>
            )}
          />
        </div>
      ) : (
        <section className="section-box page-section-box" aria-label="Shopping">
          <div className="grid grid-4 shopping-stats kpi-cards">
            <Stat accent="finance" label="Shopping lists" value={regularLists.length}
              sub={templates.length
                ? `plus ${countLabel(templates.length, 'template')}` : 'no templates yet'} />
            <Stat accent="debt" label="Items remaining" value={overall.remaining_items}
              sub={`of ${countLabel(overall.total_items, 'item')} in all lists`} />
            <Stat accent="income" label="Items checked" value={overall.checked_items} tone="pos" />
            <Stat accent="saving" label="Progress" value={`${overall.progress_percent}%`}
              sub="checked across all lists" />
          </div>

          <div className="shopping-layout">
            <div className="card shopping-lists" aria-label="Your shopping lists and templates">
              <h3>Your lists</h3>
              {regularLists.length ? (
                <div className="stack" style={{ marginTop: 12 }}>
                  {regularLists.map(renderListButton)}
                </div>
              ) : (
                <p className="muted small" style={{ marginTop: 8 }}>
                  No shopping lists yet — create one from a template below,
                  or with New list.
                </p>
              )}
              <h3 style={{ marginTop: 20 }}>Templates</h3>
              <p className="muted small" style={{ marginTop: 4 }}>
                Reusable starting points. Create a fresh unchecked list
                from a template for each shop.
              </p>
              {templates.length ? (
                <div className="stack" style={{ marginTop: 12 }}>
                  {templates.map(renderListButton)}
                </div>
              ) : (
                <p className="muted small" style={{ marginTop: 8 }}>
                  No templates yet — open a list and choose
                  {' '}<strong>Save as template</strong>.
                </p>
              )}
            </div>

            {selected && (
              <div className="card shopping-detail">
                <div className="row" style={{ alignItems: 'flex-start' }}>
                  <div style={{ minWidth: 0 }}>
                    <h3 style={{ overflowWrap: 'anywhere' }}>
                      {selected.name}
                      {isTemplateList(selected) && (
                        <span className="badge badge-pending" style={{ marginLeft: 8 }}>Template</span>
                      )}
                    </h3>
                    <p className="muted small" style={{ marginTop: 4 }}>
                      {[selected.date ? fmtDate(selected.date) : null,
                        selected.store || null].filter(Boolean).join(' · ')
                        || 'No date or store'}
                    </p>
                    {selected.notes && (
                      <p className="muted small" style={{ marginTop: 4, overflowWrap: 'anywhere' }}>
                        {selected.notes}
                      </p>
                    )}
                  </div>
                  <span className="spacer" />
                  <span className={`badge ${totals.complete ? 'badge-open' : 'badge-pending'}`}>
                    {totals.total_items
                      ? `${totals.checked_items}/${totals.total_items} checked`
                      : 'Empty list'}
                  </span>
                </div>

                <div style={{ marginTop: 14 }}>
                  <Progress
                    value={totals.checked_items}
                    max={Math.max(totals.total_items, 1)}
                    label={`${selected.name} progress`}
                  />
                  <p className="muted small" style={{ marginTop: 6 }}>
                    {totals.total_items
                      ? `${totals.progress_percent}% done · ${totals.remaining_items} remaining · ${totals.checked_items} checked`
                      : 'Add your first item below.'}
                  </p>
                </div>

                <div className="row shopping-actions" style={{ marginTop: 14 }}>
                  <button className="btn btn-sm" disabled={busy} onClick={() => setListForm({
                    id: selected.id, name: selected.name,
                    date: selected.date || '', store: selected.store || '',
                    notes: selected.notes || '',
                    is_template: isTemplateList(selected),
                  })}>
                    <Icon name="edit" size={15} />Edit list
                  </button>
                  {isTemplateList(selected) ? (
                    <button
                      className="btn btn-gold btn-sm" disabled={busy}
                      onClick={() => setTemplateForm({
                        mode: 'from-template',
                        name: listNameFromTemplate(
                          selected.name, lists.map((list) => list.name)),
                        date: today(), store: selected.store || '',
                      })}
                    >
                      <Icon name="plus" size={15} />Create list from template
                    </button>
                  ) : (
                    <button
                      className="btn btn-sm" disabled={busy}
                      onClick={() => setTemplateForm({
                        mode: 'save-template',
                        name: templateListName(
                          selected.name, lists.map((list) => list.name)),
                        date: selected.date || '', store: selected.store || '',
                      })}
                    >
                      <Icon name="archive" size={15} />Save as template
                    </button>
                  )}
                  <button className="btn btn-sm" disabled={busy} onClick={duplicateList}>
                    <Icon name="copy" size={15} />Duplicate
                  </button>
                  <button
                    className="btn btn-sm"
                    disabled={busy || !totals.checked_items}
                    onClick={() => setResetting(true)}
                  >
                    <Icon name="refresh" size={15} />Reset (uncheck all)
                  </button>
                  <button
                    className="btn btn-sm"
                    disabled={busy || !totals.checked_items}
                    onClick={() => setClearing(true)}
                  >
                    <Icon name="check" size={15} />Clear checked
                  </button>
                  <button className="btn btn-danger btn-sm" disabled={busy}
                    onClick={() => setDeletingList(selected)}>
                    <Icon name="trash" size={15} />{isTemplateList(selected) ? 'Delete template' : 'Delete list'}
                  </button>
                </div>

                <form className="shopping-quick-add" onSubmit={quickAdd}>
                  <Field label="Quick add item">
                    <input
                      ref={quickNameRef}
                      value={quick.name}
                      onChange={(e) => setQuick({ ...quick, name: e.target.value })}
                      placeholder="e.g. Milk"
                      autoComplete="off"
                      aria-label="Quick add item name"
                    />
                  </Field>
                  <Field label="Quantity">
                    <NumericInput
                      value={quick.quantity}
                      min="0"
                      aria-label="Quick add quantity"
                      onChange={(v) => setQuick({ ...quick, quantity: v })}
                    />
                  </Field>
                  <Field label="Unit">
                    <input
                      value={quick.unit}
                      onChange={(e) => setQuick({ ...quick, unit: e.target.value })}
                      list="shopping-units"
                      autoComplete="off"
                      aria-label="Quick add unit"
                    />
                  </Field>
                  <Field label="Type">
                    <input
                      value={quick.type}
                      onChange={(e) => setQuick({ ...quick, type: e.target.value })}
                      list="shopping-types"
                      placeholder="Food, Drink…"
                      autoComplete="off"
                      aria-label="Quick add type"
                    />
                  </Field>
                  <button className="btn btn-gold" type="submit"
                    disabled={busy || !quick.name.trim()}>
                    <Icon name="plus" size={16} />Add
                  </button>
                  <button
                    className="btn"
                    type="button"
                    disabled={busy}
                    onClick={() => setItemForm({
                      id: null, name: quick.name, quantity: quick.quantity,
                      unit: quick.unit, type: quick.type, subtype: quick.subtype,
                      category: quick.category, note: '', checked: false,
                    })}
                  >
                    Add with details
                  </button>
                </form>
                <datalist id="shopping-units">
                  {SHOPPING_UNITS.map((unit) => <option key={unit} value={unit} />)}
                </datalist>
                <datalist id="shopping-types">
                  {typeOptions.map((type) => <option key={type} value={type} />)}
                </datalist>

                <div className="row shopping-filters" style={{ marginTop: 16 }}>
                  <div className="segmented" role="group" aria-label="Show items">
                    {[['all', 'All'], ['remaining', 'Remaining'], ['checked', 'Checked']]
                      .map(([id, label]) => (
                        <button key={id} type="button"
                          className={filter === id ? 'active' : ''}
                          onClick={() => setFilter(id)}>{label}</button>
                      ))}
                  </div>
                  {usedTypes.length > 1 && (
                    <select
                      value={typeFilter}
                      onChange={(e) => setTypeFilter(e.target.value)}
                      aria-label="Filter by type"
                      className="shopping-type-filter"
                    >
                      <option value="all">All types</option>
                      {usedTypes.map((type) => (
                        <option key={type} value={type}>{type}</option>
                      ))}
                    </select>
                  )}
                  <span className="spacer" />
                  <input
                    className="shopping-search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search items…"
                    aria-label="Search items in this list"
                    type="search"
                  />
                </div>

                {!items.length ? (
                  <Empty
                    title="This list is empty"
                    hint="Use quick add above — type the item, its quantity and unit, then press Add or Enter."
                  />
                ) : !visibleItems.length ? (
                  <Empty
                    title="Nothing matches"
                    hint={filter === 'checked'
                      ? 'No checked items yet — tick an item off as you buy it.'
                      : filter === 'remaining'
                        ? 'Everything on this list is checked. Well done!'
                        : 'No item matches your search.'}
                  />
                ) : (
                  <ul className="shopping-items">
                    {visibleItems.map((item) => (
                      <li key={item.id}
                        className={`shopping-item${item.checked ? ' checked' : ''}`}>
                        <label className="shopping-check">
                          <input
                            type="checkbox"
                            checked={item.checked}
                            onChange={() => toggleItem(item)}
                            aria-label={`Mark ${item.name} as ${item.checked ? 'not bought' : 'bought'}`}
                          />
                          <span className="shopping-check-box" aria-hidden="true">
                            {item.checked && <Icon name="check" size={16} />}
                          </span>
                        </label>
                        <span className="shopping-item-main">
                          <span className="shopping-item-name">{item.name}</span>
                          <span className="muted small">
                            {formatQuantity(item)}
                            {classificationLabel(item)
                              ? ` · ${classificationLabel(item)}` : ''}
                            {item.note ? ` · ${item.note}` : ''}
                          </span>
                        </span>
                        <span className="shopping-item-actions">
                          <button
                            className="icon-btn" type="button" disabled={busy}
                            aria-label={`Edit ${item.name}`}
                            onClick={() => setItemForm({
                              id: item.id, name: item.name,
                              quantity: String(item.quantity), unit: item.unit || '',
                              type: item.type || '', subtype: item.subtype || '',
                              category: item.category || '', note: item.note || '',
                              checked: item.checked,
                            })}
                          >
                            <Icon name="edit" size={15} />
                          </button>
                          <button
                            className="icon-btn" type="button" disabled={busy}
                            aria-label={`Delete ${item.name}`}
                            onClick={() => setDeletingItem(item)}
                          >
                            <Icon name="trash" size={15} />
                          </button>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="muted small" style={{ marginTop: 12, lineHeight: 1.55 }}>
                  Unchecked items stay at the top. Save this list as a template
                  to reuse it, create a fresh list from a template, duplicate
                  any list, or reset (uncheck all) for the next shop.
                </p>
              </div>
            )}
          </div>
        </section>
      )}

      {listForm && (
        <Modal
          title={listForm.id ? 'Edit shopping list' : 'New shopping list'}
          onClose={() => setListForm(null)}
          dismissible={!busy}
        >
          <form onSubmit={saveList}>
            <div className="form-grid">
              <Field label="List name" span>
                <input
                  value={listForm.name} required autoFocus
                  onChange={(e) => setListForm({ ...listForm, name: e.target.value })}
                  placeholder="e.g. Weekly shop"
                />
              </Field>
              <Field label="Date">
                <DateInput
                  value={listForm.date} ariaLabel="List date"
                  onChange={(v) => setListForm({ ...listForm, date: v })}
                />
              </Field>
              <Field label="Store">
                <input
                  value={listForm.store}
                  onChange={(e) => setListForm({ ...listForm, store: e.target.value })}
                  placeholder="e.g. Supermarket"
                  autoComplete="off"
                />
              </Field>
              <Field label="Notes" span>
                <textarea
                  value={listForm.notes} rows={3}
                  onChange={(e) => setListForm({ ...listForm, notes: e.target.value })}
                  placeholder="Anything to remember for this shop (optional)"
                />
              </Field>
              <Field label="Reusable template" span>
                <span className="switch-row" style={{ padding: 0 }}>
                  <span className="small">
                    {listForm.is_template
                      ? 'Template — create fresh lists from it'
                      : 'Regular shopping list'}
                  </span>
                  <span className="switch">
                    <input
                      type="checkbox" checked={Boolean(listForm.is_template)}
                      aria-label="Reusable template"
                      onChange={(e) => setListForm({
                        ...listForm, is_template: e.target.checked,
                      })}
                    />
                    <span className="switch-track" />
                  </span>
                </span>
              </Field>
            </div>
            <div className="form-actions">
              <button type="button" className="btn btn-ghost" disabled={busy}
                onClick={() => setListForm(null)}>Cancel</button>
              <button type="submit" className="btn btn-gold" disabled={busy}>
                {busy ? 'Saving…' : listForm.id ? 'Save list' : 'Create list'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {itemForm && selected && (
        <Modal
          title={itemForm.id ? 'Edit item' : 'Add item'}
          onClose={() => setItemForm(null)}
          dismissible={!busy}
        >
          <form onSubmit={saveItem}>
            <div className="form-grid">
              <Field label="Item name" span>
                <input
                  value={itemForm.name} required autoFocus
                  onChange={(e) => setItemForm({ ...itemForm, name: e.target.value })}
                  placeholder="e.g. Rice"
                />
              </Field>
              <Field label="Quantity">
                <NumericInput
                  value={itemForm.quantity} min="0" aria-label="Quantity"
                  onChange={(v) => setItemForm({ ...itemForm, quantity: v })}
                />
              </Field>
              <Field label="Unit">
                <input
                  value={itemForm.unit} list="shopping-units" autoComplete="off"
                  onChange={(e) => setItemForm({ ...itemForm, unit: e.target.value })}
                  placeholder="pcs, kg, l, pack…"
                />
              </Field>
              <Field label="Type">
                <input
                  value={itemForm.type} list="shopping-types" autoComplete="off"
                  onChange={(e) => setItemForm({ ...itemForm, type: e.target.value })}
                  placeholder="Food, Drink, Household…"
                />
              </Field>
              <Field label="Subtype">
                <input
                  value={itemForm.subtype} list="shopping-subtypes" autoComplete="off"
                  onChange={(e) => setItemForm({ ...itemForm, subtype: e.target.value })}
                  placeholder="e.g. Dairy & eggs"
                />
                <datalist id="shopping-subtypes">
                  {classificationOptions('subtype', allItems, itemForm.type)
                    .map((subtype) => (
                      <option key={subtype} value={subtype} />
                    ))}
                </datalist>
              </Field>
              <Field label="Category">
                <input
                  value={itemForm.category} list="shopping-categories" autoComplete="off"
                  onChange={(e) => setItemForm({ ...itemForm, category: e.target.value })}
                  placeholder="e.g. Groceries"
                />
                <datalist id="shopping-categories">
                  {classificationOptions('category', allItems).map((category) => (
                    <option key={category} value={category} />
                  ))}
                </datalist>
              </Field>
              <p className="muted small" style={{ gridColumn: '1 / -1', lineHeight: 1.55 }}>
                Type, subtype and category are yours to edit: pick a
                suggestion or type your own — custom values are saved
                on the item and offered again next time.
              </p>
              <Field label="Checked">
                <span className="switch-row" style={{ padding: 0 }}>
                  <span className="small">{itemForm.checked ? 'Bought' : 'Not bought yet'}</span>
                  <span className="switch">
                    <input
                      type="checkbox" checked={itemForm.checked}
                      aria-label="Item checked"
                      onChange={(e) => setItemForm({ ...itemForm, checked: e.target.checked })}
                    />
                    <span className="switch-track" />
                  </span>
                </span>
              </Field>
              <Field label="Note" span>
                <textarea
                  value={itemForm.note} rows={2}
                  onChange={(e) => setItemForm({ ...itemForm, note: e.target.value })}
                  placeholder="Brand, size, or anything else (optional)"
                />
              </Field>
            </div>
            <div className="form-actions">
              <button type="button" className="btn btn-ghost" disabled={busy}
                onClick={() => setItemForm(null)}>Cancel</button>
              <button type="submit" className="btn btn-gold" disabled={busy}>
                {busy ? 'Saving…' : itemForm.id ? 'Save item' : 'Add item'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {templateForm && selected && (
        <Modal
          title={templateForm.mode === 'from-template'
            ? 'Create list from template' : 'Save as template'}
          onClose={() => setTemplateForm(null)}
          dismissible={!busy}
        >
          <form onSubmit={submitTemplateForm}>
            <p className="muted small" style={{ lineHeight: 1.6, marginBottom: 14 }}>
              {templateForm.mode === 'from-template'
                ? <>A new shopping list with every item from{' '}
                  <strong>{selected.name}</strong>, all unchecked and ready
                  for the next shop. The template stays unchanged.</>
                : <>A reusable copy of <strong>{selected.name}</strong> with
                  every item unchecked, including quantity, unit, type,
                  subtype and category. This list stays unchanged.</>}
            </p>
            <div className="form-grid">
              <Field label={templateForm.mode === 'from-template'
                ? 'New list name' : 'Template name'} span>
                <input
                  value={templateForm.name} required autoFocus
                  onChange={(e) => setTemplateForm({
                    ...templateForm, name: e.target.value,
                  })}
                  placeholder="e.g. Weekly shop"
                />
              </Field>
              <Field label="Date">
                <DateInput
                  value={templateForm.date} ariaLabel="List date"
                  onChange={(v) => setTemplateForm({ ...templateForm, date: v })}
                />
              </Field>
              <Field label="Store">
                <input
                  value={templateForm.store}
                  onChange={(e) => setTemplateForm({
                    ...templateForm, store: e.target.value,
                  })}
                  placeholder="e.g. Supermarket"
                  autoComplete="off"
                />
              </Field>
            </div>
            <div className="form-actions">
              <button type="button" className="btn btn-ghost" disabled={busy}
                onClick={() => setTemplateForm(null)}>Cancel</button>
              <button type="submit" className="btn btn-gold" disabled={busy}>
                {busy ? 'Saving…'
                  : templateForm.mode === 'from-template'
                    ? 'Create list' : 'Save template'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {resetting && selected && (
        <Modal title="Reset list" onClose={() => setResetting(false)}
          dismissible={!busy}>
          <p style={{ lineHeight: 1.6 }}>
            Uncheck all {countLabel(totals.checked_items, 'checked item')} on
            {' '}<strong>{selected.name}</strong> so the whole list is ready
            for the next shop? No item is removed.
          </p>
          <div className="form-actions">
            <button type="button" className="btn btn-ghost" disabled={busy}
              onClick={() => setResetting(false)}>Cancel</button>
            <button
              type="button" className="btn btn-gold" disabled={busy}
              onClick={async () => {
                try {
                  const result = await act(
                    () => api(`/shopping/lists/${selected.id}/reset`,
                      { method: 'POST', body: {} }),
                  );
                  setNotice(result?.message
                    || 'List reset — every item is unchecked.');
                  setResetting(false);
                  setFilter('all');
                  await load(selected.id);
                } catch { /* error already shown */ }
              }}
            >
              {busy ? 'Resetting…' : 'Reset (uncheck all)'}
            </button>
          </div>
        </Modal>
      )}

      {clearing && selected && (
        <Modal title="Clear checked items" onClose={() => setClearing(false)}
          dismissible={!busy}>
          <p style={{ lineHeight: 1.6 }}>
            Remove the {countLabel(totals.checked_items, 'checked item')} from
            {' '}<strong>{selected.name}</strong>? The {totals.remaining_items} remaining
            {' '}{totals.remaining_items === 1 ? 'item stays' : 'items stay'} on the list.
            This cannot be undone.
          </p>
          <div className="form-actions">
            <button type="button" className="btn btn-ghost" disabled={busy}
              onClick={() => setClearing(false)}>Cancel</button>
            <button
              type="button" className="btn btn-danger" disabled={busy}
              onClick={async () => {
                try {
                  const result = await act(
                    () => api(`/shopping/lists/${selected.id}/clear-checked`,
                      { method: 'POST', body: {} }),
                  );
                  setNotice(result?.message || 'Checked items cleared.');
                  setClearing(false);
                  await load(selected.id);
                } catch { /* error already shown */ }
              }}
            >
              {busy ? 'Clearing…' : 'Clear checked'}
            </button>
          </div>
        </Modal>
      )}

      {deletingList && (
        <ConfirmDelete
          name={deletingList.name}
          note={isTemplateList(deletingList)
            ? 'The whole template and every item on it will be deleted. Lists already created from it stay.'
            : 'The whole list and every item on it will be deleted.'}
          onCancel={() => setDeletingList(null)}
          onConfirm={async () => {
            await api(`/shopping/lists/${deletingList.id}`, { method: 'DELETE' });
            setNotice(isTemplateList(deletingList)
              ? 'Template deleted.' : 'Shopping list deleted.');
            setDeletingList(null);
            await load(null);
          }}
        />
      )}
      {deletingItem && selected && (
        <ConfirmDelete
          name={deletingItem.name}
          onCancel={() => setDeletingItem(null)}
          onConfirm={async () => {
            await api(`/shopping/items/${deletingItem.id}`, { method: 'DELETE' });
            setNotice('Item deleted.');
            setDeletingItem(null);
            await load(selected.id);
          }}
        />
      )}
    </div>
  );
}
