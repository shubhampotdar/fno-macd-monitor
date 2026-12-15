import { describe, expect, test } from 'bun:test';
import { Analyzer } from '../src/analyzer.js';
import { DEFAULTS } from '../src/config.js';
import { buildSectorBoard, buildUniverseBoards, niftyReturns, readIndex, scoreGroup, summarizeGroup } from '../src/sectors.js';
import { TECH_SECTORS } from '../src/sector-map.js';
import { history, hourlySeries, toDaily, tradingDays } from './helpers/synthetic.js';

let nextId = 0;

/** A hand-built analysis result. `green` sets all four timeframes unless `tf` is given. */
function member({ sym = `S${++nextId}`, sector = 'Test', green = true, tf, above20 = green, above50 = green,
  chg = 0, ret5 = 0, ret20 = 0, rs5 = 0, rs20 = 0, bull = 'none', bear = 'none', nodata = false } = {}) {
  const colours = tf ?? { '1H': green, '4H': green, '2D': green, W: green };
  return {
    sym,
    sector,
    chg,
    ret5,
    ret20,
    rs5,
    rs20,
    above_ema20: above20,
    above_ema50: above50,
    tf: nodata ? undefined : Object.fromEntries(Object.entries(colours).map(([k, g]) => [k, { green: g }])),
    sides: nodata ? undefined : { bull: { status: bull }, bear: { status: bear } },
  };
}

const many = (count, props) => Array.from({ length: count }, () => member(props));

describe('summarizeGroup', () => {
  test('breadth, above-EMA shares and medians', () => {
    const s = summarizeGroup('Test', [
      member({ tf: { '1H': true, '4H': true, '2D': true, W: false }, above20: true, above50: true, chg: 1, ret5: 4, rs20: 3 }),
      member({ tf: { '1H': true, '4H': false, '2D': true, W: false }, above20: true, above50: false, chg: 2, ret5: 2, rs20: 1 }),
      member({ tf: { '1H': false, '4H': false, '2D': true, W: true }, above20: true, above50: false, chg: -1, ret5: -2, rs20: -1 }),
      member({ tf: { '1H': false, '4H': false, '2D': false, W: false }, above20: false, above50: false, chg: 3, ret5: 0, rs20: 5 }),
    ]);
    expect(s.n).toBe(4);
    expect(s.breadth).toEqual({ '1H': 50, '4H': 25, '2D': 75, W: 25 });
    expect(s.above20).toBe(75);
    expect(s.above50).toBe(25);
    expect(s.ret1).toBe(1.5);
    expect(s.ret5).toBe(1);
    expect(s.rs20).toBe(2);
  });

  test('all bullish: score 100, Leading', () => {
    const s = summarizeGroup('Up', many(4, { green: true, rs5: 2.5, rs20: 5 }));
    expect([s.long, s.short, s.score, s.label]).toEqual([100, 100, 100, 'Leading']);
  });

  test('all bearish: score 0, Lagging', () => {
    const s = summarizeGroup('Down', many(4, { green: false, rs5: -2.5, rs20: -5 }));
    expect([s.long, s.short, s.score, s.label]).toEqual([0, 0, 0, 'Lagging']);
  });

  test('strong trend but weak now is Weakening; the reverse is Improving', () => {
    const longOnly = { tf: { '1H': false, '4H': false, '2D': true, W: true }, above20: false, above50: true, rs5: -2.5, rs20: 5 };
    const weakening = summarizeGroup('A', many(3, longOnly));
    expect([weakening.long, weakening.short, weakening.score, weakening.label]).toEqual([100, 0, 50, 'Weakening']);

    const shortOnly = { tf: { '1H': true, '4H': true, '2D': false, W: false }, above20: true, above50: false, rs5: 2.5, rs20: -5 };
    const improving = summarizeGroup('B', many(3, shortOnly));
    expect([improving.long, improving.short, improving.score, improving.label]).toEqual([0, 100, 50, 'Improving']);
  });

  test('relative-strength terms saturate', () => {
    const base = { n: 3, breadth: { '1H': 50, '4H': 50, '2D': 50, W: 50 }, above20: 50, above50: 50, rs5: 0 };
    expect(scoreGroup({ ...base, rs20: 40 })).toEqual(scoreGroup({ ...base, rs20: 5 }));
    expect(scoreGroup({ ...base, rs5: -30, rs20: 0 })).toEqual(scoreGroup({ ...base, rs5: -2.5, rs20: 0 }));
  });

  test('excluded members with timeframe data count; members without data are ignored', () => {
    const s = summarizeGroup('Mixed', [
      member({ green: true, bull: 'excluded', bear: 'excluded' }),
      member({ green: false }),
      member({ nodata: true }),
    ]);
    expect(s.n).toBe(2);
    expect(s.breadth['1H']).toBe(50);
  });

  test('signal, coming and aligned counts per side', () => {
    const s = summarizeGroup('Counts', [
      member({ bull: 'signal' }),
      member({ bull: 'coming' }),
      member({ bull: 'pullback', bear: 'none' }),
      member({ bull: 'none', bear: 'signal' }),
      member({ bull: 'excluded', bear: 'excluded' }),
    ]);
    expect(s.signals).toEqual({ bull: 1, bear: 1 });
    expect(s.coming).toEqual({ bull: 1, bear: 0 });
    expect(s.aligned).toEqual({ bull: 3, bear: 1 });
  });

  test('leaders and laggards by 5-day relative strength', () => {
    const s = summarizeGroup('RS', [1, 5, -3, 2, -1, 4, 0].map((rs5, i) => member({ sym: `R${i}`, rs5 })));
    expect(s.leaders).toEqual(['R1', 'R5', 'R3']);
    expect(s.laggards).toEqual(['R2', 'R4', 'R6']);
  });
});

