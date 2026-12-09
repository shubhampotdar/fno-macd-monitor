/**
 * Market data: the NSE F&O stock list and candles from Upstox's public
 * historical-candle API (no login needed). Requests are rate limited and retried;
 * history is cached on disk for the day so restarts are instant.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { istToday } from './market-time.js';
import { addDays, addMonths, sleep } from './util.js';

const UPSTOX = 'https://api.upstox.com/v3/historical-candle';
const FNO_LIST_URL = 'https://nsearchives.nseindia.com/content/fo/fo_mktlots.csv';
const INSTRUMENTS_URL = 'https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz';
export const NIFTY_KEY = 'NSE_INDEX|Nifty 50';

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

export class MarketData {
  /**
   * @param {object} options
   * @param {string} options.cacheDir
   * @param {number} options.requestsPerSecond
   * @param {string} options.seedUniverseTsv bundled F&O list used when NSE can't be reached
   * @param {(msg:string) => void} options.log
   */
  constructor({ cacheDir, requestsPerSecond, seedUniverseTsv, log }) {
    this.cacheDir = cacheDir;
    this.minGapMs = 1000 / requestsPerSecond;
    this.seedUniverseTsv = seedUniverseTsv;
    this.log = log;
    this.nextSlot = 0;
    this.backoffUntil = 0;
    this.failedRequests = 0;
    mkdirSync(cacheDir, { recursive: true });
  }

  /** Waits for the next request slot so we never exceed the configured rate. */
  async throttle() {
    const now = Date.now();
    const slot = Math.max(now, this.nextSlot, this.backoffUntil);
    this.nextSlot = slot + this.minGapMs;
    if (slot > now) await sleep(slot - now);
  }

  /** GET with up to four attempts. Returns text (or bytes), or null after the last failure. */
  async get(url, { binary = false } = {}) {
    for (let attempt = 1; attempt <= 4; attempt++) {
      await this.throttle();
      try {
        const res = await fetch(url, {
          headers: { Accept: '*/*', 'User-Agent': 'fno-macd-monitor' },
          signal: AbortSignal.timeout(25_000),
        });
        if (res.status === 200) return binary ? new Uint8Array(await res.arrayBuffer()) : await res.text();
        if (res.status === 429) {
          this.log('Rate limited by the data source; pausing 30s');
          this.backoffUntil = Date.now() + 30_000;
        } else {
          await sleep(1500 * attempt);
        }
      } catch {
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

  async fetchUniverse() {
    const csv = await this.get(FNO_LIST_URL);
    const gz = await this.get(INSTRUMENTS_URL, { binary: true });
    if (!csv || !gz) return null;
    try {
      const equities = new Map();
      for (const inst of JSON.parse(gunzipSync(gz).toString('utf8'))) {
        if (inst.segment === 'NSE_EQ' && inst.instrument_type === 'EQ') equities.set(inst.trading_symbol, inst);
      }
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
        if (instrument) list.push({ sym: cols[1], name: cols[0], lot: parseInt(cols[2], 10) || 0, key: instrument.instrument_key });
      }
      return list.length >= 100 ? list : null;
    } catch (err) {
      this.log(`Could not read the F&O list (${err.message})`);
      return null;
    }
  }

  /**
   * Completed daily (3 years) and hourly (6 months) bars up to yesterday, cached per day.
   * Returns null when the daily request fails.
   */
  async loadHistory(sym, key) {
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
    const daily = parseCandles(await this.get(`${base}/days/1/${yesterday}/${addMonths(yesterday, -36)}`));
    if (!daily) return null;
    // The API serves at most one quarter of hourly candles per request, so ask for two.
    const recent = parseCandles(await this.get(`${base}/hours/1/${yesterday}/${addDays(yesterday, -90)}`)) || [];
    const older = parseCandles(await this.get(`${base}/hours/1/${addDays(yesterday, -91)}/${addDays(yesterday, -181)}`)) || [];

    const seen = new Set();
    const hourly = [...older, ...recent]
      .filter((b) => !seen.has(b.t) && seen.add(b.t))
      .sort((a, b) => (a.t < b.t ? -1 : 1))
      .filter((b) => b.d < today);
    const history = { d: daily.filter((b) => b.d < today), h: hourly };
    writeFileSync(file, JSON.stringify(history));
    return history;
  }

  /** Today's hourly bars, including the one still forming. Null if the request failed. */
  async intraday(key) {
    const bars = parseCandles(await this.get(`${UPSTOX}/intraday/${encodeKey(key)}/hours/1`));
    return bars && bars.filter((b) => b.d === istToday());
  }

  /** Deletes old history; keeps a week of F&O lists as a fallback. */
  pruneCache() {
    const today = istToday();
    const weekAgo = addDays(today, -7);
    for (const entry of readdirSync(this.cacheDir)) {
      const oldHistory = entry.startsWith('hist-') && entry !== `hist-${today}`;
      const oldUniverse = entry.startsWith('universe-') && entry < `universe-${weekAgo}`;
      if (oldHistory || oldUniverse) rmSync(join(this.cacheDir, entry), { recursive: true, force: true });
    }
  }
}
