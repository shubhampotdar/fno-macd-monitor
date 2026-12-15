import { beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AlertBook } from '../src/alerts.js';
import { DEFAULTS, bandsFor } from '../src/config.js';

const CROSS = '2026-12-09T10:15:00+05:30';

/** A side result where the listed bands are signals and the rest are 'none'. */
function side(sideId, signalBands = [], { tradeable = true } = {}) {
  const bands = Object.fromEntries(bandsFor(DEFAULTS, sideId).map((b) => [b.id, signalBands.includes(b.id) ? 'signal' : 'none']));
  return {
    status: signalBands.length ? 'signal' : 'none',
    bands,
    confirmed: true,
    cross_t: CROSS,
    cross_line: 0.5,
    macd_pct: { cross: 0.1, now: 0.1 },
    plan: { entry: 101, sl: 95, t1: 113 },
    score: 72,
    tier: tradeable ? 'High conviction' : 'Low risk',
    setup: 'Breakout',
    wide_stop: false,
    tradeable,
  };
}

const result = (sym, { bull = [], bear = [], tradeable = true } = {}) => ({
  sym,
  ltp: 100,
  sides: { bull: side('bull', bull, { tradeable }), bear: side('bear', bear, { tradeable }) },
});

let sent;
let book;
let file;
const scan = (...results) => book.update(results, new Map(results.map((r) => [r.sym, r])));

beforeEach(() => {
  sent = [];
  file = join(mkdtempSync(join(tmpdir(), 'macd-alerts-')), 'alerts.jsonl');
  book = new AlertBook({ config: DEFAULTS, notify: (title, body) => sent.push({ title, body }), log: () => {} });
  book.open(file);
});

describe('two-scan confirmation', () => {
  test('nothing fires on the first scan; the alert fires on the second', () => {
    scan(result('AAA', { bull: ['wide'] }));
    expect(book.alerts).toHaveLength(0);
    expect(sent).toHaveLength(0);
    scan(result('AAA', { bull: ['wide'] }));
    expect(book.alerts).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });

  test('a flicker resets the count', () => {
    scan(result('AAA', { bull: ['wide'] }));
    scan(result('AAA'));
    scan(result('AAA', { bull: ['wide'] }));
    expect(sent).toHaveLength(0);
    scan(result('AAA', { bull: ['wide'] }));
    expect(sent).toHaveLength(1);
  });
});

describe('notifications', () => {
  test('one per stock and side, naming every band', () => {
    scan(result('AAA', { bull: ['tight', 'wide', 'pct05'] }));
    scan(result('AAA', { bull: ['tight', 'wide', 'pct05'] }));
    expect(book.alerts).toHaveLength(3);
    expect(sent).toHaveLength(1);
    expect(sent[0].title).toBe('▲ Bullish MACD crossover: AAA (0 to −1 & −10 to +10 & −0.5% to +0.5%)');
    expect(sent[0].body).toContain('buy above 101');
  });

  test('bearish alerts say sell below', () => {
    scan(result('BBB', { bear: ['tight'] }));
    scan(result('BBB', { bear: ['tight'] }));
    expect(sent[0].title).toBe('▼ Bearish MACD crossover: BBB (0 to +1)');
    expect(sent[0].body).toContain('sell below 101');
  });

  test('weak setups are recorded but do not notify', () => {
    scan(result('WEAK', { bear: ['wide'], tradeable: false }));
    scan(result('WEAK', { bear: ['wide'], tradeable: false }));
    expect(book.alerts).toHaveLength(1);
    expect(book.alerts[0].notified).toBe(false);
    expect(sent).toHaveLength(0);
  });

  test('more than three stocks at once become one summary', () => {
    const many = ['A1', 'A2', 'A3', 'A4', 'A5'].map((sym) => result(sym, { bull: ['wide'] }));
    scan(...many);
    scan(...many);
    expect(sent).toHaveLength(1);
    expect(sent[0].title).toBe('5 MACD crossovers');
  });
});

describe('lifecycle', () => {
  test('an alert never repeats for the same crossover', () => {
    for (let i = 0; i < 4; i++) scan(result('AAA', { bull: ['wide'] }));
    expect(book.alerts).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });

  test('an alert whose crossover no longer qualifies is marked faded', () => {
    scan(result('AAA', { bull: ['wide'] }));
    scan(result('AAA', { bull: ['wide'] }));
    scan(result('AAA'));
    expect(book.alerts[0].status).toBe('faded');
  });

  test('a restart reloads the day\'s alerts instead of repeating them', () => {
    scan(result('AAA', { bull: ['wide'] }));
    scan(result('AAA', { bull: ['wide'] }));
    expect(readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(1);

    const restarted = new AlertBook({ config: DEFAULTS, notify: (t, b) => sent.push({ t, b }), log: () => {} });
    restarted.open(file);
    const again = result('AAA', { bull: ['wide'] });
    restarted.update([again], new Map([['AAA', again]]));
    restarted.update([again], new Map([['AAA', again]]));
    expect(restarted.alerts).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });
});

describe('sector annotation', () => {
  test('a single-stock notification ends with the sector, and the alert records it', () => {
    const withSector = new AlertBook({
      config: DEFAULTS,
      notify: (title, body) => sent.push({ title, body }),
      log: () => {},
      describeSector: () => 'IT Services (Leading)',
    });
    const tcs = { ...result('TCS', { bull: ['wide'] }), sector: 'IT Services' };
    withSector.update([tcs], new Map([['TCS', tcs]]));
    withSector.update([tcs], new Map([['TCS', tcs]]));
    expect(sent[0].body).toBe('₹100.00 · buy above 101, SL 95, T1 113 · High conviction · IT Services (Leading)');
    expect(withSector.alerts[0].sector).toBe('IT Services');
  });

  test('without a sector the body is unchanged', () => {
    scan(result('AAA', { bull: ['wide'] }));
    scan(result('AAA', { bull: ['wide'] }));
    expect(sent[0].body).toBe('₹100.00 · buy above 101, SL 95, T1 113 · High conviction');
    expect(book.alerts[0].sector).toBeNull();
  });
});
