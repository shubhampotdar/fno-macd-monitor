import { describe, expect, test } from 'bun:test';
import { hourlyBarEnd, istParts, marketState, sessionFraction } from '../src/market-time.js';

const ist = (iso) => new Date(`${iso}+05:30`);

describe('marketState', () => {
  test('follows NSE hours in IST', () => {
    expect(marketState(ist('2026-12-09T09:00:00'))).toBe('pre-open');
    expect(marketState(ist('2026-12-09T09:15:00'))).toBe('open');
    expect(marketState(ist('2026-12-09T15:31:00'))).toBe('open');
    expect(marketState(ist('2026-12-09T15:32:00'))).toBe('closed');
  });

  test('is closed on weekends', () => {
    expect(marketState(ist('2026-12-12T11:00:00'))).toBe('closed'); // Saturday
    expect(marketState(ist('2026-12-13T11:00:00'))).toBe('closed'); // Sunday
  });

  test('does not depend on the computer time zone', () => {
    expect(istParts(new Date('2026-12-09T18:45:00Z'))).toMatchObject({ date: '2026-12-10', hm: '00:15' });
  });
});

describe('hourlyBarEnd', () => {
  test('is an hour after the bar opens', () => {
    expect(hourlyBarEnd({ t: '2026-12-09T10:15:00+05:30', d: '2026-12-09' })).toEqual(ist('2026-12-09T11:15:00'));
  });

  test('is 15:30 for the last bar of the day', () => {
    expect(hourlyBarEnd({ t: '2026-12-09T15:15:00+05:30', d: '2026-12-09' })).toEqual(ist('2026-12-09T15:30:00'));
  });
});

test('sessionFraction is clamped between 8% and 100%', () => {
  expect(sessionFraction(ist('2026-12-09T09:16:00'))).toBe(0.08);
  expect(sessionFraction(ist('2026-12-09T12:22:30'))).toBeCloseTo(0.5);
  expect(sessionFraction(ist('2026-12-09T17:00:00'))).toBe(1);
});
