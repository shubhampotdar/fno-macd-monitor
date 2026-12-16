/**
 * Applies the strategy to one stock. Pure: given price history, today's bars and a
 * clock, it returns the stock's status on the bullish and bearish side, a trade plan
 * and a score for each. No network, no files.
 *
 * Steps (see docs/strategy.md):
 *   2. Exclusions: penny, illiquid, circuit-type moves, news spikes, whipsaw, volatility.
 *   3. Confluence: 1H MACD crossing its signal line, with 4H, 2-day and weekly MACD on the same side.
 *   4. Trade plan: entry trigger, structural stop, 2R and 3R targets.
 *   5. Score out of 100 and a sizing tier.
 */
import { bandsFor } from './config.js';
import { aggregateBars, atr, ema, macd, macdState, median, roundToTick, stdev } from './indicators.js';
import { hourlyBarEnd, sessionFraction } from './market-time.js';
import { fixed1, groupInOrder, lastN, longDate, maxOf, minOf, round, shortDate, sliceFromEnd, sum, weekStart } from './util.js';

/** Statuses from strongest to weakest. A stock's overall status is the strongest of its bands. */
export const STATUS_RANK = ['signal', 'coming', 'outband', 'aligned', 'pullback', 'none', 'excluded'];
const strongest = (statuses) => statuses.reduce((best, s) => (STATUS_RANK.indexOf(s) < STATUS_RANK.indexOf(best) ? s : best), 'excluded');

/** A one-day move this large is an unadjusted corporate action (e.g. a demerger), not price action. */
const CORPORATE_ACTION_DROP = -0.35;
const CORPORATE_ACTION_JUMP = 0.6;

const MIN_DAILY_BARS = 120;
const MIN_HOURLY_BARS = 150;

/** Step 2 thresholds: a share price under this is a penny stock... */
const PENNY_PRICE = 50;
/** ...and a median daily turnover under this many crore rupees is illiquid. */
const MIN_TURNOVER_CR = 25;
/** The widest daily price band on NSE for stocks outside F&O (F&O stocks have none). */
const MAX_DAY_MOVE_OUTSIDE_FNO = 0.2;

export class Analyzer {
  /**
   * @param {object[]} niftyDaily  completed Nifty 50 daily bars
   * @param {object|null} niftyToday today's Nifty bar so far, if the market is open
   * @param {object} config        merged settings (see config.js)
   * @param {() => Date} now       clock, injectable for tests
   */
  constructor(niftyDaily, niftyToday, config, now = () => new Date()) {
    this.config = config;
    this.now = now;
    this.nifty = niftyToday ? [...niftyDaily, niftyToday] : niftyDaily;

    // Trading-day index, used to pair days into 2-day bars the same way for every stock.
    this.dayIndex = new Map(this.nifty.map((bar, i) => [bar.d, i]));

    // Nifty's daily return and opening gap, to judge whether a stock's move is its own news.
    this.niftyMove = new Map();
    for (let i = 1; i < this.nifty.length; i++) {
      const prev = this.nifty[i - 1];
      const bar = this.nifty[i];
      this.niftyMove.set(bar.d, { ret: bar.c / prev.c - 1, gap: bar.o / prev.c - 1 });
    }
    const n = this.nifty.length;
    this.niftyReturn5 = n > 5 ? this.nifty[n - 1].c / this.nifty[n - 6].c - 1 : 0;
    this.niftyReturn20 = n > 20 ? this.nifty[n - 1].c / this.nifty[n - 21].c - 1 : 0;
    this.niftyReturn60 = n > 60 ? this.nifty[n - 1].c / this.nifty[n - 61].c - 1 : 0;
  }

