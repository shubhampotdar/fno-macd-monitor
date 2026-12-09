/**
 * Deterministic synthetic market data for tests: trading days with seven hourly
 * NSE bars each (09:15 ... 15:15), driven by a slow cycle (moves the higher
 * timeframes) plus a faster one (creates 1H MACD crosses).
 */
import { aggregateBars } from '../../src/indicators.js';

const HOURS = ['09:15', '10:15', '11:15', '12:15', '13:15', '14:15', '15:15'];

/** Weekdays starting from `start` ("YYYY-MM-DD"). */
export function tradingDays(start, count) {
  const days = [];
  const d = new Date(`${start}T00:00:00Z`);
  while (days.length < count) {
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) days.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return days;
}

/**
 * @param {object} p
 * @param {string[]} p.days
 * @param {number} p.base        starting price
 * @param {number} p.trend       drift per hourly bar, as a fraction of base
 * @param {number} p.slowAmp     slow-cycle amplitude, fraction of base
 * @param {number} p.slowPeriod  slow-cycle period in hourly bars
 * @param {number} p.fastAmp
 * @param {number} p.fastPeriod
 * @param {number} p.phase       radians, shifts both cycles
 * @param {number} p.volume      per hourly bar
 */
export function hourlySeries({ days, base = 1000, trend = 0.0002, slowAmp = 0.12, slowPeriod = 420, fastAmp = 0.012, fastPeriod = 28, phase = 0, volume = 1_000_000 }) {
  const bars = [];
  let i = 0;
  let prevClose = null;
  for (const d of days) {
    for (const hm of HOURS) {
      const close = base * (1 + trend * i
        + slowAmp * Math.sin((2 * Math.PI * i) / slowPeriod + phase)
        + fastAmp * Math.sin((2 * Math.PI * i) / fastPeriod + 1.7 * phase));
      const open = prevClose ?? close;
      const wick = base * 0.0015;
      bars.push({ t: `${d}T${hm}:00+05:30`, d, hm, o: open, h: Math.max(open, close) + wick, l: Math.min(open, close) - wick, c: close, v: volume });
      prevClose = close;
      i++;
    }
  }
  return bars;
}

/** Daily bars from hourly bars. */
export function toDaily(hourly) {
  const byDay = new Map();
  for (const bar of hourly) {
    if (!byDay.has(bar.d)) byDay.set(bar.d, []);
    byDay.get(bar.d).push(bar);
  }
  return [...byDay.values()].map((dayBars) => ({ ...aggregateBars(dayBars), t: `${dayBars[0].d}T00:00:00+05:30` }));
}

/** A history object as the analyzer expects: all daily bars, the last `hourlyDays` days of hourly bars. */
export function history(hourly, hourlyDays = 130) {
  const daily = toDaily(hourly);
  const keepFrom = daily[Math.max(0, daily.length - hourlyDays)].d;
  return { d: daily, h: hourly.filter((b) => b.d >= keepFrom) };
}

/** Upside-down copy: p -> k - p. MACD is linear in price, so every MACD value flips sign. */
export function flip(bars, k) {
  return bars.map((b) => ({ ...b, o: k - b.o, h: k - b.l, l: k - b.h, c: k - b.c }));
}

export const stock = (sym = 'TEST') => ({ sym, name: `${sym} LTD`, lot: 100, key: `NSE_EQ|${sym}` });
