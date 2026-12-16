// The NSE universe (6.0): list parsing and mapping, the three-way merge, the cheap daily
// screen and its equivalence with the full analysis, request priority, compact dashboard
// rows, alert tags, and the app with `nse_universe` off.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AlertBook, universeTag } from '../src/alerts.js';
import { Analyzer, screenDaily, screenedResult } from '../src/analyzer.js';
import { DEFAULTS, bandsFor, loadConfig } from '../src/config.js';
import {
  MarketData, indexInstruments, mapEquities, parseEquityListCsv, parseNifty500Tsv, parseNseEquitiesTsv, parseUniverseTsv,
} from '../src/market-data.js';
import { Monitor, pickHotList, toSnapshot } from '../src/monitor.js';
import { RateLimiter } from '../src/rate-limiter.js';
import { buildSectorBoard } from '../src/sectors.js';
import { activeUniverses, inCore, mergeUniverses, primaryUniverse, universeCounts } from '../src/universe.js';
import { history, hourlySeries, stock, toDaily, tradingDays } from './helpers/synthetic.js';

const read = (file) => readFileSync(join(import.meta.dir, '..', 'data', file), 'utf8');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe('NSE equity list', () => {
  const csv = [
    'SYMBOL,NAME OF COMPANY, SERIES, DATE OF LISTING, PAID UP VALUE, MARKET LOT, ISIN NUMBER, FACE VALUE',
    '20MICRONS,20 Microns Limited,EQ,06-OCT-2008,5,1,INE144J01027,5',
    '21STCENMGM,21st Century Management Services Limited,BE,03-MAY-1995,10,1,INE253B01015,10',
    'ZBZ,Some Company Limited,BZ,01-JAN-2000,10,1,INE000Z01011,10',
    'ACME,"Acme Industries, Limited",EQ,01-JAN-2010,10,1,INE111A01011,10',
    'NOINST,No Instrument Limited,EQ,01-JAN-2010,10,1,INE999X01019,10',
  ].join('\r\n');

  test('keeps the regular EQ series only, reading padded headers and quoted names', () => {
    expect(parseEquityListCsv(csv)).toEqual([
      { sym: '20MICRONS', name: '20 Microns Limited', series: 'EQ', isin: 'INE144J01027' },
      { sym: 'ACME', name: 'Acme Industries, Limited', series: 'EQ', isin: 'INE111A01011' },
      { sym: 'NOINST', name: 'No Instrument Limited', series: 'EQ', isin: 'INE999X01019' },
    ]);
    expect(parseEquityListCsv('')).toEqual([]);
    expect(parseEquityListCsv('<html>Access denied</html>')).toEqual([]);
  });

  test('maps to Upstox keys by ISIN (then symbol), plain equities only', () => {
    const instruments = indexInstruments([
      { segment: 'NSE_EQ', instrument_type: 'EQ', trading_symbol: '20MICRONS', isin: 'INE144J01027', instrument_key: 'NSE_EQ|INE144J01027' },
      // renamed on Upstox's side: still found by ISIN
      { segment: 'NSE_EQ', instrument_type: 'EQ', trading_symbol: 'ACMEIND', isin: 'INE111A01011', instrument_key: 'NSE_EQ|INE111A01011' },
      { segment: 'NSE_EQ', instrument_type: 'GB', trading_symbol: 'SGBX', isin: 'IN0020200001', instrument_key: 'NSE_EQ|IN0020200001' },
    ]);
    const rows = [...parseEquityListCsv(csv), { sym: 'SGBX', name: 'Gold bond', series: 'EQ', isin: 'IN0020200001' }];
    expect(mapEquities(rows, instruments)).toEqual([
      { sym: '20MICRONS', name: '20 Microns Limited', lot: null, key: 'NSE_EQ|INE144J01027' },
      { sym: 'ACME', name: 'Acme Industries, Limited', lot: null, key: 'NSE_EQ|INE111A01011' },
    ]);
  });

  test('the bundled list has 2,000+ unique equities with keys', () => {
    const list = parseNseEquitiesTsv(read('nse-equities.tsv'));
    expect(list.length).toBeGreaterThan(2000);
    expect(new Set(list.map((s) => s.sym)).size).toBe(list.length);
    expect(new Set(list.map((s) => s.key)).size).toBe(list.length);
    expect(list.every((s) => /^NSE_EQ\|IN/.test(s.key) && s.lot === null && s.name)).toBe(true);
  });
});

