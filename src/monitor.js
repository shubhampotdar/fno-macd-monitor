/**
 * The scanning loop. Each trading day it loads price history for every stock in the
 * F&O list and the Nifty 500 (each stock once, whichever lists it is in), then during
 * market hours it rescans them every `full_scan_seconds` and the stocks closest to a
 * signal every `hot_scan_seconds`.
 *
 * With `nse_universe` on, a second loop covers the NSE equities outside both lists on
 * its own slower cycle (`nse_scan_seconds`). Its requests have low priority, so it only
 * uses the request capacity the main scans leave idle and never delays them. Stocks its
 * daily data already rules out (penny, illiquid, too little history) skip the hourly
 * history and the rescans.
 *
 * Results feed the alert book, one sector board per universe (information only) and
 * the dashboard snapshot.
 */
import { join } from 'node:path';
import { AlertBook } from './alerts.js';
import { Analyzer, screenDaily, screenedResult } from './analyzer.js';
import { SIDES, bandsFor } from './config.js';
import { aggregateBars } from './indicators.js';
import { NIFTY_KEY } from './market-data.js';
import { indexKeys, indexName, industryLookup, resolveSector, UNCLASSIFIED } from './sector-map.js';
import { buildUniverseBoards, niftyReturns, readIndex } from './sectors.js';
import { isWeekend, istParts, istToday, marketState } from './market-time.js';
import { activeUniverses, inCore, inUniverse, mergeUniverses, primaryUniverse, universeCounts } from './universe.js';
import { forEachConcurrent, lastN, round, sleep } from './util.js';

/** A scan older than this during market hours means something is stuck. */
const STALE_AFTER_MS = 10 * 60 * 1000;
const LOOP_TICK_MS = 2000;
/** Daily bars kept in the cache for a screened-out stock: enough for its price, day and 5-day change. */
const SCREENED_BARS_KEPT = 6;

export class Monitor {
  /**
   * @param {object} deps
   * @param {object} deps.config
   * @param {import('./market-data.js').MarketData} deps.data
   * @param {string} deps.dataDir
   * @param {(title:string, body:string) => void} deps.notify
   * @param {(on:boolean) => Promise<void>} deps.setAwake
   * @param {(msg:string) => void} deps.log
   * @param {object} deps.appInfo static fields for the dashboard (version, desktop, autostart...)
   */
  constructor({ config, data, dataDir, notify, setAwake, log, appInfo }) {
    this.config = config;
    this.data = data;
    this.dataDir = dataDir;
    this.setAwake = setAwake;
    this.log = log;
    this.appInfo = appInfo;
    this.alerts = new AlertBook({ config, notify, log, describeSector: (result) => this.describeSector(result) });
    this.universeIds = activeUniverses(config); // ['fno', 'n500'] or ['fno', 'n500', 'nse']

    this.historyDate = null;
    this.universe = []; // every stock of every active universe, once
    this.coreSymbols = []; // F&O and Nifty 500 stocks with history: the main scan
    this.stocks = new Map(); // sym -> { sym, name, lot, key, universes, industry, sector }
    this.history = new Map(); // sym -> { d, h }
    this.niftyHistory = [];
    this.niftyToday = null;
    this.results = new Map(); // sym -> latest analysis
    this.indexHistory = new Map(); // sector index key -> { d, h }
    this.indexToday = new Map(); // sector index key -> today's hourly bars
    this.sectorBoards = null; // universe id -> sector board
    this.sectorBySector = {}; // universe id -> Map(sector name -> board entry)

    this.phase = 'starting';
    this.progress = null;
    this.lastFull = null;
    this.lastHot = null;
    this.lastDuration = null;

    // The NSE-only cycle (stocks outside F&O and the Nifty 500).
    this.nse = {
      date: null, // trading day whose history is loaded
      phase: 'waiting',
      progress: null,
      symbols: [], // stocks that need the full analysis and rescans
      screened: 0, // stocks ruled out from daily data alone
      loadSeconds: null,
      lastScan: null,
      lastDuration: null,
    };

    this.version = 0; // bumped by publish(); snapshots are rebuilt lazily per version
    this.snapshotCache = new Map(); // universe id ('' for all) -> { version, json }
    this.rowCache = new WeakMap(); // analysis result -> dashboard row
  }

