/**
 * Technical indicators. A "bar" is { t, d, hm, o, h, l, c, v }:
 * t = ISO timestamp, d = "YYYY-MM-DD", hm = "HH:MM" (IST), then OHLC and volume.
 */
import { lastN, maxOf, minOf, sum } from './util.js';

/** Combines consecutive bars into one (first open, highest high, lowest low, last close, total volume). */
export function aggregateBars(bars) {
  const first = bars[0];
  return {
    t: first.t,
    d: first.d,
    hm: first.hm,
    o: first.o,
    h: maxOf(bars.map((b) => b.h)),
    l: minOf(bars.map((b) => b.l)),
    c: bars[bars.length - 1].c,
    v: sum(bars, (b) => b.v),
  };
}

/**
 * Exponential moving average, seeded with the simple average of the first `period`
 * values (the TradingView convention). Positions before the seed are null.
 */
export function ema(values, period) {
  const out = new Array(values.length).fill(null);
  const start = values.findIndex((x) => x != null);
  if (start < 0 || values.length - start < period) return out;

  const seed = start + period - 1;
  let total = 0;
  for (let i = start; i <= seed; i++) total += values[i];
  out[seed] = total / period;

  const k = 2 / (period + 1);
  for (let i = seed + 1; i < values.length; i++) out[i] = k * values[i] + (1 - k) * out[i - 1];
  return out;
}

/** MACD 12/26/9 on closing prices: { line, signal, hist } arrays aligned with `bars`. */
export function macd(bars) {
  const closes = bars.map((b) => b.c);
  const fast = ema(closes, 12);
  const slow = ema(closes, 26);
  const line = closes.map((_, i) => (fast[i] != null && slow[i] != null ? fast[i] - slow[i] : null));
  const signal = ema(line, 9);
  const hist = line.map((v, i) => (v != null && signal[i] != null ? v - signal[i] : null));
  return { line, signal, hist };
}

/** Average true range with Wilder smoothing. */
export function atr(bars, period = 14) {
  const ranges = bars.map((b, i) => {
    if (i === 0) return b.h - b.l;
    const prevClose = bars[i - 1].c;
    return Math.max(b.h - b.l, Math.abs(b.h - prevClose), Math.abs(b.l - prevClose));
  });
  if (ranges.length < period + 1) return null;
  let value = sum(ranges.slice(0, period)) / period;
  for (const r of ranges.slice(period)) value = (value * (period - 1) + r) / period;
  return value;
}

/** Sample standard deviation; 0.01 when there are too few values to be meaningful. */
export function stdev(values) {
  if (!values || values.length < 5) return 0.01;
  const mean = sum(values) / values.length;
  return Math.sqrt(sum(values, (x) => (x - mean) ** 2) / (values.length - 1));
}

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  return n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
}

/** Rounds a price to the NSE tick size (₹0.05), up or down. */
export function roundToTick(price, up) {
  const tick = 0.05;
  return up ? Math.ceil(price / tick) * tick : Math.floor(price / tick) * tick;
}

/** Index of the most recent bar where `crossed(prev, cur)` holds, or null. */
function lastCross(hist, crossed) {
  for (let k = hist.length - 1; k >= 1; k--) {
    if (hist[k] != null && hist[k - 1] != null && crossed(hist[k - 1], hist[k])) return k;
  }
  return null;
}

/**
 * The MACD picture for one timeframe: whether the histogram is green and growing,
 * and where the latest bullish and bearish crosses happened.
 * Returns null when there is not enough history.
 */
export function macdState(bars) {
  if (bars.length < 40) return null;
  const { line, hist } = macd(bars);
  const i = hist.length - 1;
  if (hist[i] == null || hist[i - 1] == null || hist[i - 2] == null) return null;

  const bullCross = lastCross(hist, (prev, cur) => prev <= 0 && cur > 0);
  const bearCross = lastCross(hist, (prev, cur) => prev >= 0 && cur < 0);

  return {
    green: hist[i] > 0,
    rising: hist[i] > hist[i - 1],
    prev_green: hist[i - 1] > 0,
    hist: hist[i],
    hist_prev: hist[i - 1],
    line: line[i],
    above_zero: line[i] > 0,

    since: bullCross != null ? i - bullCross : null,
    cross_idx: bullCross,
    cross_t: bullCross != null ? bars[bullCross].t : null,
    cross_line: bullCross != null ? line[bullCross] : null,

    bear_since: bearCross != null ? i - bearCross : null,
    bear_cross_idx: bearCross,
    bear_cross_t: bearCross != null ? bars[bearCross].t : null,
    bear_cross_line: bearCross != null ? line[bearCross] : null,

    tail: lastN(hist, 24).map((v) => (v == null ? null : Math.round(v * 1e5) / 1e5)),
  };
}