describe('three-way merge', () => {
  const fno = [{ sym: 'TCS', name: 'TATA CONSULTANCY SERV LT', lot: 175, key: 'NSE_EQ|INE467B01029' }];
  const n500 = [
    { sym: 'TCS', name: 'Tata Consultancy Services Ltd.', lot: null, key: 'NSE_EQ|INE467B01029', industry: 'Information Technology' },
    { sym: 'ACC', name: 'ACC Ltd.', lot: null, key: 'NSE_EQ|INE012A01025', industry: 'Construction Materials' },
  ];
  const nse = [
    { sym: 'TCS', name: 'Tata Consultancy Services Limited', lot: null, key: 'NSE_EQ|INE467B01029' },
    { sym: 'ACCOLD', name: 'ACC Limited', lot: null, key: 'NSE_EQ|INE012A01025' }, // same ISIN, other symbol
    { sym: '20MICRONS', name: '20 Microns Limited', lot: null, key: 'NSE_EQ|INE144J01027' },
  ];
  const merged = mergeUniverses(fno, n500, nse);
  const bySym = Object.fromEntries(merged.map((s) => [s.sym, s]));

  test('each stock once, tagged with every list it is in; the first list names it', () => {
    expect(merged.map((s) => s.sym).sort()).toEqual(['20MICRONS', 'ACC', 'TCS']);
    expect(bySym.TCS).toMatchObject({ universes: ['fno', 'n500', 'nse'], name: 'TATA CONSULTANCY SERV LT', lot: 175, industry: 'Information Technology' });
    expect(bySym.ACC.universes).toEqual(['n500', 'nse']);
    expect(bySym['20MICRONS']).toMatchObject({ universes: ['nse'], lot: null });
  });

  test('membership helpers', () => {
    expect(universeCounts(merged)).toEqual({ fno: 1, n500: 2, nse: 3 });
    expect(merged.filter(inCore).map((s) => s.sym).sort()).toEqual(['ACC', 'TCS']);
    expect(primaryUniverse(bySym.TCS)).toBe('fno');
    expect(primaryUniverse(bySym.ACC)).toBe('n500');
    expect(primaryUniverse(bySym['20MICRONS'])).toBe('nse');
  });

  test('without an NSE list the merge is the 5.0 merge', () => {
    expect(mergeUniverses(fno, n500)).toEqual(mergeUniverses(fno, n500, []));
    expect(mergeUniverses(fno, n500).every((s) => !s.universes.includes('nse'))).toBe(true);
  });

  test('the bundled lists merge without duplicate symbols or keys, most F&O and Nifty 500 stocks are NSE equities', () => {
    const all = mergeUniverses(parseUniverseTsv(read('fno-universe.tsv')), parseNifty500Tsv(read('nifty500.tsv')), parseNseEquitiesTsv(read('nse-equities.tsv')));
    expect(new Set(all.map((s) => s.sym)).size).toBe(all.length);
    expect(new Set(all.map((s) => s.key)).size).toBe(all.length);
    const core = all.filter(inCore);
    expect(core.filter((s) => s.universes.includes('nse')).length).toBeGreaterThan(core.length * 0.95);
    expect(all.length - core.length).toBeGreaterThan(1500);
  });

  test('nse_universe switches the third universe', () => {
    expect(activeUniverses(DEFAULTS)).toEqual(['fno', 'n500', 'nse']);
    expect(activeUniverses({ ...DEFAULTS, nse_universe: false })).toEqual(['fno', 'n500']);
  });
});