  /** Runs forever. Errors in one cycle are logged and the loop continues. */
  async run() {
    this.log(`MACD Monitor ${this.appInfo.version} starting (data folder: ${this.dataDir})`);
    if (this.universeIds.includes('nse')) this.runNse();
    for (;;) {
      try {
        await this.tick(new Date());
      } catch (err) {
        this.log(`Loop error: ${err.stack?.split('\n')[0] || err}`);
        this.phase = 'idle';
      }
      this.publish();
      await sleep(LOOP_TICK_MS);
    }
  }

  async tick(now) {
    const { hm, date, weekday } = istParts(now);

    // New trading day: reload history from 08:00 (or immediately on first start).
    if (this.historyDate !== date && (hm >= '08:00' || this.historyDate == null)) {
      await this.loadDay();
      await this.scan(this.allSymbols(), 'full');
    }

    await this.setAwake(!isWeekend(weekday) && hm >= '08:55' && hm <= '15:40');

    const state = marketState(now);
    if (state === 'open') {
      if (!this.lastFull || now - this.lastFull >= this.config.full_scan_seconds * 1000) {
        await this.scan(this.allSymbols(), 'full');
      } else if (now - Math.max(this.lastHot || 0, this.lastFull) >= this.config.hot_scan_seconds * 1000) {
        const hot = this.hotList();
        if (hot.length) await this.scan(hot, 'hot');
      }
    } else if (closingScanDue(state, now, this.lastFull)) {
      await this.scan(this.allSymbols(), 'full'); // one closing scan after 15:31
    }
  }

  /** The main scan: every F&O and Nifty 500 stock with history. */
  allSymbols() {
    return this.coreSymbols;
  }

  async loadDay() {
    this.phase = 'loading';
    const nse = this.universeIds.includes('nse') ? await this.data.loadNseEquities() : [];
    this.universe = mergeUniverses(await this.data.loadUniverse(), await this.data.loadNifty500(), nse);
    const counts = universeCounts(this.universe, this.universeIds);
    const core = this.universe.filter(inCore);
    this.log(`Universe: ${counts.fno} F&O + ${counts.n500} Nifty 500 = ${core.length} stocks on the main scan`
      + (nse.length ? `; ${counts.nse} NSE equities, ${this.universe.length - core.length} of them outside both lists on the NSE cycle` : ''));
    await this.assignSectors();
    this.stocks = new Map(this.universe.map((s) => [s.sym, s]));
    this.history = new Map();
    const keys = indexKeys();
    const total = core.length + 1 + keys.length;
    this.progress = [0, total];
    this.publish();

    const started = Date.now();
    const nifty = await this.data.loadHistory('NIFTY', NIFTY_KEY);
    this.niftyHistory = nifty ? nifty.d : [];
    let done = 1;
    await forEachConcurrent(core, this.config.concurrency, async (stock) => {
      const history = await this.data.loadHistory(stock.sym, stock.key);
      if (history) this.history.set(stock.sym, history);
      this.progress = [++done, total];
      if (done % 20 === 0) this.publish();
    });
    this.coreSymbols = core.map((s) => s.sym).filter((sym) => this.history.has(sym));

    const missing = core.length - this.coreSymbols.length;
    this.log(`History ready for ${this.coreSymbols.length} stocks in ${round((Date.now() - started) / 1000, 1)}s`
      + `${missing > 0 ? ` (${missing} failed, will retry tomorrow)` : ''}`);

    this.indexHistory = new Map();
    this.indexToday = new Map();
    await forEachConcurrent(keys, this.config.concurrency, async (key) => {
      const history = await this.data.loadHistory(`IDX-${indexName(key)}`, key);
      if (history) this.indexHistory.set(key, history);
      this.progress = [++done, total];
    });
    this.log(`Sector indices: ${this.indexHistory.size}/${keys.length} loaded`);
    // Yesterday's results stay on the dashboard until here; the NSE loop sees the new date and reloads.
    this.results = new Map();
    this.historyDate = istToday();
    this.progress = null;
    this.publish();
    this.alerts.open(join(this.dataDir, `alerts-${this.historyDate}.jsonl`));
    this.data.pruneCache();
  }

