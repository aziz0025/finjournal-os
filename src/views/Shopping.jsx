import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, asList, describeError } from '../api.js';
import { countLabel, fmtDate, parseNumber, today } from '../utils.js';
import {
  ConfirmDelete, DateInput, Empty, ErrorBox, Field, Icon, Loading,
  Modal, NumericInput, Progress, RowMore, Stat, useNotice, useQuickAdd,
} from '../components/ui.jsx';
import {
  SHOPPING_UNITS, canDecreaseShoppingQuantity, classificationLabel,
  formatQuantity, groupShoppingItemsByType, isFractionalQuantity,
  isTemplateList, isUnrenamedShoppingPreset, listNameFromTemplate,
  nextShoppingQuantity, shoppingCategoriesForType, shoppingItemDisplay,
  shoppingItemNameForSave, shoppingQuantity, shoppingTotals,
  sortShoppingItems, templateListName,
} from '../lib/shopping.js';
import { userText } from '../lib/userText.js';

/**
 * A hierarchy name: untouched preset labels (Fruits, Apple, …)
 * translate EN/DE/FA through the dictionary; renamed presets and
 * user-entered names are the user's own text and never translate.
 */
function ShoppingName({ row }) {
  if (isUnrenamedShoppingPreset(row)) return <bdi className="shopping-name-bidi">{row.name}</bdi>;
  return <bdi className="shopping-name-bidi" data-no-translate="">{row.name}</bdi>;
}
const noTranslateProps = (row) => (isUnrenamedShoppingPreset(row)
  ? {} : { 'data-no-translate': '' });

/**
 * Touch-friendly - quantity + stepper (v13.17.9), shared by the
 * add form, the item details form and every list/template item
 * row. Whole quantities step by 1 and never go below 1; fractional
 * quantities step by 0.5 and never go below 0.5 (see
 * nextShoppingQuantity). In a form the middle stays an editable
 * numeric field; on a row it shows the saved quantity and unit.
 */
function QuantityStepper({
  value, unit = '', fractional, editable = false, ariaLabel,
  onStep, onChange,
}) {
  const quantity = shoppingQuantity({ quantity: value });
  const canDecrease = canDecreaseShoppingQuantity(quantity, { fractional });
  return (
    <span className="shopping-qty-stepper">
      <button
        type="button" className="shopping-qty-btn"
        aria-label="Decrease quantity" title="Decrease quantity"
        disabled={!canDecrease}
        onClick={() => onStep(-1)}
      >
        −
      </button>
      {editable ? (
        <NumericInput
          value={value} min="0" aria-label={ariaLabel || 'Quantity'}
          onChange={onChange}
        />
      ) : (
        <span className="shopping-qty-value" aria-label={ariaLabel || 'Quantity'}>
          {formatQuantity({ quantity, unit })}
        </span>
      )}
      <button
        type="button" className="shopping-qty-btn"
        aria-label="Increase quantity" title="Increase quantity"
        onClick={() => onStep(1)}
      >
        +
      </button>
    </span>
  );
}

/**
 * Shopping lists / checklist / reusable templates.
 * Multiple lists (name, date, store), each a checklist of items
 * (quantity, unit, shopping type + category, note) that can be
 * checked off. Classification is the per-user hierarchy at the
 * bottom of this page (v13.17.9): editable Shopping Types, each
 * containing editable Categories inside it, seeded with presets
 * (Fruits with Apple/Orange/Pomegranate/Banana, Vegetables,
 * Liquids / Drinks, …) and then fully the user's own — add, rename,
 * delete and reorder types and categories, in list items and
 * template items alike; the category picker only ever shows the
 * categories inside the chosen type.
 *
 * Since v13.17.9 the Type + Category define the item: the add form
 * is only Type, Category (filtered by Type), Quantity with a
 * -/+ stepper, Unit and Add / Add with details — there is no
 * free-text item name, and a new item shows its Category name.
 * An older item with a custom name of its own keeps that name.
 * Rows are grouped under their Type heading (Fruits, then
 * Apple/Orange rows; unclassified items last), in lists and
 * templates alike, and every row has - quantity + controls that
 * save immediately and silently (optimistic, no reload, no page
 * jump, checked state preserved). A list can be saved as a
 * reusable template, a fresh unchecked list created from a
 * template, any list duplicated, or a list reset (all unchecked)
 * for the next shop. No prices and no money totals — progress is
 * counted in items, unchecked items come first in each group.
 */