describe('cheap daily screen', () => {
  const DAYS = tradingDays('2025-03-03', 420);
  const now = () => new Date(`${DAYS.at(-1)}T20:00:00+05:30`);
  const nifty = toDaily(hourlySeries({ days: DAYS, base: 24000, trend: 0.00005, slowAmp: 0.03, fastAmp: 0.002, volume: 0 }));
  const analyzer = new Analyzer(nifty, null, DEFAULTS, now);

  // Prices from ₹8 to ₹4,000 and hourly volumes from 100 to 2 million shares, with
  // histories long and short: penny, illiquid, both, neither, and too new to judge.
  const cases = [];
  for (const base of [8, 30, 41, 45, 60, 300, 4000]) {
    for (const volume of [100, 3_000, 30_000, 300_000, 2_000_000]) {
      for (const [days, phase] of [[DAYS, 0.4], [DAYS.slice(-110), 1.9]]) {
        cases.push({ base, volume, hist: history(hourlySeries({ days, base, volume, phase })) });
      }
    }
  }

  test('the sweep covers every outcome (the test is not vacuous)', () => {
    const outcomes = cases.map(({ hist }) => screenDaily(hist.d).join(' ').replace(/\(.*?\)/g, '').trim());
    for (const kind of ['Penny stock', 'Illiquid', 'Not enough history', '']) expect(outcomes.some((o) => o.startsWith(kind))).toBe(true);
    expect(outcomes.some((o) => o.includes('Penny') && o.includes('Illiquid'))).toBe(true);
  });

  test('a stock the screen rules out is excluded by the full analysis, which starts with the same reasons', () => {
    let screened = 0;
    for (const { hist } of cases) {
      const reasons = screenDaily(hist.d);
      if (!reasons.length) continue;
      screened++;
      const full = analyzer.analyze(stock(), hist, []);
      expect(full.excl.length).toBeGreaterThan(0);
      expect(full.excl.slice(0, reasons.length)).toEqual(reasons);
    }
    expect(screened).toBeGreaterThan(20);
  });

  test('a stock the screen keeps can still be either; the screen never loses an eligible stock', () => {
    for (const { hist } of cases) {
      const full = analyzer.analyze(stock(), hist, []);
      if (full.excl.length === 0) expect(screenDaily(hist.d)).toEqual([]);
    }
  });

  test('a penny stock stays penny even if today it rises by the full 20% band', () => {
    const hourly = hourlySeries({ days: DAYS, base: 20, volume: 30_000_000 });
    const hist = history(hourly.filter((b) => b.d < DAYS.at(-1)));
    const reasons = screenDaily(hist.d);
    expect(reasons[0]).toStartWith('Penny stock');
    const close = hist.d.at(-1).c;
    const today = DAYS.at(-1);
    const bar = { t: `${today}T09:15:00+05:30`, d: today, hm: '09:15', o: close, h: close * 1.2, l: close, c: close * 1.2, v: 30_000_000 };
    const live = new Analyzer(nifty, null, DEFAULTS, () => new Date(`${today}T10:00:00+05:30`)).analyze(stock(), hist, [bar]);
    expect(live.excl[0]).toStartWith('Penny stock');
  });

  test('a screened result shows price and changes, and no timeframes', () => {
    const daily = toDaily(hourlySeries({ days: DAYS.slice(-6), base: 100 })).slice(-6);
    const r = screenedResult({ sym: 'X', name: 'X Ltd', lot: null, sector: 'Unclassified' }, daily, ['Illiquid (median turnover ₹1 Cr)']);
    expect(r).toMatchObject({ sym: 'X', status: 'excluded', screened: true, excl: ['Illiquid (median turnover ₹1 Cr)'], ltp: daily[5].c });
    expect(r.chg).toBeCloseTo((daily[5].c / daily[4].c - 1) * 100, 6);
    expect(r.ret5).toBeCloseTo((daily[5].c / daily[0].c - 1) * 100, 6);
    expect(r.tf).toBeUndefined();
  });
});

