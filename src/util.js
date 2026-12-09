/**
 * Small array, number and date helpers shared by the analysis code.
 * Everything here is pure: no I/O, no clock.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Rounds to a fixed number of decimal places and returns a number. */
export function round(value, places) {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

/** Formats with exactly one decimal place, e.g. 12 -> "12.0". */
export function fixed1(value) {
  return round(value, 1).toFixed(1);
}

/** "2026-11-09" -> "9 Nov" */
export function shortDate(isoDate) {
  const [, month, day] = isoDate.split('-');
  return `${Number(day)} ${MONTHS[Number(month) - 1]}`;
}

/** "2026-11-09" -> "9 Nov 2026" */
export function longDate(isoDate) {
  const [year] = isoDate.split('-');
  return `${shortDate(isoDate)} ${year}`;
}

/** Adds whole days to a "YYYY-MM-DD" date. */
export function addDays(isoDate, days) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Adds whole months to a "YYYY-MM-DD" date. */
export function addMonths(isoDate, months) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}

/** Monday of the week containing a "YYYY-MM-DD" date. */
export function weekStart(isoDate) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

export function sum(values, pick = (x) => x) {
  return values.reduce((total, x) => total + pick(x), 0);
}

export function maxOf(values) {
  return values.reduce((best, x) => (x > best ? x : best), -Infinity);
}

export function minOf(values) {
  return values.reduce((best, x) => (x < best ? x : best), Infinity);
}

/** The last `n` items (all of them when there are fewer). */
export function lastN(values, n) {
  return n >= values.length ? values.slice() : values.slice(values.length - n);
}

/**
 * Inclusive slice with negative indices counted from the end, e.g. (-21, -2) is
 * "the 20 items before the last one". Returns null when the start falls outside
 * the array, so callers can fall back to a default.
 */
export function sliceFromEnd(values, start, end) {
  const n = values.length;
  const from = start < 0 ? n + start : start;
  const to = end < 0 ? n + end : end;
  if (from < 0 || from > n) return null;
  return values.slice(from, to + 1);
}

/** Groups items by key, keeping first-seen key order. Returns the groups only. */
export function groupInOrder(values, keyOf) {
  const groups = new Map();
  for (const item of values) {
    const key = keyOf(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return [...groups.values()];
}

/** Runs `worker` over `items` with at most `concurrency` in flight. */
export async function forEachConcurrent(items, concurrency, worker) {
  let next = 0;
  const lanes = Array.from({ length: Math.max(1, concurrency) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await worker(item);
    }
  });
  await Promise.all(lanes);
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
