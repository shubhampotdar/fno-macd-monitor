/**
 * Regenerates data/nifty500.tsv (the bundled Nifty 500 list) from niftyindices.com's
 * constituent file, joined to Upstox instrument keys by ISIN (then by symbol).
 *
 *   bun scripts/refresh-nifty500.js
 *
 * Prints how many members were mapped, which have no sector, and the resulting sector
 * sizes. Exits 1 and leaves the old file alone if a download fails.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { indexInstruments, mapToInstruments, parseConstituentsCsv, parseUniverseTsv } from '../src/market-data.js';
import { resolveSector, sortSectorNames, TECH_SECTORS, UNCLASSIFIED } from '../src/sector-map.js';

const LIST_URL = 'https://www.niftyindices.com/IndexConstituent/ind_nifty500list.csv';
const INSTRUMENTS_URL = 'https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz';
const root = join(import.meta.dir, '..');

async function download(url) {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'fno-macd-monitor' }, signal: AbortSignal.timeout(25_000) });
    return res.ok ? res : null;
  } catch (err) {
    console.error(`Download failed: ${url} (${err.message})`);
    return null;
  }
}

const rows = parseConstituentsCsv(await (await download(LIST_URL))?.text());
const gz = await (await download(INSTRUMENTS_URL))?.arrayBuffer();
if (rows.length < 450 || !gz) {
  console.error(`Could not read the Nifty 500 list (${rows.length} rows) or the instrument list; data/nifty500.tsv left unchanged.`);
  process.exit(1);
}

const list = mapToInstruments(rows, indexInstruments(JSON.parse(gunzipSync(new Uint8Array(gz)).toString('utf8'))))
  .sort((a, b) => a.sym.localeCompare(b.sym));
writeFileSync(join(root, 'data/nifty500.tsv'), `${list.map((s) => [s.sym, s.name, s.industry, s.key].join('\t')).join('\n')}\n`);

const fno = new Set(parseUniverseTsv(readFileSync(join(root, 'data/fno-universe.tsv'), 'utf8')).map((s) => s.sym));
const mapped = new Set(list.map((s) => s.sym));
const sizes = new Map();
const unclassified = [];
for (const stock of list) {
  const sector = resolveSector(stock.sym, stock.industry);
  sizes.set(sector, (sizes.get(sector) || 0) + 1);
  if (sector === UNCLASSIFIED || sector === 'Financials') unclassified.push(`${stock.sym} (${stock.industry})`);
}
const tech = list.filter((s) => TECH_SECTORS.includes(resolveSector(s.sym, s.industry))).length;

console.log(`Wrote ${list.length} rows to data/nifty500.tsv (${rows.length} downloaded).`);
console.log(`Without an Upstox instrument: ${rows.filter((r) => !mapped.has(r.sym)).map((r) => r.sym).join(', ') || 'none'}`);
console.log(`Also F&O: ${list.filter((s) => fno.has(s.sym)).length}; Nifty 500 only: ${list.filter((s) => !fno.has(s.sym)).length}`);
console.log(`Not curated (Unclassified or Financials): ${unclassified.join(', ') || 'none'}`);
console.log(`${sizes.size} sectors, ${tech} tech stocks:`);
for (const name of sortSectorNames([...sizes.keys()])) console.log(`  ${String(sizes.get(name)).padStart(3)}  ${name}`);
