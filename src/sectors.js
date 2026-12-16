/**
 * Sector strength. Summarizes the latest analysis results by sector: MACD breadth on
 * each timeframe, share of stocks above their 20/50-day EMA, median returns and
 * relative strength against the Nifty 50, and a 0-100 score with a label.
 *
 * Information only: nothing here feeds the signal rules, the stock score or alerts.
 * Pure: no network, no files. See docs/strategy.md, section 6.
 */
import { aggregateBars, median } from './indicators.js';
import { SECTOR_INDEX, TECH_GROUP, TECH_SECTORS, UNCLASSIFIED, indexName } from './sector-map.js';
import { inUniverse, presentUniverses } from './universe.js';
import { round } from './util.js';

const TIMEFRAMES = ['1H', '4H', '2D', 'W'];
/** Side statuses where the higher timeframes agree with that side. */
const ALIGNED = ['signal', 'coming', 'outband', 'aligned', 'pullback'];
/** Fewer analysed members than this and a sector gets no label. */
const MIN_LABELLED = 3;

const clamp = (x) => Math.min(100, Math.max(0, x));
const percent = (items, test) => (items.length ? (100 * items.filter(test).length) / items.length : 0);
const medianOf = (items, pick) => (items.length ? median(items.map(pick)) : 0);
const pctChange = (bars, back) => (bars.length > back ? (bars.at(-1).c / bars.at(-1 - back).c - 1) * 100 : null);
const round2 = (v) => (v == null ? null : round(v, 2));

/** How many members are at each status on each side. */
function sideCounts(members, statuses) {
  const count = (side) => members.filter((m) => statuses.includes(m.sides?.[side]?.status)).length;
  return { bull: count('bull'), bear: count('bear') };
}

/** Up to 3 symbols with the highest and lowest 5-day relative strength (never the same stock in both). */
function leadersAndLaggards(members) {
  const byRs = [...members].sort((a, b) => b.rs5 - a.rs5).map((m) => m.sym);
  const take = Math.min(3, Math.floor(byRs.length / 2));
  return { leaders: byRs.slice(0, take), laggards: byRs.slice(byRs.length - take).reverse() };
}

/**
 * score, long, short and label from a summary's breadth / EMA / RS numbers.
 * long: daily and weekly breadth, above the 50 EMA, 20-day RS. short: hourly and 4H
 * breadth, above the 20 EMA, 5-day RS. Each RS term saturates at ±5 / ±2.5 points.
 * @param {{n:number, breadth:object, above20:number, above50:number, rs5:number, rs20:number}} s
 */
export function scoreGroup(s) {
  const long = 0.4 * ((s.breadth['2D'] + s.breadth.W) / 2) + 0.3 * s.above50 + 0.3 * clamp(50 + 10 * s.rs20);
  const short = 0.4 * ((s.breadth['1H'] + s.breadth['4H']) / 2) + 0.3 * s.above20 + 0.3 * clamp(50 + 20 * s.rs5);
  const label = s.n < MIN_LABELLED ? null
    : long >= 50 && short >= 50 ? 'Leading'
      : short >= 50 ? 'Improving'
        : long >= 50 ? 'Weakening'
          : 'Lagging';
  return { score: Math.round((long + short) / 2), long: Math.round(long), short: Math.round(short), label };
}

/**
 * Median-based strength summary for one group of analysis results. Members without
 * timeframe data (not enough history) are ignored; excluded stocks still count.
 * @param {string} name
 * @param {object[]} results analysis results
 * @param {{tech?: boolean, index?: object|null}} [options]
 */
export function summarizeGroup(name, results, { tech = false, index = null } = {}) {
  const members = results.filter((r) => r.tf);
  const breadth = Object.fromEntries(TIMEFRAMES.map((tf) => [tf, percent(members, (m) => m.tf[tf].green)]));
  const raw = {
    n: members.length,
    breadth,
    above20: percent(members, (m) => m.above_ema20),
    above50: percent(members, (m) => m.above_ema50),
    rs5: medianOf(members, (m) => m.rs5),
    rs20: medianOf(members, (m) => m.rs20),
  };
  return {
    name,
    tech,
    n: raw.n,
    rank: null,
    ...scoreGroup(raw),
    breadth: Object.fromEntries(TIMEFRAMES.map((tf) => [tf, Math.round(breadth[tf])])),
    above20: Math.round(raw.above20),
    above50: Math.round(raw.above50),
    ret1: round2(medianOf(members, (m) => m.chg)),
    ret5: round2(medianOf(members, (m) => m.ret5)),
    ret20: round2(medianOf(members, (m) => m.ret20)),
    rs5: round2(raw.rs5),
    rs20: round2(raw.rs20),
    aligned: sideCounts(members, ALIGNED),
    signals: sideCounts(members, ['signal']),
    coming: sideCounts(members, ['coming']),
    ...leadersAndLaggards(members),
    index,
  };
}

