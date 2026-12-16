import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mapToInstruments, parseConstituentsCsv, parseNifty500Tsv, parseUniverseTsv } from '../src/market-data.js';
import { pickHotList } from '../src/monitor.js';
import { UNIVERSE_IDS, inUniverse, mergeUniverses, primaryUniverse, universeCounts } from '../src/universe.js';

const read = (file) => readFileSync(join(import.meta.dir, '..', 'data', file), 'utf8');

const fnoList = [
  { sym: 'TCS', name: 'TATA CONSULTANCY SERV LT', lot: 175, key: 'NSE_EQ|INE467B01029' },
  { sym: 'LTM', name: 'LTIMINDTREE LIMITED', lot: 150, key: 'NSE_EQ|INE214T01019' },
  { sym: 'IEX', name: 'INDIAN ENERGY EXC LTD', lot: 3750, key: 'NSE_EQ|INE022Q01020' },
];
const n500List = [
  { sym: 'TCS', name: 'Tata Consultancy Services Ltd.', lot: null, key: 'NSE_EQ|INE467B01029', industry: 'Information Technology' },
  // same company under its old symbol: matched by the ISIN in the key
  { sym: 'LTIM', name: 'LTIMindtree Ltd.', lot: null, key: 'NSE_EQ|INE214T01019', industry: 'Information Technology' },
  { sym: 'ACC', name: 'ACC Ltd.', lot: null, key: 'NSE_EQ|INE012A01025', industry: 'Construction Materials' },
];

describe('mergeUniverses', () => {
  const merged = mergeUniverses(fnoList, n500List);
  const bySym = Object.fromEntries(merged.map((s) => [s.sym, s]));

  test('a stock in both lists appears once, tagged with both universes', () => {
    expect(merged.map((s) => s.sym).sort()).toEqual(['ACC', 'IEX', 'LTM', 'TCS']);
    expect(bySym.TCS.universes).toEqual(['fno', 'n500']);
    expect(bySym.IEX.universes).toEqual(['fno']);
    expect(bySym.ACC.universes).toEqual(['n500']);
  });

  test('the F&O entry keeps its name, lot and key; the Nifty 500 entry adds the industry', () => {
    expect(bySym.TCS).toMatchObject({ name: 'TATA CONSULTANCY SERV LT', lot: 175, industry: 'Information Technology' });
  });

  test('a renamed symbol is matched by ISIN and keeps the F&O symbol', () => {
    expect(bySym.LTIM).toBeUndefined();
    expect(bySym.LTM.universes).toEqual(['fno', 'n500']);
  });

  test('a Nifty 500 stock outside F&O has no lot size', () => {
    expect(bySym.ACC.lot).toBeNull();
  });

  test('the inputs are not modified', () => {
    expect(fnoList[0].universes).toBeUndefined();
    expect(n500List[2].universes).toBeUndefined();
  });

  test('counts per universe', () => {
    expect(universeCounts(merged)).toEqual({ fno: 3, n500: 3 });
    expect(UNIVERSE_IDS).toEqual(['fno', 'n500', 'nse']);
  });
});

describe('universe membership', () => {
  test('results without universes (v4 data) count as F&O', () => {
    expect(inUniverse({ sym: 'X' }, 'fno')).toBe(true);
    expect(inUniverse({ sym: 'X' }, 'n500')).toBe(false);
  });

  test('the primary universe is F&O whenever the stock is in F&O', () => {
    expect(primaryUniverse({ universes: ['fno', 'n500'] })).toBe('fno');
    expect(primaryUniverse({ universes: ['n500'] })).toBe('n500');
  });
});