  /**
   * Sets `industry` and `sector` on every stock, from the day's industry list; a Nifty 500
   * stock missing from it keeps the industry its own list gave.
   */
  async assignSectors() {
    const lookup = industryLookup(await this.data.loadIndustries());
    for (const stock of this.universe) {
      stock.industry = lookup(stock) ?? stock.industry ?? null;
      stock.sector = resolveSector(stock.sym, stock.industry ?? undefined);
    }
    const sectors = new Set(this.universe.map((s) => s.sector));
    this.log(`Sectors: ${this.universe.length} stocks in ${sectors.size} sectors`);
    const unknown = this.universe.filter((s) => s.sector === UNCLASSIFIED);
    const unknownCore = unknown.filter(inCore).map((s) => s.sym);
    if (unknownCore.length) {
      this.log(`Sector unknown for ${unknownCore.join(', ')}: run scripts/refresh-sectors.js and scripts/refresh-nifty500.js, `
      + 'or add them to SECTOR_OVERRIDES');
    }
    if (unknown.length > unknownCore.length) {
      this.log(`Sectors: ${unknown.length - unknownCore.length} NSE stocks outside F&O and the Nifty 500 have no NSE industry (Unclassified)`);
    }
  }

  /**
   * "IT Services (Leading)" for notifications, or just the sector when it has no label yet.
   * The label comes from the stock's primary universe (F&O for F&O stocks).
   */
  describeSector(result) {
    if (!result.sector) return null;
    const label = this.sectorBySector[primaryUniverse(result)]?.get(result.sector)?.label;
    return label ? `${result.sector} (${label})` : result.sector;
  }

  /** Today's bars for every sector index (full scans only); a failed fetch keeps the previous bars. */
  async refreshIndices() {
    await forEachConcurrent([...this.indexHistory.keys()], this.config.concurrency, async (key) => {
      const bars = await this.data.intraday(key);
      if (bars) this.indexToday.set(key, bars);
    });
  }

  /** Recomputes each universe's sector strength from the latest results. Cheap: runs after every scan. */
  rebuildSectors(analyzer) {
    const timeframes = analyzer.timeframes.bind(analyzer);
    const readings = new Map();
    for (const [key, history] of this.indexHistory) {
      const reading = readIndex(key, history, this.indexToday.get(key) || [], timeframes);
      if (reading) readings.set(key, reading);
    }
    const nifty = niftyReturns(this.niftyHistory, this.niftyToday);
    this.sectorBoards = buildUniverseBoards([...this.results.values()], readings, nifty, this.universeIds);
    this.sectorBySector = Object.fromEntries(Object.entries(this.sectorBoards)
      .map(([id, board]) => [id, new Map(board.list.map((s) => [s.name, s]))]));
  }

  /**
   * Analyzes `symbols` with today's live bars. A stock whose live fetch fails keeps its
   * last good reading (it is left out of the returned map).
   * @returns {Promise<Map<string, object>>} sym -> analysis result
   */
  async analyzeAll(symbols, analyzer, { priority = 'high', preOpen = false } = {}) {
    const scanned = new Map();
    await forEachConcurrent(symbols, this.config.concurrency, async (sym) => {
      const stock = this.stocks.get(sym);
      const history = this.history.get(sym);
      if (!stock || !history) return;
      const todayBars = preOpen ? [] : await this.data.intraday(stock.key, { priority });
      if (todayBars == null && this.results.has(sym)) return;
      try {
        const result = analyzer.analyze(stock, history, todayBars || []);
        result.universes = stock.universes;
        scanned.set(sym, result);
      } catch (err) {
        this.log(`Analysis failed for ${sym}: ${err.message}`);
      }
    });
    return scanned;
  }

