/**
 * The scanning loop. Each trading day it loads price history for every stock in the
 * F&O list and the Nifty 500 (each stock once, whichever lists it is in), then during market hours it rescans everything every `full_scan_seconds` and the
 * stocks closest to a signal every `hot_scan_seconds`. Results feed the alert book,
 * one sector board per universe (information only) and the dashboard snapshot.
 */
import { join } from 'node:path';
import { AlertBook } from './alerts.js';
import { Analyzer } from './analyzer.js';
import { SIDES, bandsFor } from './config.js';
import { aggregateBars } from './indicators.js';
import { NIFTY_KEY } from './market-data.js';
import { indexKeys, indexName, industryLookup, resolveSector, UNCLASSIFIED } from './sector-map.js';
import { buildUniverseBoards, niftyReturns, readIndex } from './sectors.js';
import { isWeekend, istParts, istToday, marketState } from './market-time.js';
import { inUniverse, mergeUniverses, primaryUniverse, universeCounts } from './universe.js';
import { forEachConcurrent, round, sleep } from './util.js';

/** A scan older than this during market hours means something is stuck. */
const STALE_AFTER_MS = 10 * 60 * 1000;
const LOOP_TICK_MS = 2000;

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

    this.historyDate = null;
    this.universe = []; // the union of the F&O list and the Nifty 500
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
    this.snapshotJson = '{}';
    this.publish();
  }

  /** Runs forever. Errors in one cycle are logged and the loop continues. */
  async run() {
    this.log(`MACD Monitor ${this.appInfo.version} starting (data folder: ${this.dataDir})`);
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
      this.results = new Map();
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
    } else if (state === 'closed' && !isWeekend(weekday) && this.lastFull
      && istParts(this.lastFull).date === date && istParts(this.lastFull).hm < '15:31') {
      await this.scan(this.allSymbols(), 'full'); // one closing scan after 15:31
    }
  }

  allSymbols() {
    return [...this.history.keys()];
  }

  async loadDay() {
    this.phase = 'loading';
    this.universe = mergeUniverses(await this.data.loadUniverse(), await this.data.loadNifty500());
    const counts = universeCounts(this.universe);
    this.log(`Universe: ${counts.fno} F&O + ${counts.n500} Nifty 500 = ${this.universe.length} stocks to scan`);
    await this.assignSectors();
    this.stocks = new Map(this.universe.map((s) => [s.sym, s]));
    this.history = new Map();
    const keys = indexKeys();
    const total = this.universe.length + 1 + keys.length;
    this.progress = [0, total];
    this.publish();

    const nifty = await this.data.loadHistory('NIFTY', NIFTY_KEY);
    this.niftyHistory = nifty ? nifty.d : [];
    let done = 1;
    await forEachConcurrent(this.universe, this.config.concurrency, async (stock) => {
      const history = await this.data.loadHistory(stock.sym, stock.key);
      if (history) this.history.set(stock.sym, history);
      this.progress = [++done, total];
      if (done % 20 === 0) this.publish();
    });

    const missing = this.universe.length - this.history.size;
    this.log(`History ready for ${this.history.size} stocks${missing > 0 ? ` (${missing} failed, will retry tomorrow)` : ''}`);

    this.indexHistory = new Map();
    this.indexToday = new Map();
    await forEachConcurrent(keys, this.config.concurrency, async (key) => {
      const history = await this.data.loadHistory(`IDX-${indexName(key)}`, key);
      if (history) this.indexHistory.set(key, history);
      this.progress = [++done, total];
    });
    this.log(`Sector indices: ${this.indexHistory.size}/${keys.length} loaded`);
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
    const unknown = this.universe.filter((s) => s.sector === UNCLASSIFIED).map((s) => s.sym);
    if (unknown.length) {
      this.log(`Sector unknown for ${unknown.join(', ')}: run scripts/refresh-sectors.js and scripts/refresh-nifty500.js, `
      + 'or add them to SECTOR_OVERRIDES');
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
    this.sectorBoards = buildUniverseBoards([...this.results.values()], readings, niftyReturns(this.niftyHistory, this.niftyToday));
    this.sectorBySector = Object.fromEntries(Object.entries(this.sectorBoards)
      .map(([id, board]) => [id, new Map(board.list.map((s) => [s.name, s]))]));
  }

  /** Analyzes `symbols` with today's live bars and updates results, sectors and alerts. */
  async scan(symbols, kind) {
    const started = Date.now();
    this.phase = 'scanning';
    if (kind === 'full') this.publish();
    const niftyBars = await this.data.intraday(NIFTY_KEY);
    this.niftyToday = niftyBars?.length ? aggregateBars(niftyBars) : null;
    const analyzer = new Analyzer(this.niftyHistory, this.niftyToday, this.config);
    const preOpen = marketState() === 'pre-open';
    if (kind === 'full' && !preOpen) await this.refreshIndices();

    const scanned = new Map();
    await forEachConcurrent(symbols, this.config.concurrency, async (sym) => {
      const stock = this.stocks.get(sym);
      const history = this.history.get(sym);
      if (!stock || !history) return;
      const todayBars = preOpen ? [] : await this.data.intraday(stock.key);
      if (todayBars == null && this.results.has(sym)) return; // live fetch failed: keep the last good reading
      try {
        const result = analyzer.analyze(stock, history, todayBars || []);
        result.universes = stock.universes;
        scanned.set(sym, result);
      } catch (err) {
        this.log(`Analysis failed for ${sym}: ${err.message}`);
      }
    });

    for (const [sym, result] of scanned) this.results.set(sym, result);
    this.rebuildSectors(analyzer);
    this.alerts.update([...scanned.values()], this.results);

    this.lastDuration = round((Date.now() - started) / 1000, 1);
    if (kind === 'full') this.lastFull = new Date();
    else this.lastHot = new Date();
    this.phase = 'idle';

    const counts = Object.entries(SIDES)
      .map(([side, info]) => `${info.word} ${[...this.results.values()].filter((r) => r.sides?.[side].status === 'signal').length}`)
      .join(', ');
    this.log(`${kind === 'full' ? 'Full' : 'Fast'} scan: ${scanned.size} stocks in ${this.lastDuration}s, live signals ${counts}`);
    this.publish();
  }

  /** Stocks worth rescanning often (see pickHotList). */
  hotList() {
    return pickHotList([...this.results.values()], this.config);
  }

  isStale(now = new Date()) {
    return marketState(now) === 'open' && this.lastFull != null && now - Math.max(this.lastFull, this.lastHot || 0) > STALE_AFTER_MS;
  }

  /** Rebuilds the JSON the dashboard polls. */
  publish() {
    let nifty = null;
    if (this.niftyHistory.length) {
      const current = this.niftyToday || this.niftyHistory.at(-1);
      const previous = this.niftyToday ? this.niftyHistory.at(-1) : this.niftyHistory.at(-2);
      if (previous) nifty = { ltp: current.c, chg: round((current.c / previous.c - 1) * 100, 2) };
    }
    const bandList = (side) => bandsFor(this.config, side)
      .map((b) => ({ id: b.id, label: b.label, unit: b.unit || 'rs', min: b.min, max: b.max }));

    this.snapshotJson = JSON.stringify({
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
      universes: universeCounts(this.universe),
      failed_requests: this.data.failedRequests,
      nifty,
      sides: Object.entries(SIDES).map(([id, info]) => ({ id, label: info.title, bands: bandList(id) })),
      ...this.appInfo,
      autostart: this.appInfo.autostart?.(),
      sectors: this.sectorBoards,
      stocks: [...this.results.values()].map(toSnapshot),
      alerts: this.alerts.recent(),
    });
  }
}

