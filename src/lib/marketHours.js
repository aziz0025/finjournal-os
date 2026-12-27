/**
 * marketHours.js — when the forex market itself is open (v14.15.0).
 *
 * The market week runs on New York time: it opens on Sunday at 17:00
 * and closes on Friday at 17:00. One trading day is 17:00 to 17:00, so
 * the UTC hours move with New York's daylight saving by themselves.
 * The trading days of 25 December and 1 January are closed, which
 * means 17:00 the evening before until 17:00 on the day. Other bank
 * holidays thin the trading out but do not close the market.
 *
 * Single brokers can open a little earlier or later than this.
 */
const DAY = 86_400_000;
const NEW_YORK = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

/** New York wall clock of an instant, written as if it were UTC. */
function newYorkWall(ms) {
  const p = {};
  for (const { type, value } of NEW_YORK.formatToParts(new Date(ms))) p[type] = Number(value);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second);
}

/** Midnight (as UTC) of the trading day an instant belongs to. */
const tradingDay = (ms) => Math.floor((newYorkWall(ms) + 7 * 3_600_000) / DAY) * DAY;

/** The instant a trading day starts: 17:00 in New York the day before. */
function dayStart(day) {
  const wall = day - 7 * 3_600_000;
  // 17:00 is never near a clock change (02:00), so one step is exact.
  return wall - (newYorkWall(wall + 5 * 3_600_000) - (wall + 5 * 3_600_000));
}

function closedReason(day) {
  const date = new Date(day);
  if ([0, 6].includes(date.getUTCDay())) return 'weekend';
  const key = date.toISOString().slice(5, 10);
  return key === '12-25' ? 'christmas' : key === '01-01' ? 'new_year' : null;
}

/** -> { open, reason, changesAt }: reason is 'weekend' | 'christmas' |
 *  'new_year' | null, changesAt the ms of the next opening/closing. */
export function forexMarketAt(value) {
  const ms = value instanceof Date ? value.getTime() : Number(value);
  const today = tradingDay(ms);
  const reason = closedReason(today);
  let day = today + DAY;
  while (!closedReason(day) === !reason) day += DAY;
  return { open: !reason, reason, changesAt: dayStart(day) };
}

/** The part of [from, to) (ms) in which the market is open, or null. */
export function openPart(from, to) {
  let start = null;
  let end = null;
  for (let day = tradingDay(from); dayStart(day) < to; day += DAY) {
    if (closedReason(day)) { if (start !== null) break; continue; }
    if (start === null) start = Math.max(from, dayStart(day));
    end = Math.min(to, dayStart(day + DAY));
  }
  return start === null ? null : { from: start, to: end };
}