describe('MarketData.loadHistory with a screen', () => {
  const DAYS = tradingDays('2024-01-01', 700);
  const candles = (bars) => JSON.stringify({ status: 'success', data: { candles: bars.map((b) => [b.t, b.o, b.h, b.l, b.c, b.v]) } });
  const dailyBody = candles(toDaily(hourlySeries({ days: DAYS, base: 20, volume: 100 })));

  function fakeData() {
    const data = new MarketData({ cacheDir: mkdtempSync(join(tmpdir(), 'macd-nse-')), requestsPerSecond: 1000, seedUniverseTsv: '', log: () => {} });
    data.requests = [];
    data.get = async (url, options = {}) => {
      data.requests.push({ url, priority: options.priority ?? 'high' });
      return url.includes('/days/') ? dailyBody : candles([]);
    };
    return data;
  }

  test('a screened-out stock costs one daily request and is cached compactly', async () => {
    const data = fakeData();
    const screen = (daily) => {
      const excl = screenDaily(daily);
      return excl.length ? { d: daily.slice(-6), h: [], excl } : null;
    };
    const first = await data.loadHistory('TINY', 'NSE_EQ|INE000000001', { priority: 'low', screen });
    expect(data.requests.map((r) => r.priority)).toEqual(['low']);
    expect(data.requests[0].url).toContain('/days/1/');
    expect(first.excl[0]).toStartWith('Penny stock');
    expect(first.d.length).toBe(6);

    const again = await data.loadHistory('TINY', 'NSE_EQ|INE000000001', { priority: 'low', screen });
    expect(again).toEqual(first);
    expect(data.requests.length).toBe(1);
    const dir = readdirSync(data.cacheDir).find((d) => d.startsWith('hist-'));
    expect(readFileSync(join(data.cacheDir, dir, 'TINY.json'), 'utf8').length).toBeLessThan(2000);
  });

  test('a stock the screen keeps gets its hourly history too, at the same priority', async () => {
    const data = fakeData();
    const h = await data.loadHistory('KEEP', 'NSE_EQ|INE000000002', { priority: 'low', screen: () => null });
    expect(data.requests.length).toBe(3);
    expect(data.requests.every((r) => r.priority === 'low')).toBe(true);
    expect(h.d.length).toBeGreaterThan(600);
  });
});

describe('request priority', () => {
  test('high requests go first and low ones wait for a quiet limiter', async () => {
    const limiter = new RateLimiter(5, { lowGraceMs: 30 });
    const order = [];
    const request = async (name, priority, ms = 2) => {
      await limiter.acquire(priority);
      order.push(name);
      await sleep(ms);
      limiter.release(priority);
    };
    // a high request in flight, low ones queued next, then a burst of high ones:
    // every high one is served before any low one
    const all = [request('H0', 'high'), request('L1', 'low'), request('L2', 'low'), ...['H1', 'H2', 'H3', 'H4'].map((n) => request(n, 'high'))];
    await Promise.all(all);
    expect(order).toEqual(['H0', 'H1', 'H2', 'H3', 'H4', 'L1', 'L2']);
  });

  test('a steady stream of high requests is never delayed by waiting low ones', async () => {
    const gap = 4;
    const limiter = new RateLimiter(gap, { lowGraceMs: 20 });
    const lowDone = [];
    const highTimes = [];
    // a "scan": four lanes, each going straight from one request to the next, with
    // the NSE cycle's low requests waiting from the start
    const start = Date.now();
    const scan = Promise.all(Array.from({ length: 4 }, async () => {
      for (let i = 0; i < 10; i++) {
        await limiter.acquire('high');
        highTimes.push(Date.now());
        await sleep(3);
        limiter.release('high');
      }
    }));
    const low = (async () => {
      for (let i = 0; i < 20; i++) {
        await limiter.acquire('low');
        lowDone.push(Date.now());
        limiter.release('low');
      }
    })();
    await scan;
    const scanEnd = Date.now();
    await low;
    expect(lowDone.filter((t) => t < scanEnd - 1).length).toBe(0); // no low request inside the scan
    expect(scanEnd - start).toBeLessThan(40 * gap * 3); // the scan ran at about the limiter's pace
    expect(lowDone.length).toBe(20);
    const gaps = highTimes.slice(1).map((t, i) => t - highTimes[i]);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(gap - 1);
  });

  test('slots stay at least a gap apart across priorities, and a pause holds everyone', async () => {
    const limiter = new RateLimiter(10, { lowGraceMs: 0 });
    limiter.pauseUntil(Date.now() + 40);
    const times = [];
    const start = Date.now();
    await Promise.all([['low'], ['high'], ['low'], ['high']].map(async ([p]) => {
      await limiter.acquire(p);
      times.push(Date.now());
      limiter.release(p);
    }));
    times.sort((a, b) => a - b);
    expect(times[0] - start).toBeGreaterThanOrEqual(38);
    for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(9);
  });
});

