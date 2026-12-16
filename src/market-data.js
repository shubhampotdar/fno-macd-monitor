/**
 * Market data: the NSE F&O, Nifty 500 and full NSE equity lists and candles from Upstox's
 * public historical-candle API (no login needed). Requests are rate limited (with a low
 * priority for the NSE-only scan) and retried; history is cached on disk for the day so
 * restarts are instant.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { istToday } from './market-time.js';
import { RateLimiter } from './rate-limiter.js';
import { addDays, addMonths, sleep } from './util.js';

const UPSTOX = 'https://api.upstox.com/v3/historical-candle';
const FNO_LIST_URL = 'https://nsearchives.nseindia.com/content/fo/fo_mktlots.csv';
const INDUSTRY_LIST_URL = 'https://www.niftyindices.com/IndexConstituent/ind_niftytotalmarket_list.csv';
const NIFTY500_LIST_URL = 'https://www.niftyindices.com/IndexConstituent/ind_nifty500list.csv';
const NSE_EQUITY_URL = 'https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv';
const INSTRUMENTS_URL = 'https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz';
export const NIFTY_KEY = 'NSE_INDEX|Nifty 50';
/** Fewer rows than this means the industry list download was truncated or changed format. */
const MIN_INDUSTRY_ROWS = 300;
/** Fewer mapped Nifty 500 members than this means the download or the instrument join went wrong. */
const MIN_NIFTY500_ROWS = 450;
/** Fewer mapped NSE equities than this means the equity list download or the join went wrong. */
const MIN_NSE_ROWS = 1500;
/** Only the regular equity series. BE and BZ are trade-for-trade (no intraday trading) and SME series are a separate market. */
const NSE_SERIES = new Set(['EQ']);

const encodeKey = (key) => key.replace('|', '%7C').replace(/ /g, '%20');
const safeFileName = (sym) => sym.replace(/[^A-Za-z0-9&_-]/g, '_');

/** Parses an Upstox candle response into ascending bars, or null on any error. */
export function parseCandles(body) {
  if (!body) return null;
  let json;
  try {
    json = JSON.parse(body);
  } catch {
    return null;
  }
  if (!json || json.status !== 'success') return null;
  return (json.data?.candles || [])
    .map(([t, o, h, l, c, v]) => ({ t, d: t.slice(0, 10), hm: t.slice(11, 16), o: +o, h: +h, l: +l, c: +c, v: +v }))
    .sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
}

/** Parses the bundled fallback list: tab-separated symbol, name, lot size, Upstox instrument key. */
export function parseUniverseTsv(text) {
  return text.trim().split('\n').map((line) => {
    const [sym, name, lot, key] = line.replace(/\r$/, '').split('\t');
    return { sym, name, lot: Number(lot), key };
  });
}

/** Splits one CSV line into fields, honouring double quotes ("a, b" and "" for a literal quote). */
function splitCsvLine(line) {
  const fields = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      fields.push(field);
      field = '';
    } else {
      field += ch;
    }
  }
  fields.push(field);
  return fields.map((f) => f.trim());
}

/** Parses the bundled data/nifty500.tsv: tab-separated symbol, company name, NSE industry, Upstox instrument key. */
export function parseNifty500Tsv(text) {
  return String(text || '').split('\n')
    .map((line) => line.replace(/\r$/, '').split('\t'))
    .filter(([sym, , , key]) => sym && key)
    .map(([sym, name, industry, key]) => ({ sym, name, lot: null, key, industry: industry || null }));
}

/**
 * Parses niftyindices.com's index-constituent CSV into `{ sym, isin, industry, name }` rows.
 * Columns are found by header name, so a reordered file still reads correctly.
 */
export function parseConstituentsCsv(text) {
  const lines = String(text || '').split(/\r?\n/).filter((line) => line.trim());
  if (!lines.length) return [];
  const header = splitCsvLine(lines[0]);
  const at = (name) => header.indexOf(name);
  const col = { sym: at('Symbol'), isin: at('ISIN Code'), industry: at('Industry'), name: at('Company Name') };
  if (col.sym < 0 || col.industry < 0) return [];

  const rows = [];
  for (const line of lines.slice(1)) {
    const fields = splitCsvLine(line);
    const sym = fields[col.sym];
    const industry = fields[col.industry];
    if (sym && industry) rows.push({ sym, isin: fields[col.isin] || '', industry, name: fields[col.name] || sym });
  }
  return rows;
}