/**
 * Reading for one index: returns, and MACD histogram colour on the four timeframes.
 * @param {string} key Upstox instrument key
 * @param {{d:object[], h:object[]}|undefined} history completed bars
 * @param {object[]} todayBars today's hourly bars (may be empty)
 * @param {(daily:object[], hourly:object[]) => object|null} timeframes Analyzer#timeframes, bound
 * @returns {object|null} null when there is no usable history
 */
export function readIndex(key, history, todayBars, timeframes) {
  if (!history || history.d.length < 2) return null;
  const bars = todayBars || [];
  const daily = bars.length ? [...history.d, aggregateBars(bars)] : history.d;
  const states = timeframes(daily, [...history.h, ...bars]);
  return {
    name: indexName(key),
    ltp: daily.at(-1).c,
    chg: round2(pctChange(daily, 1)),
    ret5: round2(pctChange(daily, 5)),
    ret20: round2(pctChange(daily, 20)),
    tf: states ? Object.fromEntries(TIMEFRAMES.map((tf) => [tf, states[tf].green])) : null,
  };
}

/**
 * Nifty 1/5/20-day returns (%) from its daily bars, with today's bar appended when live.
 * @param {object[]} niftyDaily
 * @param {object|null} niftyToday
 */
export function niftyReturns(niftyDaily, niftyToday) {
  const bars = niftyToday ? [...niftyDaily, niftyToday] : niftyDaily;
  return { ret1: round2(pctChange(bars, 1)), ret5: round2(pctChange(bars, 5)), ret20: round2(pctChange(bars, 20)) };
}

/** Labelled sectors first, then by score, 20-day RS and name; Unclassified always last. */
function compareSectors(a, b) {
  return (a.name === UNCLASSIFIED) - (b.name === UNCLASSIFIED) || (a.label == null) - (b.label == null)
    || b.score - a.score || b.rs20 - a.rs20 || a.name.localeCompare(b.name);
}

/**
 * The whole board: every sector ranked, plus the Technology aggregate.
 * @param {object[]} results  latest analysis result per stock
 * @param {Map<string, object>} indexReadings  index key -> readIndex() output
 * @param {object} nifty  niftyReturns() output
 * @returns {{ nifty: object, list: object[], tech: object }}
 */
export function buildSectorBoard(results, indexReadings, nifty) {
  const groups = new Map();
  for (const r of results) {
    if (!r.tf) continue;
    const sector = r.sector || UNCLASSIFIED;
    if (!groups.has(sector)) groups.set(sector, []);
    groups.get(sector).push(r);
  }
  const readingFor = (name) => indexReadings.get(SECTOR_INDEX[name]) ?? null;

  const list = [...groups].map(([name, members]) => summarizeGroup(name, members, {
    tech: TECH_SECTORS.includes(name),
    index: readingFor(name),
  }));
  // Unclassified is a leftover, not a sector: it is listed, but never ranked or labelled.
  list.sort(compareSectors).forEach((s, i) => {
    if (s.name === UNCLASSIFIED) Object.assign(s, { rank: null, label: null });
    else s.rank = i + 1;
  });

  const techMembers = results.filter((r) => TECH_SECTORS.includes(r.sector));
  const tech = summarizeGroup(TECH_GROUP, techMembers, { tech: true, index: readingFor(TECH_GROUP) });
  return { nifty, list, tech: { ...tech, sectors: TECH_SECTORS } };
}

/**
 * One sector board per universe, each computed over that universe's members only
 * (a stock in several universes counts in each of their boards).
 * @param {object[]} results  latest analysis result per stock, with `universes`
 * @param {Map<string, object>} indexReadings  index key -> readIndex() output
 * @param {object} nifty  niftyReturns() output
 * @param {string[]} [ids]  the universes to build (default: every universe the results belong to)
 * @returns {Record<string, { nifty: object, list: object[], tech: object }>} universe id -> board
 */
export function buildUniverseBoards(results, indexReadings, nifty, ids = presentUniverses(results)) {
  return Object.fromEntries(ids.map((id) => [
    id, buildSectorBoard(results.filter((r) => inUniverse(r, id)), indexReadings, nifty),
  ]));
}
