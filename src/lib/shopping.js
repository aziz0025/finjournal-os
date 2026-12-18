/**
 * Shopping lists / checklist / reusable templates (v13.5.0) — pure
 * helpers shared by the Supabase adapter (src/api.js), the Shopping
 * view and the tests.
 *
 * A shopping list is a checklist only: name / date / store / notes /
 * is_template on the list, and name / quantity / unit / type /
 * subtype / category / note / checked on each item. Type, subtype
 * and category are free text: the defaults below are offered in the
 * item form (datalists), and any custom value the user types is
 * saved on the item and offered again next time. There are
 * deliberately NO price fields and NO money totals anywhere in this
 * module — progress is counted in items.
 *
 * Templates (v13.5.0) are ordinary lists flagged is_template: save
 * any list as a template, create a fresh unchecked list from a
 * template, duplicate any list, or reset (uncheck) a list in place
 * for the next shop.
 */

export const SHOPPING_TYPES = [
  'Food', 'Drink', 'Household', 'Personal care', 'Cleaning',
  'Health & pharmacy', 'Baby & children', 'Pet', 'Other',
];

export const SHOPPING_SUBTYPES_BY_TYPE = {
  Food: [
    'Fruit & vegetables', 'Meat & fish', 'Dairy & eggs', 'Bakery',
    'Pantry', 'Frozen', 'Snacks & sweets', 'Ready meals', 'Spices & oils',
  ],
  Drink: [
    'Water', 'Juice', 'Soft drinks', 'Tea & coffee', 'Milk alternatives',
    'Alcohol-free', 'Other drinks',
  ],
  Household: [
    'Kitchen', 'Laundry', 'Paper goods', 'Storage', 'Tools & repairs',
    'Batteries & bulbs', 'Other household',
  ],
  'Personal care': [
    'Hair', 'Skin', 'Dental', 'Hygiene', 'Shaving', 'Cosmetics',
  ],
  Cleaning: [
    'Kitchen cleaning', 'Bathroom cleaning', 'Laundry detergent',
    'Dishwashing', 'Floor care', 'Rubbish bags', 'Other cleaning',
  ],
  'Health & pharmacy': [
    'Medicine', 'Vitamins', 'First aid', 'Other health',
  ],
  'Baby & children': [
    'Nappies & wipes', 'Baby food', 'Children', 'Other baby & children',
  ],
  Pet: ['Pet food', 'Pet care', 'Other pet'],
  Other: ['Other'],
};

export const SHOPPING_SUBTYPES = [
  ...new Set(Object.values(SHOPPING_SUBTYPES_BY_TYPE).flat()),
];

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

/** A reusable template is a list flagged is_template (v13.5.0). */
export const isTemplateList = (list) => list?.is_template === true
  || list?.is_template === 1 || list?.is_template === 'true'
  || list?.template === true;

/** Trimmed type / subtype / category of an item ('' when unset). */
export const itemType = (item) => String(item?.type ?? item?.item_type ?? '').trim();
export const itemSubtype = (item) => String(item?.subtype ?? '').trim();
export const itemCategory = (item) => String(item?.category ?? '').trim();

/** "Food / Dairy & eggs / Groceries" — only the parts that are set. */
export function classificationLabel(item) {
  return [itemType(item), itemSubtype(item), itemCategory(item)]
    .filter(Boolean).join(' / ');
}

/**
 * Datalist options for one classification field: the sensible
 * defaults first, then every custom value already used on the
 * user's items (so custom types/subtypes/categories are offered
 * again), de-duplicated case-insensitively, order preserved.
 */
export function classificationOptions(field, items = [], typeValue = '') {
  const defaults = field === 'type' ? SHOPPING_TYPES
    : field === 'subtype'
      ? (SHOPPING_SUBTYPES_BY_TYPE[String(typeValue || '').trim()]
        || SHOPPING_SUBTYPES)
      : SHOPPING_CATEGORIES;
  const seen = new Set();
  const options = [];
  const add = (value) => {
    const text = String(value || '').trim();
    const key = text.toLowerCase();
    if (text && !seen.has(key)) { seen.add(key); options.push(text); }
  };
  defaults.forEach(add);
  for (const item of items || []) {
    add(field === 'type' ? itemType(item)
      : field === 'subtype' ? itemSubtype(item) : itemCategory(item));
  }
  return options;
}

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

function uniqueName(base, existingNames, suffix) {
  const taken = new Set((existingNames || [])
    .map((n) => String(n || '').trim().toLowerCase()));
  const first = `${base}${suffix}`;
  if (!taken.has(first.toLowerCase())) return first;
  for (let i = 2; ; i += 1) {
    const candidate = `${base}${suffix} ${i}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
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

/** Name for a template saved from a list: "Weekly shop template"… */
export function templateListName(name, existingNames = []) {
  const base = String(name || '').trim() || 'Shopping list';
  if (/\btemplate$/i.test(base)) {
    return uniqueName(base, existingNames, '');
  }
  return uniqueName(base, existingNames, ' template');
}

/**
 * Suggested name for a new list created from a template: the
 * template name without its trailing "template" word.
 */
export function listNameFromTemplate(name, existingNames = []) {
  const stripped = String(name || '').trim()
    .replace(/\s+template$/i, '').trim() || 'Shopping list';
  const taken = new Set((existingNames || [])
    .map((n) => String(n || '').trim().toLowerCase()));
  if (!taken.has(stripped.toLowerCase())) return stripped;
  return uniqueName(stripped, existingNames, ' (copy)');
}

/** Group items by type / subtype / category, unchecked first in each. */
export function groupShoppingItemsBy(items, field = 'category') {
  const valueOf = field === 'type' ? itemType
    : field === 'subtype' ? itemSubtype : itemCategory;
  const groups = new Map();
  for (const item of sortShoppingItems(items)) {
    const name = valueOf(item) || 'Other';
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(item);
  }
  return [...groups.entries()].map(([name, rows]) => ({
    name,
    [field]: name,
    items: rows,
    ...shoppingTotals(rows),
  }));
}

/** Group items by category for display, unchecked first in each group. */
export function groupShoppingItems(items) {
  return groupShoppingItemsBy(items, 'category');
}