/** The `{ sym, isin, industry }` part of `parseConstituentsCsv`, for the industry list. */
export function parseIndustryCsv(text) {
  return parseConstituentsCsv(text).map(({ sym, isin, industry }) => ({ sym, isin, industry }));
}

/**
 * NSE cash-market instruments from Upstox's instrument master, by trading symbol and by
 * ISIN. A plain equity wins a symbol clash; REITs and InvITs are listed too.
 * @param {object[]} instruments the parsed instrument master
 */
export function indexInstruments(instruments) {
  const bySymbol = new Map();
  const byIsin = new Map();
  for (const inst of instruments) {
    if (inst.segment !== 'NSE_EQ') continue;
    if (inst.instrument_type === 'EQ' || !bySymbol.has(inst.trading_symbol)) bySymbol.set(inst.trading_symbol, inst);
    if (inst.isin) byIsin.set(inst.isin, inst);
  }
  return { bySymbol, byIsin };
}

/**
 * Joins index constituents (`parseConstituentsCsv` rows) to Upstox instrument keys: by ISIN,
 * falling back to the trading symbol. Members with no instrument are left out.
 * Non-F&O stocks have no lot size, so `lot` is null.
 * @param {{sym:string, isin:string, industry:string, name:string}[]} rows
 * @param {{bySymbol: Map<string, object>, byIsin: Map<string, object>}} instruments NSE_EQ instruments
 */
export function mapToInstruments(rows, instruments) {
  const list = [];
  for (const row of rows) {
    const inst = (row.isin && instruments.byIsin.get(row.isin)) || instruments.bySymbol.get(row.sym);
    if (inst) list.push({ sym: row.sym, name: row.name || row.sym, lot: null, key: inst.instrument_key, industry: row.industry });
  }
  return list;
}

/**
 * Parses NSE's list of listed equities (EQUITY_L.csv) into `{ sym, name, series, isin }`
 * rows for the regular EQ series. Columns are found by header name (NSE pads some with spaces).
 */
export function parseEquityListCsv(text) {
  const lines = String(text || '').split(/\r?\n/).filter((line) => line.trim());
  if (!lines.length) return [];
  const header = splitCsvLine(lines[0]).map((h) => h.toUpperCase());
  const col = { sym: header.indexOf('SYMBOL'), name: header.indexOf('NAME OF COMPANY'), series: header.indexOf('SERIES'), isin: header.indexOf('ISIN NUMBER') };
  if (col.sym < 0 || col.series < 0 || col.isin < 0) return [];
  const rows = [];
  for (const line of lines.slice(1)) {
    const fields = splitCsvLine(line);
    const [sym, series, isin] = [fields[col.sym], fields[col.series], fields[col.isin]];
    if (sym && isin && NSE_SERIES.has(series)) rows.push({ sym, name: fields[col.name] || sym, series, isin });
  }
  return rows;
}

/**
 * Joins NSE equity-list rows to Upstox instrument keys: by ISIN, falling back to the
 * trading symbol, plain equities only. Rows with no instrument are left out.
 * @param {{sym:string, name:string, isin:string}[]} rows
 * @param {{bySymbol: Map<string, object>, byIsin: Map<string, object>}} instruments NSE_EQ instruments
 * @returns {{sym:string, name:string, lot:null, key:string}[]}
 */
export function mapEquities(rows, instruments) {
  const list = [];
  for (const row of rows) {
    const inst = instruments.byIsin.get(row.isin) || instruments.bySymbol.get(row.sym);
    if (inst && inst.instrument_type === 'EQ') list.push({ sym: row.sym, name: row.name, lot: null, key: inst.instrument_key });
  }
  return list;
}

/** Parses the bundled data/nse-equities.tsv: tab-separated symbol, company name, Upstox instrument key. */
export function parseNseEquitiesTsv(text) {
  return String(text || '').split('\n')
    .map((line) => line.replace(/\r$/, '').split('\t'))
    .filter(([sym, , key]) => sym && key)
    .map(([sym, name, key]) => ({ sym, name: name || sym, lot: null, key }));
}

/** Parses the bundled data/sectors.tsv: tab-separated symbol, ISIN, NSE industry. */
export function parseSectorsTsv(text) {
  return String(text || '').split('\n')
    .map((line) => line.replace(/\r$/, '').split('\t'))
    .filter(([sym, , industry]) => sym && industry)
    .map(([sym, isin, industry]) => ({ sym, isin: isin || '', industry }));
}