  /**
   * @param {{sym:string,name:string,lot:number|null,sector?:string}} stock (lot is null for non-F&O stocks)
   * @param {{d:object[],h:object[]}} history completed daily and hourly bars
   * @param {object[]} todayBars today's hourly bars (empty outside market hours)
   */
  analyze(stock, history, todayBars = []) {
    const result = { sym: stock.sym, name: stock.name, lot: stock.lot, sector: stock.sector ?? null, excl: [] };

    const { daily: cleanDaily, hourly: cleanHourly, note } = trimCorporateAction(history);
    const today = todayBars.length ? aggregateBars(todayBars) : null;
    const daily = today ? [...cleanDaily, today] : cleanDaily;
    const hourly = [...cleanHourly, ...todayBars];
    if (daily.length < MIN_DAILY_BARS || hourly.length < MIN_HOURLY_BARS) return { ...result, excl: [note] };

    const last = daily[daily.length - 1];
    const prev = daily[daily.length - 2];
    Object.assign(result, { ltp: last.c, chg: (last.c / prev.c - 1) * 100, live: Boolean(today), asof: hourly[hourly.length - 1].t });

    const tf = this.timeframes(daily, hourly);
    if (!tf) return { ...result, excl: [note] };
    result.tf = tf;

    const stats = this.dailyStats(cleanDaily, daily, today);
    Object.assign(result, stats.public);
    const hourlyHist = macd(hourly).hist;
    result.excl = this.exclusions(cleanDaily, daily, today, stats, hourlyHist);

    const ctx = { stock, daily, hourly, hourlyHist, tf, ...stats.levels };
    result.sides = { bull: this.evaluateSide('bull', result, ctx), bear: this.evaluateSide('bear', result, ctx) };
    result.status = strongest([result.sides.bull.status, result.sides.bear.status]);
    return result;
  }

  /** MACD state on 1H, 4H, 2-day and weekly bars, or null when any is too short. */
  timeframes(daily, hourly) {
    // 4H bars follow NSE sessions: 09:15–13:15 and 13:15–15:30.
    const fourHour = groupInOrder(hourly, (b) => `${b.d}|${b.hm < '13:15' ? 0 : 1}`).map(aggregateBars);
    // 2-day bars pair trading days by their index in the Nifty calendar.
    const twoDay = groupInOrder(daily, (b) => Math.floor((this.dayIndex.get(b.d) ?? this.nifty.length) / 2)).map(aggregateBars);
    const weekly = groupInOrder(daily, (b) => weekStart(b.d)).map(aggregateBars);

    const states = { '1H': macdState(hourly), '4H': macdState(fourHour), '2D': macdState(twoDay), W: macdState(weekly) };
    return Object.values(states).every(Boolean) ? states : null;
  }

  dailyStats(completed, daily, today) {
    const normalDays = normalVolumeDays(completed);
    const avgVolume20 = sum(lastN(normalDays, 20), (b) => b.v) / 20;
    const fraction = sessionFraction(this.now());

    const last = daily[daily.length - 1];
    const closes = daily.map((b) => b.c);
    const atrDaily = atr(daily);
    const n = daily.length;
    const return5 = daily[n - 1].c / daily[n - 6].c - 1;
    const return20 = daily[n - 1].c / daily[n - 21].c - 1;
    const return60 = n > 60 ? daily[n - 1].c / daily[n - 61].c - 1 : return20;
    const prior20 = sliceFromEnd(daily, -21, -2);
    const ema20 = ema(closes, 20).at(-1);
    const ema50 = ema(closes, 50).at(-1);

    return {
      normalDays,
      sessionFraction: fraction,
      turnoverCr: medianTurnoverCr(normalDays),
      public: {
        vol_ratio: today ? today.v / (avgVolume20 * fraction) : normalDays[normalDays.length - 1].v / avgVolume20,
        vol5: sum(lastN(normalDays, 5), (b) => b.v) / 5 / avgVolume20,
        atr_pct: (atrDaily / last.c) * 100,
        rs20: (return20 - this.niftyReturn20) * 100,
        rs60: (return60 - this.niftyReturn60) * 100,
        // Sector evidence only (src/sectors.js); not used by the signal rules or the score.
        ret5: return5 * 100,
        ret20: return20 * 100,
        rs5: (return5 - this.niftyReturn5) * 100,
        above_ema20: last.c > ema20,
        above_ema50: last.c > ema50,
      },
      levels: {
        last,
        atrDaily,
        ema20,
        ema50,
        ema200: ema(closes, 200).at(-1),
        high20Prior: maxOf(prior20.map((b) => b.h)),
        high20: maxOf(lastN(daily, 20).map((b) => b.h)),
        high60: maxOf(lastN(daily, 60).map((b) => b.h)),
        high250: maxOf(lastN(daily, 250).map((b) => b.h)),
        low20Prior: minOf(prior20.map((b) => b.l)),
        low20: minOf(lastN(daily, 20).map((b) => b.l)),
        low60: minOf(lastN(daily, 60).map((b) => b.l)),
        low250: minOf(lastN(daily, 250).map((b) => b.l)),
      },
    };
  }