export default function Shopping() {
  const [lists, setLists] = useState([]);
  const [hierarchy, setHierarchy] = useState({ types: [], categories: [] });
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
  // Add form (v13.17.9): Type + Category define the item — no
  // free-text name. `fractional` keeps 0.5 steps once a fractional
  // quantity has been typed or stepped to.
  const [quick, setQuick] = useState({
    quantity: '1', unit: 'pcs', fractional: false,
    shopping_type_id: '', shopping_category_id: '',
  });
  const [typeForm, setTypeForm] = useState(null); // {id|null, name}
  const [categoryForm, setCategoryForm] = useState(null);
  // {id|null, name, shopping_type_id}
  const [deletingType, setDeletingType] = useState(null);
  const [deletingCategory, setDeletingCategory] = useState(null);
  const quickTypeRef = useRef(null);
  // Row quantity steppers save silently: the latest optimistic
  // quantity per item, a per-item request queue (rapid taps stay
  // in order), and the items that started fractional (0.5 steps).
  const quantityRef = useRef(new Map());
  const quantityQueueRef = useRef(new Map());
  const fractionalItemIdsRef = useRef(new Set());

  useQuickAdd('shopping', () => setListForm({
    id: null, name: '', date: today(), store: '', notes: '', is_template: false,
  }));

  const load = useCallback(async (keepId) => {
    setLoading(true); setError('');
    try {
      const res = await api('/shopping/lists');
      const rows = asList(res?.lists ? res : res);
      for (const list of rows) {
        for (const item of list.items || []) {
          quantityRef.current.set(String(item.id), shoppingQuantity(item));
          if (isFractionalQuantity(item.quantity)) {
            fractionalItemIdsRef.current.add(String(item.id));
          }
        }
      }
      setLists(rows);
      setHierarchy({
        types: res?.shopping_types || [],
        categories: res?.shopping_categories || [],
      });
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
  const items = useMemo(
    () => sortShoppingItems(selected?.items || []), [selected]);
  const totals = useMemo(() => shoppingTotals(items), [items]);
  // Templates are starting points, not shopping in progress, so the
  // headline counts cover regular lists only.
  const overall = useMemo(
    () => shoppingTotals(regularLists.flatMap((list) => list.items || [])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lists]);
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
  // Rows grouped under their Type heading (unclassified last);
  // the checked/remaining, type and search filters above apply
  // first, exactly as before. Lists and templates alike.
  const visibleGroups = useMemo(
    () => groupShoppingItemsByType(
      visibleItems, hierarchy.types, hierarchy.categories),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visibleItems, hierarchy]);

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
      quickTypeRef.current?.focus();
    } catch { /* error already shown */ }
  }

  async function saveItem(event) {
    event.preventDefault();
    const quantity = parseNumber(itemForm.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      setError('Quantity must be greater than zero.');
      return;
    }
    const categoryRow = hierarchy.categories.find(
      (row) => String(row.id) === String(itemForm.shopping_category_id));
    // A new item is defined by Type + Category; an older item with
    // its own custom name may stay unclassified and keeps its name.
    if (!itemForm.id && (!itemForm.shopping_type_id || !categoryRow)) {
      setError('Choose a type and a category for this item.');
      return;
    }
    if (itemForm.id && itemForm.shopping_type_id && !categoryRow
      && !itemForm.legacyName) {
      setError('Choose a category inside the chosen type.');
      return;
    }
    const body = {
      name: shoppingItemNameForSave({
        existing: itemForm.id
          ? { name: itemForm.legacyName || itemForm.originalName,
            category: itemForm.originalCategory }
          : null,
        categoryName: categoryRow?.name || '',
      }),
      quantity,
      unit: itemForm.unit.trim(),
      shopping_type_id: itemForm.shopping_type_id || null,
      shopping_category_id: itemForm.shopping_category_id || null,
      note: itemForm.note.trim(),
      checked: itemForm.checked,
    };
    if (!body.name) {
      setError('Choose a type and a category for this item.');
      return;
    }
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
    if (!selected) return;
    const categoryRow = hierarchy.categories.find(
      (row) => String(row.id) === String(quick.shopping_category_id));
    if (!quick.shopping_type_id || !categoryRow) {
      setError('Choose a type and a category for this item.');
      return;
    }
    const quantity = parseNumber(quick.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      setError('Quantity must be greater than zero.');
      return;
    }
    try {
      await act(() => api(`/shopping/lists/${selected.id}/items`, {
        method: 'POST',
        body: {
          // Type + Category define the item: it is stored and
          // shown under its Category name (e.g. Fruits / Apple).
          name: categoryRow.name, quantity, unit: quick.unit.trim(),
          shopping_type_id: quick.shopping_type_id,
          shopping_category_id: quick.shopping_category_id,
        },
      }));
      // Keep Type/Category/Unit for the next item; quantity resets.
      setQuick((prev) => ({ ...prev, quantity: '1', fractional: false }));
      await load(selected.id);
    } catch { /* error already shown */ }
  }

  /**
   * Row -/+ quantity controls (lists and templates): optimistic
   * and silent — the row updates in place, only the quantity is
   * sent (checked state and everything else is preserved), there
   * is no reload and no page jump. Rapid taps queue per item so
   * the saved quantity always ends at the last tap; a failed save
   * rolls back only if no later tap superseded it.
   */
  function changeItemQuantity(item, direction) {
    const key = String(item.id);
    const fractional = fractionalItemIdsRef.current.has(key)
      || isFractionalQuantity(item.quantity);
    if (fractional) fractionalItemIdsRef.current.add(key);
    const current = quantityRef.current.get(key) ?? shoppingQuantity(item);
    const next = nextShoppingQuantity(current, direction, { fractional });
    if (next === current) return;
    quantityRef.current.set(key, next);
    setLists((rows) => rows.map((list) => ({
      ...list,
      items: (list.items || []).map((row) => (String(row.id) === key
        ? { ...row, quantity: next } : row)),
    })));
    const previous = quantityQueueRef.current.get(key) || Promise.resolve();
    const request = previous.catch(() => {}).then(async () => {
      try {
        await api(`/shopping/items/${item.id}`, {
          method: 'PATCH', body: { quantity: next },
        });
      } catch (e) {
        if (quantityRef.current.get(key) === next) {
          quantityRef.current.set(key, current);
          setLists((rows) => rows.map((list) => ({
            ...list,
            items: (list.items || []).map((row) => (String(row.id) === key
              ? { ...row, quantity: current } : row)),
          })));
        }
        setError(describeError(e));
      }
    });
    quantityQueueRef.current.set(key, request);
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

  async function saveType(event) {
    event.preventDefault();
    if (!typeForm.name.trim()) {
      setError('Please give the shopping type a name.');
      return;
    }
    try {
      await act(
        () => (typeForm.id
          ? api(`/shopping/types/${typeForm.id}`, {
            method: 'PATCH', body: { name: typeForm.name.trim() },
          })
          : api('/shopping/types', {
            method: 'POST', body: { name: typeForm.name.trim() },
          })),
        typeForm.id ? 'Shopping type saved.' : 'Shopping type added.',
      );
      setTypeForm(null);
      await load(selectedId);
    } catch { /* error already shown */ }
  }

  async function saveCategory(event) {
    event.preventDefault();
    if (!categoryForm.name.trim()) {
      setError('Please give the category a name.');
      return;
    }
    if (!categoryForm.shopping_type_id) {
      setError('Choose a shopping type for this category.');
      return;
    }
    const body = {
      name: categoryForm.name.trim(),
      shopping_type_id: categoryForm.shopping_type_id,
    };
    try {
      await act(
        () => (categoryForm.id
          ? api(`/shopping/categories/${categoryForm.id}`, {
            method: 'PATCH', body,
          })
          : api('/shopping/categories', { method: 'POST', body })),
        categoryForm.id ? 'Category saved.' : 'Category added.',
      );
      setCategoryForm(null);
      await load(selectedId);
    } catch { /* error already shown */ }
  }

  async function moveHierarchyRow(kind, rows, index, direction, typeId) {
    const target = index + direction;
    if (target < 0 || target >= rows.length) return;
    const ids = rows.map((row) => row.id);
    [ids[index], ids[target]] = [ids[target], ids[index]];
    try {
      await act(() => api(`/shopping/${kind}/reorder`, {
        method: 'POST',
        body: kind === 'categories'
          ? { ids, shopping_type_id: typeId } : { ids },
      }));
      await load(selectedId);
    } catch { /* error already shown */ }
  }

  /**
   * Type + Category selects for an item form (list item, template
   * item and quick add share this): the category options are only
   * ever the categories inside the chosen type, and changing the
   * type clears a category that no longer belongs to it.
   */
  function classificationFields(form, setForm, idPrefix, required = false) {
    const categories = shoppingCategoriesForType(
      hierarchy.categories, form.shopping_type_id);
    return (
      <>
        <Field label="Type">
          <select
            ref={idPrefix === 'quick' ? quickTypeRef : undefined}
            value={form.shopping_type_id || ''}
            aria-label="Type"
            required={required}
            onChange={(e) => setForm({
              ...form,
              shopping_type_id: e.target.value,
              shopping_category_id: '',
            })}
          >
            <option value="">{required ? 'Choose a type' : 'No type'}</option>
            {hierarchy.types.map((type) => (
              <option key={type.id} value={type.id} {...noTranslateProps(type)}>
                {type.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Category">
          <select
            value={form.shopping_category_id || ''}
            aria-label="Category"
            required={required}
            disabled={!form.shopping_type_id}
            onChange={(e) => setForm({
              ...form, shopping_category_id: e.target.value,
            })}
          >
            <option value="">
              {form.shopping_type_id
                ? (required ? 'Choose a category' : 'No category')
                : 'Choose a type first'}
            </option>
            {categories.map((category) => (
              <option
                key={category.id} value={category.id}
                {...noTranslateProps(category)}
              >
                {category.name}
              </option>
            ))}
          </select>
        </Field>
      </>
    );
  }

  /** Display name node: custom legacy name as typed, else Category. */
  function itemDisplay(item) {
    const categoryRow = hierarchy.categories.find(
      (row) => String(row.id) === String(item.shopping_category_id));
    return shoppingItemDisplay(item, categoryRow);
  }
  function itemNameNode(item) {
    const display = itemDisplay(item);
    if (display.custom) {
      return <span data-no-translate="">{display.name}</span>;
    }
    return (
      <ShoppingName
        row={display.categoryRow || { name: display.name }}
      />
    );
  }

  /** "Fruits / Apple" with preset labels translatable per segment. */
  function classificationNodes(item) {
    const typeRow = hierarchy.types
      .find((row) => String(row.id) === String(item.shopping_type_id));
    const categoryRow = hierarchy.categories
      .find((row) => String(row.id) === String(item.shopping_category_id));
    const parts = [];
    if (item.type) {
      parts.push(<ShoppingName key="type" row={typeRow || { name: item.type }} />);
    }
    if (!item.shopping_type_id && !item.shopping_category_id && item.subtype) {
      parts.push(<span key="subtype" data-no-translate="">{item.subtype}</span>);
    }
    if (item.category) {
      parts.push(
        <ShoppingName key="category" row={categoryRow || { name: item.category }} />);
    }
    if (!parts.length) return null;
    return parts.reduce((acc, part, index) => (index
      ? [...acc, <span key={`sep-${index}`}>{' / '}</span>, part]
      : [part]), []);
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
          {userText(list.name)}
          {isTemplateList(list) && (
            <span className="badge badge-pending" style={{ marginInlineStart: 8 }}>Template</span>
          )}
        </span>
        <span className="muted small">
          {[list.date ? fmtDate(list.date) : null, list.store || null]
            .filter(Boolean).join(' · ') || 'No date or store'}
        </span>
        <Progress
          value={listTotals.checked_items}
          max={Math.max(listTotals.total_items, 1)}
          label={`${userText(list.name)} progress`}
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
          <p className="page-intro intro-text">Shopping lists, checklists and reusable templates — every item is its Type and Category (for example Fruits, then Apple), grouped under its type and checked off as you shop.</p>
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
                      {userText(selected.name)}
                      {isTemplateList(selected) && (
                        <span className="badge badge-pending" style={{ marginInlineStart: 8 }}>Template</span>
                      )}
                    </h3>
                    <p className="muted small" style={{ marginTop: 4 }}>
                      {[selected.date ? fmtDate(selected.date) : null,
                        selected.store || null].filter(Boolean).join(' · ')
                        || 'No date or store'}
                    </p>
                    {selected.notes && (
                      <p className="muted small" style={{ marginTop: 4, overflowWrap: 'anywhere' }}>
                        {userText(selected.notes)}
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
                    label={`${userText(selected.name)} progress`}
                  />
                  <p className="muted small" style={{ marginTop: 6 }}>
                    {totals.total_items
                      ? `${totals.progress_percent}% done · ${totals.remaining_items} remaining · ${totals.checked_items} checked`
                      : 'Add your first item below.'}
                  </p>
                </div>

                <div className="row shopping-actions shopping-toolbar" role="group" aria-label="List actions" style={{ marginTop: 14 }}>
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

                <form className="shopping-quick-add shopping-toolbar shopping-quick-add-toolbar" onSubmit={quickAdd}>
                  {classificationFields(quick, setQuick, 'quick', true)}
                  <Field label="Quantity">
                    <QuantityStepper
                      editable
                      value={quick.quantity}
                      fractional={quick.fractional}
                      ariaLabel="Quantity"
                      onStep={(direction) => setQuick((prev) => ({
                        ...prev,
                        quantity: String(nextShoppingQuantity(
                          parseNumber(prev.quantity) || 1, direction,
                          { fractional: prev.fractional })),
                      }))}
                      onChange={(v) => setQuick((prev) => ({
                        ...prev, quantity: v,
                        fractional: prev.fractional
                          || isFractionalQuantity(parseNumber(v)),
                      }))}
                    />
                  </Field>
                  <Field label="Unit">
                    <input
                      value={quick.unit}
                      onChange={(e) => setQuick({ ...quick, unit: e.target.value })}
                      list="shopping-units"
                      autoComplete="off"
                      aria-label="Unit"
                    />
                  </Field>
                  <button className="btn btn-gold" type="submit"
                    disabled={busy || !quick.shopping_type_id
                      || !quick.shopping_category_id}>
                    <Icon name="plus" size={16} />Add
                  </button>
                  <button
                    className="btn"
                    type="button"
                    disabled={busy}
                    onClick={() => setItemForm({
                      id: null, quantity: quick.quantity,
                      fractional: quick.fractional,
                      unit: quick.unit,
                      shopping_type_id: quick.shopping_type_id,
                      shopping_category_id: quick.shopping_category_id,
                      note: '', checked: false,
                      legacyName: '', originalName: '', originalCategory: '',
                    })}
                  >
                    Add with details
                  </button>
                </form>
                <datalist id="shopping-units">
                  {SHOPPING_UNITS.map((unit) => <option key={unit} value={unit} />)}
                </datalist>

                <div className="row shopping-filters shopping-toolbar shopping-filter-toolbar" style={{ marginTop: 16 }}>
                  <div className="segmented shopping-filter-group" role="group" aria-label="Show items">
                    {[['all', 'All'], ['remaining', 'Remaining'], ['checked', 'Checked']]
                      .map(([id, label]) => (
                        <button key={id} type="button" aria-pressed={filter === id}
                          className={`segmented-btn${filter === id ? ' active' : ''}`}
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
                    className="shopping-search shopping-search-input"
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
                    hint="Choose a Type and a Category above — for example Fruits, then Apple — set the quantity and unit, then press Add."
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
                  <div className="shopping-groups">
                    {visibleGroups.map((group) => (
                      <section
                        className="shopping-group" key={group.key}
                        aria-label={group.name}
                      >
                        <h4 className="shopping-group-heading">
                          <bdi className="shopping-group-name">
                            {group.unclassified ? 'Unclassified'
                              : group.typeRow
                                ? <ShoppingName row={group.typeRow} />
                                : <span data-no-translate="">{group.name}</span>}
                          </bdi>
                          <span className="muted small shopping-group-count" dir="auto">
                            {' · '}
                            {`${group.checked_items}/${group.total_items} checked`}
                          </span>
                        </h4>
                        <ul className="shopping-items">
                          {group.items.map((item) => {
                            const display = itemDisplay(item);
                            return (
                              <li key={item.id}
                                className={`shopping-item${item.checked ? ' checked' : ''}`}>
                                <label className={`shopping-check shopping-toggle ${item.checked ? 'is-checked' : 'is-unchecked'}`}
                                  title={item.checked ? 'Bought' : 'Not bought yet'}>
                                  <input
                                    type="checkbox" role="switch"
                                    checked={item.checked} aria-checked={Boolean(item.checked)}
                                    onChange={() => toggleItem(item)}
                                    aria-label={`Mark ${display.name} as ${item.checked ? 'not bought' : 'bought'}`}
                                  />
                                  <span className="shopping-check-box" aria-hidden="true">
                                    {item.checked && <Icon name="check" size={16} />}
                                  </span>
                                  <span className="shopping-check-state" aria-hidden="true">
                                    {item.checked ? 'Bought' : 'To buy'}
                                  </span>
                                </label>
                                <span className="shopping-item-main">
                                  <span className="shopping-item-name">
                                    {itemNameNode(item)}
                                  </span>
                                  <span className="muted small">
                                    {formatQuantity(item)}
                                    {display.custom && classificationLabel(item) && (
                                      <>{' · '}{classificationNodes(item)}</>
                                    )}
                                    {!display.custom && !item.shopping_category_id
                                      && classificationLabel(item) && (
                                      <>{' · '}{classificationNodes(item)}</>
                                    )}
                                    {item.note ? ` · ${userText(item.note)}` : ''}
                                  </span>
                                </span>
                                <QuantityStepper
                                  value={item.quantity}
                                  unit={item.unit || ''}
                                  fractional={fractionalItemIdsRef.current
                                    .has(String(item.id))
                                    || isFractionalQuantity(item.quantity)}
                                  onStep={(direction) => changeItemQuantity(
                                    item, direction)}
                                />
                                <RowMore />
                                <span className="shopping-item-actions">
                                  <button
                                    className="icon-btn" type="button" disabled={busy}
                                    aria-label={`Edit ${display.name}`}
                                    onClick={() => setItemForm({
                                      id: item.id,
                                      legacyName: display.custom
                                        ? item.name : '',
                                      originalName: item.name,
                                      originalCategory: item.category || '',
                                      quantity: String(item.quantity),
                                      fractional: fractionalItemIdsRef.current
                                        .has(String(item.id))
                                        || isFractionalQuantity(item.quantity),
                                      unit: item.unit || '',
                                      shopping_type_id: item.shopping_type_id || '',
                                      shopping_category_id: item.shopping_category_id || '',
                                      note: item.note || '',
                                      checked: item.checked,
                                    })}
                                  >
                                    <Icon name="edit" size={15} />
                                  </button>
                                  <button
                                    className="icon-btn" type="button" disabled={busy}
                                    aria-label={`Delete ${display.name}`}
                                    onClick={() => setDeletingItem(item)}
                                  >
                                    <Icon name="trash" size={15} />
                                  </button>
                                </span>
                              </li>
                            );
                          })}
                        </ul>
                      </section>
                    ))}
                  </div>
                )}
                <p className="muted small" style={{ marginTop: 12, lineHeight: 1.55 }}>
                  Items are grouped under their Type, unchecked first in
                  each group; use − and + on any row to change how many
                  packs you need. Save this list as a template
                  to reuse it, create a fresh list from a template, duplicate
                  any list, or reset (uncheck all) for the next shop.
                </p>
              </div>
            )}
          </div>
        </section>
      )}

      {!loading && (
        <section
          className="section-box page-section-box shopping-hierarchy"
          aria-label="Shopping types and categories"
        >
          <div className="row" style={{ alignItems: 'flex-start' }}>
            <div style={{ minWidth: 0 }}>
              <h3>Shopping types &amp; categories</h3>
              <p className="muted small" style={{ marginTop: 4, lineHeight: 1.55 }}>
                Every item is its Shopping Type, then Category
                inside it — like Fruits, then Apple — and rows are
                grouped under their type. The presets
                (Fruits, Vegetables, Liquids / Drinks and the rest)
                are only starting points: add, rename, reorder or
                delete any type or category. Deleting one never
                deletes items — they keep their names.
              </p>
            </div>
            <span className="spacer" />
            <button
              className="btn btn-gold btn-sm" disabled={busy}
              onClick={() => setTypeForm({ id: null, name: '' })}
            >
              <Icon name="plus" size={15} />Add shopping type
            </button>
          </div>

          {!hierarchy.types.length ? (
            <Empty
              title="No shopping types yet"
              hint="Add your first shopping type, then categories inside it — for example Fruits, then Apple."
            />
          ) : (
            <div className="shopping-hierarchy-types">
              {hierarchy.types.map((type, typeIndex) => {
                const categories = shoppingCategoriesForType(
                  hierarchy.categories, type.id);
                return (
                  <div className="shopping-hierarchy-type" key={type.id}>
                    <div className="row shopping-hierarchy-row">
                      <span className="shopping-hierarchy-name">
                        <strong><ShoppingName row={type} /></strong>
                        <span className="muted small">
                          {' · '}{countLabel(categories.length, 'category', 'categories')}
                        </span>
                      </span>
                      <span className="spacer" />
                      <span className="shopping-hierarchy-actions">
                        <button
                          className="icon-btn" type="button"
                          disabled={busy || typeIndex === 0}
                          aria-label={`Move ${type.name} up`}
                          title="Move up"
                          onClick={() => moveHierarchyRow(
                            'types', hierarchy.types, typeIndex, -1)}
                        >
                          <Icon name="arrowUp" size={15} />
                        </button>
                        <button
                          className="icon-btn" type="button"
                          disabled={busy
                            || typeIndex === hierarchy.types.length - 1}
                          aria-label={`Move ${type.name} down`}
                          title="Move down"
                          onClick={() => moveHierarchyRow(
                            'types', hierarchy.types, typeIndex, 1)}
                        >
                          <Icon name="arrowDown" size={15} />
                        </button>
                        <button
                          className="btn btn-ghost btn-sm" type="button"
                          disabled={busy}
                          onClick={() => setCategoryForm({
                            id: null, name: '', shopping_type_id: type.id,
                          })}
                        >
                          <Icon name="plus" size={15} />Add category
                        </button>
                        <button
                          className="btn btn-ghost btn-sm" type="button"
                          disabled={busy}
                          aria-label={`Edit ${type.name}`}
                          onClick={() => setTypeForm({
                            id: type.id, name: type.name,
                          })}
                        >
                          Edit
                        </button>
                        <button
                          className="btn btn-ghost btn-sm" type="button"
                          disabled={busy}
                          aria-label={`Delete ${type.name}`}
                          onClick={() => setDeletingType(type)}
                        >
                          Delete
                        </button>
                      </span>
                    </div>
                    {categories.length ? (
                      <ul className="shopping-hierarchy-categories">
                        {categories.map((category, categoryIndex) => (
                          <li
                            className="row shopping-hierarchy-row shopping-hierarchy-category"
                            key={category.id}
                          >
                            <span className="shopping-hierarchy-name">
                              <ShoppingName row={category} />
                            </span>
                            <span className="spacer" />
                            <span className="shopping-hierarchy-actions">
                              <button
                                className="icon-btn" type="button"
                                disabled={busy || categoryIndex === 0}
                                aria-label={`Move ${category.name} up`}
                                title="Move up"
                                onClick={() => moveHierarchyRow(
                                  'categories', categories,
                                  categoryIndex, -1, type.id)}
                              >
                                <Icon name="arrowUp" size={15} />
                              </button>
                              <button
                                className="icon-btn" type="button"
                                disabled={busy
                                  || categoryIndex === categories.length - 1}
                                aria-label={`Move ${category.name} down`}
                                title="Move down"
                                onClick={() => moveHierarchyRow(
                                  'categories', categories,
                                  categoryIndex, 1, type.id)}
                              >
                                <Icon name="arrowDown" size={15} />
                              </button>
                              <button
                                className="btn btn-ghost btn-sm" type="button"
                                disabled={busy}
                                aria-label={`Edit ${category.name}`}
                                onClick={() => setCategoryForm({
                                  id: category.id, name: category.name,
                                  shopping_type_id: type.id,
                                })}
                              >
                                Edit
                              </button>
                              <button
                                className="btn btn-ghost btn-sm" type="button"
                                disabled={busy}
                                aria-label={`Delete ${category.name}`}
                                onClick={() => setDeletingCategory(category)}
                              >
                                Delete
                              </button>
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="muted small shopping-hierarchy-empty">
                        No categories inside this type yet — add one,
                        for example Apple inside Fruits.
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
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
                <span className={`switch-row shopping-switch-row ${listForm.is_template ? 'is-on' : 'is-off'}`} style={{ padding: 0 }}>
                  <span className="small switch-state-label">
                    {listForm.is_template
                      ? 'Template — create fresh lists from it'
                      : 'Regular shopping list'}
                  </span>
                  <span className="switch">
                    <input
                      type="checkbox" role="switch" aria-checked={Boolean(listForm.is_template)}
                      checked={Boolean(listForm.is_template)}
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
              {classificationFields(
                itemForm, setItemForm, 'item', !itemForm.id)}
              <p className="muted small" style={{ gridColumn: '1 / -1', lineHeight: 1.55 }}>
                {itemForm.legacyName ? (
                  <>
                    This item keeps its own name:{' '}
                    <strong data-no-translate="">{itemForm.legacyName}</strong>
                    . Its type and category only file it in the list.
                  </>
                ) : (
                  'The Type and Category are the item — for example '
                  + 'Fruits, then Apple. Categories belong inside a '
                  + 'type; add, rename, reorder or delete them in '
                  + 'Shopping types & categories below.'
                )}
              </p>
              <Field label="Quantity">
                <QuantityStepper
                  editable
                  value={itemForm.quantity}
                  fractional={itemForm.fractional}
                  ariaLabel="Quantity"
                  onStep={(direction) => setItemForm((prev) => ({
                    ...prev,
                    quantity: String(nextShoppingQuantity(
                      parseNumber(prev.quantity) || 1, direction,
                      { fractional: prev.fractional })),
                  }))}
                  onChange={(v) => setItemForm((prev) => ({
                    ...prev, quantity: v,
                    fractional: prev.fractional
                      || isFractionalQuantity(parseNumber(v)),
                  }))}
                />
              </Field>
              <Field label="Unit">
                <input
                  value={itemForm.unit} list="shopping-units" autoComplete="off"
                  onChange={(e) => setItemForm({ ...itemForm, unit: e.target.value })}
                  placeholder="pcs, kg, l, pack…"
                />
              </Field>
              <Field label="Checked">
                <span className={`switch-row shopping-switch-row ${itemForm.checked ? 'is-on' : 'is-off'}`} style={{ padding: 0 }}>
                  <span className="small switch-state-label">{itemForm.checked ? 'Bought' : 'Not bought yet'}</span>
                  <span className="switch">
                    <input
                      type="checkbox" role="switch" aria-checked={Boolean(itemForm.checked)}
                      checked={itemForm.checked}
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
                  <strong>{userText(selected.name)}</strong>, all unchecked and ready
                  for the next shop. The template stays unchanged.</>
                : <>A reusable copy of <strong>{userText(selected.name)}</strong> with
                  every item unchecked, including quantity, unit,
                  shopping type and category. This list stays unchanged.</>}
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
            {' '}<strong>{userText(selected.name)}</strong> so the whole list is ready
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
            {' '}<strong>{userText(selected.name)}</strong>? The {totals.remaining_items} remaining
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
          name={userText(deletingList.name)}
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
          name={itemDisplay(deletingItem).name}
          onCancel={() => setDeletingItem(null)}
          onConfirm={async () => {
            await api(`/shopping/items/${deletingItem.id}`, { method: 'DELETE' });
            setNotice('Item deleted.');
            setDeletingItem(null);
            await load(selected.id);
          }}
        />
      )}
      {typeForm && (
        <Modal
          title={typeForm.id ? 'Edit shopping type' : 'Add shopping type'}
          onClose={() => setTypeForm(null)}
          dismissible={!busy}
        >
          <form onSubmit={saveType}>
            <div className="form-grid">
              <Field label="Shopping type name" span>
                <input
                  value={typeForm.name} required autoFocus
                  onChange={(e) => setTypeForm({
                    ...typeForm, name: e.target.value,
                  })}
                  placeholder="e.g. Fruits"
                />
              </Field>
            </div>
            <p className="muted small" style={{ marginTop: 10, lineHeight: 1.55 }}>
              Categories live inside the type. Renaming a type also
              renames it on every item filed under it.
            </p>
            <div className="form-actions">
              <button type="button" className="btn btn-ghost" disabled={busy}
                onClick={() => setTypeForm(null)}>Cancel</button>
              <button type="submit" className="btn btn-gold" disabled={busy}>
                {busy ? 'Saving…' : typeForm.id ? 'Save type' : 'Add type'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {categoryForm && (
        <Modal
          title={categoryForm.id ? 'Edit category' : 'Add category'}
          onClose={() => setCategoryForm(null)}
          dismissible={!busy}
        >
          <form onSubmit={saveCategory}>
            <div className="form-grid">
              <Field label="Category name" span>
                <input
                  value={categoryForm.name} required autoFocus
                  onChange={(e) => setCategoryForm({
                    ...categoryForm, name: e.target.value,
                  })}
                  placeholder="e.g. Apple"
                />
              </Field>
              <Field label="Shopping type" span>
                <select
                  value={categoryForm.shopping_type_id || ''}
                  aria-label="Shopping type"
                  onChange={(e) => setCategoryForm({
                    ...categoryForm, shopping_type_id: e.target.value,
                  })}
                >
                  <option value="">Choose a type</option>
                  {hierarchy.types.map((type) => (
                    <option
                      key={type.id} value={type.id} {...noTranslateProps(type)}
                    >
                      {type.name}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <p className="muted small" style={{ marginTop: 10, lineHeight: 1.55 }}>
              The category sits inside this shopping type, and only
              appears when that type is chosen for an item.
            </p>
            <div className="form-actions">
              <button type="button" className="btn btn-ghost" disabled={busy}
                onClick={() => setCategoryForm(null)}>Cancel</button>
              <button type="submit" className="btn btn-gold" disabled={busy}>
                {busy ? 'Saving…' : categoryForm.id ? 'Save category' : 'Add category'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {deletingType && (
        <ConfirmDelete
          name={deletingType.name}
          note="The shopping type and every category inside it will be deleted. Items filed under it are kept and keep their type and category names."
          onCancel={() => setDeletingType(null)}
          onConfirm={async () => {
            const result = await api(`/shopping/types/${deletingType.id}`,
              { method: 'DELETE' });
            setNotice(result?.message || 'Shopping type deleted.');
            setDeletingType(null);
            await load(selectedId);
          }}
        />
      )}
      {deletingCategory && (
        <ConfirmDelete
          name={deletingCategory.name}
          note="The category will be deleted. Items filed under it are kept and keep their type and category names."
          onCancel={() => setDeletingCategory(null)}
          onConfirm={async () => {
            const result = await api(
              `/shopping/categories/${deletingCategory.id}`,
              { method: 'DELETE' });
            setNotice(result?.message || 'Shopping category deleted.');
            setDeletingCategory(null);
            await load(selectedId);
          }}
        />
      )}
    </div>
  );
}