export class MarketData {
  /**
   * @param {object} options
   * @param {string} options.cacheDir
   * @param {number} options.requestsPerSecond
   * @param {string} options.seedUniverseTsv bundled F&O list used when NSE can't be reached
   * @param {string} [options.seedSectorsTsv] bundled industry list used when niftyindices.com can't be reached
   * @param {string} [options.seedNifty500Tsv] bundled Nifty 500 list used when niftyindices.com can't be reached
   * @param {string} [options.seedNseTsv] bundled NSE equity list used when NSE can't be reached
   * @param {(msg:string) => void} options.log
   */
  constructor({ cacheDir, requestsPerSecond, seedUniverseTsv, seedSectorsTsv = '', seedNifty500Tsv = '', seedNseTsv = '', log }) {
    this.cacheDir = cacheDir;
    this.limiter = new RateLimiter(1000 / requestsPerSecond);
    this.seedUniverseTsv = seedUniverseTsv;
    this.seedSectorsTsv = seedSectorsTsv;
    this.seedNifty500Tsv = seedNifty500Tsv;
    this.seedNseTsv = seedNseTsv;
    this.instruments = null; // { date, promise } for the day's NSE equity instruments
    this.log = log;
    this.failedRequests = 0;
    mkdirSync(cacheDir, { recursive: true });
  }

  /**
   * GET with up to `attempts` tries, each taking a rate-limiter slot. Returns text (or
   * bytes), or null after the last failure.
   * @param {string} url
   * @param {{binary?: boolean, attempts?: number, priority?: 'high'|'low'}} [options]
   */
  async get(url, { binary = false, attempts = 4, priority = 'high' } = {}) {
    for (let attempt = 1; attempt <= attempts; attempt++) {
      await this.limiter.acquire(priority);
      let status = 0;
      let body = null;
      try {
        const res = await fetch(url, {
          headers: { Accept: '*/*', 'User-Agent': 'fno-macd-monitor' },
          signal: AbortSignal.timeout(25_000),
        });
        status = res.status;
        if (status === 200) body = binary ? new Uint8Array(await res.arrayBuffer()) : await res.text();
      } catch {
        // network error or timeout: retried below
      } finally {
        this.limiter.release(priority);
      }
      if (body != null) return body;
      if (status === 429) {
        this.log('Rate limited by the data source; pausing 30s');
        this.limiter.pauseUntil(Date.now() + 30_000);
      } else {
        await sleep(1500 * attempt);
      }
    }
    this.failedRequests++;
    return null;
  }