describe('fast-scan quotas', () => {
  const sideState = (status, gap = 1) => ({ status, gap, bands: { tight: status } });
  const result = (sym, universes, status, gap) => ({ sym, universes, status: 'ok', sides: { bull: sideState(status, gap), bear: sideState('none', 9) } });

  test('NSE-only names get their own small quota after the F&O and Nifty 500 ones', () => {
    const results = [
      result('F1', ['fno', 'n500', 'nse'], 'coming', 0.3),
      result('N1', ['n500', 'nse'], 'coming', 0.2),
      result('E1', ['nse'], 'coming', 0.01),
      result('E2', ['nse'], 'coming', 0.02),
      result('E3', ['nse'], 'coming', 0.03),
      result('ESIG', ['nse'], 'signal'),
    ];
    const config = { hot_list_size: 40, hot_list_size_n500: 20, hot_list_size_nse: 2, cross_window_bars: 7 };
    expect(pickHotList(results, config)).toEqual(['ESIG', 'F1', 'N1', 'E1', 'E2']);
    expect(pickHotList(results, { ...config, hot_list_size_nse: 0 })).toEqual(['ESIG', 'F1', 'N1']);
  });
});

describe('compact dashboard rows', () => {
  const DAYS = tradingDays('2025-03-03', 420);
  const now = () => new Date(`${DAYS.at(-1)}T20:00:00+05:30`);
  const nifty = toDaily(hourlySeries({ days: DAYS, base: 24000, trend: 0.00005, slowAmp: 0.03, fastAmp: 0.002, volume: 0 }));
  const analyzer = new Analyzer(nifty, null, DEFAULTS, now);
  const results = Array.from({ length: 48 }, (_, i) => analyzer.analyze(stock(`S${i}`), history(hourlySeries({ days: DAYS, phase: i / 7.6, fastPeriod: 21 + (i % 5) })), []));
  const detailed = (r) => Object.values(r.sides).some((s) => ['signal', 'coming', 'aligned', 'pullback', 'outband'].includes(s.status));

  test('the sample has both kinds of row', () => {
    expect(results.some(detailed)).toBe(true);
    expect(results.some((r) => r.sides && !detailed(r))).toBe(true);
  });

  test('a stock not aligned on either side gets a compact row with what the table needs', () => {
    for (const r of results.filter((x) => !detailed(x))) {
      const row = toSnapshot({ ...r, universes: ['nse'] });
      expect(row).toMatchObject({ sym: r.sym, u: ['nse'], status: r.status });
      for (const tf of Object.values(row.tf)) expect(Object.keys(tf).sort()).toEqual(['g', 'ln']);
      for (const s of Object.values(row.sides)) expect(Object.keys(s).sort()).toEqual(['macd_pct', 'score', 'status']);
      expect(row.sides.bull.score).toBe(r.sides.bull.score);
      expect(JSON.stringify(row).length).toBeLessThan(700);
    }
  });

  test('a stock at or near a setup keeps the full detail', () => {
    for (const r of results.filter(detailed)) {
      const row = toSnapshot(r);
      expect(row.sides.bull.plan).toBeDefined();
      expect(row.sides.bull.bands).toEqual(r.sides.bull.bands);
      expect(row.tf['1H'].tail).toEqual(r.tf['1H'].tail);
    }
  });

  test('a screened-out stock is a small excluded row', () => {
    const daily = toDaily(hourlySeries({ days: DAYS.slice(-6), base: 20 }));
    const row = toSnapshot({ ...screenedResult({ sym: 'TINY', name: 'Tiny Ltd', lot: null, sector: 'Unclassified' }, daily, ['Penny stock (₹20.0)']), universes: ['nse'] });
    expect(row).toMatchObject({ sym: 'TINY', status: 'excluded', excl: ['Penny stock (₹20.0)'], u: ['nse'] });
    expect(row.sides).toBeUndefined();
    expect(JSON.stringify(row).length).toBeLessThan(200);
  });
});

