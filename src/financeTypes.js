import { api, asList } from './api.js';

/**
 * Type → Subtype → Category hierarchy (v3).
 *
 * Seeded structure (backend seeds exactly this; the constants below are the
 * frontend's knowledge of names/colours/default directions, and a graceful
 * fallback if the types endpoints are unreachable):
 *   Income   (Fixed, Variable)                    → Receive (+)
 *   Expenses (Needed, Wanted)                     → Payment (−)
 *   Saving   (Fixed, Variable)                    → Payment (−)
 *   Debt     (Debt I Owe → Receive, Debt Owed To Me → Payment)
 *   Transfer (Internal Transfer)                  → Payment (−)
 * Direction is always changeable per transaction.
 */
export const SEEDED_TYPES = [
  { key: 'income', name: 'Income', color: '#1f9d66', icon: '+', hint: 'Money coming in — salary, business, gifts…',
    subtypes: [{ key: 'fixed', name: 'Fixed', direction: 'receive' }, { key: 'variable', name: 'Variable', direction: 'receive' }] },
  { key: 'expenses', name: 'Expenses', color: '#d64550', icon: '−', hint: 'Money going out — rent, food, bills…',
    subtypes: [{ key: 'needed', name: 'Needed', direction: 'payment' }, { key: 'wanted', name: 'Wanted', direction: 'payment' }] },
  { key: 'saving', name: 'Saving', color: '#60a5fa', icon: 'S', hint: 'Money set aside toward goals — shown separately, never as an expense.',
    subtypes: [{ key: 'fixed', name: 'Fixed', direction: 'payment' }, { key: 'variable', name: 'Variable', direction: 'payment' }] },
  { key: 'debt', name: 'Debt', color: '#64748b', icon: 'D', hint: 'Borrowing, lending and repayments — shown separately from income and expenses.',
    subtypes: [{ key: 'debt-i-owe', name: 'Debt I Owe', direction: 'receive' }, { key: 'debt-owed-to-me', name: 'Debt Owed To Me', direction: 'payment' }] },
  { key: 'transfer', name: 'Transfer', color: '#3b82f6', icon: '⇄', hint: 'Moving money between your own accounts — never counted as income or expense.',
    subtypes: [{ key: 'internal-transfer', name: 'Internal Transfer', direction: 'payment' }] },
];

export const DIRECTIONS = [
  { id: 'receive', label: 'Receive', sign: '+', hint: 'Money comes into the account' },
  { id: 'payment', label: 'Payment', sign: '−', hint: 'Money leaves the account' },
];

const slugify = (v) => String(v || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** Normalise a type object / legacy string to a stable key: income|expenses|saving|debt|transfer|<slug>. */
export function typeKeyOf(type) {
  if (!type) return '';
  const raw = typeof type === 'string' ? type : (type.slug || type.key || type.name || '');
  const s = slugify(raw);
  if (s === 'expense') return 'expenses';
  if (s === 'savings') return 'saving';
  if (s === 'transfers') return 'transfer';
  return s;
}
export const subtypeKeyOf = (sub) => slugify(typeof sub === 'string' ? sub : (sub?.slug || sub?.key || sub?.name || ''));

/** Legacy single-string category/transaction type for a hierarchy key. */
export const legacyTypeOf = (key) => (key === 'expenses' ? 'expense' : key);

export function normalizeDirection(v) {
  if (!v) return null;
  const s = String(v).trim().toLowerCase();
  if (['receive', 'received', 'in', 'incoming', 'credit', '+', 'plus'].includes(s)) return 'receive';
  if (['payment', 'pay', 'paid', 'out', 'outgoing', 'debit', '-', '−', 'minus'].includes(s)) return 'payment';
  return null;
}

/** Default direction for a (type, subtype) pair — seeded rules, subtype field wins. */
export function defaultDirection(type, subtype) {
  const fromSubtype = normalizeDirection(subtype?.default_direction ?? subtype?.direction);
  if (fromSubtype) return fromSubtype;
  const tk = typeKeyOf(type);
  const sk = subtypeKeyOf(subtype);
  const seeded = SEEDED_TYPES.find((t) => t.key === tk);
  const seededSub = seeded?.subtypes.find((s) => s.key === sk);
  if (seededSub) return seededSub.direction;
  if (seeded?.subtypes[0]) return seeded.subtypes[0].direction;
  return tk === 'income' ? 'receive' : 'payment';
}

export const directionLabel = (d) => (normalizeDirection(d) === 'receive' ? 'Receive (+)' : 'Payment (−)');
export const directionSign = (d) => (normalizeDirection(d) === 'receive' ? '+' : '−');

/** Sort types: seeded order first, then sort_order, then name. */
export function sortTypes(types) {
  const order = (t) => {
    const i = SEEDED_TYPES.findIndex((s) => s.key === typeKeyOf(t));
    return i === -1 ? 100 : i;
  };
  return [...(types || [])].sort((a, b) =>
    order(a) - order(b)
    || (Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0))
    || String(a.name || '').localeCompare(String(b.name || '')));
}
export const sortSubtypes = (subs) => [...(subs || [])].sort((a, b) =>
  (Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0))
  || String(a.name || '').localeCompare(String(b.name || '')));

