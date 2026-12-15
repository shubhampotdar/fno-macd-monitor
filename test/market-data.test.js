import { expect, test } from 'bun:test';
import { parseCandles, parseIndustryCsv, parseSectorsTsv, parseUniverseTsv } from '../src/market-data.js';

test('parseCandles sorts oldest first and splits date and time', () => {
  const body = JSON.stringify({
    status: 'success',
    data: {
      candles: [
        ['2026-12-09T10:15:00+05:30', 101, 103, 100, 102, 2000, 0],
        ['2026-12-09T09:15:00+05:30', 100, 102, 99, 101, 1000, 0],
      ],
    },
  });
  const bars = parseCandles(body);
  expect(bars.map((b) => b.hm)).toEqual(['09:15', '10:15']);
  expect(bars[0]).toEqual({ t: '2026-12-09T09:15:00+05:30', d: '2026-12-09', hm: '09:15', o: 100, h: 102, l: 99, c: 101, v: 1000 });
});

test('parseCandles returns null for errors and bad input', () => {
  expect(parseCandles(null)).toBeNull();
  expect(parseCandles('not json')).toBeNull();
  expect(parseCandles(JSON.stringify({ status: 'error', errors: [] }))).toBeNull();
});

test('parseUniverseTsv reads symbol, name, lot and key (Windows line endings too)', () => {
  const list = parseUniverseTsv('RELIANCE\tRELIANCE INDUSTRIES LTD\t500\tNSE_EQ|INE002A01018\r\nTCS\tTCS LTD\t175\tNSE_EQ|INE467B01029\n');
  expect(list).toEqual([
    { sym: 'RELIANCE', name: 'RELIANCE INDUSTRIES LTD', lot: 500, key: 'NSE_EQ|INE002A01018' },
    { sym: 'TCS', name: 'TCS LTD', lot: 175, key: 'NSE_EQ|INE467B01029' },
  ]);
});

test('parseIndustryCsv finds columns by header name and handles quotes, CRLF and blank lines', () => {
  const csv = 'Symbol,ISIN Code,Company Name,Industry,Series\r\n'
    + 'TCS,INE467B01029,Tata Consultancy Services Ltd.,Information Technology,EQ\r\n'
    + '\r\n'
    + 'MM,INE101A01026,"Mahindra & Mahindra, Ltd.",Automobile and Auto Components,EQ\r\n'
    + 'BROKEN\r\n';
  expect(parseIndustryCsv(csv)).toEqual([
    { sym: 'TCS', isin: 'INE467B01029', industry: 'Information Technology' },
    { sym: 'MM', isin: 'INE101A01026', industry: 'Automobile and Auto Components' },
  ]);
  expect(parseIndustryCsv(null)).toEqual([]);
  expect(parseIndustryCsv('Name,Value\nA,1\n')).toEqual([]);
});

test('parseSectorsTsv reads what refresh-sectors.js writes', () => {
  const rows = [
    { sym: 'TCS', isin: 'INE467B01029', industry: 'Information Technology' },
    { sym: 'SBIN', isin: 'INE062A01020', industry: 'Financial Services' },
  ];
  const tsv = `${rows.map((r) => `${r.sym}\t${r.isin}\t${r.industry}`).join('\r\n')}\n`;
  expect(parseSectorsTsv(tsv)).toEqual(rows);
});
