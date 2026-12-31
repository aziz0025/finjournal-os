/**
 * sessions.js — shared Forex session detection (v9.2).
 *
 * One definition used by BOTH the Market Clock and the trade form's
 * auto-session, so the two can never disagree. (The Market Clock still
 * shows the server's /market/clock data when available; this is the
 * local computation for a chosen date/time and its offline fallback.)
 *
 * Session hours are the conventional local hours in each financial
 * centre, Monday–Friday in that centre:
 *   Sydney   07:00–16:00  Australia/Sydney
 *   Tokyo    09:00–18:00  Asia/Tokyo
 *   London   08:00–17:00  Europe/London
 *   New York 08:00–17:00  America/New_York
 * Because hours are anchored to each city's own timezone, daylight
 * saving shifts the UTC window automatically (e.g. London is
 * 08:00–17:00 GMT in winter and 07:00–16:00 GMT in summer).
 * A session is open at its opening minute and closed at its closing
 * minute (08:00 open, 17:00 closed).
 * A session is only open while the forex market itself is open
 * (marketHours.js): on Monday morning Sydney starts with the market
 * week, and nothing is open on 25 December or 1 January.
 *
 * Stored labels match the backend (app/sessions.py) exactly: a single
 * session name, "<A>–<B> overlap" for two or more centres, and
 * "Off-hours" when none is open. Legacy "Overlap"/"Other" remain in
 * SESSION_NAMES for manual override of older trades.
 */

import { forexMarketAt } from './marketHours.js';

export const SESSION_DEFS = [
  { name: 'Sydney', city: 'Sydney', timezone: 'Australia/Sydney', openHour: 7, closeHour: 16 },
  { name: 'Tokyo', city: 'Tokyo', timezone: 'Asia/Tokyo', openHour: 9, closeHour: 18 },
  { name: 'London', city: 'London', timezone: 'Europe/London', openHour: 8, closeHour: 17 },
  { name: 'New York', city: 'New York', timezone: 'America/New_York', openHour: 8, closeHour: 17 },
];
export const SESSION_NAMES = [...SESSION_DEFS.map((s) => s.name),
  'Sydney–Tokyo overlap', 'Tokyo–London overlap', 'London–New York overlap',
  'Sydney–New York overlap',
  'Off-hours', 'Overlap', 'Other'];

const pad = (n) => String(n).padStart(2, '0');

/** Wall-clock parts of an instant in a timezone (weekday: 0=Sun … 6=Sat). */
export function zonedParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, weekday: 'short', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type)?.value;
  const weekdays = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    year: Number(get('year')), month: Number(get('month')), day: Number(get('day')),
    hour: Number(get('hour')) % 24, minute: Number(get('minute')),
    second: Number(get('second')), weekday: weekdays[get('weekday')] ?? 0,
  };
}

const validZone = (tz) => {
  if (!tz) return 'UTC';
  try { Intl.DateTimeFormat('en-US', { timeZone: tz }); return tz; } catch { return 'UTC'; }
};

/** Offset (ms) of `timeZone` from UTC at the given instant. */
function zoneOffsetMs(date, timeZone) {
  const p = zonedParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/**
 * Interpret a naive wall time ("2026-12-14T09:30", as typed into a
 * datetime-local field) in `timeZone` and return the real instant.
 * Iterated twice so DST transition days resolve correctly.
 */
export function wallTimeToDate(wall, timeZone) {
  const m = String(wall || '').match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  const tz = validZone(timeZone);
  const guessUtc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  let instant = guessUtc - zoneOffsetMs(new Date(guessUtc), tz);
  instant = guessUtc - zoneOffsetMs(new Date(instant), tz);
  return new Date(instant);
}

/** "YYYY-MM-DDTHH:mm" wall time of an instant in `timeZone` (datetime-local value). */
export function toWallInput(value, timeZone) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value).slice(0, 16);
  try {
    const p = zonedParts(date, validZone(timeZone));
    return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
  } catch {
    return '';
  }
}

/** Do the local hours of a session include this instant? */
export function isSessionOpen(def, date) {
  const p = zonedParts(date, def.timezone);
  if (p.weekday === 0 || p.weekday === 6) return false; // weekend in that centre
  const minutes = p.hour * 60 + p.minute;
  return minutes >= def.openHour * 60 && minutes < def.closeHour * 60;
}

/**
 * Sessions open at an instant.
 * -> { open: ['London','New York'], primary: 'Overlap',
 *      label: 'London + New York', isOverlap: true }
 * `primary` is the value stored on a trade.
 */
export function sessionsAt(date) {
  const d = date instanceof Date ? date : (date ? new Date(date) : null);
  if (!d || Number.isNaN(d.getTime())) {
    return { open: [], primary: 'Off-hours', label: 'Off-hours', isOverlap: false };
  }
  const open = !forexMarketAt(d).open ? [] : SESSION_DEFS.filter((def) => isSessionOpen(def, d)).map((def) => def.name);
  return {
    open,
    primary: open.length === 0 ? 'Off-hours'
      : open.length === 1 ? open[0] : `${open.join('–')} overlap`,
    label: open.length ? open.join(' + ') : 'Off-hours (no major session open)',
    isOverlap: open.length > 1,
  };
}

/**
 * Session for a form date/time value. A naive datetime-local value is
 * read as wall time in the user's timezone (Settings); a value with a
 * Z/offset is read as the instant it names. Returns sessionsAt() plus
 * the resolved `date` and the `timezone` used.
 */
export function sessionForDateTime(value, timeZone) {
  const tz = validZone(timeZone);
  if (!value) return { ...sessionsAt(null), date: null, timezone: tz };
  const s = String(value);
  const hasOffset = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(s.trim());
  const date = hasOffset ? new Date(s) : (wallTimeToDate(s, tz) || new Date(s));
  return { ...sessionsAt(date), date, timezone: tz };
}
