/**
 * Turns scan results into alerts.
 *
 * Rules:
 *  - A stock alerts once per side, band and 1H crossover.
 *  - All conditions must hold on two scans in a row first, so a condition that
 *    flickers on a still-forming candle never alerts.
 *  - Only tradeable setups (High conviction / Medium risk, workable stop) notify;
 *    weaker ones are recorded quietly.
 *  - One notification per stock and side, naming every band it qualified for.
 *  - A stock in several lists (F&O, Nifty 500, NSE) alerts once. A stock outside F&O is
 *    tagged "Nifty 500", or "NSE" when it is in neither list, so it is never mistaken
 *    for an F&O setup.
 *  - An alert whose crossover no longer qualifies is marked 'faded'.
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { SIDES, bandsFor } from './config.js';
import { UNIVERSES, primaryUniverse } from './universe.js';

/**
 * Alert identity. Bullish keys keep their original format so older alert logs still match.
 * Keys hold no universe: a stock in both universes has one alert.
 */
const keyPrefix = (side, bandId, sym) => (side === 'bull' ? `${bandId}|${sym}|` : `bear|${bandId}|${sym}|`);
const alertKey = (side, bandId, result) => keyPrefix(side, bandId, result.sym) + result.sides[side].cross_t;

/**
 * null for an F&O stock, "Nifty 500" for a Nifty 500 stock outside F&O, "NSE" for any
 * other NSE stock. Results without `universes` are F&O (v4 data).
 */
export const universeTag = (result) => {
  const primary = primaryUniverse(result);
  return primary === 'fno' ? null : UNIVERSES[primary].label;
};

export class AlertBook {
  /**
   * @param {object} options
   * @param {object} options.config
   * @param {(title:string, body:string) => void} options.notify
   * @param {(msg:string) => void} options.log
   * @param {() => Date} [options.now]
   * @param {(result: object) => string|null} [options.describeSector] text appended to single-stock notifications
   */
  constructor({ config, notify, log, now = () => new Date(), describeSector = () => null }) {
    this.config = config;
    this.notify = notify;
    this.log = log;
    this.now = now;
    this.describeSector = describeSector;
    this.file = null;
    this.alerts = [];
    this.byKey = new Map();
    this.pending = new Map(); // key -> consecutive scans seen
  }

