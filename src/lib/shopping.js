/**
 * Shopping list / checklist (v13.4.0) — pure helpers shared by the
 * Supabase adapter (src/api.js), the Shopping view and the tests.
 *
 * A shopping list is a checklist only: name / date / store on the
 * list, and name / quantity / unit / category / note / checked on
 * each item. There are deliberately NO price fields and NO money
 * totals anywhere in this module — progress is counted in items.
 */

export const SHOPPING_CATEGORIES = [
  'Groceries', 'Fruit & vegetables', 'Meat & fish', 'Dairy & eggs',
  'Bakery', 'Drinks', 'Household', 'Cleaning', 'Personal care',
  'Baby & children', 'Pet', 'Pharmacy', 'Other',
];

export const SHOPPING_UNITS = [
  'pcs', 'pack', 'box', 'bag', 'bottle', 'can', 'jar',
  'kg', 'g', 'l', 'ml', 'dozen',
];

const numOr = (value, fallback) => {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

/** Quantity as stored/displayed: a positive number, default 1. */
export function shoppingQuantity(item) {
  const q = numOr(item?.quantity ?? item?.qty, 1);
  return q > 0 ? q : 1;
}

export const isChecked = (item) => item?.checked === true
  || item?.checked === 1 || item?.checked === 'true';

/**
 * Checklist order: unchecked items first (what still has to be
 * bought), then checked items; inside each group the user's order
 * (sort_order, then creation, then name) is kept. Never mutates.
 */
export function sortShoppingItems(items) {
  return [...(items || [])].sort((a, b) => {
    const byChecked = Number(isChecked(a)) - Number(isChecked(b));
    if (byChecked) return byChecked;
    const byOrder = numOr(a?.sort_order, 0) - numOr(b?.sort_order, 0);
    if (byOrder) return byOrder;
    const byCreated = String(a?.created_at || '')
      .localeCompare(String(b?.created_at || ''));
    if (byCreated) return byCreated;
    return String(a?.name || '').localeCompare(String(b?.name || ''))
      || String(a?.id || '').localeCompare(String(b?.id || ''));
  });
}

/**
 * Item-count progress for one list (or any item set): totals are
 * counts, never money. `progress_percent` is checked / total.
 */
export function shoppingTotals(items) {
  const rows = items || [];
  const total = rows.length;
  const checked = rows.filter(isChecked).length;
  const remaining = total - checked;
  return {
    total_items: total,
    checked_items: checked,
    remaining_items: remaining,
    unchecked_items: remaining,
    progress_percent: total ? Math.round((checked / total) * 1000) / 10 : 0,
    complete: total > 0 && remaining === 0,
  };
}

/** "2 kg", "3 pcs", or just the quantity when no unit was given. */
export function formatQuantity(item) {
  const q = shoppingQuantity(item);
  const text = Number.isInteger(q) ? String(q)
    : String(Math.round(q * 1000) / 1000);
  const unit = String(item?.unit || '').trim();
  return unit ? `${text} ${unit}` : text;
}

/** Name for a duplicated list: "Weekly shop (copy)", then "(copy 2)"… */
export function duplicateListName(name, existingNames = []) {
  const base = String(name || '').trim() || 'Shopping list';
  const taken = new Set((existingNames || []).map((n) => String(n || '').trim()));
  const first = `${base} (copy)`;
  if (!taken.has(first)) return first;
  for (let i = 2; ; i += 1) {
    const candidate = `${base} (copy ${i})`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** Group items by category for display, unchecked first in each group. */
export function groupShoppingItems(items) {
  const groups = new Map();
  for (const item of sortShoppingItems(items)) {
    const category = String(item?.category || '').trim() || 'Other';
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category).push(item);
  }
  return [...groups.entries()].map(([category, rows]) => ({
    category,
    items: rows,
    ...shoppingTotals(rows),
  }));
}