  /** Stores a scan's results and updates sector strength and alerts. */
  applyResults(scanned, analyzer) {
    for (const [sym, result] of scanned) this.results.set(sym, result);
    this.rebuildSectors(analyzer);
    this.alerts.update([...scanned.values()], this.results);
  }

  /** Main scan (full or fast) of `symbols`, at high priority. */
  async scan(symbols, kind) {
    const started = Date.now();
    this.phase = 'scanning';
    if (kind === 'full') this.publish();
    const niftyBars = await this.data.intraday(NIFTY_KEY);
    this.niftyToday = niftyBars?.length ? aggregateBars(niftyBars) : null;
    const analyzer = new Analyzer(this.niftyHistory, this.niftyToday, this.config);
    const preOpen = marketState() === 'pre-open';
    if (kind === 'full' && !preOpen) await this.refreshIndices();

    const scanned = await this.analyzeAll(symbols, analyzer, { preOpen });
    this.applyResults(scanned, analyzer);

    this.lastDuration = round((Date.now() - started) / 1000, 1);
    if (kind === 'full') this.lastFull = new Date();
    else this.lastHot = new Date();
    this.phase = 'idle';
    this.log(`${kind === 'full' ? 'Full' : 'Fast'} scan: ${scanned.size} stocks in ${this.lastDuration}s, live signals ${this.signalCounts()}`);
    this.publish();
  }

  signalCounts() {
    return Object.entries(SIDES)
      .map(([side, info]) => `${info.word} ${[...this.results.values()].filter((r) => r.sides?.[side].status === 'signal').length}`)
      .join(', ');
  }

  // ---------- the NSE-only cycle ----------

  /** The second loop: NSE equities outside F&O and the Nifty 500. Runs forever. */
  async runNse() {
    for (;;) {
      try {
        await this.nseTick(new Date());
      } catch (err) {
        this.log(`NSE loop error: ${err.stack?.split('\n')[0] || err}`);
        this.nse.phase = 'idle';
      }
      await sleep(LOOP_TICK_MS);
    }
  }

  async nseTick(now) {
    if (!this.historyDate) return; // the main loop loads the lists first
    if (this.nse.date !== this.historyDate) {
      await this.loadNseDay(this.historyDate);
      await this.scanNse(this.historyDate);
      return;
    }
    const state = marketState(now);
    const due = state === 'open'
      ? !this.nse.lastScan || now - this.nse.lastScan >= this.config.nse_scan_seconds * 1000
      : closingScanDue(state, now, this.nse.lastScan);
    if (due) await this.scanNse(this.historyDate);
  }

  /**
   * Loads the day's history for the NSE-only stocks at low priority. Daily bars come
   * first; a stock they already exclude gets its result straight away and no hourly
   * history (see screenDaily). Gives up quietly if a new trading day starts meanwhile.
   */
  async loadNseDay(date) {
    const started = Date.now();
    const stocks = this.universe.filter((s) => !inCore(s));
    Object.assign(this.nse, { date, phase: 'loading', progress: [0, stocks.length], symbols: [], screened: 0, lastScan: null });
    this.publish();
    const screen = (daily) => {
      const excl = screenDaily(daily);
      return excl.length ? { d: lastN(daily, SCREENED_BARS_KEPT), h: [], excl } : null;
    };
    const active = [];
    let failed = 0;
    await forEachConcurrent(stocks, this.config.concurrency, async (stock) => {
      if (this.historyDate !== date) return;
      const history = await this.data.loadHistory(stock.sym, stock.key, { priority: 'low', screen });
      if (this.historyDate !== date) return;
      this.nse.progress[0]++;
      if (!history) failed++;
      else if (history.excl) {
        this.results.set(stock.sym, { ...screenedResult(stock, history.d, history.excl), universes: stock.universes });
        this.nse.screened++;
      } else {
        this.history.set(stock.sym, history);
        active.push(stock.sym);
      }
      if (this.nse.progress[0] % 50 === 0) this.publish();
    });
    if (this.historyDate !== date) return;
    this.nse.symbols = active.sort();
    this.nse.loadSeconds = round((Date.now() - started) / 1000, 1);
    this.nse.progress = null;
    this.nse.phase = 'idle';
    this.log(`NSE history ready in ${this.nse.loadSeconds}s: ${stocks.length} stocks outside F&O and the Nifty 500, `
      + `${this.nse.screened} excluded from daily data alone (no hourly history), ${active.length} on the NSE cycle`
      + `${failed ? `, ${failed} failed` : ''}`);
    this.publish();
  }