  /** Step 2: reasons to skip the stock entirely. An empty list means it is eligible. */
  exclusions(completed, daily, today, stats, hourlyHist) {
    const reasons = [];
    const last = daily[daily.length - 1];

    if (last.c < PENNY_PRICE) reasons.push(pennyReason(last.c));
    if (stats.turnoverCr < MIN_TURNOVER_CR) reasons.push(illiquidReason(stats.turnoverCr));

    const recent = lastN(daily, 11);
    const moves = [];
    for (let i = 1; i < recent.length; i++) {
      const prev = recent[i - 1];
      const bar = recent[i];
      moves.push({ bar, ret: bar.c / prev.c - 1, gap: bar.o / prev.c - 1 });
    }

    const circuit = moves.filter((m) => Math.abs(m.ret) >= 0.095);
    if (circuit.length) reasons.push(`Circuit-type move (${circuit.map((m) => `${shortDate(m.bar.d)} ${fixed1(m.ret * 100)}%`).join(', ')})`);

    const spikes = this.newsSpikes(completed, daily, today, stats, moves);
    if (spikes.length) reasons.push(`News or irregular spike (${[...new Set(spikes)].join(', ')})`);

    const crosses = countCrosses(hourlyHist, 70);
    if (crosses >= 8) reasons.push(`Whipsaw (${crosses} 1H MACD crosses in 10 sessions)`);
    if (stats.public.atr_pct > 5) reasons.push(`Too volatile (ATR ${fixed1(stats.public.atr_pct)}%)`);
    return reasons;
  }

  /** Moves that stand out from the market: big excess return on heavy volume, big gaps, or big 2-day runs. */
  newsSpikes(completed, daily, today, stats, moves) {
    const excessReturns = [];
    for (let i = 1; i < completed.length; i++) {
      const market = this.niftyMove.get(completed[i].d);
      if (market) excessReturns.push(completed[i].c / completed[i - 1].c - 1 - market.ret);
    }
    const typicalExcess = stdev(sliceFromEnd(excessReturns, -70, -11) || excessReturns);
    const baseDays = sliceFromEnd(stats.normalDays, -60, -11) || stats.normalDays;
    const baseVolume = sum(baseDays, (b) => b.v) / Math.max(baseDays.length, 1);

    const found = [];
    for (const { bar, ret, gap } of moves) {
      const market = this.niftyMove.get(bar.d) || { ret: 0, gap: 0 };
      const volume = bar === today ? bar.v / stats.sessionFraction : bar.v;
      const bigMove = Math.abs(ret - market.ret) > Math.max(3 * typicalExcess, 0.045) && volume > 2.5 * baseVolume;
      const bigGap = Math.abs(gap - market.gap) > 0.05;
      if (bigMove || bigGap) found.push(`${shortDate(bar.d)} ${fixed1(ret * 100)}%`);
    }

    const recent = lastN(daily, 12);
    for (let i = 2; i < recent.length; i++) {
      const start = recent[i - 2];
      const end = recent[i];
      const idx = this.dayIndex.get(end.d);
      const marketTwoDay = idx != null && idx >= 2 ? this.nifty[idx].c / this.nifty[idx - 2].c - 1 : 0;
      const excess = end.c / start.c - 1 - marketTwoDay;
      if (Math.abs(excess) > 0.09) found.push(`2-day ${fixed1(excess * 100)}% vs Nifty to ${shortDate(end.d)}`);
    }
    return found;
  }

