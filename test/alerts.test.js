import { beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AlertBook, universeTag } from '../src/alerts.js';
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

describe('universes', () => {
  const n500Only = (sym, sides) => ({ ...result(sym, sides), universes: ['n500'] });

  test('a Nifty 500 stock outside F&O is tagged in the notification and the alert records its universes', () => {
    scan(n500Only('ACC', { bull: ['wide'] }));
    scan(n500Only('ACC', { bull: ['wide'] }));
    expect(sent[0].title).toBe('▲ Bullish MACD crossover: ACC [Nifty 500] (−10 to +10)');
    expect(book.alerts[0].universes).toEqual(['n500']);
  });

  test('a stock in both universes alerts once, as an F&O stock', () => {
    const tcs = { ...result('TCS', { bull: ['wide', 'pct3'] }), universes: ['fno', 'n500'] };
    scan(tcs);
    scan(tcs);
    expect(sent).toHaveLength(1);
    expect(sent[0].title).toBe('▲ Bullish MACD crossover: TCS (−10 to +10 & −3% to +3%)');
    expect(book.alerts.map((a) => a.universes)).toEqual([['fno', 'n500'], ['fno', 'n500']]);
  });

  test('the summary of many alerts tags Nifty 500 stocks', () => {
    const results = [result('A1', { bull: ['wide'] }), result('A2', { bull: ['wide'] }), result('A3', { bull: ['wide'] }), n500Only('ACC', { bull: ['wide'] })];
    scan(...results);
    scan(...results);
    expect(sent[0].body).toStartWith('▲ A1, ▲ A2, ▲ A3, ▲ ACC (Nifty 500).');
  });

  test('universeTag: only stocks outside F&O are tagged; results without universes are F&O', () => {
    expect(universeTag({ universes: ['n500'] })).toBe('Nifty 500');
    expect(universeTag({ universes: ['fno', 'n500'] })).toBeNull();
    expect(universeTag({})).toBeNull();
  });

  test('a v4 alert log (no universes field) still loads and does not alert again', () => {
    const v4Line = {
      id: '1765790000-bull-wide-AAA', key: `wide|AAA|${CROSS}`, side: 'bull', band: 'wide', band_label: '−10 to +10', sym: 'AAA',
      sector: 'IT Services', at: '2026-12-09T05:00:00.000Z', cross_t: CROSS, price: 100, ltp: 100, status: 'confirmed', notified: true,
    };
    writeFileSync(file, `${JSON.stringify(v4Line)}\n`);
    const restarted = new AlertBook({ config: DEFAULTS, notify: (t, b) => sent.push({ t, b }), log: () => {} });
    restarted.open(file);
    const again = { ...result('AAA', { bull: ['wide'] }), universes: ['fno', 'n500'] };
    restarted.update([again], new Map([['AAA', again]]));
    restarted.update([again], new Map([['AAA', again]]));
    expect(restarted.alerts).toHaveLength(1);
    expect(sent).toHaveLength(0);
  });
});
