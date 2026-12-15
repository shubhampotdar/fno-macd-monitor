/**
 * Regenerates data/sectors.tsv (the bundled industry list) from niftyindices.com's
 * Nifty Total Market constituents, for every stock in data/fno-universe.tsv.
 *
 *   bun scripts/refresh-sectors.js
 *
 * Prints how many stocks were matched and the resulting sector sizes. Exits 1 and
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
const lines = [];
const missing = [];
const sizes = new Map();
for (const stock of [...universe].sort((a, b) => a.sym.localeCompare(b.sym))) {
  const industry = lookup(stock);
  if (!industry) missing.push(stock.sym);
  else lines.push(`${stock.sym}\t${isinOf(stock.key)}\t${industry}`);
  const sector = resolveSector(stock.sym, industry);
  sizes.set(sector, (sizes.get(sector) || 0) + 1);
}
writeFileSync(join(root, 'data/sectors.tsv'), `${lines.join('\n')}\n`);

console.log(`Wrote ${lines.length} rows to data/sectors.tsv (${universe.length} F&O stocks, ${rows.length} rows downloaded).`);
console.log(`Without an industry: ${missing.length ? missing.join(', ') : 'none'}`);
console.log(`${sizes.size} sectors:`);
for (const name of sortSectorNames([...sizes.keys()])) console.log(`  ${String(sizes.get(name)).padStart(3)}  ${name}`);