describe('Unclassified on a sector board', () => {
  const member = (sym, sector, green) => ({
    sym, sector, chg: 0, ret5: 0, ret20: 0, rs5: 0, rs20: green ? 5 : -5, above_ema20: green, above_ema50: green,
    tf: Object.fromEntries(['1H', '4H', '2D', 'W'].map((k) => [k, { green }])), sides: { bull: { status: 'none' }, bear: { status: 'none' } },
  });
  const board = buildSectorBoard([
    ...Array.from({ length: 5 }, (_, i) => member(`U${i}`, 'Unclassified', true)),
    ...Array.from({ length: 3 }, (_, i) => member(`A${i}`, 'Auto', false)),
    ...Array.from({ length: 3 }, (_, i) => member(`P${i}`, 'Power', true)),
  ], new Map(), { ret1: 0, ret5: 0, ret20: 0 });

  test('is listed last, unranked and unlabelled; named sectors rank among themselves', () => {
    expect(board.list.map((s) => [s.name, s.rank])).toEqual([['Power', 1], ['Auto', 2], ['Unclassified', null]]);
    expect(board.list.at(-1)).toMatchObject({ n: 5, label: null });
  });
});

describe('NSE alerts', () => {
  const CROSS = '2026-12-09T10:15:00+05:30';
  const sideResult = (signal) => ({
    status: signal ? 'signal' : 'none',
    bands: Object.fromEntries(bandsFor(DEFAULTS, 'bull').map((b) => [b.id, signal && b.id === 'wide' ? 'signal' : 'none'])),
    confirmed: true, cross_t: CROSS, cross_line: 0.5, macd_pct: { cross: 0.1, now: 0.1 }, plan: { entry: 101, sl: 95, t1: 113 },
    score: 72, tier: 'High conviction', setup: 'Breakout', wide_stop: false, tradeable: true,
  });
  const result = (sym, universes) => ({ sym, ltp: 100, universes, sides: { bull: sideResult(true), bear: { ...sideResult(false), bands: Object.fromEntries(bandsFor(DEFAULTS, 'bear').map((b) => [b.id, 'none'])) } } });
  const makeBook = (file) => {
    const sent = [];
    const book = new AlertBook({ config: DEFAULTS, notify: (title, body) => sent.push({ title, body }), log: () => {} });
    book.open(file);
    return { book, sent };
  };
  const scanTwice = (book, r) => {
    for (let i = 0; i < 2; i++) book.update([r], new Map([[r.sym, r]]));
  };

  test('tags: none for F&O, "Nifty 500" outside F&O, "NSE" outside both', () => {
    expect(universeTag({ universes: ['fno', 'n500', 'nse'] })).toBeNull();
    expect(universeTag({ universes: ['n500', 'nse'] })).toBe('Nifty 500');
    expect(universeTag({ universes: ['nse'] })).toBe('NSE');
  });

  test('an NSE-only stock notifies with an [NSE] tag, once', () => {
    const { book, sent } = makeBook(null);
    scanTwice(book, result('SMALLCO', ['nse']));
    scanTwice(book, result('SMALLCO', ['nse']));
    expect(sent.length).toBe(1);
    expect(sent[0].title).toContain('SMALLCO [NSE]');
  });

  test('a stock in all three lists alerts once, untagged', () => {
    const { book, sent } = makeBook(null);
    scanTwice(book, result('TCS', ['fno', 'n500', 'nse']));
    expect(sent.length).toBe(1);
    expect(sent[0].title).not.toContain('[');
    expect(book.alerts[0].key).toBe(`wide|TCS|${CROSS}`);
  });

  test('a 5.0 alert log loads without re-alerting when the stock is now also an NSE member', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'macd-nse-alerts-')), 'alerts.jsonl');
    const first = makeBook(file);
    scanTwice(first.book, result('ACC', ['n500']));
    expect(first.sent.length).toBe(1);
    const after = makeBook(file);
    scanTwice(after.book, result('ACC', ['n500', 'nse']));
    expect(after.sent.length).toBe(0);
    expect(after.book.alerts.length).toBe(1);
  });
});

