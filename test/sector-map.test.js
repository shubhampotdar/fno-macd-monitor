import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseNifty500Tsv, parseSectorsTsv, parseUniverseTsv } from '../src/market-data.js';
import {
  INDUSTRY_SECTOR, SECTOR_INDEX, SECTOR_OVERRIDES, TECH_GROUP, TECH_SECTORS, UNCLASSIFIED,
  indexKeys, industryLookup, resolveSector, sortSectorNames,
} from '../src/sector-map.js';

const read = (file) => readFileSync(join(import.meta.dir, '..', 'data', file), 'utf8');
const universe = parseUniverseTsv(read('fno-universe.tsv'));
const lookup = industryLookup(parseSectorsTsv(read('sectors.tsv')));
const sectorOf = new Map(universe.map((stock) => [stock.sym, resolveSector(stock.sym, lookup(stock))]));

describe('bundled F&O universe', () => {
  test('every stock has a curated sector (none Unclassified or the Financials fallback)', () => {
    const unmapped = [...sectorOf].filter(([, sector]) => sector === UNCLASSIFIED || sector === 'Financials');
    expect(unmapped).toEqual([]);
  });

  test('spot checks', () => {
    const expected = {
      TCS: 'IT Services',
      OFSS: 'Software & ER&D',
      ETERNAL: 'Internet Platforms',
      PAYTM: 'Fintech & Market Platforms',
      DIXON: 'Electronics & EMS',
      BHARTIARTL: 'Telecom',
      SBIN: 'PSU Banks',
      HDFCBANK: 'Private Banks',
      BEL: 'Defence',
      ASHOKLEY: 'Auto',
    };
    for (const [sym, sector] of Object.entries(expected)) expect(sectorOf.get(sym)).toBe(sector);
  });

  test('the six tech sub-sectors hold 35 stocks', () => {
    expect([...sectorOf.values()].filter((s) => TECH_SECTORS.includes(s))).toHaveLength(35);
  });
});

describe('resolveSector', () => {
  test('falls back to the industry mapping, then the industry itself, then Unclassified', () => {
    expect(resolveSector('NEWCO', 'Fast Moving Consumer Goods')).toBe('FMCG');
    expect(resolveSector('NEWCO', 'Forest Materials')).toBe('Forest Materials');
    expect(resolveSector('NEWCO', undefined)).toBe(UNCLASSIFIED);
  });
});

test('industryLookup falls back to the ISIN when the symbol was renamed', () => {
  const find = industryLookup([{ sym: 'LTIM', isin: 'INE214T01019', industry: 'Information Technology' }]);
  expect(find({ sym: 'LTM', key: 'NSE_EQ|INE214T01019' })).toBe('Information Technology');
  expect(find({ sym: 'OTHER', key: 'NSE_EQ|INE000000000' })).toBeUndefined();
});

test('every benchmark index belongs to a sector the taxonomy can produce; 17 distinct index keys', () => {
  const producible = new Set([...Object.values(SECTOR_OVERRIDES), ...Object.values(INDUSTRY_SECTOR), ...sectorOf.values(), TECH_GROUP]);
  for (const sector of Object.keys(SECTOR_INDEX)) expect(producible.has(sector)).toBe(true);
  const keys = indexKeys();
  expect(keys).toHaveLength(17);
  expect(new Set(keys).size).toBe(17);
  for (const key of keys) expect(key.startsWith('NSE_INDEX|')).toBe(true);
});

test('sortSectorNames puts tech sub-sectors first in their fixed order, then A-Z, Unclassified last', () => {
  const sorted = sortSectorNames(['Realty', UNCLASSIFIED, 'Telecom', 'Auto', 'IT Services', 'Defence', 'Auto']);
  expect(sorted).toEqual(['IT Services', 'Telecom', 'Auto', 'Defence', 'Realty', UNCLASSIFIED]);
});

describe('bundled Nifty 500', () => {
  const n500 = parseNifty500Tsv(read('nifty500.tsv'));
  const n500Sector = new Map(n500.map((stock) => [stock.sym, resolveSector(stock.sym, lookup(stock) ?? stock.industry)]));

  test('every member has a curated sector (none Unclassified or the Financials fallback)', () => {
    const unmapped = [...n500Sector].filter(([, sector]) => sector === UNCLASSIFIED || sector === 'Financials');
    expect(unmapped).toEqual([]);
  });

  test('stocks in both lists get the same sector either way', () => {
    for (const stock of universe) {
      if (n500Sector.has(stock.sym)) expect(n500Sector.get(stock.sym)).toBe(sectorOf.get(stock.sym));
    }
  });

  test('spot checks for names outside F&O', () => {
    const expected = {
      CENTRALBK: 'PSU Banks',
      'J&KBANK': 'Private Banks',
      AAVAS: 'NBFC & Lenders',
      STARHEALTH: 'Insurance & Wealth',
      GROWW: 'Fintech & Market Platforms',
      CYIENT: 'Software & ER&D',
      INDIAMART: 'Internet Platforms',
      NETWEB: 'Electronics & EMS',
      GRSE: 'Defence',
      ESCORTS: 'Auto',
      ACC: 'Construction Materials',
    };
    for (const [sym, sector] of Object.entries(expected)) {
      if (n500Sector.has(sym)) expect(n500Sector.get(sym)).toBe(sector);
    }
  });

  test('the tech umbrella gains the Nifty 500 tech names', () => {
    const tech = [...n500Sector.values()].filter((s) => TECH_SECTORS.includes(s));
    expect(tech.length).toBeGreaterThan(55);
  });
});