  /** Switches to a day's alert log, loading what was already raised (so restarts don't repeat alerts). */
  open(file) {
    this.file = file;
    this.alerts = [];
    this.byKey = new Map();
    if (file && existsSync(file)) {
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try {
          this.alerts.push(JSON.parse(line));
        } catch {
          // skip a damaged line
        }
      }
    }
    for (const alert of this.alerts) this.byKey.set(alert.key, alert);
  }

  /**
   * Processes the results of one scan.
   * @param {object[]} scanned results from this scan
   * @param {Map<string, object>} latest latest result for every stock (to update older alerts)
   */
  update(scanned, latest) {
    const toNotify = [];
    for (const result of scanned) {
      for (const side of Object.keys(SIDES)) {
        for (const band of bandsFor(this.config, side)) {
          const alert = this.consider(result, side, band);
          if (alert?.notified) toNotify.push({ result, side, band });
        }
      }
    }
    this.sendNotifications(toNotify);
    this.markFaded(latest);
  }

  consider(result, side, band) {
    const sideResult = result.sides?.[side];
    if (sideResult?.bands[band.id] !== 'signal') {
      const prefix = keyPrefix(side, band.id, result.sym);
      for (const key of [...this.pending.keys()]) if (key.startsWith(prefix)) this.pending.delete(key);
      return null;
    }

    const key = alertKey(side, band.id, result);
    const existing = this.byKey.get(key);
    if (existing) {
      existing.status = sideResult.confirmed ? 'confirmed' : 'forming';
      existing.ltp = result.ltp;
      return null;
    }

    const seen = (this.pending.get(key) || 0) + 1;
    if (seen < 2) {
      this.pending.set(key, seen);
      return null;
    }
    this.pending.delete(key);

    const alert = {
      id: `${Math.floor(this.now().getTime() / 1000)}-${side}-${band.id}-${result.sym}`,
      key,
      side,
      band: band.id,
      band_label: band.label,
      sym: result.sym,
      sector: result.sector ?? null,
      universes: result.universes ?? ['fno'],
      at: this.now().toISOString(),
      cross_t: sideResult.cross_t,
      price: result.ltp,
      ltp: result.ltp,
      plan: sideResult.plan,
      score: sideResult.score,
      tier: sideResult.tier,
      setup: sideResult.setup,
      status: sideResult.confirmed ? 'confirmed' : 'forming',
      wide_stop: sideResult.wide_stop,
      notified: sideResult.tradeable,
      pco_macd: sideResult.cross_line != null ? Math.round(sideResult.cross_line * 1000) / 1000 : null,
      pco_macd_pct: sideResult.macd_pct.cross != null ? Math.round(sideResult.macd_pct.cross * 1000) / 1000 : null,
    };
    this.byKey.set(key, alert);
    this.alerts.push(alert);
    if (this.file) {
      try {
        appendFileSync(this.file, `${JSON.stringify(alert)}\n`);
      } catch (err) {
        this.log(`Could not save alert (${err.message})`);
      }
    }

    const info = SIDES[side];
    const crossTime = String(sideResult.cross_t).slice(0, 16).replace('T', ' ');
    this.log(`${alert.notified ? 'ALERT' : 'Signal (weak, not notified)'} ${info.mark} ${info.word.toUpperCase()} [${band.label}] `
      + `${result.sym}${universeTag(result) ? ` (${universeTag(result)})` : ''} at ${result.ltp} (1H cross ${crossTime} at MACD ${alert.pco_macd}, ${sideResult.tier})`);
    return alert;
  }

  sendNotifications(items) {
    const grouped = new Map();
    for (const { result, side, band } of items) {
      const key = `${side}|${result.sym}`;
      if (!grouped.has(key)) grouped.set(key, { result, side, labels: [] });
      grouped.get(key).labels.push(band.label);
    }
    const groups = [...grouped.values()];
    if (groups.length === 0) return;

    if (groups.length > 3) {
      const names = groups.map((g) => `${SIDES[g.side].mark} ${g.result.sym}${universeTag(g.result) ? ` (${universeTag(g.result)})` : ''}`);
      const more = names.length > 6 ? ` and ${names.length - 6} more` : '';
      this.notify(`${groups.length} MACD crossovers`, `${names.slice(0, 6).join(', ')}${more}. Open the dashboard for levels.`);
      return;
    }
    for (const { result, side, labels } of groups) {
      const info = SIDES[side];
      const s = result.sides[side];
      const sector = this.describeSector(result);
      const tag = universeTag(result);
      this.notify(
        `${info.title} MACD crossover: ${result.sym}${tag ? ` [${tag}]` : ''} (${labels.join(' & ')})`,
        `₹${result.ltp.toFixed(2)} · ${info.verb} ${s.plan.entry}, SL ${s.plan.sl}, T1 ${s.plan.t1} · ${s.tier}`
          + (typeof sector === 'string' ? ` · ${sector}` : ''),
      );
    }
  }

  markFaded(latest) {
    for (const alert of this.alerts) {
      const result = latest.get(alert.sym);
      if (!result) continue;
      alert.ltp = result.ltp;
      const side = alert.side || 'bull';
      const band = alert.band || 'tight';
      const live = result.sides?.[side]?.bands[band] === 'signal' ? alertKey(side, band, result) : null;
      if (live !== alert.key) alert.status = 'faded';
    }
  }

  /** Most recent first. */
  recent(limit = 100) {
    return this.alerts.slice(-limit).reverse();
  }
}