describe('Nifty 500 list parsing', () => {
  test('parseConstituentsCsv keeps the company name', () => {
    const csv = 'Company Name,Industry,Symbol,Series,ISIN Code\r\n"Mahindra & Mahindra, Ltd.",Automobile and Auto Components,M&M,EQ,INE101A01026\r\n';
    expect(parseConstituentsCsv(csv)).toEqual([
      { sym: 'M&M', isin: 'INE101A01026', industry: 'Automobile and Auto Components', name: 'Mahindra & Mahindra, Ltd.' },
    ]);
  });

  test('mapToInstruments joins by ISIN, falls back to the symbol, and drops the unknown', () => {
    const tcs = { instrument_key: 'NSE_EQ|INE467B01029' };
    const acc = { instrument_key: 'NSE_EQ|INE012A01025' };
    const instruments = { byIsin: new Map([['INE467B01029', tcs]]), bySymbol: new Map([['ACC', acc]]) };
    const rows = [
      { sym: 'TCS', isin: 'INE467B01029', industry: 'Information Technology', name: 'Tata Consultancy Services Ltd.' },
      { sym: 'ACC', isin: 'INE000000000', industry: 'Construction Materials', name: 'ACC Ltd.' },
      { sym: 'GONE', isin: 'INE999999999', industry: 'Realty', name: 'Gone Ltd.' },
    ];
    expect(mapToInstruments(rows, instruments)).toEqual([
      { sym: 'TCS', name: 'Tata Consultancy Services Ltd.', lot: null, key: 'NSE_EQ|INE467B01029', industry: 'Information Technology' },
      { sym: 'ACC', name: 'ACC Ltd.', lot: null, key: 'NSE_EQ|INE012A01025', industry: 'Construction Materials' },
    ]);
  });

  test('parseNifty500Tsv reads symbol, name, industry and key', () => {
    expect(parseNifty500Tsv('ACC\tACC Ltd.\tConstruction Materials\tNSE_EQ|INE012A01025\r\n\n')).toEqual([
      { sym: 'ACC', name: 'ACC Ltd.', lot: null, key: 'NSE_EQ|INE012A01025', industry: 'Construction Materials' },
    ]);
  });

  test('the bundled list has about 500 unique members with keys, and merges with F&O without duplicates', () => {
    const n500 = parseNifty500Tsv(read('nifty500.tsv'));
    expect(n500.length).toBeGreaterThanOrEqual(450);
    expect(new Set(n500.map((s) => s.sym)).size).toBe(n500.length);
    expect(n500.every((s) => /^NSE_EQ\|IN/.test(s.key) && s.industry)).toBe(true);

    const fno = parseUniverseTsv(read('fno-universe.tsv'));
    const merged = mergeUniverses(fno, n500);
    expect(new Set(merged.map((s) => s.sym)).size).toBe(merged.length);
    expect(new Set(merged.map((s) => s.key)).size).toBe(merged.length);
    const counts = universeCounts(merged);
    expect(counts).toEqual({ fno: fno.length, n500: n500.length });
    expect(merged.filter((s) => s.universes.length === 2).length).toBeGreaterThan(150);
  });
});

describe('pickHotList', () => {
  const config = { hot_list_size: 2, hot_list_size_n500: 1, cross_window_bars: 7 };
  const sideState = (status, gap = 1, extra = {}) => ({ status, gap, bands: { tight: status === 'coming' ? 'coming' : status }, ...extra });
  const result = (sym, universes, bull, bear = sideState('none', 9)) => ({ sym, universes, status: 'ok', sides: { bull, bear } });

  test('all signals, then the closest F&O names, then the closest Nifty 500-only names', () => {
    const results = [
      result('SIG500', ['n500'], sideState('signal')),
      result('SIGFNO', ['fno', 'n500'], sideState('signal')),
      result('F1', ['fno'], sideState('coming', 0.3)),
      result('F2', ['fno', 'n500'], sideState('coming', 0.1)),
      result('F3', ['fno'], sideState('coming', 0.2)),
      result('N1', ['n500'], sideState('coming', 0.05)),
      result('N2', ['n500'], sideState('coming', 0.5)),
      result('NEAR', ['n500'], sideState('none', 9, { aligned_count: 3, since: 1 })),
      { sym: 'EXCL', universes: ['fno'], status: 'excluded', sides: { bull: sideState('signal'), bear: sideState('none') } },
    ];
    expect(pickHotList(results, config)).toEqual(['SIG500', 'SIGFNO', 'F2', 'F3', 'N1']);
  });

  test('a zero Nifty 500 quota adds only F&O names', () => {
    const results = [result('F1', ['fno'], sideState('coming', 0.3)), result('N1', ['n500'], sideState('coming', 0.1))];
    expect(pickHotList(results, { hot_list_size: 40, hot_list_size_n500: 0, cross_window_bars: 7 })).toEqual(['F1']);
  });
});