  /**
   * Steps 3–5 for one side. Bullish: 1H MACD crossing above its signal with 4H, 2D and
   * weekly above theirs (green histograms). Bearish: the mirror image (red histograms).
   */
  evaluateSide(side, result, ctx) {
    const bull = side === 'bull';
    const { tf, hourly } = ctx;
    const h1 = tf['1H'];
    const higher = [tf['4H'], tf['2D'], tf.W];

    const aligned = bull ? higher.every((t) => t.green) : higher.every((t) => t.hist < 0);
    const onSide = bull ? h1.green : h1.hist < 0;
    const since = bull ? h1.since : h1.bear_since;
    const crossIdx = bull ? h1.cross_idx : h1.bear_cross_idx;
    const crossLine = bull ? h1.cross_line : h1.bear_cross_line;
    const approaching = bull ? !h1.green && h1.hist > h1.hist_prev : h1.hist >= 0 && h1.hist < h1.hist_prev;
    const fresh = onSide && since != null && since < this.config.cross_window_bars;

    const crossPrice = crossIdx != null ? hourly[crossIdx].c : null;
    const macdPct = {
      cross: crossLine != null && crossPrice ? (crossLine / crossPrice) * 100 : null,
      now: (h1.line / hourly[hourly.length - 1].c) * 100,
    };

    const bands = {};
    for (const band of bandsFor(this.config, side)) {
      const inBand = (v) => v != null
        && (band.min_exclusive ? v > band.min : v >= band.min)
        && (band.max_inclusive ? v <= band.max : v < band.max);
      const atCross = band.unit === 'pct' ? macdPct.cross : crossLine;
      const current = band.unit === 'pct' ? macdPct.now : h1.line;
      bands[band.id] = result.excl.length ? 'excluded'
        : aligned && fresh && inBand(atCross) ? 'signal'
          : aligned && fresh ? 'outband'
            : aligned && approaching && inBand(current) ? 'coming'
              : aligned && onSide ? 'aligned'
                : aligned ? 'pullback'
                  : 'none';
    }

    const plan = bull ? bullishPlan(ctx, since) : bearishPlan(ctx, since);
    const wideStop = plan.risk / ctx.atrDaily > this.config.max_stop_atr;
    const { score, parts } = scoreSide(bull, result, ctx, plan);
    let tier = score >= 70 ? 'High conviction' : score >= 55 ? 'Medium risk' : 'Low risk';
    if (tier === 'High conviction' && result.vol_ratio < 0.8 && result.vol5 < 0.9) tier = 'Medium risk';
    if (wideStop) tier = 'Low risk';

    return {
      status: strongest(Object.values(bands)),
      bands,
      aligned_count: [onSide, ...higher.map((t) => (bull ? t.green : t.hist < 0))].filter(Boolean).length,
      gap: round((bull ? -h1.hist : h1.hist) / (ctx.atrDaily / Math.sqrt(7)), 4),
      confirmed: fresh ? crossIdx < hourly.length - 1 || this.now() >= hourlyBarEnd(hourly[crossIdx]) : undefined,
      cross_t: bull ? h1.cross_t : h1.bear_cross_t,
      since,
      cross_line: crossLine,
      macd_pct: macdPct,
      plan: plan.fields,
      setup: plan.setup,
      wide_stop: wideStop,
      score,
      score_parts: parts,
      tier,
      tradeable: (tier === 'High conviction' || tier === 'Medium risk') && !wideStop,
    };
  }
}

/** Drops history before a demerger-sized jump so MACD isn't distorted by it. */
const pennyReason = (price) => `Penny stock (₹${fixed1(price)})`;
const illiquidReason = (turnoverCr) => `Illiquid (median turnover ₹${Math.round(turnoverCr)} Cr)`;

