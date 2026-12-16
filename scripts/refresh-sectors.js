/**
 * Regenerates data/sectors.tsv (the bundled industry list) from niftyindices.com's
 * Nifty Total Market constituents: every constituent (about 750 stocks, the broadest list
 * NSE classifies by industry), plus each stock in data/fno-universe.tsv under its F&O symbol.
 *
 *   bun scripts/refresh-sectors.js
 *
 * Prints how many F&O stocks were matched and their sector sizes. Exits 1 and
 * leaves the old file alone if the download fails.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseIndustryCsv, parseUniverseTsv } from '../src/market-data.js';
import { industryLookup, isinOf, resolveSector, sortSectorNames } from '../src/sector-map.js';

const URL = 'https://www.niftyindices.com/IndexConstituent/ind_niftytotalmarket_list.csv';
const root = join(import.meta.dir, '..');
const universe = parseUniverseTsv(readFileSync(join(root, 'data/fno-universe.tsv'), 'utf8'));

let rows = [];
try {
  const res = await fetch(URL, { headers: { 'User-Agent': 'fno-macd-monitor' }, signal: AbortSignal.timeout(25_000) });
  if (res.ok) rows = parseIndustryCsv(await res.text());
} catch (err) {
  console.error(`Download failed: ${err.message}`);
}
if (rows.length < 300) {
  console.error(`Could not read the industry list (${rows.length} rows); data/sectors.tsv left unchanged.`);
  process.exit(1);
}

const lookup = industryLookup(rows);
const bySym = new Map(rows.map((row) => [row.sym, `${row.sym}\t${row.isin}\t${row.industry}`]));
const missing = [];
const sizes = new Map();
for (const stock of universe) {
  const industry = lookup(stock);
  if (!industry) missing.push(stock.sym);
  else bySym.set(stock.sym, `${stock.sym}\t${isinOf(stock.key)}\t${industry}`); // a renamed F&O symbol, found by ISIN
  const sector = resolveSector(stock.sym, industry);
  sizes.set(sector, (sizes.get(sector) || 0) + 1);
}
const lines = [...bySym.keys()].sort((a, b) => a.localeCompare(b)).map((sym) => bySym.get(sym));
writeFileSync(join(root, 'data/sectors.tsv'), `${lines.join('\n')}\n`);

console.log(`Wrote ${lines.length} rows to data/sectors.tsv (${rows.length} rows downloaded, ${universe.length} F&O stocks).`);
console.log(`Without an industry: ${missing.length ? missing.join(', ') : 'none'}`);
console.log(`${sizes.size} sectors:`);
for (const name of sortSectorNames([...sizes.keys()])) console.log(`  ${String(sizes.get(name)).padStart(3)}  ${name}`);