  /** One pass over the NSE-only stocks that need the full analysis, at low priority. */
  async scanNse(date) {
    if (this.historyDate !== date || !this.nse.symbols.length) return;
    const started = Date.now();
    this.nse.phase = 'scanning';
    // The main scan keeps Nifty's live bar current; reuse it rather than spend a request.
    const analyzer = new Analyzer(this.niftyHistory, this.niftyToday, this.config);
    const scanned = await this.analyzeAll(this.nse.symbols, analyzer, { priority: 'low', preOpen: marketState() === 'pre-open' });
    if (this.historyDate !== date) return;
    this.applyResults(scanned, analyzer);
    this.nse.lastScan = new Date();
    this.nse.lastDuration = round((Date.now() - started) / 1000, 1);
    this.nse.phase = 'idle';
    this.log(`NSE scan: ${scanned.size} stocks in ${this.nse.lastDuration}s, live signals ${this.signalCounts()}`);
    this.publish();
  }

  /** Stocks worth rescanning often (see pickHotList). */
  hotList() {
    return pickHotList([...this.results.values()], this.config);
  }

  isStale(now = new Date()) {
    return marketState(now) === 'open' && this.lastFull != null && now - Math.max(this.lastFull, this.lastHot || 0) > STALE_AFTER_MS;
  }

  // ---------- dashboard snapshot ----------

  /** Marks the dashboard snapshot out of date; it is rebuilt on the next request. */
  publish() {
    this.version++;
  }

  /**
   * The JSON the dashboard polls. With a universe id, only that universe's stocks and
   * sector board are included (the page asks for the universe it shows); without one,
   * everything. Built at most once per publish() per universe.
   *
   * The NSE stocks the daily screen settled change only while the day's history loads,
   * so the polled snapshot leaves them out and says how many there are (`nse.screened_key`);
   * the page fetches them with `part: 'screened'` whenever that key changes.
   * @param {string} [uni]
   * @param {string} [part] 'screened' for the screened-out NSE stocks alone
   */
  snapshot(uni = '', part = '') {
    if (part === 'screened') return this.screenedSnapshot();
    const key = this.universeIds.includes(uni) ? uni : '';
    const cached = this.snapshotCache.get(key);
    if (cached?.version === this.version) return cached.json;
    const json = JSON.stringify(this.buildSnapshot(key || null));
    this.snapshotCache.set(key, { version: this.version, json });
    return json;
  }

  /** `${date}:${count}` of the screened-out NSE stocks: changes whenever their list does. */
  screenedKey() {
    return `${this.nse.date}:${this.nse.screened}`;
  }

  screenedSnapshot() {
    const key = this.screenedKey();
    const cached = this.snapshotCache.get('#screened');
    if (cached?.version === key) return cached.json;
    const rows = [...this.results.values()].filter((r) => r.screened).map((r) => this.row(r));
    const json = JSON.stringify({ key, stocks: rows });
    this.snapshotCache.set('#screened', { version: key, json });
    return json;
  }