/**
 * Load the full hierarchy. Categories are passed in when the caller already
 * has them. If the types endpoints fail (older backend), synthesise the
 * seeded hierarchy so pickers still work with legacy category types —
 * synthesised ids are strings prefixed `seed-` and must not be sent as
 * type_id/subtype_id (see isRealId).
 */
export async function loadHierarchy(categories) {
  const [typesRes, subsRes, catsRes] = await Promise.allSettled([
    api('/finance/types'),
    api('/finance/subtypes'),
    categories ? Promise.resolve(categories) : api('/categories?include_archived=true'),
  ]);
  const cats = catsRes.status === 'fulfilled' ? asList(catsRes.value) : (categories || []);
  const types = typesRes.status === 'fulfilled' ? asList(typesRes.value) : [];
  const subtypes = subsRes.status === 'fulfilled' ? asList(subsRes.value) : [];
  if (types.length) {
    return { types: sortTypes(types), subtypes: sortSubtypes(subtypes), categories: cats, synthetic: false };
  }
  return { ...syntheticHierarchy(cats), categories: cats, synthetic: true };
}

export function syntheticHierarchy(categories = []) {
  const types = SEEDED_TYPES.map((t) => ({
    id: `seed-type-${t.key}`, name: t.name, slug: t.key, color: t.color, icon: t.icon, archived: false, synthetic: true,
  }));
  const subtypes = SEEDED_TYPES.flatMap((t) => t.subtypes.map((s) => ({
    id: `seed-sub-${t.key}-${s.key}`, type_id: `seed-type-${t.key}`, name: s.name, slug: s.key,
    default_direction: s.direction, color: t.color, archived: false, synthetic: true,
  })));
  void categories;
  return { types, subtypes };
}

/** True when an id came from the server (safe to send back as *_id). */
export const isRealId = (id) => id !== null && id !== undefined && id !== '' && !String(id).startsWith('seed-');
export const idOrNull = (id) => (isRealId(id) ? (Number(id) || id) : null);

export const subtypesOf = (hierarchy, typeId) =>
  sortSubtypes((hierarchy?.subtypes || []).filter((s) => String(s.type_id) === String(typeId)));

/**
 * Categories for a subtype. Legacy categories without subtype_id are shown
 * under every subtype of their legacy type so migrated data stays pickable.
 */
export function categoriesOf(hierarchy, type, subtype) {
  const tk = typeKeyOf(type);
  return (hierarchy?.categories || []).filter((c) => {
    if (subtype && c.subtype_id != null) return String(c.subtype_id) === String(subtype.id);
    if (c.subtype_id != null) {
      const sub = (hierarchy.subtypes || []).find((s) => String(s.id) === String(c.subtype_id));
      return sub ? String(sub.type_id) === String(type?.id) : false;
    }
    return typeKeyOf(c.type) === tk;
  });
}