  /**
   * Today's F&O stocks. Built from NSE's lot-size file joined with Upstox instrument
   * keys; falls back to the most recent saved list, then to the bundled one.
   */
  async loadUniverse() {
    const today = istToday();
    const file = join(this.cacheDir, `universe-${today}.json`);
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));

    let list = await this.fetchUniverse();
    if (!list) {
      const previous = readdirSync(this.cacheDir).filter((f) => /^universe-.*\.json$/.test(f)).sort().pop();
      list = previous ? JSON.parse(readFileSync(join(this.cacheDir, previous), 'utf8')) : parseUniverseTsv(this.seedUniverseTsv);
      this.log(`Using the ${previous ? 'last saved' : 'bundled'} F&O list (${list.length} stocks)`);
    }
    writeFileSync(file, JSON.stringify(list));
    return list;
  }

  /**
   * NSE cash-market instruments from Upstox's instrument master, downloaded at most once
   * a day and shared by the F&O and Nifty 500 lists. Resolves to null if the download fails.
   * @returns {Promise<{bySymbol: Map<string, object>, byIsin: Map<string, object>}|null>}
   */
  loadInstruments() {
    const today = istToday();
    if (this.instruments?.date !== today) this.instruments = { date: today, promise: this.fetchInstruments() };
    return this.instruments.promise;
  }

  async fetchInstruments() {
    const gz = await this.get(INSTRUMENTS_URL, { binary: true });
    if (!gz) {
      this.instruments = null; // let the next caller try again
      return null;
    }
    try {
      return indexInstruments(JSON.parse(gunzipSync(gz).toString('utf8')));
    } catch (err) {
      this.log(`Could not read the instrument list (${err.message})`);
      return null;
    }
  }

  async fetchUniverse() {
    const csv = await this.get(FNO_LIST_URL);
    const instruments = csv ? await this.loadInstruments() : null;
    if (!csv || !instruments) return null;
    try {
      const equities = instruments.bySymbol;
      // Stock rows follow the "Derivatives on Individual Securities" header; index rows come before it.
      const list = [];
      let inStocks = false;
      for (const row of csv.split('\n')) {
        const cols = row.split(',').map((s) => s.trim());
        if (cols[0] === 'Derivatives on Individual Securities') {
          inStocks = true;
          continue;
        }
        const instrument = inStocks && cols[1] ? equities.get(cols[1]) : null;
        if (instrument && instrument.instrument_type !== 'EQ') continue;
        if (instrument) list.push({ sym: cols[1], name: cols[0], lot: parseInt(cols[2], 10) || 0, key: instrument.instrument_key });
      }
      return list.length >= 100 ? list : null;
    } catch (err) {
      this.log(`Could not read the F&O list (${err.message})`);
      return null;
    }
  }

  /**
   * Today's Nifty 500 members with Upstox instrument keys and NSE industry, from
   * niftyindices.com; falls back to the most recent saved list, then to the bundled one.
   * @returns {Promise<{sym:string, name:string, lot:null, key:string, industry:string|null}[]>}
   */
  async loadNifty500() {
    const today = istToday();
    const file = join(this.cacheDir, `nifty500-${today}.json`);
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));

    let list = await this.fetchNifty500();
    if (!list) {
      const previous = readdirSync(this.cacheDir).filter((f) => /^nifty500-.*\.json$/.test(f)).sort().pop();
      list = previous ? JSON.parse(readFileSync(join(this.cacheDir, previous), 'utf8')) : parseNifty500Tsv(this.seedNifty500Tsv);
      this.log(`Using the ${previous ? 'last saved' : 'bundled'} Nifty 500 list (${list.length} stocks)`);
    }
    writeFileSync(file, JSON.stringify(list));
    return list;
  }

  async fetchNifty500() {
    const rows = parseConstituentsCsv(await this.get(NIFTY500_LIST_URL, { attempts: 2 }));
    const instruments = rows.length ? await this.loadInstruments() : null;
    if (!instruments) return null;
    const list = mapToInstruments(rows, instruments);
    if (list.length < rows.length) {
      const mapped = new Set(list.map((s) => s.sym));
      this.log(`Nifty 500: no Upstox instrument for ${rows.filter((r) => !mapped.has(r.sym)).map((r) => r.sym).join(', ')}`);
    }
    return list.length >= MIN_NIFTY500_ROWS ? list : null;
  }

  /**
   * Today's NSE equities (regular EQ series) with Upstox instrument keys, from NSE's list
   * of listed companies; falls back to the most recent saved list, then to the bundled one.
   * @returns {Promise<{sym:string, name:string, lot:null, key:string}[]>}
   */
  async loadNseEquities() {
    const today = istToday();
    const file = join(this.cacheDir, `nse-${today}.json`);
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));

    let list = await this.fetchNseEquities();
    if (!list) {
      const previous = readdirSync(this.cacheDir).filter((f) => /^nse-.*\.json$/.test(f)).sort().pop();
      list = previous ? JSON.parse(readFileSync(join(this.cacheDir, previous), 'utf8')) : parseNseEquitiesTsv(this.seedNseTsv);
      this.log(`Using the ${previous ? 'last saved' : 'bundled'} NSE equity list (${list.length} stocks)`);
    }
    writeFileSync(file, JSON.stringify(list));
    return list;
  }

  async fetchNseEquities() {
    const rows = parseEquityListCsv(await this.get(NSE_EQUITY_URL, { attempts: 2 }));
    const instruments = rows.length ? await this.loadInstruments() : null;
    if (!instruments) return null;
    const list = mapEquities(rows, instruments);
    if (list.length < rows.length) this.log(`NSE equities: no Upstox instrument for ${rows.length - list.length} of ${rows.length}`);
    return list.length >= MIN_NSE_ROWS ? list : null;
  }

  /**
   * NSE industry of every listed stock, from niftyindices.com's Nifty Total Market list,
   * cached per day. The bundled list fills any symbol today's download lacks; when the
   * download fails, the last saved list (or the bundled one alone) is used.
   * @returns {Promise<{sym:string, isin:string, industry:string}[]>}
   */
  async loadIndustries() {
    const today = istToday();
    const file = join(this.cacheDir, `industries-${today}.json`);
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));

    const bundled = parseSectorsTsv(this.seedSectorsTsv);
    let live = parseIndustryCsv(await this.get(INDUSTRY_LIST_URL, { attempts: 2 }));
    if (live.length < MIN_INDUSTRY_ROWS) {
      const previous = readdirSync(this.cacheDir).filter((f) => /^industries-.*\.json$/.test(f)).sort().pop();
      live = previous ? JSON.parse(readFileSync(join(this.cacheDir, previous), 'utf8')) : [];
      this.log(`Using the ${previous ? 'last saved' : 'bundled'} sector list`);
    }
    const bySym = new Map(bundled.map((row) => [row.sym, row]));
    for (const row of live) bySym.set(row.sym, row);
    const rows = [...bySym.values()];
    writeFileSync(file, JSON.stringify(rows));
    return rows;
  }

  /**
   * Completed daily (3 years) and hourly (6 months) bars up to yesterday, cached per day.
   * Returns null when the daily request fails.
   *
   * `screen` sees the daily bars first. When it returns a value, that value is cached and
   * returned in place of the history and the hourly bars are never fetched: the NSE-only
   * scan uses this to skip stocks that its daily data already rules out.
   * @param {string} sym
   * @param {string} key Upstox instrument key
   * @param {{priority?: 'high'|'low', screen?: (daily: object[]) => object|null}} [options]
   */
  async loadHistory(sym, key, { priority = 'high', screen = null } = {}) {
    const today = istToday();
    const dir = join(this.cacheDir, `hist-${today}`);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${safeFileName(sym)}.json`);
    if (existsSync(file)) {
      try {
        return JSON.parse(readFileSync(file, 'utf8'));
      } catch {
        // corrupt cache file: fetch again
      }
    }

    const yesterday = addDays(today, -1);
    const base = `${UPSTOX}/${encodeKey(key)}`;
    const fetched = parseCandles(await this.get(`${base}/days/1/${yesterday}/${addMonths(yesterday, -36)}`, { priority }));
    if (!fetched) return null;
    const daily = fetched.filter((b) => b.d < today);
    const screened = screen?.(daily);
    if (screened) {
      writeFileSync(file, JSON.stringify(screened));
      return screened;
    }
    // The API serves at most one quarter of hourly candles per request, so ask for two.
    const recent = parseCandles(await this.get(`${base}/hours/1/${yesterday}/${addDays(yesterday, -90)}`, { priority })) || [];
    const older = parseCandles(await this.get(`${base}/hours/1/${addDays(yesterday, -91)}/${addDays(yesterday, -181)}`, { priority })) || [];

    const seen = new Set();
    const hourly = [...older, ...recent]
      .filter((b) => !seen.has(b.t) && seen.add(b.t))
      .sort((a, b) => (a.t < b.t ? -1 : 1))
      .filter((b) => b.d < today);
    const history = { d: daily, h: hourly };
    writeFileSync(file, JSON.stringify(history));
    return history;
  }

  /** Today's hourly bars, including the one still forming. Null if the request failed. */
  async intraday(key, { priority = 'high' } = {}) {
    const bars = parseCandles(await this.get(`${UPSTOX}/intraday/${encodeKey(key)}/hours/1`, { priority }));
    return bars && bars.filter((b) => b.d === istToday());
  }

  /** Deletes old history; keeps a week of F&O, Nifty 500, NSE and industry lists as a fallback. */
  pruneCache() {
    const today = istToday();
    const weekAgo = addDays(today, -7);
    for (const entry of readdirSync(this.cacheDir)) {
      const oldHistory = entry.startsWith('hist-') && entry !== `hist-${today}`;
      const oldUniverse = entry.startsWith('universe-') && entry < `universe-${weekAgo}`;
      const oldIndustries = entry.startsWith('industries-') && entry < `industries-${weekAgo}`;
      const oldNifty500 = entry.startsWith('nifty500-') && entry < `nifty500-${weekAgo}`;
      const oldNse = entry.startsWith('nse-') && entry < `nse-${weekAgo}`;
      if (oldHistory || oldUniverse || oldIndustries || oldNifty500 || oldNse) rmSync(join(this.cacheDir, entry), { recursive: true, force: true });
    }
  }
}