const round3 = (v) => (v == null ? null : round(v, 3));

/**
 * The fast-scan list: every live signal, then the F&O stocks closest to one (up to
 * `hot_list_size`), then the Nifty 500-only stocks closest to one (up to
 * `hot_list_size_n500`), so the bigger universe never crowds out F&O names.
 * "Closest" means about to cross (smallest gap first), then fresh near-misses: three of
 * four timeframes agree and the 1H cross is fresh, one timeframe flip from a signal.
 * @param {object[]} results latest analysis results
 * @param {{hot_list_size:number, hot_list_size_n500?:number, cross_window_bars:number}} config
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
  const n500 = candidates.filter((r) => !inUniverse(r, 'fno')).slice(0, config.hot_list_size_n500 ?? 0);
  return [...signals, ...fno, ...n500].map((r) => r.sym);
}

/** The subset of an analysis result the dashboard needs, with numbers trimmed. */
function toSnapshot(r) {
  if (!r.tf) return { sym: r.sym, name: r.name, sector: r.sector, u: r.universes, status: r.excl.length ? 'excluded' : 'nodata', excl: r.excl };
  const interesting = Object.values(r.sides).some((s) => ['signal', 'coming', 'aligned', 'pullback', 'outband'].includes(s.status));
  const tf = {};
  for (const [name, t] of Object.entries(r.tf)) {
    tf[name] = { g: t.green, r: t.rising, z: t.above_zero, ln: round3(t.line), tail: interesting ? t.tail : null };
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
    sym: r.sym,
    name: r.name,
    sector: r.sector,
    u: r.universes,
    lot: r.lot,
    ltp: r.ltp,
    chg: round(r.chg, 2),
    ret5: round(r.ret5, 2),
    ret20: round(r.ret20, 2),
    rs5: round(r.rs5, 2),
    status: r.status,
    excl: r.excl,
    vol_ratio: round(r.vol_ratio, 2),
    rs20: round(r.rs20, 1),
    asof: r.asof,
    live: r.live,
    tf,
    sides,
  };
}