/** Completed days with normal volume: special short sessions (e.g. Diwali Muhurat trading) are skipped. */
function normalVolumeDays(completed) {
  const medianVolume = median(lastN(completed, 60).map((b) => b.v));
  return completed.filter((b) => b.v >= 0.25 * medianVolume);
}

/** Median daily turnover over the last 20 normal days, in crore rupees. */
const medianTurnoverCr = (normalDays) => median(lastN(normalDays, 20).map((b) => (b.c * b.v) / 1e7));

/**
 * The exclusions that completed daily bars settle on their own, so the NSE-only scan can
 * skip a stock's hourly history and its intraday rescans for the day:
 *  - too little clean daily history, even with today's bar added;
 *  - illiquid: the median turnover uses completed days only, so today can't change it;
 *  - a penny price so low that a full day's price band (20% for stocks outside F&O)
 *    can't lift it to ₹50.
 * Once one of those settles it, the reasons are the ones `Analyzer#analyze` gives on the
 * completed bars, worded alike and in the same order (so a ₹45 illiquid stock reads
 * "Penny stock, Illiquid"). An empty list means only the full analysis can tell.
 * Never use it for F&O stocks: they have no price band.
 * @param {object[]} daily completed daily bars
 * @returns {string[]}
 */
export function screenDaily(daily) {
  const { daily: clean, note } = trimCorporateAction({ d: daily, h: [] });
  if (clean.length + 1 < MIN_DAILY_BARS) return [note];
  const close = clean.at(-1).c;
  const turnoverCr = medianTurnoverCr(normalVolumeDays(clean));
  const illiquid = turnoverCr < MIN_TURNOVER_CR;
  if (!illiquid && close * (1 + MAX_DAY_MOVE_OUTSIDE_FNO) >= PENNY_PRICE) return [];
  const reasons = [];
  if (close < PENNY_PRICE) reasons.push(pennyReason(close));
  if (illiquid) reasons.push(illiquidReason(turnoverCr));
  return reasons;
}

/**
 * The analysis result of a stock `screenDaily` excluded: price and returns from its last
 * daily bars, no timeframes, no sides.
 * @param {{sym:string, name:string, lot:number|null, sector?:string}} stock
 * @param {object[]} daily completed daily bars (the last six are enough)
 * @param {string[]} excl reasons from screenDaily
 */
export function screenedResult(stock, daily, excl) {
  const n = daily.length;
  const change = (back) => (n > back ? (daily[n - 1].c / daily[n - 1 - back].c - 1) * 100 : null);
  return {
    sym: stock.sym, name: stock.name, lot: stock.lot, sector: stock.sector ?? null, excl, screened: true,
    ltp: n ? daily[n - 1].c : null, chg: change(1), ret5: change(5), live: false, status: 'excluded',
  };
}

function trimCorporateAction(history) {
  let breakDate = null;
  for (let i = 1; i < history.d.length; i++) {
    const move = history.d[i].c / history.d[i - 1].c - 1;
    if (move < CORPORATE_ACTION_DROP || move > CORPORATE_ACTION_JUMP) breakDate = history.d[i].d;
  }
  if (!breakDate) return { daily: history.d, hourly: history.h, note: 'Not enough history' };
  return {
    daily: history.d.filter((b) => b.d >= breakDate),
    hourly: history.h.filter((b) => b.d >= breakDate),
    note: `Corporate action on ${longDate(breakDate)}: not enough clean history yet`,
  };
}

/** Number of times the histogram changed sign over the last `bars` bars. */
function countCrosses(hist, bars) {
  let count = 0;
  for (let i = Math.max(hist.length - bars, 1); i < hist.length; i++) {
    if (hist[i] != null && hist[i - 1] != null && (hist[i - 1] <= 0) !== (hist[i] <= 0)) count++;
  }
  return count;
}

