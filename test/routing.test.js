// The dashboard's hash routing, evaluated straight from public/index.html so the test runs the shipped code.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const html = readFileSync(join(import.meta.dir, '..', 'public', 'index.html'), 'utf8');
const block = html.match(/\/\* routing:start[\s\S]*?\/\* routing:end \*\//)?.[0];
const { parseHash, hashFor } = new Function(`${block}\nreturn { parseHash, hashFor };`)();

describe('dashboard routing', () => {
  test('the routing block is present', () => {
    expect(block).toBeString();
  });

  test('v3 and v4 links open the F&O universe', () => {
    expect(parseHash('#bull')).toEqual({ uni: 'fno', view: 'signals', side: 'bull' });
    expect(parseHash('#bear-wide')).toEqual({ uni: 'fno', view: 'signals', side: 'bear', band: 'wide' });
    expect(parseHash('#signals')).toEqual({ uni: 'fno', view: 'signals' });
    expect(parseHash('#sectors')).toEqual({ uni: 'fno', view: 'sectors', sector: null });
    expect(parseHash('#sectors/IT%20Services')).toEqual({ uni: 'fno', view: 'sectors', sector: 'IT Services' });
    expect(parseHash('#tech')).toEqual({ uni: 'fno', view: 'tech' });
  });

  test('the n500/ prefix opens the Nifty 500 universe', () => {
    expect(parseHash('#n500')).toEqual({ uni: 'n500', view: 'signals' });
    expect(parseHash('#n500/bear-pct3')).toEqual({ uni: 'n500', view: 'signals', side: 'bear', band: 'pct3' });
    expect(parseHash('#n500/sectors/Software%20%26%20ER%26D')).toEqual({ uni: 'n500', view: 'sectors', sector: 'Software & ER&D' });
    expect(parseHash('#n500/tech')).toEqual({ uni: 'n500', view: 'tech' });
    expect(parseHash('#n500/nonsense')).toEqual({ uni: 'n500', view: 'signals' });
  });

  test('the nse/ prefix opens the NSE universe', () => {
    expect(parseHash('#nse')).toEqual({ uni: 'nse', view: 'signals' });
    expect(parseHash('#nse/bull')).toEqual({ uni: 'nse', view: 'signals', side: 'bull' });
    expect(parseHash('#nse/bear-pct3')).toEqual({ uni: 'nse', view: 'signals', side: 'bear', band: 'pct3' });
    expect(parseHash('#nse/sectors')).toEqual({ uni: 'nse', view: 'sectors', sector: null });
    expect(parseHash('#nse/sectors/Unclassified')).toEqual({ uni: 'nse', view: 'sectors', sector: 'Unclassified' });
    expect(parseHash('#nse/tech')).toEqual({ uni: 'nse', view: 'tech' });
    expect(parseHash('#nse/nonsense')).toEqual({ uni: 'nse', view: 'signals' });
    expect(parseHash('#nsefoo')).toBeNull();
  });

  test('hashFor writes NSE links with the nse/ prefix and round-trips', () => {
    expect(hashFor({ uni: 'nse', view: 'signals' })).toBe('#nse');
    expect(hashFor({ uni: 'nse', view: 'signals', side: 'bear', band: 'wide' })).toBe('#nse/bear-wide');
    expect(hashFor({ uni: 'nse', view: 'sectors', sector: 'IT Services' })).toBe('#nse/sectors/IT%20Services');
    const routes = [
      { uni: 'nse', view: 'tech' }, { uni: 'nse', view: 'sectors', sector: null },
      { uni: 'nse', view: 'sectors', sector: 'Software & ER&D' }, { uni: 'nse', view: 'signals', side: 'bull', band: 'pct05' },
    ];
    for (const route of routes) expect(parseHash(hashFor(route))).toEqual(route);
  });

  test('an empty or unknown hash gives null, so the page falls back to the last view', () => {
    expect(parseHash('')).toBeNull();
    expect(parseHash('#')).toBeNull();
    expect(parseHash('#nonsense')).toBeNull();
  });

  test('hashFor writes F&O links without a prefix, and round-trips through parseHash', () => {
    expect(hashFor({ uni: 'fno', view: 'signals' })).toBe('#signals');
    expect(hashFor({ uni: 'fno', view: 'signals', side: 'bear', band: 'wide' })).toBe('#bear-wide');
    expect(hashFor({ uni: 'n500', view: 'signals' })).toBe('#n500');
    expect(hashFor({ uni: 'n500', view: 'sectors', sector: 'Software & ER&D' })).toBe('#n500/sectors/Software%20%26%20ER%26D');
    const routes = [
      { uni: 'fno', view: 'tech' }, { uni: 'n500', view: 'tech' },
      { uni: 'fno', view: 'sectors', sector: null }, { uni: 'n500', view: 'sectors', sector: 'PSU Banks' },
      { uni: 'n500', view: 'signals', side: 'bull', band: 'pct05' }, { uni: 'fno', view: 'signals', side: 'bear', band: 'tight' },
    ];
    for (const route of routes) expect(parseHash(hashFor(route))).toEqual(route);
  });
});
