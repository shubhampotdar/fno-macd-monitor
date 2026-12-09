import { describe, expect, test } from 'bun:test';
import { aggregateBars, atr, ema, macd, macdState, median, roundToTick, stdev } from '../src/indicators.js';
import { hourlySeries, tradingDays } from './helpers/synthetic.js';

const bar = (c, extra = {}) => ({ t: 't', d: '2026-01-01', hm: '09:15', o: c, h: c, l: c, c, v: 1, ...extra });

describe('ema', () => {
  test('is null until the seed, then seeded with the simple average', () => {
    const out = ema([1, 2, 3, 4, 5], 3);
    expect(out.slice(0, 2)).toEqual([null, null]);
    expect(out[2]).toBe(2); // (1 + 2 + 3) / 3
    expect(out[3]).toBeCloseTo(0.5 * 4 + 0.5 * 2); // k = 2 / (3 + 1)
    expect(out[4]).toBeCloseTo(0.5 * 5 + 0.5 * 3);
  });

  test('skips leading nulls before seeding', () => {
    expect(ema([null, null, 3, 3, 3], 3)[4]).toBe(3);
  });

  test('returns all nulls when there are too few values', () => {
    expect(ema([1, 2], 3)).toEqual([null, null]);
  });
});

describe('macd', () => {
  test('is zero for a flat price', () => {
    const { line, hist } = macd(Array.from({ length: 60 }, () => bar(100)));
    expect(line.at(-1)).toBeCloseTo(0);
    expect(hist.at(-1)).toBeCloseTo(0);
  });

  test('line is positive in a steady uptrend', () => {
    const { line } = macd(Array.from({ length: 60 }, (_, i) => bar(100 + i)));
    expect(line.at(-1)).toBeGreaterThan(0);
  });
});

describe('macdState', () => {
  const bars = hourlySeries({ days: tradingDays('2026-01-05', 40), slowAmp: 0, trend: 0 });

  test('needs at least 40 bars', () => {
    expect(macdState(bars.slice(0, 39))).toBeNull();
  });

  test('reports the latest bullish and bearish crosses consistently with the histogram', () => {
    const state = macdState(bars);
    const { hist } = macd(bars);
    expect(state.green).toBe(hist.at(-1) > 0);
    expect(hist[state.cross_idx - 1]).toBeLessThanOrEqual(0);
    expect(hist[state.cross_idx]).toBeGreaterThan(0);
    expect(hist[state.bear_cross_idx - 1]).toBeGreaterThanOrEqual(0);
    expect(hist[state.bear_cross_idx]).toBeLessThan(0);
    expect(state.since).toBe(hist.length - 1 - state.cross_idx);
  });
});

describe('helpers', () => {
  test('aggregateBars keeps first open, extremes, last close, total volume', () => {
    const agg = aggregateBars([bar(10, { o: 9, h: 12, l: 8, v: 5 }), bar(11, { o: 10, h: 13, l: 9, v: 7 })]);
    expect(agg).toMatchObject({ o: 9, h: 13, l: 8, c: 11, v: 12 });
  });

  test('atr of bars with a constant range equals that range', () => {
    const bars = Array.from({ length: 30 }, () => bar(100, { h: 101, l: 99 }));
    expect(atr(bars)).toBeCloseTo(2);
  });

  test('roundToTick rounds to 5 paise in the requested direction', () => {
    expect(roundToTick(100.01, true)).toBeCloseTo(100.05);
    expect(roundToTick(100.04, false)).toBeCloseTo(100);
  });

  test('median and stdev', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(stdev([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(2.138, 3);
    expect(stdev([1, 2])).toBe(0.01);
  });
});
