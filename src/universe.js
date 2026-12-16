/**
 * Stock universes. The app scans the union of the F&O list, the Nifty 500 and (when
 * `nse_universe` is on) every NSE equity once; every stock carries the universes it
 * belongs to, and each universe gets its own view, sector board and counts. Pure: no I/O.
 */
import { isinOf } from './sector-map.js';

/** Universe ids in display order, with their labels. */
export const UNIVERSES = Object.freeze({
  fno: { id: 'fno', label: 'F&O' },
  n500: { id: 'n500', label: 'Nifty 500' },
  nse: { id: 'nse', label: 'NSE' },
});
export const UNIVERSE_IDS = Object.keys(UNIVERSES);

/** The universes the app runs with a given config: NSE only when `nse_universe` is on. */
export const activeUniverses = (config) => UNIVERSE_IDS.filter((id) => id !== 'nse' || config.nse_universe !== false);

/**
 * Merges the stock lists into one list without duplicates. A stock in several lists
 * (matched by symbol, else by the ISIN in its instrument key) appears once: the first
 * list that has it gives its name, lot size, key and symbol, and a later list only adds
 * its universe and, if missing, its NSE industry.
 * @param {object[]} fno F&O stocks `{sym, name, lot, key}`
 * @param {object[]} n500 Nifty 500 stocks `{sym, name, lot: null, key, industry}`
 * @param {object[]} [nse] NSE equities `{sym, name, lot: null, key}`; empty when the NSE universe is off
 * @returns {object[]} stocks with `universes`, e.g. ['fno', 'n500', 'nse'] or ['nse']
 */
export function mergeUniverses(fno, n500, nse = []) {
  const merged = new Map();
  const byIsin = new Map();
  for (const [id, list] of [['fno', fno], ['n500', n500], ['nse', nse]]) {
    for (const stock of list) {
      const shared = merged.get(stock.sym) || byIsin.get(isinOf(stock.key));
      if (shared) {
        if (!shared.universes.includes(id)) shared.universes.push(id);
        shared.industry ??= stock.industry ?? null;
        continue;
      }
      const entry = { ...stock, lot: id === 'fno' ? stock.lot : null, universes: [id] };
      merged.set(stock.sym, entry);
      if (isinOf(stock.key)) byIsin.set(isinOf(stock.key), entry);
    }
  }
  return [...merged.values()];
}

/** Whether a stock or analysis result belongs to a universe. Results without `universes` are F&O (v4 data). */
export const inUniverse = (item, id) => (item.universes || ['fno']).includes(id);

/** F&O or Nifty 500: the lists scanned on the fast, high-priority cycle. */
export const inCore = (item) => inUniverse(item, 'fno') || inUniverse(item, 'n500');

/**
 * The universe that speaks for a stock in notifications and sector labels: F&O for an
 * F&O stock, else Nifty 500 for a Nifty 500 stock, else NSE.
 */
export const primaryUniverse = (item) => (inUniverse(item, 'fno') ? 'fno' : inUniverse(item, 'n500') ? 'n500' : 'nse');

/** The universes at least one of `items` belongs to, in display order. */
export const presentUniverses = (items) => UNIVERSE_IDS.filter((id) => items.some((item) => inUniverse(item, id)));

/** How many stocks each universe holds (by default, each universe present). */
export function universeCounts(stocks, ids = presentUniverses(stocks)) {
  return Object.fromEntries(ids.map((id) => [id, stocks.filter((s) => inUniverse(s, id)).length]));
}
