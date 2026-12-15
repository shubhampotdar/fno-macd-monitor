/**
 * Stock universes. The app scans the union of the F&O list and the Nifty 500 once;
 * every stock carries the universes it belongs to, and each universe gets its own view,
 * sector board and counts. Pure: no I/O.
 */
import { isinOf } from './sector-map.js';

/** Universe ids in display order, with their labels. */
export const UNIVERSES = Object.freeze({
  fno: { id: 'fno', label: 'F&O' },
  n500: { id: 'n500', label: 'Nifty 500' },
});
export const UNIVERSE_IDS = Object.keys(UNIVERSES);

/**
 * Merges the F&O and Nifty 500 lists into one list without duplicates. A stock in both
 * (matched by symbol, else by the ISIN in its instrument key) appears once, with the F&O
 * entry's name, lot size and key, and the Nifty 500 entry's NSE industry.
 * @param {{sym:string, name:string, lot:number, key:string}[]} fno
 * @param {{sym:string, name:string, lot:null, key:string, industry?:string|null}[]} n500
 * @returns {object[]} stocks with `universes`: ['fno'], ['n500'] or ['fno', 'n500']
 */
export function mergeUniverses(fno, n500) {
  const merged = new Map();
  const byIsin = new Map();
  for (const stock of fno) {
    const entry = { ...stock, universes: ['fno'] };
    merged.set(stock.sym, entry);
    if (isinOf(stock.key)) byIsin.set(isinOf(stock.key), entry);
  }
  for (const stock of n500) {
    const shared = merged.get(stock.sym) || byIsin.get(isinOf(stock.key));
    if (shared) {
      if (!shared.universes.includes('n500')) shared.universes.push('n500');
      shared.industry ??= stock.industry ?? null;
    } else {
      merged.set(stock.sym, { ...stock, lot: null, universes: ['n500'] });
    }
  }
  return [...merged.values()];
}

/** Whether a stock or analysis result belongs to a universe. Results without `universes` are F&O (v4 data). */
export const inUniverse = (item, id) => (item.universes || ['fno']).includes(id);

/** The universe that speaks for a stock in notifications and sector labels: F&O when it is an F&O stock. */
export const primaryUniverse = (item) => (inUniverse(item, 'fno') ? 'fno' : 'n500');

/** How many stocks each universe holds. */
export function universeCounts(stocks) {
  return Object.fromEntries(UNIVERSE_IDS.map((id) => [id, stocks.filter((s) => inUniverse(s, id)).length]));
}
