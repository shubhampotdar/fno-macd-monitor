import { describe, expect, test } from 'bun:test';
import { Analyzer } from '../src/analyzer.js';
import { DEFAULTS } from '../src/config.js';
import { flip, history, hourlySeries, stock, toDaily, tradingDays } from './helpers/synthetic.js';

const DAYS = tradingDays('2025-03-03', 420);
const now = () => new Date(`${DAYS.at(-1)}T20:00:00+05:30`); // after the close of the last day
const nifty = toDaily(hourlySeries({ days: DAYS, base: 24000, trend: 0.00005, slowAmp: 0.03, fastAmp: 0.002, volume: 0 }));
const analyzer = new Analyzer(nifty, null, DEFAULTS, now);

const analyze = (params, sym = 'TEST') => analyzer.analyze(stock(sym), history(hourlySeries({ days: DAYS, ...params })), []);

describe('bullish and bearish sides are mirror images', () => {
  // Flip the chart upside down (p -> k - p): every MACD value changes sign, so the
  // bearish reading of the flipped chart must equal the bullish reading of the original.
  // 64 phases x two cycle lengths, chosen so the sweep contains both bullish and bearish signals.
  const variants = [21, 24].flatMap((fastPeriod) => Array.from({ length: 64 }, (_, i) => ({ fastPeriod, phase: (2 * Math.PI * i) / 64 })));
  const rows = variants.map(({ fastPeriod, phase }) => {
    const hourly = hourlySeries({ days: DAYS, phase, fastPeriod, fastAmp: 0.01 });
    const k = 2 * Math.max(...hourly.map((b) => b.h));
    return {
      original: analyzer.analyze(stock(), history(hourly), []),
      flipped: analyzer.analyze(stock(), history(flip(hourly, k)), []),
    };
  });
  const comparable = rows.filter((r) => r.original.excl.length === 0 && r.flipped.excl.length === 0);

  test('the sweep produces eligible stocks and real signals (the test is not vacuous)', () => {
    expect(comparable.length).toBeGreaterThan(100);
    expect(comparable.some((r) => r.original.sides.bull.bands.wide === 'signal')).toBe(true);
    expect(comparable.some((r) => r.original.sides.bear.bands.wide === 'signal')).toBe(true);
  });

  test('crossover time, freshness and distance to the signal line match', () => {
    for (const { original, flipped } of comparable) {
      const bull = original.sides.bull;
      const bear = flipped.sides.bear;
      expect(bear.cross_t).toBe(bull.cross_t);
      expect(bear.since).toBe(bull.since);
      expect(bear.aligned_count).toBe(bull.aligned_count);
      expect(bear.gap).toBeCloseTo(bull.gap, 3);
      if (bull.cross_line != null) expect(bear.cross_line).toBeCloseTo(-bull.cross_line, 6);
    }
  });

  test('rupee bands give the same status (0 to −1 mirrors 0 to +1)', () => {
    for (const { original, flipped } of comparable) {
      for (const id of ['tight', 'wide']) expect(flipped.sides.bear.bands[id]).toBe(original.sides.bull.bands[id]);
    }
  });
});

describe('bands', () => {
  test('percentage bands are nested: a ±0.3% signal is also a ±0.5%, ±3% and ±5% signal', () => {
    for (let i = 0; i < 64; i++) {
      const result = analyze({ phase: (2 * Math.PI * i) / 64 });
      for (const side of Object.values(result.sides ?? {})) {
        if (side.bands.pct03 === 'signal') expect([side.bands.pct05, side.bands.pct3, side.bands.pct5]).toEqual(['signal', 'signal', 'signal']);
        if (side.bands.tight === 'signal') expect(side.bands.wide).toBe('signal');
      }
    }
  });
});

