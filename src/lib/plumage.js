/* FinJournal OS v15.0.0 — the tail feathers of the bird in the logo.
 * One shape for the figures on Home (FeatherFan) and for the start and
 * sign-in pages (Depths). Angles in degrees: -90 points straight up. */
export const PLUMAGE = ['#f2a65a', '#ef7f57', '#e85d6a', '#d4508f', '#b455b4', '#9462cf',
  '#7672dd', '#5b86e0', '#459cda', '#30b0d2', '#17c0cb', '#00cdc6'];
export const FAN = { width: 560, height: 324, x: 280, y: 290, inner: 108, outer: 284, spread: 156 };

const SHORTEST = 34;
const point = (angle, radius) => {
  const a = (angle * Math.PI) / 180;
  return [FAN.x + Math.cos(a) * radius, FAN.y + Math.sin(a) * radius];
};
const pair = (p) => p.map((n) => n.toFixed(1)).join(' ');

/** Outline of one feather from the inner ring out to `radius`. */
export function featherPath(angle, radius, step) {
  const width = (r, part) => Math.min(part, 1) * r * Math.sin((step * Math.PI) / 360) * 0.94;
  const at = (r, side) => {
    const [x, y] = point(angle, r);
    const a = ((angle + 90) * Math.PI) / 180;
    return [x + Math.cos(a) * side, y + Math.sin(a) * side];
  };
  const { inner } = FAN;
  const length = radius - inner;
  const shoulder = inner + length * 0.72;
  const root = width(inner, 0.55);
  const wide = Math.min(width(shoulder, 1), 24);
  return [`M${pair(at(inner, -root))}`,
    `C${pair(at(inner + length * 0.3, -wide * 0.8))} ${pair(at(inner + length * 0.5, -wide))} ${pair(at(shoulder, -wide))}`,
    `Q${pair(at(radius - length * 0.02, -wide * 0.9))} ${pair(at(radius, wide * 0.18))}`,
    `Q${pair(at(radius - length * 0.06, wide))} ${pair(at(shoulder, wide))}`,
    `C${pair(at(inner + length * 0.5, wide))} ${pair(at(inner + length * 0.3, wide * 0.8))} ${pair(at(inner, root))}Z`].join('');
}

/** Month values -> feathers, oldest on the left. Length is the size of
 *  the value, `hollow` marks a month that lost money. */
export function fanLayout(rows) {
  const list = rows.slice(-12);
  if (!list.length) return [];
  const most = Math.max(...list.map((r) => Math.abs(r.value)), 0) || 1;
  const step = FAN.spread / Math.max(list.length, 7);
  const first = -90 - (step * (list.length - 1)) / 2;
  return list.map((row, i) => {
    const angle = first + step * i;
    const radius = FAN.inner + SHORTEST
      + (FAN.outer - FAN.inner - SHORTEST) * (Math.abs(row.value) / most);
    return {
      ...row,
      angle,
      radius,
      path: featherPath(angle, radius, step),
      // The whole slot can be touched, not only a short feather.
      touch: featherPath(angle, FAN.outer, step),
      spine: `M${pair(point(angle, FAN.inner + 6))}L${pair(point(angle, radius - 12))}`,
      fold: -90 - angle,
      hollow: row.value < 0,
      color: PLUMAGE[PLUMAGE.length - list.length + i],
    };
  });
}