/** Start of the pullback (bullish) or bounce (bearish) that the latest 1H cross came out of. */
function swingStart(hist, crossBar, previousCross) {
  for (let i = crossBar - 1; i >= 1; i--) {
    if (hist[i] != null && hist[i - 1] != null && previousCross(hist[i - 1], hist[i])) return i;
  }
  return Math.max(crossBar - 10, 0);
}

/** Step 4, long side: buy above the recent 1H high, stop under the 1H pullback low. */
function bullishPlan(ctx, since) {
  const { hourly, hourlyHist, atrDaily, last, stock } = ctx;
  const lastBar = hourly.length - 1;
  const crossBar = since != null ? lastBar - since : lastBar;

  const base = maxOf(lastN(hourly, 3).map((b) => b.h));
  let entry = base * 1.001;
  let breakoutLevel = null;
  for (const level of [...new Set([ctx.high60, ctx.high250])].sort((a, b) => a - b)) {
    // A nearby 60-day / 52-week high becomes the trigger: buy the breakout, not just under it.
    if (level > base && level - base <= atrDaily && level * 1.001 > entry) {
      entry = level * 1.001;
      breakoutLevel = level;
    }
  }
  entry = roundToTick(entry, true);
  const above = [ctx.high60, ctx.high250].filter((x) => x > entry * 1.0005);
  const resistance = above.length ? Math.min(...above) : null;

  const from = swingStart(hourlyHist, crossBar, (prev, cur) => prev > 0 && cur <= 0);
  let low = hourly[from];
  for (let i = from; i <= lastBar; i++) if (hourly[i].l < low.l) low = hourly[i];
  let stop = roundToTick(low.l - 0.1 * atrDaily, false);
  let stopBasis = `1H pullback low ${shortDate(low.d)} ${low.hm}`;
  if (entry - stop < 0.6 * atrDaily) {
    stop = roundToTick(entry - 0.6 * atrDaily, false);
    stopBasis += ' (0.6× ATR floor)';
  }
  const risk = entry - stop;

  const setup = breakoutLevel != null || last.c > ctx.high20Prior ? 'Breakout'
    : last.c >= 0.97 * ctx.high20 && last.c > ctx.ema20 ? 'Continuation'
      : last.c > ctx.ema50 ? 'Pullback'
        : 'Pullback (below 50-DEMA)';

  return {
    risk,
    setup,
    fields: {
      entry: round(entry, 2),
      zone_hi: round(roundToTick(entry * 1.005, true), 2),
      sl: round(stop, 2),
      sl_basis: stopBasis,
      risk_pct: round((risk / entry) * 100, 2),
      risk_atr: round(risk / atrDaily, 2),
      t1: round(roundToTick(entry + 2 * risk, false), 2),
      t2: round(roundToTick(entry + 3 * risk, false), 2),
      risk_per_lot: stock.lot ? Math.round(risk * stock.lot) : null,
      breakout: breakoutLevel != null ? round(breakoutLevel, 2) : null,
      resistance: resistance != null ? round(resistance, 2) : null,
      room_r: resistance != null ? round((resistance - entry) / risk, 2) : null,
    },
  };
}