describe('trade plans', () => {
  const results = Array.from({ length: 32 }, (_, i) => analyze({ phase: (2 * Math.PI * i) / 32 })).filter((r) => r.sides);

  test('bullish: stop below entry, targets above at 2R and 3R', () => {
    for (const { sides: { bull: { plan } } } of results) {
      const risk = plan.entry - plan.sl;
      expect(risk).toBeGreaterThan(0);
      expect(plan.t1).toBeCloseTo(plan.entry + 2 * risk, 0);
      expect(plan.t2).toBeCloseTo(plan.entry + 3 * risk, 0);
    }
  });

  test('bearish: stop above entry, targets below at 2R and 3R', () => {
    for (const { sides: { bear: { plan } } } of results) {
      const risk = plan.sl - plan.entry;
      expect(risk).toBeGreaterThan(0);
      expect(plan.t1).toBeCloseTo(plan.entry - 2 * risk, 0);
      expect(plan.t2).toBeCloseTo(plan.entry - 3 * risk, 0);
    }
  });

  test('only High conviction or Medium risk setups with a workable stop are tradeable', () => {
    for (const { sides } of results) {
      for (const s of Object.values(sides)) {
        expect(s.tradeable).toBe(['High conviction', 'Medium risk'].includes(s.tier) && !s.wide_stop);
      }
    }
  });
});

describe('exclusions (Step 2)', () => {
  test('penny stocks', () => {
    expect(analyze({ base: 30 }).excl.join()).toContain('Penny stock');
  });

  test('illiquid stocks', () => {
    expect(analyze({ volume: 1000 }).excl.join()).toContain('Illiquid');
  });

  test('whipsaw: a 1H MACD that keeps flipping', () => {
    expect(analyze({ fastPeriod: 8, fastAmp: 0.02 }).excl.join()).toContain('Whipsaw');
  });

  test('circuit-type moves and news spikes', () => {
    const hourly = hourlySeries({ days: DAYS });
    const jumpDay = DAYS.at(-3);
    for (const b of hourly) if (b.d >= jumpDay) Object.assign(b, { o: b.o * 1.12, h: b.h * 1.12, l: b.l * 1.12, c: b.c * 1.12 });
    const reasons = analyzer.analyze(stock(), history(hourly), []).excl.join();
    expect(reasons).toContain('Circuit-type move');
    expect(reasons).toContain('News or irregular spike');
  });

  test('an unadjusted demerger cuts the history; too little left means no analysis', () => {
    const hourly = hourlySeries({ days: DAYS });
    const splitDay = DAYS.at(-60);
    for (const b of hourly) if (b.d >= splitDay) Object.assign(b, { o: b.o * 0.5, h: b.h * 0.5, l: b.l * 0.5, c: b.c * 0.5 });
    const result = analyzer.analyze(stock(), history(hourly), []);
    expect(result.excl[0]).toMatch(/^Corporate action on .+: not enough clean history yet$/);
    expect(result.sides).toBeUndefined();
  });

  test('a clean stock has no exclusions and is analyzed on both sides', () => {
    const result = analyze({});
    expect(result.excl).toEqual([]);
    expect(Object.keys(result.sides)).toEqual(['bull', 'bear']);
  });
});

describe('sector evidence fields', () => {
  test('a result carries the stock\'s sector and finite 5- and 20-day returns', () => {
    const result = analyzer.analyze({ ...stock('TEST'), sector: 'IT Services' }, history(hourlySeries({ days: DAYS })), []);
    expect(result.sector).toBe('IT Services');
    for (const field of ['ret5', 'ret20', 'rs5']) expect(Number.isFinite(result[field])).toBe(true);
    expect(typeof result.above_ema20).toBe('boolean');
    expect(typeof result.above_ema50).toBe('boolean');
    expect(analyze({}).sector).toBeNull();
  });

  test('a steadily rising chart is up over 20 days and above its 50-day EMA', () => {
    const result = analyze({ trend: 0.002, slowAmp: 0, fastAmp: 0.001 });
    expect(result.ret20).toBeGreaterThan(0);
    expect(result.above_ema50).toBe(true);
  });
});