describe('Monitor with and without the NSE universe', () => {
  const DAYS = tradingDays('2025-03-03', 420);
  const niftyBars = hourlySeries({ days: DAYS, base: 24000, trend: 0.00005, slowAmp: 0.03, fastAmp: 0.002, volume: 0 });
  const lists = {
    fno: [{ sym: 'BIG', name: 'Big Ltd', lot: 100, key: 'NSE_EQ|INE000000B01' }],
    n500: [{ sym: 'MID', name: 'Mid Ltd', lot: null, key: 'NSE_EQ|INE000000M01', industry: 'Power' }],
    nse: [
      { sym: 'BIG', name: 'Big Limited', lot: null, key: 'NSE_EQ|INE000000B01' },
      { sym: 'MID', name: 'Mid Limited', lot: null, key: 'NSE_EQ|INE000000M01' },
      { sym: 'SMALL', name: 'Small Limited', lot: null, key: 'NSE_EQ|INE000000S01' },
      { sym: 'TINY', name: 'Tiny Limited', lot: null, key: 'NSE_EQ|INE000000T01' },
    ],
  };
  const series = {
    BIG: history(hourlySeries({ days: DAYS, base: 1000, volume: 1_000_000 })),
    MID: history(hourlySeries({ days: DAYS, base: 500, volume: 1_000_000, phase: 1 })),
    SMALL: history(hourlySeries({ days: DAYS, base: 400, volume: 1_000_000, phase: 2 })),
    TINY: history(hourlySeries({ days: DAYS, base: 12, volume: 1_000, phase: 3 })),
  };

  function fakeData() {
    const calls = { lists: [], history: [], intraday: [] };
    const data = {
      calls,
      failedRequests: 0,
      loadUniverse: async () => { calls.lists.push('fno'); return lists.fno; },
      loadNifty500: async () => { calls.lists.push('n500'); return lists.n500; },
      loadNseEquities: async () => { calls.lists.push('nse'); return lists.nse; },
      loadIndustries: async () => [],
      async loadHistory(sym, key, { priority = 'high', screen = null } = {}) {
        if (sym === 'NIFTY') return { d: toDaily(niftyBars), h: [] };
        if (sym.startsWith('IDX-')) return null;
        const h = series[sym];
        const screened = screen?.(h.d);
        calls.history.push({ sym, priority, hourly: !screened });
        return screened || h;
      },
      async intraday(key, { priority = 'high' } = {}) {
        calls.intraday.push({ key, priority });
        return [];
      },
      pruneCache: () => {},
    };
    return data;
  }
  const makeMonitor = (config, data) => new Monitor({
    config, data, dataDir: mkdtempSync(join(tmpdir(), 'macd-mon-')), notify: () => {}, setAwake: async () => {}, log: () => {}, appInfo: { version: 'test' },
  });

  test('with nse_universe off it loads, scans and reports only F&O and the Nifty 500, as in 5.0', async () => {
    const data = fakeData();
    const monitor = makeMonitor({ ...DEFAULTS, nse_universe: false }, data);
    await monitor.loadDay();
    await monitor.scan(monitor.allSymbols(), 'full');
    await monitor.nseTick(new Date());
    expect(data.calls.lists).toEqual(['fno', 'n500']);
    expect(data.calls.history.map((c) => c.sym).sort()).toEqual(['BIG', 'MID']);
    const snap = JSON.parse(monitor.snapshot());
    expect(snap.universe_ids).toEqual(['fno', 'n500']);
    expect(snap.universes).toEqual({ fno: 1, n500: 1 });
    expect(Object.keys(snap.sectors)).toEqual(['fno', 'n500']);
    expect(snap.nse).toBeNull();
    expect(snap.stocks.map((s) => s.u)).toEqual([['fno'], ['n500']]);
  });

  test('with it on, the main scan is unchanged and the NSE-only stocks load and scan at low priority', async () => {
    const data = fakeData();
    const monitor = makeMonitor(DEFAULTS, data);
    await monitor.loadDay();
    expect(monitor.allSymbols().sort()).toEqual(['BIG', 'MID']);
    expect(data.calls.history.every((c) => c.priority === 'high')).toBe(true);
    await monitor.scan(monitor.allSymbols(), 'full');
    expect(data.calls.intraday.every((c) => c.priority === 'high')).toBe(true);

    data.calls.history.length = 0;
    data.calls.intraday.length = 0;
    await monitor.nseTick(new Date()); // new day for the NSE loop: load, screen, first scan
    expect(data.calls.history).toEqual([
      { sym: 'SMALL', priority: 'low', hourly: true },
      { sym: 'TINY', priority: 'low', hourly: false },
    ]);
    expect(monitor.nse.symbols).toEqual(['SMALL']);
    expect(monitor.nse.screened).toBe(1);
    expect(data.calls.intraday).toEqual([{ key: 'NSE_EQ|INE000000S01', priority: 'low' }]);

    const nse = JSON.parse(monitor.snapshot('nse'));
    expect(nse.view).toBe('nse');
    // screened-out stocks travel apart from the polled snapshot, keyed so the page refetches on change
    expect(nse.stocks.map((s) => s.sym).sort()).toEqual(['BIG', 'MID', 'SMALL']);
    expect(Object.keys(nse.sectors)).toEqual(['nse']);
    expect(nse.nse).toMatchObject({ outside: 2, cycle: 1, screened: 1 });
    const screened = JSON.parse(monitor.snapshot('nse', 'screened'));
    expect(screened.key).toBe(nse.nse.screened_key);
    expect(screened.stocks.map((s) => s.sym)).toEqual(['TINY']);
    expect(screened.stocks[0]).toMatchObject({ status: 'excluded', u: ['nse'] });
    const fno = JSON.parse(monitor.snapshot('fno'));
    expect(fno.stocks.map((s) => s.sym)).toEqual(['BIG']);
    expect(fno.universes).toEqual({ fno: 1, n500: 1, nse: 4 });
  });

  test('snapshots are rebuilt once per change, per universe', async () => {
    const monitor = makeMonitor(DEFAULTS, fakeData());
    const built = [];
    const build = monitor.buildSnapshot.bind(monitor);
    monitor.buildSnapshot = (uni) => { built.push(uni); return build(uni); };
    monitor.snapshot('fno');
    monitor.snapshot('fno');
    monitor.snapshot('nse');
    monitor.publish();
    monitor.snapshot('fno');
    monitor.snapshot('bogus');
    monitor.snapshot('');
    expect(built).toEqual(['fno', 'nse', 'fno', null]);
  });
});

