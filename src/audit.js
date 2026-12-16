/**
 * Admin audit-log helpers (v10.1) — pure and unit-tested.
 *
 * The UI talks to the paginated endpoint when the server provides it
 * (GET /api/admin/audit-log?limit=&offset=&event_type=&grouped=true
 *   -> {items/entries, total, event_types:[{event_type,count}]})
 * and falls back to the legacy GET /api/admin/audit-log -> {entries}
 * shape, doing filter / group / paginate client-side. These helpers
 * normalise both shapes so the component never cares which answered.
 */

export const auditEventType = (entry) =>
  String(entry?.event_type || entry?.action || entry?.type || 'unknown');

export const auditActor = (entry) =>
  entry?.actor_email || entry?.actor || entry?.user_email || entry?.email || '—';

export const auditWhen = (entry) =>
  entry?.created_at || entry?.timestamp || entry?.time || entry?.at || '';

const numOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * Normalise either response shape. In grouped mode every count is in
 * GROUPED units (one unit = one displayed row): `total` is the group
 * total and showingFrom/showingTo/showingCount describe the grouped
 * rows on this page — never raw entry counts (v11.1).
 */
export function normalizeAuditResponse(res) {
  const empty = {
    total: null, eventTypes: null, grouped: false,
    showingFrom: null, showingTo: null, showingCount: null,
    totalEntries: null, totalGroups: null,
  };
  if (Array.isArray(res)) return { items: res, ...empty };
  const items = res?.items || res?.entries || res?.results || [];
  const grouped = res?.grouped === true;
  const totalGroups = numOrNull(res?.total_groups);
  const total = grouped && totalGroups !== null ? totalGroups
    : typeof res?.total === 'number' ? res.total
      : typeof res?.count === 'number' && Array.isArray(res?.items) ? res.count
        : null;
  const rawTypes = res?.event_types || res?.eventTypes || res?.types || null;
  const eventTypes = Array.isArray(rawTypes)
    ? rawTypes.map((t) => String(typeof t === 'string' ? t : (t?.event_type || t?.action || t?.name || ''))).filter(Boolean)
    : null;
  return {
    items: Array.isArray(items) ? items : [],
    total,
    eventTypes,
    grouped,
    showingFrom: numOrNull(res?.showing_from ?? res?.showing?.from),
    showingTo: numOrNull(res?.showing_to ?? res?.showing?.to),
    showingCount: numOrNull(res?.showing_count ?? res?.showing?.count),
    totalEntries: numOrNull(res?.total_entries),
    totalGroups,
  };
}

export function auditEventTypesOf(items) {
  return [...new Set((items || []).map(auditEventType))].sort();
}

export function filterAuditItems(items, eventType) {
  if (!eventType) return items || [];
  return (items || []).filter((e) => auditEventType(e) === eventType);
}

/**
 * Collapse runs of consecutive entries with the same event type and
 * actor (the classic case: hundreds of legacy `metatrader.sync` rows)
 * into one group row. Single entries pass through untouched.
 * Returns [{entry, count, entries, firstAt, lastAt}] newest-first,
 * where `entry` is the newest of the run.
 */
export function groupAuditItems(items, { serverGrouped = false } = {}) {
  const groups = [];
  for (const entry of items || []) {
    // Server-grouped rows (grouped=true) already carry count +
    // first_created_at/range_start (OLDEST) and
    // last_created_at/range_end (NEWEST) of the run. They must NEVER
    // be re-merged here: two runs separated by another event (visible
    // once an event-type filter hides the separator) are two rows,
    // and merging them made the footer read "Showing 1–2 of 2" over
    // a single displayed row (v11.1).
    const entryCount = Math.max(1, Number(entry?.count) || 1);
    const bounds = [entry?.range_start, entry?.range_end,
      entry?.first_created_at, entry?.last_created_at, auditWhen(entry)]
      .filter(Boolean).map(String).sort();
    const firstAt = bounds[0] || '';
    const lastAt = bounds[bounds.length - 1] || '';
    const prev = groups[groups.length - 1];
    if (!serverGrouped && prev && auditEventType(prev.entry) === auditEventType(entry)
      && auditActor(prev.entry) === auditActor(entry)) {
      prev.entries.push(entry);
      prev.count += entryCount;
      // firstAt = oldest, lastAt = newest, whichever order rows arrive in.
      if (firstAt && (!prev.firstAt || firstAt < prev.firstAt)) prev.firstAt = firstAt;
      if (lastAt && lastAt > prev.lastAt) prev.lastAt = lastAt;
    } else {
      groups.push({ entry, count: entryCount, entries: [entry], firstAt, lastAt });
    }
  }
  return groups;
}

/**
 * Footer figures in the units actually displayed (grouped rows when
 * grouped). Server showing_from/to/count win, but are reconciled
 * with the number of rows on screen so the range can never claim
 * more rows than are rendered (e.g. "1–2" above one row).
 */
export function auditFooter({ visibleRows = 0, total = 0, page = 0, pageSize = 25,
  showingFrom = null, showingTo = null, showingCount = null } = {}) {
  const visible = Math.max(0, Number(visibleRows) || 0);
  if (!visible) return { from: 0, to: 0, total: Math.max(0, Number(total) || 0), count: 0 };
  let from = numOrNull(showingFrom);
  if (from === null || from < 1) from = page * pageSize + 1;
  // showing_count/to describe this page and agree with the rendered
  // rows when the server is correct; if they ever disagree, the
  // rendered row count is the ground truth for the range width.
  void showingCount; void showingTo;
  const count = visible;
  const to = from + count - 1;
  return { from, to, count, total: Math.max(Number(total) || 0, to) };
}

export function paginate(items, page, pageSize) {
  const total = (items || []).length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(0, page), pages - 1);
  return {
    page: safePage,
    pages,
    total,
    items: (items || []).slice(safePage * pageSize, safePage * pageSize + pageSize),
  };
}

/** Human label: 'metatrader.sync' -> 'metatrader · sync', 'admin_backup' -> 'admin backup'. */
export function auditLabel(eventType) {
  return String(eventType || '—').replace(/_/g, ' ').replace(/\./g, ' · ');
}

/** Chronological [oldest, newest] for a group — display in this order. */
export function auditRange(group) {
  const a = group?.firstAt || '';
  const b = group?.lastAt || '';
  return String(a) <= String(b) ? [a, b] : [b, a];
}