/** Resolve display names + direction for a transaction row. */
export function describeTransaction(t, hierarchy) {
  const types = hierarchy?.types || [];
  const subtypes = hierarchy?.subtypes || [];
  const categories = hierarchy?.categories || [];
  const category = categories.find((c) => String(c.id) === String(t.category_id));
  const subtype = subtypes.find((s) => String(s.id) === String(t.subtype_id ?? category?.subtype_id));
  const type = types.find((x) => String(x.id) === String(t.type_id ?? subtype?.type_id))
    || types.find((x) => typeKeyOf(x) === typeKeyOf(t.type_name || t.type));
  const direction = normalizeDirection(t.direction)
    || (typeKeyOf(t.type_name || t.type) === 'income' ? 'receive' : null)
    || defaultDirection(type, subtype);
  return {
    type,
    subtype,
    category,
    typeName: t.type_name || type?.name || (t.type ? t.type[0].toUpperCase() + t.type.slice(1) : '—'),
    subtypeName: t.subtype_name || subtype?.name || null,
    categoryName: t.category_name || category?.name || null,
    direction,
  };
}

/** Colour for a type key/name (seeded palette, turquoise family). */
export function typeColor(type) {
  if (type && typeof type === 'object' && type.color) return type.color;
  return SEEDED_TYPES.find((t) => t.key === typeKeyOf(type))?.color || '#2563eb';
}

export const COLOR_SWATCHES = [
  '#2563eb', '#3b82f6', '#60a5fa', '#93c5fd', '#1d4ed8', '#0ea5e9',
  '#1f9d66', '#d64550', '#64748b', '#94a3b8', '#334155', '#bfdbfe',
];
export const ICON_CHOICES = ['+', '−', '€', '$', '£', '%', 'S', 'D', '⇄', '★', '●', '◆'];

/**
 * Group categories for a dropdown by Type (then Subtype), deduped by id,
 * so "Groceries" under Expenses · Needed is never confused with a
 * same-named category elsewhere. Accepts the pickers shape
 * ({types, subtypes}) or a hierarchy; categories may carry type_id,
 * subtype_id and/or the legacy type slug.
 * Returns [{ label: 'Expenses · Needed', options: [category, ...] }].
 */
export function groupCategories(categories, { types = [], subtypes = [] } = {}) {
  const typeById = new Map((types || []).map((t) => [String(t.id), t]));
  const subById = new Map((subtypes || []).map((s) => [String(s.id), s]));
  const seen = new Set();
  const groups = new Map();
  for (const cat of categories || []) {
    if (!cat || cat.id === null || cat.id === undefined) continue;
    const key = String(cat.id);
    if (seen.has(key)) continue;
    seen.add(key);
    const sub = cat.subtype_id != null ? subById.get(String(cat.subtype_id)) : null;
    const type = (cat.type_id != null ? typeById.get(String(cat.type_id)) : null)
      || (sub ? typeById.get(String(sub.type_id)) : null)
      || (types || []).find((t) => typeKeyOf(t) === typeKeyOf(cat.type))
      || null;
    const typeName = type?.name
      || SEEDED_TYPES.find((t) => t.key === typeKeyOf(cat.type))?.name
      || 'Other';
    const label = sub?.name ? `${typeName} · ${sub.name}` : typeName;
    if (!groups.has(label)) {
      groups.set(label, {
        label,
        typeOrder: (() => {
          const i = SEEDED_TYPES.findIndex((t) => t.key === typeKeyOf(type || cat.type));
          return i === -1 ? 100 : i;
        })(),
        options: [],
      });
    }
    groups.get(label).options.push(cat);
  }
  return [...groups.values()]
    .sort((a, b) => a.typeOrder - b.typeOrder || a.label.localeCompare(b.label))
    .map((g) => ({
      label: g.label,
      options: g.options.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''))),
    }));
}