  buildSnapshot(uni) {
    let nifty = null;
    if (this.niftyHistory.length) {
      const current = this.niftyToday || this.niftyHistory.at(-1);
      const previous = this.niftyToday ? this.niftyHistory.at(-1) : this.niftyHistory.at(-2);
      if (previous) nifty = { ltp: current.c, chg: round((current.c / previous.c - 1) * 100, 2) };
    }
    const bandList = (side) => bandsFor(this.config, side)
      .map((b) => ({ id: b.id, label: b.label, unit: b.unit || 'rs', min: b.min, max: b.max }));
    const results = [...this.results.values()];
    const isLive = (r) => r.sides && Object.values(r.sides).some((s) => s.status === 'signal');
    const live = Object.fromEntries(this.universeIds.map((id) => [id, results.filter((r) => isLive(r) && inUniverse(r, id)).length]));
    const shown = results.filter((r) => !r.screened && (!uni || inUniverse(r, uni)));
    const nseOn = this.universeIds.includes('nse');

    return {
      generated_at: new Date().toISOString(),
      market: marketState(),
      phase: this.phase,
      progress: this.progress,
      stale: this.isStale(),
      last_full: this.lastFull?.toISOString() ?? null,
      last_hot: this.lastHot?.toISOString() ?? null,
      last_duration: this.lastDuration,
      full_every: this.config.full_scan_seconds,
      hot_every: this.config.hot_scan_seconds,
      cross_window: this.config.cross_window_bars,
      universe: this.universe.length || null,
      universe_ids: this.universeIds,
      universes: universeCounts(this.universe, this.universeIds),
      live,
      view: uni,
      nse: nseOn ? {
        phase: this.nse.phase,
        progress: this.nse.progress,
        outside: this.universe.filter((s) => !inCore(s)).length,
        cycle: this.nse.symbols.length,
        screened: this.nse.screened,
        screened_key: this.screenedKey(),
        load_seconds: this.nse.loadSeconds,
        last_scan: this.nse.lastScan?.toISOString() ?? null,
        last_duration: this.nse.lastDuration,
        every: this.config.nse_scan_seconds,
      } : null,
      failed_requests: this.data.failedRequests,
      nifty,
      sides: Object.entries(SIDES).map(([id, info]) => ({ id, label: info.title, bands: bandList(id) })),
      ...this.appInfo,
      autostart: this.appInfo.autostart?.(),
      sectors: uni && this.sectorBoards ? { [uni]: this.sectorBoards[uni] } : this.sectorBoards,
      stocks: shown.map((r) => this.row(r)),
      alerts: this.alerts.recent(),
    };
  }

  /** A result's dashboard row, built once per result object (results are replaced, never edited). */
  row(result) {
    let row = this.rowCache.get(result);
    if (!row) {
      row = toSnapshot(result);
      this.rowCache.set(result, row);
    }
    return row;
  }
}

/** True once after the close (15:31 on) on a weekday, when the last scan of `last` ran before it. */
function closingScanDue(state, now, last) {
  if (state !== 'closed' || !last || isWeekend(istParts(now).weekday)) return false;
  const lastParts = istParts(last);
  return lastParts.date === istParts(now).date && lastParts.hm < '15:31';
}

const round3 = (v) => (v == null ? null : round(v, 3));

/**
 * The fast-scan list: every live signal, then the F&O stocks closest to one (up to
 * `hot_list_size`), then the Nifty 500 stocks outside F&O (up to `hot_list_size_n500`),
 * then the NSE stocks outside both lists (up to `hot_list_size_nse`), so a bigger
 * universe never crowds out a smaller one's names.
 * "Closest" means about to cross (smallest gap first), then fresh near-misses: three of
 * four timeframes agree and the 1H cross is fresh, one timeframe flip from a signal.
 * @param {object[]} results latest analysis results
 * @param {{hot_list_size:number, hot_list_size_n500?:number, hot_list_size_nse?:number, cross_window_bars:number}} config
 * @returns {string[]} symbols
 */