describe('buildSectorBoard', () => {
  const nifty = { ret1: 0, ret5: 0, ret20: 0 };

  test('ranks by score, then 20-day RS; sectors with fewer than 3 stocks get no label and come last', () => {
    // Strong and Tied both saturate the RS terms, so they score the same and rs20 breaks the tie.
    const results = [
      ...many(3, { sector: 'Weak', green: false, rs20: -1 }),
      ...many(3, { sector: 'Strong', green: true, rs5: 2.5, rs20: 6 }),
      ...many(3, { sector: 'Tied', green: true, rs5: 2.5, rs20: 8 }),
      ...many(2, { sector: 'Tiny', green: true, rs20: 9 }),
    ];
    const { list } = buildSectorBoard(results, new Map(), nifty);
    expect(list.map((s) => s.name)).toEqual(['Tied', 'Strong', 'Weak', 'Tiny']);
    expect(list.map((s) => s.rank)).toEqual([1, 2, 3, 4]);
    expect(list.at(-1).label).toBeNull();
  });

  test('the Technology aggregate covers every tech sub-sector', () => {
    const results = [
      ...many(3, { sector: 'IT Services', ret5: 1 }),
      ...many(2, { sector: 'Telecom', ret5: 3 }),
      ...many(4, { sector: 'Realty', ret5: -5 }),
    ];
    const { tech, list } = buildSectorBoard(results, new Map(), nifty);
    expect(tech.name).toBe('Technology');
    expect(tech.n).toBe(5);
    expect(tech.ret5).toBe(1);
    expect(tech.rank).toBeNull();
    expect(tech.sectors).toEqual(TECH_SECTORS);
    expect(list.find((s) => s.name === 'IT Services').tech).toBe(true);
    expect(list.find((s) => s.name === 'Realty').tech).toBe(false);
  });

  test('attaches the benchmark index reading to its sector', () => {
    const reading = { name: 'Nifty IT', ltp: 100, chg: 1, ret5: 2, ret20: 3, tf: null };
    const { list } = buildSectorBoard(many(3, { sector: 'IT Services' }), new Map([['NSE_INDEX|Nifty IT', reading]]), nifty);
    expect(list[0].index).toBe(reading);
  });
});

describe('index readings', () => {
  const days = tradingDays('2025-03-03', 420);
  const niftyBars = toDaily(hourlySeries({ days, base: 24000, trend: 0.00005, volume: 0 }));
  const analyzer = new Analyzer(niftyBars, null, DEFAULTS, () => new Date(`${days.at(-1)}T20:00:00+05:30`));
  const timeframes = analyzer.timeframes.bind(analyzer);

  test('returns and a colour per timeframe', () => {
    const reading = readIndex('NSE_INDEX|Nifty IT', history(hourlySeries({ days })), [], timeframes);
    expect(reading.name).toBe('Nifty IT');
    for (const field of ['ltp', 'chg', 'ret5', 'ret20']) expect(Number.isFinite(reading[field])).toBe(true);
    expect(Object.keys(reading.tf)).toEqual(['1H', '4H', '2D', 'W']);
    for (const green of Object.values(reading.tf)) expect(typeof green).toBe('boolean');
  });

  test('short history gives returns but no timeframe colours; no history gives null', () => {
    const reading = readIndex('NSE_INDEX|Nifty IT', history(hourlySeries({ days: days.slice(0, 25) })), [], timeframes);
    expect(reading.tf).toBeNull();
    expect(Number.isFinite(reading.ret20)).toBe(true);
    expect(readIndex('NSE_INDEX|Nifty IT', undefined, [], timeframes)).toBeNull();
  });

  test('niftyReturns', () => {
    const bars = [100, 101, 102, 103, 104, 110].map((c) => ({ c }));
    expect(niftyReturns(bars, null)).toEqual({ ret1: round2(110 / 104 - 1), ret5: 10, ret20: null });
    expect(niftyReturns(bars, { c: 121 }).ret1).toBe(10);
  });
});

function round2(fraction) {
  return Math.round(fraction * 10000) / 100;
}

describe('buildUniverseBoards', () => {
  const nifty = { ret1: 0, ret5: 0, ret20: 0 };
  const results = [
    ...many(3, { sector: 'PSU Banks', green: true }).map((m) => ({ ...m, universes: ['fno', 'n500'] })),
    ...many(3, { sector: 'PSU Banks', green: false }).map((m) => ({ ...m, universes: ['n500'] })),
    ...many(3, { sector: 'Media', green: false }).map((m) => ({ ...m, universes: ['n500'] })),
    ...many(3, { sector: 'Telecom', green: true }), // no universes: F&O, as in v4
  ];
  const boards = buildUniverseBoards(results, new Map(), nifty);
  const sector = (uni, name) => boards[uni].list.find((s) => s.name === name);

  test('one board per universe, each over its own members', () => {
    expect(Object.keys(boards)).toEqual(['fno', 'n500']);
    expect(sector('fno', 'PSU Banks').n).toBe(3);
    expect(sector('n500', 'PSU Banks').n).toBe(6);
    expect(sector('fno', 'Media')).toBeUndefined();
    expect(sector('n500', 'Telecom')).toBeUndefined();
  });

  test('the same sector can read differently in each universe', () => {
    expect(sector('fno', 'PSU Banks').breadth['1H']).toBe(100);
    expect(sector('n500', 'PSU Banks').breadth['1H']).toBe(50);
    expect(boards.fno.tech.n).toBe(3);
    expect(boards.n500.tech.n).toBe(0);
  });
});