describe('config.json from 5.0', () => {
  const v5 = { ...DEFAULTS, port: 9000, hot_list_size: 30 };
  for (const key of ['hot_list_size_nse', 'nse_universe', 'nse_scan_seconds']) delete v5[key];

  test('gains the new settings with their defaults, keeping the user\'s values', () => {
    const dir = mkdtempSync(join(tmpdir(), 'macd-cfg-'));
    writeFileSync(join(dir, 'config.json'), JSON.stringify(v5, null, 2));
    const config = loadConfig(dir);
    expect(config).toMatchObject({ port: 9000, hot_list_size: 30, nse_universe: true, nse_scan_seconds: 180, hot_list_size_nse: 10 });
    const saved = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
    expect(saved).toMatchObject({ port: 9000, hot_list_size: 30, nse_universe: true });
  });

  test('nse_universe: false stays off; a broken file falls back to the defaults untouched', () => {
    const dir = mkdtempSync(join(tmpdir(), 'macd-cfg-'));
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ ...v5, nse_universe: false }));
    expect(loadConfig(dir).nse_universe).toBe(false);
    writeFileSync(join(dir, 'config.json'), '{ broken');
    expect(loadConfig(dir).nse_universe).toBe(true);
    expect(readFileSync(join(dir, 'config.json'), 'utf8')).toBe('{ broken');
  });
});
