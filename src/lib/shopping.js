/**
 * Shopping lists / checklist / reusable templates — pure helpers
 * shared by the Supabase adapter (src/api.js), the Shopping view
 * and the tests.
 *
 * A shopping list is a checklist only: name / date / store / notes /
 * is_template on the list, and name / quantity / unit / type /
 * category / note / checked on each item. Since v13.17.8 the
 * classification is a real per-user hierarchy, like Finance:
 * editable Shopping Types, each containing editable Categories
 * inside it (shopping_types / shopping_categories rows, seeded
 * from SHOPPING_PRESET_TYPES below, then fully the user's own —
 * add / edit / delete / reorder in Shopping). An item links to one
 * type and one category of that type; the category picker is
 * filtered by the chosen type. The item's text type/category are
 * kept as a snapshot of the linked names, so deleting a type or
 * category never loses what an item was filed under, and the
 * pre-v13.17.8 free-text subtype survives as a legacy snapshot
 * (see mapLegacyShoppingClassification for the migration mapping).
 * There are deliberately NO price fields and NO money totals
 * anywhere in this module — progress is counted in items.
 *
 * Since v13.17.8 the Type + Category define a new item (Fruits /
 * Apple): the add form has no free-text item name, a new item is
 * stored and shown under its Category name, and every list and
 * template row carries touch-friendly - quantity + controls.
 * Items created earlier with their own custom name keep that name
 * exactly (see shoppingItemDisplay); only an item whose stored
 * name is its category name follows the category. Item rows are
 * grouped under their Type heading, unclassified items last.
 *
 * Templates are ordinary lists flagged is_template: save any list
 * as a template, create a fresh unchecked list from a template,
 * duplicate any list, or reset (uncheck) a list in place for the
 * next shop. Template items use the same type/category hierarchy.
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

/**
 * "Fruits / Apple" for a hierarchy-linked item (the legacy subtype
 * snapshot is not shown again), or the old
 * "Food / Dairy & eggs / Groceries" triple for an unlinked legacy
 * item. Only the parts that are set.
 */