export function pickHotList(results, config) {
  const eligible = results.filter((r) => r.status !== 'excluded' && r.sides);
  const sides = (r) => Object.values(r.sides);
  const signals = eligible.filter((r) => sides(r).some((s) => s.status === 'signal'));
  const coming = eligible
    .filter((r) => sides(r).some((s) => Object.values(s.bands).includes('coming')))
    .sort((a, b) => Math.min(...sides(a).map((s) => s.gap)) - Math.min(...sides(b).map((s) => s.gap)));
  const nearMisses = eligible
    .filter((r) => sides(r).some((s) => s.aligned_count === 3 && s.since != null && s.since < config.cross_window_bars));
  const candidates = [...new Set([...coming, ...nearMisses])].filter((r) => !signals.includes(r));
  const fno = candidates.filter((r) => inUniverse(r, 'fno')).slice(0, config.hot_list_size);
  const n500 = candidates.filter((r) => !inUniverse(r, 'fno') && inUniverse(r, 'n500')).slice(0, config.hot_list_size_n500 ?? 0);
  const nse = candidates.filter((r) => !inCore(r)).slice(0, config.hot_list_size_nse ?? 0);
  return [...signals, ...fno, ...n500, ...nse].map((r) => r.sym);
}

/** Side statuses worth the full detail on the dashboard (cards, coming-up list, sparklines). */
const DETAILED = ['signal', 'coming', 'aligned', 'pullback', 'outband'];

/**
 * The subset of an analysis result the dashboard needs, with numbers trimmed. A stock
 * that is excluded or not aligned on either side gets a compact row: what the stock
 * table, sector members and search need, without the trade plans and sparklines. The
 * page renders both alike.
 */
export function toSnapshot(r) {
  const base = { sym: r.sym, name: r.name, sector: r.sector, u: r.universes };
  if (!r.tf) {
    const status = r.excl.length ? 'excluded' : 'nodata';
    return r.ltp == null ? { ...base, status, excl: r.excl }
      : { ...base, ltp: r.ltp, chg: round(r.chg, 2), ret5: r.ret5 == null ? null : round(r.ret5, 2), status, excl: r.excl };
  }
  const detailed = Object.values(r.sides).some((s) => DETAILED.includes(s.status));
  const common = {
    ...base,
    ltp: r.ltp,
    chg: round(r.chg, 2),
    ret5: round(r.ret5, 2),
    ret20: round(r.ret20, 2),
    rs20: round(r.rs20, 1),
    status: r.status,
    excl: r.excl,
    asof: r.asof,
  };
  if (!detailed) {
    const tf = {};
    for (const [name, t] of Object.entries(r.tf)) tf[name] = { g: t.green, ln: round3(t.line) };
    const sides = {};
    for (const [id, s] of Object.entries(r.sides)) sides[id] = { status: s.status, score: s.score, macd_pct: { now: round3(s.macd_pct.now) } };
    return { ...common, tf, sides };
  }

  const tf = {};
  for (const [name, t] of Object.entries(r.tf)) {
    tf[name] = { g: t.green, r: t.rising, z: t.above_zero, ln: round3(t.line), tail: t.tail };
  }
  const sides = {};
  for (const [id, s] of Object.entries(r.sides)) {
    sides[id] = {
      status: s.status,
      bands: s.bands,
      gap: s.gap,
      confirmed: s.confirmed,
      plan: s.plan,
      setup: s.setup,
      score: s.score,
      tier: s.tier,
      tradeable: s.tradeable,
      wide_stop: s.wide_stop,
      cross_t: s.cross_t,
      since: s.since,
      cross_line: round3(s.cross_line),
      macd_pct: { cross: round3(s.macd_pct.cross), now: round3(s.macd_pct.now) },
    };
  }
  return {
    ...common,
    lot: r.lot,
    rs5: round(r.rs5, 2),
    vol_ratio: round(r.vol_ratio, 2),
    live: r.live,
    tf,
    sides,
  };
}
