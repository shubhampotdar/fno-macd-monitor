/**
 * Regenerates data/nse-equities.tsv (the bundled list of NSE equities) from NSE's list
 * of listed companies (EQUITY_L.csv, regular EQ series), joined to Upstox instrument
 * keys by ISIN (then by symbol).
 *
 *   bun scripts/refresh-nse.js
 *
 * Prints how many equities were mapped, how many are also F&O or Nifty 500 stocks, and
 * how many have an NSE industry (the rest show as Unclassified). Exits 1 and leaves the
 * old file alone if a download fails.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  indexInstruments, mapEquities, parseEquityListCsv, parseNifty500Tsv, parseSectorsTsv, parseUniverseTsv,
} from '../src/market-data.js';
import { industryLookup, resolveSector, TECH_SECTORS, UNCLASSIFIED } from '../src/sector-map.js';
import { mergeUniverses } from '../src/universe.js';

const LIST_URL = 'https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv';
const INSTRUMENTS_URL = 'https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz';
const root = join(import.meta.dir, '..');
const read = (file) => readFileSync(join(root, 'data', file), 'utf8');

async function download(url) {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'fno-macd-monitor' }, signal: AbortSignal.timeout(25_000) });
    return res.ok ? res : null;
  } catch (err) {
    console.error(`Download failed: ${url} (${err.message})`);
    return null;
  }
}

const rows = parseEquityListCsv(await (await download(LIST_URL))?.text());
const gz = await (await download(INSTRUMENTS_URL))?.arrayBuffer();
if (rows.length < 1500 || !gz) {
  console.error(`Could not read the NSE equity list (${rows.length} EQ rows) or the instrument list; data/nse-equities.tsv left unchanged.`);
  process.exit(1);
}

const list = mapEquities(rows, indexInstruments(JSON.parse(gunzipSync(new Uint8Array(gz)).toString('utf8'))))
  .sort((a, b) => a.sym.localeCompare(b.sym));
writeFileSync(join(root, 'data/nse-equities.tsv'), `${list.map((s) => [s.sym, s.name, s.key].join('\t')).join('\n')}\n`);

const merged = mergeUniverses(parseUniverseTsv(read('fno-universe.tsv')), parseNifty500Tsv(read('nifty500.tsv')), list);
const lookup = industryLookup(parseSectorsTsv(read('sectors.tsv')));
const nseOnly = merged.filter((s) => s.universes.length === 1 && s.universes[0] === 'nse');
const sectorOf = (s) => resolveSector(s.sym, lookup(s) ?? s.industry ?? undefined);
const unclassified = merged.filter((s) => s.universes.includes('nse') && sectorOf(s) === UNCLASSIFIED);
const tech = merged.filter((s) => s.universes.includes('nse') && TECH_SECTORS.includes(sectorOf(s)));

console.log(`Wrote ${list.length} rows to data/nse-equities.tsv (${rows.length} EQ-series rows downloaded).`);
console.log(`Without an Upstox instrument: ${rows.length - list.length}`);
console.log(`Also F&O or Nifty 500: ${list.length - nseOnly.length}; NSE only: ${nseOnly.length}`);
console.log(`With a sector: ${list.length - unclassified.length}; Unclassified: ${unclassified.length}; tech: ${tech.length}`);