export function classificationLabel(item) {
  if (item?.shopping_type_id || item?.shopping_category_id) {
    return [itemType(item), itemCategory(item)].filter(Boolean).join(' / ');
  }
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


/* --- Quantity stepper (v13.17.8) -----------------------------------
 * Whole quantities step by 1 and never go below 1 pack. A
 * fractional quantity (e.g. 0.5 kg) steps by 0.5 and never goes
 * below 0.5. `fractional` may be passed explicitly so an item that
 * started fractional keeps its 0.5 steps while it passes through a
 * whole value (0.5 -> 1 -> 1.5) during one editing session; by
 * default it is derived from the current quantity. The result is
 * never zero or negative. */
export const isFractionalQuantity = (quantity) => {
  const q = Number(quantity);
  return Number.isFinite(q) && q > 0 && !Number.isInteger(q);
};

export function shoppingQuantityStep(quantity, fractional) {
  const isFractional = fractional ?? isFractionalQuantity(quantity);
  return isFractional ? 0.5 : 1;
}

export function shoppingQuantityMinimum(quantity, fractional) {
  const isFractional = fractional ?? isFractionalQuantity(quantity);
  return isFractional ? 0.5 : 1;
}

export function nextShoppingQuantity(quantity, direction, options = {}) {
  const current = shoppingQuantity({ quantity });
  const fractional = options.fractional ?? isFractionalQuantity(current);
  const step = shoppingQuantityStep(current, fractional);
  const minimum = shoppingQuantityMinimum(current, fractional);
  const delta = Number(direction) < 0 ? -step : step;
  const next = Math.round((current + delta) * 1000) / 1000;
  return Math.max(minimum, next);
}

export function canDecreaseShoppingQuantity(quantity, options = {}) {
  const current = shoppingQuantity({ quantity });
  return current > shoppingQuantityMinimum(current, options.fractional);
}

/* --- Item display name (v13.17.8) ----------------------------------
 * A new item is defined by Type + Category and displayed under its
 * Category name. An older item with a custom name of its own
 * (stored name different from its category snapshot) keeps that
 * name exactly and is never renamed by a category change. */
const sameShoppingName = (a, b) => String(a || '').trim().toLowerCase()
  === String(b || '').trim().toLowerCase();

export function isCustomShoppingItemName(item) {
  const name = String(item?.name || '').trim();
  if (!name) return false;
  const category = itemCategory(item);
  return !category || !sameShoppingName(name, category);
}

/**
 * { name, custom, categoryRow } for one item row. `custom` names
 * are the user's own text (never translated); a category-derived
 * name follows the live category row when there is one, so a
 * renamed category renames its derived items, while the stored
 * snapshot keeps the name if the category was deleted.
 */
export function shoppingItemDisplay(item, categoryRow = null) {
  if (isCustomShoppingItemName(item)) {
    return { name: String(item.name).trim(), custom: true, categoryRow };
  }
  const name = String(categoryRow?.name || itemCategory(item)
    || item?.name || '').trim();
  return { name, custom: false, categoryRow };
}

/**
 * The name to store when an item is saved: a legacy custom name is
 * preserved verbatim; otherwise the chosen Category name defines
 * the item; with no category the existing name is kept.
 */
export function shoppingItemNameForSave({ existing = null, categoryName = '' } = {}) {
  if (existing && isCustomShoppingItemName(existing)) {
    return String(existing.name).trim();
  }
  return String(categoryName || '').trim()
    || String(existing?.name || '').trim();
}

/**
 * Group item rows under their Shopping Type heading (v13.17.8):
 * groups follow the hierarchy type order, a type that only
 * survives as an item snapshot (its type row was deleted, or a
 * legacy label) keeps its own heading after the live types, and
 * unclassified items come last under "Unclassified". Inside a
 * group unchecked items stay first (the checked/remaining filter
 * is applied by the caller before grouping), then categories in
 * hierarchy order, then the user's item order. Works the same for
 * lists and templates. Never mutates.
 */
export function groupShoppingItemsByType(items, types = [], categories = []) {
  const typeRows = sortShoppingHierarchyRows(types);
  const typeById = new Map(typeRows.map((row) => [String(row.id), row]));
  const categoryById = new Map((categories || [])
    .map((row) => [String(row.id), row]));
  const groups = new Map();
  const groupFor = (key, init) => {
    if (!groups.has(key)) groups.set(key, { ...init, items: [] });
    return groups.get(key);
  };
  for (const item of items || []) {
    const typeRow = item?.shopping_type_id
      ? typeById.get(String(item.shopping_type_id)) : null;
    const snapshot = itemType(item);
    if (typeRow) {
      groupFor(`type:${typeRow.id}`, {
        key: `type:${typeRow.id}`, typeId: typeRow.id,
        name: typeRow.name, typeRow, unclassified: false,
        order: typeRows.indexOf(typeRow),
      }).items.push(item);
    } else if (snapshot) {
      groupFor(`snapshot:${snapshot.toLowerCase()}`, {
        key: `snapshot:${snapshot.toLowerCase()}`, typeId: null,
        name: snapshot, typeRow: null, unclassified: false,
        order: typeRows.length + groups.size,
      }).items.push(item);
    } else {
      groupFor('unclassified', {
        key: 'unclassified', typeId: null, name: 'Unclassified',
        typeRow: null, unclassified: true, order: Number.MAX_SAFE_INTEGER,
      }).items.push(item);
    }
  }
  const categoryOrder = (item) => {
    const row = item?.shopping_category_id
      ? categoryById.get(String(item.shopping_category_id)) : null;
    return row ? numOr(row.sort_order, 0) : Number.MAX_SAFE_INTEGER;
  };
  return [...groups.values()]
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
    .map(({ order, ...group }) => {
      const rows = [...group.items].sort((a, b) => {
        const byChecked = Number(isChecked(a)) - Number(isChecked(b));
        if (byChecked) return byChecked;
        const byCategory = categoryOrder(a) - categoryOrder(b);
        if (byCategory) return byCategory;
        const byOrder = numOr(a?.sort_order, 0) - numOr(b?.sort_order, 0);
        if (byOrder) return byOrder;
        const byCreated = String(a?.created_at || '')
          .localeCompare(String(b?.created_at || ''));
        if (byCreated) return byCreated;
        return String(a?.name || '').localeCompare(String(b?.name || ''))
          || String(a?.id || '').localeCompare(String(b?.id || ''));
      });
      return { ...group, items: rows, ...shoppingTotals(rows) };
    });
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

/* ------------------------------------------------------------------ */
/* Shopping Types -> Categories hierarchy (v13.17.8)                   */
/* ------------------------------------------------------------------ */

/**
 * Per-user presets seeded once (SQL seed_shopping_hierarchy() and
 * the app's restore self-heal share this list; the SQL delta carries
 * the same keys/names/order). Each type contains its categories.
 * `name` is the English label stored on the user's row; `de`/`fa`
 * are the preset label translations (also in i18n-dictionary.js,
 * which is what the DOM translator applies). A preset row the user
 * renames, and every user-entered row, is shown exactly as typed —
 * see isUnrenamedShoppingPreset. Presets are starting points only:
 * the user can rename, delete and reorder all of them.
 */
const presetCat = (typeKey, { slug, name, de, fa }) => ({
  key: `${typeKey}.${slug}`, name, de, fa,
});

export const SHOPPING_PRESET_TYPES = [
  {
    key: 'fruits', name: 'Fruits', de: 'Obst', fa: 'میوه‌ها',
    categories: [
      presetCat('fruits', { slug: 'apple', name: 'Apple', de: 'Apfel', fa: 'سیب' }),
      presetCat('fruits', { slug: 'orange', name: 'Orange', de: 'Orange', fa: 'مالته' }),
      presetCat('fruits', { slug: 'pomegranate', name: 'Pomegranate', de: 'Granatapfel', fa: 'انار' }),
      presetCat('fruits', { slug: 'banana', name: 'Banana', de: 'Banane', fa: 'کیله' }),
      presetCat('fruits', { slug: 'grapes', name: 'Grapes', de: 'Trauben', fa: 'انگور' }),
      presetCat('fruits', { slug: 'pear', name: 'Pear', de: 'Birne', fa: 'ناک' }),
      presetCat('fruits', { slug: 'peach', name: 'Peach', de: 'Pfirsich', fa: 'شفتالو' }),
      presetCat('fruits', { slug: 'melon', name: 'Melon', de: 'Melone', fa: 'خربوزه' }),
      presetCat('fruits', { slug: 'berries', name: 'Berries', de: 'Beeren', fa: 'انواع توت' }),
      presetCat('fruits', { slug: 'lemon', name: 'Lemon', de: 'Zitrone', fa: 'لیمو' }),
      presetCat('fruits', { slug: 'other', name: 'Other fruits', de: 'Anderes Obst', fa: 'سایر میوه‌ها' }),
    ],
  },
  {
    key: 'vegetables', name: 'Vegetables', de: 'Gemüse', fa: 'سبزیجات',
    categories: [
      presetCat('vegetables', { slug: 'potato', name: 'Potato', de: 'Kartoffel', fa: 'کچالو' }),
      presetCat('vegetables', { slug: 'onion', name: 'Onion', de: 'Zwiebel', fa: 'پیاز' }),
      presetCat('vegetables', { slug: 'tomato', name: 'Tomato', de: 'Tomate', fa: 'بادنجان رومی' }),
      presetCat('vegetables', { slug: 'cucumber', name: 'Cucumber', de: 'Gurke', fa: 'بادرنگ' }),
      presetCat('vegetables', { slug: 'carrot', name: 'Carrot', de: 'Karotte', fa: 'زردک' }),
      presetCat('vegetables', { slug: 'pepper', name: 'Pepper', de: 'Paprika', fa: 'مرچ' }),
      presetCat('vegetables', { slug: 'garlic', name: 'Garlic', de: 'Knoblauch', fa: 'سیر' }),
      presetCat('vegetables', { slug: 'leafy-greens', name: 'Leafy greens', de: 'Blattgemüse', fa: 'سبزی‌های برگ‌دار' }),
      presetCat('vegetables', { slug: 'herbs', name: 'Herbs', de: 'Kräuter', fa: 'سبزی‌های معطر' }),
      presetCat('vegetables', { slug: 'other', name: 'Other vegetables', de: 'Anderes Gemüse', fa: 'سایر سبزیجات' }),
    ],
  },
  {
    key: 'liquids-drinks', name: 'Liquids / Drinks', de: 'Flüssigkeiten / Getränke', fa: 'مایعات / نوشیدنی‌ها',
    categories: [
      presetCat('liquids-drinks', { slug: 'water', name: 'Water', de: 'Wasser', fa: 'آب' }),
      presetCat('liquids-drinks', { slug: 'milk', name: 'Milk', de: 'Milch', fa: 'شیر' }),
      presetCat('liquids-drinks', { slug: 'juice', name: 'Juice', de: 'Saft', fa: 'آبمیوه' }),
      presetCat('liquids-drinks', { slug: 'soft-drinks', name: 'Soft drinks', de: 'Erfrischungsgetränke', fa: 'نوشابه‌ها' }),
      presetCat('liquids-drinks', { slug: 'tea', name: 'Tea', de: 'Tee', fa: 'چای' }),
      presetCat('liquids-drinks', { slug: 'coffee', name: 'Coffee', de: 'Kaffee', fa: 'قهوه' }),
      presetCat('liquids-drinks', { slug: 'yogurt-drink', name: 'Yogurt drink', de: 'Trinkjoghurt', fa: 'دوغ' }),
      presetCat('liquids-drinks', { slug: 'other', name: 'Other drinks', de: 'Andere Getränke', fa: 'نوشیدنی‌های دیگر' }),
    ],
  },
  {
    key: 'meat-fish', name: 'Meat & Fish', de: 'Fleisch & Fisch', fa: 'گوشت و ماهی',
    categories: [
      presetCat('meat-fish', { slug: 'beef', name: 'Beef', de: 'Rindfleisch', fa: 'گوشت گاو' }),
      presetCat('meat-fish', { slug: 'chicken', name: 'Chicken', de: 'Hähnchen', fa: 'گوشت مرغ' }),
      presetCat('meat-fish', { slug: 'lamb', name: 'Lamb', de: 'Lammfleisch', fa: 'گوشت گوسفند' }),
      presetCat('meat-fish', { slug: 'fish', name: 'Fish', de: 'Fisch', fa: 'ماهی' }),
      presetCat('meat-fish', { slug: 'minced-meat', name: 'Minced meat', de: 'Hackfleisch', fa: 'گوشت چرخ‌کرده' }),
      presetCat('meat-fish', { slug: 'sausages', name: 'Sausages', de: 'Würstchen', fa: 'ساسج' }),
      presetCat('meat-fish', { slug: 'other', name: 'Other meat & fish', de: 'Anderes Fleisch & Fisch', fa: 'سایر گوشت و ماهی' }),
    ],
  },
  {
    key: 'dairy-eggs', name: 'Dairy & Eggs', de: 'Milchprodukte & Eier', fa: 'لبنیات و تخم‌مرغ',
    categories: [
      presetCat('dairy-eggs', { slug: 'milk', name: 'Milk', de: 'Milch', fa: 'شیر' }),
      presetCat('dairy-eggs', { slug: 'cheese', name: 'Cheese', de: 'Käse', fa: 'پنیر' }),
      presetCat('dairy-eggs', { slug: 'yogurt', name: 'Yogurt', de: 'Joghurt', fa: 'ماست' }),
      presetCat('dairy-eggs', { slug: 'butter', name: 'Butter', de: 'Butter', fa: 'مسکه' }),
      presetCat('dairy-eggs', { slug: 'cream', name: 'Cream', de: 'Sahne', fa: 'قیماق' }),
      presetCat('dairy-eggs', { slug: 'eggs', name: 'Eggs', de: 'Eier', fa: 'تخم‌مرغ' }),
      presetCat('dairy-eggs', { slug: 'other', name: 'Other dairy & eggs', de: 'Andere Milchprodukte & Eier', fa: 'سایر لبنیات و تخم‌مرغ' }),
    ],
  },
  {
    key: 'bakery', name: 'Bakery', de: 'Bäckerei', fa: 'نانوایی',
    categories: [
      presetCat('bakery', { slug: 'bread', name: 'Bread', de: 'Brot', fa: 'نان' }),
      presetCat('bakery', { slug: 'flatbread', name: 'Flatbread', de: 'Fladenbrot', fa: 'نان لواش' }),
      presetCat('bakery', { slug: 'rolls', name: 'Rolls', de: 'Brötchen', fa: 'نان رول' }),
      presetCat('bakery', { slug: 'cake-pastries', name: 'Cake & pastries', de: 'Kuchen & Gebäck', fa: 'کیک و شیرینی' }),
      presetCat('bakery', { slug: 'other', name: 'Other bakery', de: 'Andere Backwaren', fa: 'سایر نانوایی' }),
    ],
  },
  {
    key: 'pantry', name: 'Pantry', de: 'Vorratskammer', fa: 'انبار مواد غذایی',
    categories: [
      presetCat('pantry', { slug: 'rice', name: 'Rice', de: 'Reis', fa: 'برنج' }),
      presetCat('pantry', { slug: 'pasta', name: 'Pasta', de: 'Nudeln', fa: 'ماکارونی' }),
      presetCat('pantry', { slug: 'flour', name: 'Flour', de: 'Mehl', fa: 'آرد' }),
      presetCat('pantry', { slug: 'sugar', name: 'Sugar', de: 'Zucker', fa: 'بوره' }),
      presetCat('pantry', { slug: 'salt', name: 'Salt', de: 'Salz', fa: 'نمک' }),
      presetCat('pantry', { slug: 'oil', name: 'Oil', de: 'Öl', fa: 'روغن' }),
      presetCat('pantry', { slug: 'spices', name: 'Spices', de: 'Gewürze', fa: 'مساله‌جات' }),
      presetCat('pantry', { slug: 'beans-lentils', name: 'Beans & lentils', de: 'Bohnen & Linsen', fa: 'لوبیا و دال' }),
      presetCat('pantry', { slug: 'canned-food', name: 'Canned food', de: 'Konserven', fa: 'کنسرو' }),
      presetCat('pantry', { slug: 'other', name: 'Other pantry', de: 'Anderer Vorrat', fa: 'سایر مواد خشک' }),
    ],
  },
  {
    key: 'frozen', name: 'Frozen', de: 'Tiefkühl', fa: 'منجمد',
    categories: [
      presetCat('frozen', { slug: 'vegetables', name: 'Frozen vegetables', de: 'Tiefkühlgemüse', fa: 'سبزیجات منجمد' }),
      presetCat('frozen', { slug: 'meat', name: 'Frozen meat', de: 'Tiefkühlfleisch', fa: 'گوشت منجمد' }),
      presetCat('frozen', { slug: 'ready-meals', name: 'Ready meals', de: 'Fertiggerichte', fa: 'غذاهای آماده' }),
      presetCat('frozen', { slug: 'ice-cream', name: 'Ice cream', de: 'Eis', fa: 'آیسکریم' }),
      presetCat('frozen', { slug: 'other', name: 'Other frozen', de: 'Andere Tiefkühlwaren', fa: 'سایر منجمد' }),
    ],
  },
  {
    key: 'snacks-sweets', name: 'Snacks & Sweets', de: 'Snacks & Süßigkeiten', fa: 'تنقلات و شیرینی',
    categories: [
      presetCat('snacks-sweets', { slug: 'biscuits', name: 'Biscuits', de: 'Kekse', fa: 'بسکویت' }),
      presetCat('snacks-sweets', { slug: 'chocolate', name: 'Chocolate', de: 'Schokolade', fa: 'چاکلیت' }),
      presetCat('snacks-sweets', { slug: 'nuts-dried-fruit', name: 'Nuts & dried fruit', de: 'Nüsse & Trockenfrüchte', fa: 'مغزها و میوه خشک' }),
      presetCat('snacks-sweets', { slug: 'crisps', name: 'Crisps', de: 'Chips', fa: 'چپس' }),
      presetCat('snacks-sweets', { slug: 'other', name: 'Other snacks & sweets', de: 'Andere Snacks & Süßigkeiten', fa: 'سایر تنقلات و شیرینی' }),
    ],
  },
  {
    key: 'household', name: 'Household', de: 'Haushalt', fa: 'خانه',
    categories: [
      presetCat('household', { slug: 'kitchen', name: 'Kitchen', de: 'Küche', fa: 'آشپزخانه' }),
      presetCat('household', { slug: 'laundry', name: 'Laundry', de: 'Wäsche', fa: 'لباس‌شویی' }),
      presetCat('household', { slug: 'paper-goods', name: 'Paper goods', de: 'Papierwaren', fa: 'کالاهای کاغذی' }),
      presetCat('household', { slug: 'storage', name: 'Storage', de: 'Speicher', fa: 'فضای ذخیره‌سازی' }),
      presetCat('household', { slug: 'batteries-bulbs', name: 'Batteries & bulbs', de: 'Batterien & Glühbirnen', fa: 'باتری‌ها و لامپ‌ها' }),
      presetCat('household', { slug: 'other', name: 'Other household', de: 'Anderer Haushalt', fa: 'خانه دیگر' }),
    ],
  },
  {
    key: 'cleaning', name: 'Cleaning', de: 'Reinigung', fa: 'تمیزکاری',
    categories: [
      presetCat('cleaning', { slug: 'dishwashing', name: 'Dishwashing', de: 'Geschirrspülen', fa: 'ظرف‌شویی' }),
      presetCat('cleaning', { slug: 'laundry-detergent', name: 'Laundry detergent', de: 'Waschmittel', fa: 'مواد شوینده لباس' }),
      presetCat('cleaning', { slug: 'bathroom-cleaning', name: 'Bathroom cleaning', de: 'Badreinigung', fa: 'تمیزکاری حمام' }),
      presetCat('cleaning', { slug: 'floor-care', name: 'Floor care', de: 'Bodenpflege', fa: 'مراقبت کف' }),
      presetCat('cleaning', { slug: 'rubbish-bags', name: 'Rubbish bags', de: 'Müllbeutel', fa: 'کیسه‌های زباله' }),
      presetCat('cleaning', { slug: 'other', name: 'Other cleaning', de: 'Andere Reinigung', fa: 'تمیزکاری دیگر' }),
    ],
  },
  {
    key: 'personal-care', name: 'Personal Care', de: 'Körperpflege', fa: 'مراقبت شخصی',
    categories: [
      presetCat('personal-care', { slug: 'hair', name: 'Hair', de: 'Haare', fa: 'مو' }),
      presetCat('personal-care', { slug: 'skin', name: 'Skin', de: 'Haut', fa: 'پوست' }),
      presetCat('personal-care', { slug: 'dental', name: 'Dental', de: 'Zahnpflege', fa: 'دندان' }),
      presetCat('personal-care', { slug: 'hygiene', name: 'Hygiene', de: 'Hygiene', fa: 'بهداشت' }),
      presetCat('personal-care', { slug: 'shaving', name: 'Shaving', de: 'Rasieren', fa: 'اصلاح' }),
      presetCat('personal-care', { slug: 'other', name: 'Other personal care', de: 'Andere Körperpflege', fa: 'سایر مراقبت شخصی' }),
    ],
  },
  {
    key: 'health-pharmacy', name: 'Health & Pharmacy', de: 'Gesundheit & Apotheke', fa: 'صحت و دواخانه',
    categories: [
      presetCat('health-pharmacy', { slug: 'medicine', name: 'Medicine', de: 'Medizin', fa: 'دارو' }),
      presetCat('health-pharmacy', { slug: 'vitamins', name: 'Vitamins', de: 'Vitamine', fa: 'ویتامین‌ها' }),
      presetCat('health-pharmacy', { slug: 'first-aid', name: 'First aid', de: 'Erste Hilfe', fa: 'کمک‌های اولیه' }),
      presetCat('health-pharmacy', { slug: 'other', name: 'Other health', de: 'Andere Gesundheit', fa: 'سلامت دیگر' }),
    ],
  },
  {
    key: 'baby-children', name: 'Baby & Children', de: 'Baby & Kinder', fa: 'نوزاد و کودکان',
    categories: [
      presetCat('baby-children', { slug: 'nappies-wipes', name: 'Nappies & wipes', de: 'Windeln & Tücher', fa: 'پوشک و دستمال مرطوب' }),
      presetCat('baby-children', { slug: 'baby-food', name: 'Baby food', de: 'Babynahrung', fa: 'غذای نوزاد' }),
      presetCat('baby-children', { slug: 'childrens-items', name: "Children's items", de: 'Kinderartikel', fa: 'وسایل کودکان' }),
      presetCat('baby-children', { slug: 'other', name: 'Other baby & children', de: 'Andere Baby & Kinder', fa: 'نوزاد و کودکان دیگر' }),
    ],
  },
  {
    key: 'pet', name: 'Pet', de: 'Haustier', fa: 'حیوان خانگی',
    categories: [
      presetCat('pet', { slug: 'pet-food', name: 'Pet food', de: 'Haustierfutter', fa: 'غذای حیوان خانگی' }),
      presetCat('pet', { slug: 'pet-care', name: 'Pet care', de: 'Haustierpflege', fa: 'مراقبت حیوان خانگی' }),
      presetCat('pet', { slug: 'other', name: 'Other pet', de: 'Anderes Haustier', fa: 'حیوان خانگی دیگر' }),
    ],
  },
  {
    key: 'other', name: 'Other', de: 'Andere', fa: 'دیگر',
    categories: [
      presetCat('other', { slug: 'other', name: 'Other', de: 'Andere', fa: 'دیگر' }),
    ],
  },
];

export const SHOPPING_PRESET_TYPE_BY_KEY = new Map(
  SHOPPING_PRESET_TYPES.map((type) => [type.key, type]));
export const SHOPPING_PRESET_CATEGORY_BY_KEY = new Map(
  SHOPPING_PRESET_TYPES.flatMap((type) => type.categories
    .map((category) => [category.key, { ...category, typeKey: type.key }])));

/**
 * True while a row is still the untouched preset (preset_key set and
 * the stored name is still the preset English name). Only those
 * labels translate EN/DE/FA; a renamed preset or a user-entered
 * name is the user's own text and is never translated.
 */
export function isUnrenamedShoppingPreset(row) {
  const key = String(row?.preset_key || '').trim();
  if (!key) return false;
  const preset = SHOPPING_PRESET_TYPE_BY_KEY.get(key)
    || SHOPPING_PRESET_CATEGORY_BY_KEY.get(key);
  return Boolean(preset) && String(row?.name || '').trim() === preset.name;
}

/** Hierarchy order: sort_order, then creation, then name. Never mutates. */
export function sortShoppingHierarchyRows(rows) {
  return [...(rows || [])].sort((a, b) => {
    const byOrder = numOr(a?.sort_order, 0) - numOr(b?.sort_order, 0);
    if (byOrder) return byOrder;
    const byCreated = String(a?.created_at || '')
      .localeCompare(String(b?.created_at || ''));
    if (byCreated) return byCreated;
    return String(a?.name || '').localeCompare(String(b?.name || ''))
      || String(a?.id || '').localeCompare(String(b?.id || ''));
  });
}

/** Categories inside one type, in hierarchy order (the picker filter). */
export function shoppingCategoriesForType(categories, typeId) {
  if (typeId === null || typeId === undefined || typeId === '') return [];
  return sortShoppingHierarchyRows((categories || [])
    .filter((category) => String(category.shopping_type_id) === String(typeId)));
}

/** Types with their categories nested, both in hierarchy order. */
export function nestShoppingHierarchy(types, categories) {
  return sortShoppingHierarchyRows(types).map((type) => ({
    ...type,
    categories: shoppingCategoriesForType(categories, type.id),
  }));
}

/* --- Legacy (pre-v13.17.8) free-text classification mapping ------ */

const normClass = (value) => String(value || '').trim().toLowerCase()
  .replace(/\s+/g, ' ');

/** Old type/subtype/category label -> preset type key. */
export const SHOPPING_LEGACY_TYPE_ALIASES = {
  drink: 'liquids-drinks', drinks: 'liquids-drinks',
  liquid: 'liquids-drinks', liquids: 'liquids-drinks',
  'liquids / drinks': 'liquids-drinks', 'liquids/drinks': 'liquids-drinks',
  beverages: 'liquids-drinks', beverage: 'liquids-drinks',
  fruit: 'fruits', fruits: 'fruits',
  vegetable: 'vegetables', vegetables: 'vegetables', veg: 'vegetables',
  meat: 'meat-fish', 'meat & fish': 'meat-fish', 'meat and fish': 'meat-fish',
  fish: 'meat-fish',
  dairy: 'dairy-eggs', 'dairy & eggs': 'dairy-eggs',
  bakery: 'bakery', bread: 'bakery',
  pantry: 'pantry', frozen: 'frozen',
  snacks: 'snacks-sweets', 'snacks & sweets': 'snacks-sweets',
  sweets: 'snacks-sweets',
  household: 'household', cleaning: 'cleaning',
  'personal care': 'personal-care',
  health: 'health-pharmacy', 'health & pharmacy': 'health-pharmacy',
  pharmacy: 'health-pharmacy',
  'baby & children': 'baby-children', baby: 'baby-children',
  children: 'baby-children',
  pet: 'pet', pets: 'pet', other: 'other',
  groceries: 'other', grocery: 'other',
  // Old subtypes that name a whole new type.
  'spices & oils': 'pantry', 'ready meals': 'frozen',
  water: 'liquids-drinks', juice: 'liquids-drinks',
  'soft drinks': 'liquids-drinks', 'tea & coffee': 'liquids-drinks',
  'milk alternatives': 'liquids-drinks', 'alcohol-free': 'liquids-drinks',
  'other drinks': 'liquids-drinks',
  kitchen: 'household', laundry: 'household', 'paper goods': 'household',
  storage: 'household', 'tools & repairs': 'household',
  'batteries & bulbs': 'household', 'other household': 'household',
  hair: 'personal-care', skin: 'personal-care', dental: 'personal-care',
  hygiene: 'personal-care', shaving: 'personal-care',
  cosmetics: 'personal-care',
  'kitchen cleaning': 'cleaning', 'bathroom cleaning': 'cleaning',
  'laundry detergent': 'cleaning', dishwashing: 'cleaning',
  'floor care': 'cleaning', 'rubbish bags': 'cleaning',
  'other cleaning': 'cleaning',
  medicine: 'health-pharmacy', vitamins: 'health-pharmacy',
  'first aid': 'health-pharmacy', 'other health': 'health-pharmacy',
  'nappies & wipes': 'baby-children', 'baby food': 'baby-children',
  'other baby & children': 'baby-children',
  'pet food': 'pet', 'pet care': 'pet', 'other pet': 'pet',
};

export const SHOPPING_PRODUCE_LABELS = new Set([
  'fruit & vegetables', 'fruits & vegetables', 'fruit and vegetables',
  'produce',
]);
export const SHOPPING_GENERIC_LABELS = new Set(['', 'groceries', 'grocery', 'other', 'food']);

/** Preset category matching a label inside one preset type, or null. */
function presetCategoryInType(typeKey, label) {
  const wanted = normClass(label);
  if (!wanted) return null;
  return SHOPPING_PRESET_TYPE_BY_KEY.get(typeKey)?.categories
    .find((category) => normClass(category.name) === wanted) || null;
}

/** First preset category (any type) matching a label, or null. */
function presetCategoryAnywhere(label) {
  const wanted = normClass(label);
  if (!wanted) return null;
  for (const type of SHOPPING_PRESET_TYPES) {
    const hit = type.categories
      .find((category) => normClass(category.name) === wanted);
    if (hit) return { typeKey: type.key, categoryKey: hit.key };
  }
  return null;
}

/**
 * Map one legacy item's free-text type/subtype/category onto the
 * hierarchy, deterministically and without losing the label:
 *   { typeKey, categoryKey }        a preset type + preset category
 *   { typeKey, categoryName }       preset type + a custom category
 *                                   to create inside it (old label)
 *   { typeName, categoryName }      a custom type + custom category
 *                                   to create (old custom labels)
 *   null                            nothing was classified; the item
 *                                   stays unclassified, never guessed
 * Rules: a specific old type wins; generic "Food" (or no type)
 * lets the subtype name the type, and a custom subtype then becomes
 * a custom type so its label survives; "Fruit & vegetables" resolves
 * by the item name (Apple -> Fruits/Apple), else Vegetables with the
 * old label kept as a custom category; the category is the old
 * category when specific, else the old subtype, else the type's
 * "Other …" preset. The SQL delta mirrors this mapping exactly.
 */
export function mapLegacyShoppingClassification(item) {
  const typeText = itemType(item);
  const subtypeText = itemSubtype(item);
  const categoryText = itemCategory(item);
  const t = normClass(typeText);
  const s = normClass(subtypeText);
  const c = normClass(categoryText);
  if (!t && !s && !c) return null;

  const produce = SHOPPING_PRODUCE_LABELS.has(t) || SHOPPING_PRODUCE_LABELS.has(s)
    || SHOPPING_PRODUCE_LABELS.has(c);
  const nameHit = presetCategoryAnywhere(item?.name);
  if (produce && nameHit
    && (nameHit.typeKey === 'fruits' || nameHit.typeKey === 'vegetables')
    && !SHOPPING_LEGACY_TYPE_ALIASES[t]) {
    return nameHit;
  }

  let typeKey = SHOPPING_LEGACY_TYPE_ALIASES[t] || null;
  let typeName = null;
  if (!typeKey && t && t !== 'food' && !SHOPPING_PRODUCE_LABELS.has(t)) {
    typeName = typeText; // the user's own custom type, preserved
  }
  if (!typeKey && !typeName) {
    if (produce) typeKey = 'vegetables';
    else if (SHOPPING_LEGACY_TYPE_ALIASES[s]) typeKey = SHOPPING_LEGACY_TYPE_ALIASES[s];
    else if (s && !SHOPPING_GENERIC_LABELS.has(s)) typeName = subtypeText;
    else if (SHOPPING_LEGACY_TYPE_ALIASES[c]) typeKey = SHOPPING_LEGACY_TYPE_ALIASES[c];
    else {
      const hit = presetCategoryAnywhere(categoryText)
        || presetCategoryAnywhere(subtypeText);
      if (hit) return hit;
      if (c && !SHOPPING_GENERIC_LABELS.has(c)) {
        return { typeKey: 'other', categoryName: categoryText };
      }
      if (s) return { typeKey: 'other', categoryName: subtypeText };
      typeKey = 'other';
    }
  }

  if (typeName) {
    // The old category is the new category when it says something
    // specific; a generic category ("Groceries") still survives as
    // the category when the subtype became the type.
    const categoryName = (c && !SHOPPING_GENERIC_LABELS.has(c) ? categoryText
      : typeName === subtypeText ? categoryText
        : subtypeText && !SHOPPING_GENERIC_LABELS.has(s) ? subtypeText
          : categoryText) || 'Other';
    return { typeName, categoryName };
  }

  // Category inside the preset type: old category when specific,
  // else old subtype, each matched against the type's presets first
  // and otherwise kept verbatim as a custom category.
  const candidates = [];
  if (c && !SHOPPING_GENERIC_LABELS.has(c)) candidates.push(categoryText);
  if (s && !SHOPPING_GENERIC_LABELS.has(s)) candidates.push(subtypeText);
  if (produce) candidates.push('Fruit & vegetables');
  for (const candidate of candidates) {
    const hit = presetCategoryInType(typeKey, candidate);
    if (hit) return { typeKey, categoryKey: hit.key };
  }
  // "Cheese" filed Food / Dairy & eggs / Groceries is Dairy & Eggs /
  // Cheese: a preset category named by the item itself, inside the
  // resolved type, beats a generic or custom leftover label.
  const named = presetCategoryInType(typeKey, item?.name);
  if (named) return { typeKey, categoryKey: named.key };
  for (const candidate of candidates) {
    // A label that merely repeats the type ("Dairy & eggs" under
    // Dairy & Eggs, "Drinks" under Liquids / Drinks) adds nothing.
    if (SHOPPING_LEGACY_TYPE_ALIASES[normClass(candidate)] === typeKey
      && !presetCategoryInType(typeKey, candidate)) continue;
    return { typeKey, categoryName: candidate };
  }
  const fallback = SHOPPING_PRESET_TYPE_BY_KEY.get(typeKey)?.categories
    .find((category) => category.key.endsWith('.other'));
  return { typeKey, categoryKey: fallback?.key || `${typeKey}.other` };
}