/** Step 4, short side: sell below the recent 1H low, stop above the 1H bounce high. */
function bearishPlan(ctx, since) {
  const { hourly, hourlyHist, atrDaily, last, stock } = ctx;
  const lastBar = hourly.length - 1;
  const crossBar = since != null ? lastBar - since : lastBar;

  const base = Math.min(...lastN(hourly, 3).map((b) => b.l));
  let entry = base * 0.999;
  let breakdownLevel = null;
  for (const level of [...new Set([ctx.low60, ctx.low250])].sort((a, b) => b - a)) {
    if (level < base && base - level <= atrDaily && level * 0.999 < entry) {
      entry = level * 0.999;
      breakdownLevel = level;
    }
  }
  entry = roundToTick(entry, false);
  const below = [ctx.low60, ctx.low250].filter((x) => x < entry * 0.9995);
  const support = below.length ? Math.max(...below) : null;

  const from = swingStart(hourlyHist, crossBar, (prev, cur) => prev < 0 && cur >= 0);
  let high = hourly[from];
  for (let i = from; i <= lastBar; i++) if (hourly[i].h > high.h) high = hourly[i];
  let stop = roundToTick(high.h + 0.1 * atrDaily, true);
  let stopBasis = `1H bounce high ${shortDate(high.d)} ${high.hm}`;
  if (stop - entry < 0.6 * atrDaily) {
    stop = roundToTick(entry + 0.6 * atrDaily, true);
    stopBasis += ' (0.6× ATR floor)';
  }
  const risk = stop - entry;

  const setup = breakdownLevel != null || last.c < ctx.low20Prior ? 'Breakdown'
    : last.c <= 1.03 * ctx.low20 && last.c < ctx.ema20 ? 'Continuation'
      : last.c < ctx.ema50 ? 'Pullback'
        : 'Pullback (above 50-DEMA)';

  return {
    risk,
    setup,
    fields: {
      entry: round(entry, 2),
      zone_lo: round(roundToTick(entry * 0.995, false), 2),
      sl: round(stop, 2),
      sl_basis: stopBasis,
      risk_pct: round((risk / entry) * 100, 2),
      risk_atr: round(risk / atrDaily, 2),
      t1: round(roundToTick(entry - 2 * risk, true), 2),
      t2: round(roundToTick(entry - 3 * risk, true), 2),
      risk_per_lot: stock.lot ? Math.round(risk * stock.lot) : null,
      breakdown: breakdownLevel != null ? round(breakdownLevel, 2) : null,
      support: support != null ? round(support, 2) : null,
      room_r: support != null ? round((entry - support) / risk, 2) : null,
    },
  };
}

/** Step 5: score out of 100. The bearish side rewards weakness where the bullish side rewards strength. */
function scoreSide(bull, result, ctx, plan) {
  const { last, ema20, ema50, ema200, tf } = ctx;
  const [fourHour, twoDay, weekly] = [tf['4H'], tf['2D'], tf.W];
  const parts = {};

  parts.volume = round((Math.min(result.vol_ratio, 2.5) / 2.5) * 12 + (Math.min(result.vol5, 2) / 2) * 8, 1);
  let relativeStrength;
  if (bull) {
    parts.trend = (last.c > ema20 ? 5 : 0) + (ema20 > ema50 ? 5 : 0) + (last.c > ema200 ? 5 : 0);
    parts.macd = (fourHour.rising ? 4 : 0) + (twoDay.rising ? 4 : 0) + (weekly.rising ? 4 : 0)
      + (weekly.above_zero ? 4 : 0) + (weekly.prev_green ? 4 : 0);
    relativeStrength = (result.rs20 + result.rs60) / 2;
  } else {
    parts.trend = (last.c < ema20 ? 5 : 0) + (ema20 < ema50 ? 5 : 0) + (last.c < ema200 ? 5 : 0);
    parts.macd = (fourHour.hist < fourHour.hist_prev ? 4 : 0) + (twoDay.hist < twoDay.hist_prev ? 4 : 0)
      + (weekly.hist < weekly.hist_prev ? 4 : 0) + (weekly.line < 0 ? 4 : 0) + (weekly.hist_prev < 0 ? 4 : 0);
    relativeStrength = -(result.rs20 + result.rs60) / 2; // weakness vs Nifty is strength for a short
  }
  parts.rs = round(((Math.min(Math.max(relativeStrength, -5), 10) + 5) / 15) * 15, 1);

  const room = plan.fields.room_r;
  parts.room = room == null || room >= 3 ? 15 : room >= 2 ? 10 : room >= 1 ? 4 : 0;
  const riskAtr = plan.fields.risk_atr;
  parts.risk = riskAtr >= 0.6 && riskAtr <= 1.8 ? 15 : riskAtr <= 2.6 ? 8 : 0;

  return { score: round(sum(Object.values(parts)), 1), parts };
}
