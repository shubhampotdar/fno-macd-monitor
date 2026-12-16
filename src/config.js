/**
 * Settings. Defaults live here; a user's config.json (in the app's data folder)
 * overrides any of them. See docs/strategy.md for what each rule means.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A band says where the 1H MACD must sit at the crossover.
 * `unit: 'pct'` measures MACD as a percentage of the share price (MACD / close x 100);
 * otherwise it is the raw MACD value in rupees.
 */
const SHARED_BANDS = [
  { id: 'wide', label: '−10 to +10', min: -10, max: 10, max_inclusive: true },
  { id: 'pct03', label: '−0.3% to +0.3%', unit: 'pct', min: -0.3, max: 0.3, max_inclusive: true },
  { id: 'pct05', label: '−0.5% to +0.5%', unit: 'pct', min: -0.5, max: 0.5, max_inclusive: true },
  { id: 'pct3', label: '−3% to +3%', unit: 'pct', min: -3, max: 3, max_inclusive: true },
  { id: 'pct5', label: '−5% to +5%', unit: 'pct', min: -5, max: 5, max_inclusive: true },
];

export const DEFAULTS = Object.freeze({
  // Dashboard. Use host "0.0.0.0" to reach it from other devices on the network.
  host: '127.0.0.1',
  port: 8765,

  // Scanning cadence and data-source politeness.
  full_scan_seconds: 180, // every F&O and Nifty 500 stock (about 500)
  hot_scan_seconds: 45, // only signals and near-signals
  hot_list_size: 40, // F&O stocks closest to a signal, rescanned every hot_scan_seconds
  hot_list_size_n500: 20, // plus this many Nifty 500 stocks outside F&O
  hot_list_size_nse: 10, // plus this many NSE stocks outside both lists

  // All NSE equities as a third universe, scanned on their own slower cycle with spare
  // request capacity only. Turn off on a slow PC: the app then works exactly like 5.0.
  nse_universe: true,
  nse_scan_seconds: 180, // pause between scans of the NSE stocks outside F&O and the Nifty 500
  max_requests_per_second: 6,
  concurrency: 4,

  // Strategy.
  cross_window_bars: 7, // a 1H cross stays "fresh" for this many hourly bars (about one session)
  max_stop_atr: 3, // a structural stop wider than this (in daily ATR) is not tradeable
  pco_bands: [{ id: 'tight', label: '0 to −1', min: -1, max: 0, max_inclusive: false }, ...SHARED_BANDS],
  nco_bands: [{ id: 'tight', label: '0 to +1', min: 0, min_exclusive: true, max: 1, max_inclusive: true }, ...SHARED_BANDS],

  // Alerts.
  notifications: true,
  ntfy_topic: '', // optional phone push via https://ntfy.sh (anyone who knows the topic can read it)
});

/** Bullish and bearish sides: labels, verbs and which band list each uses. */
export const SIDES = Object.freeze({
  bull: { word: 'bullish', mark: '▲', title: '▲ Bullish', bandsKey: 'pco_bands', verb: 'buy above' },
  bear: { word: 'bearish', mark: '▼', title: '▼ Bearish', bandsKey: 'nco_bands', verb: 'sell below' },
});

/**
 * Loads config.json from `dataDir`, creating it with the defaults on first run.
 * Unknown keys are kept; a broken file falls back to the defaults. Settings added in a
 * newer version are written into an older file with their defaults (the user's values
 * stay), so every setting can be found and changed there.
 */
export function loadConfig(dataDir, log = () => {}) {
  const file = join(dataDir, 'config.json');
  if (!existsSync(file)) writeFileSync(file, `${JSON.stringify(DEFAULTS, null, 2)}\n`);
  let user = {};
  try {
    user = JSON.parse(readFileSync(file, 'utf8'));
    if (!user || typeof user !== 'object' || Array.isArray(user)) throw new Error('not a settings object');
  } catch (err) {
    log(`config.json could not be read (${err.message}); using defaults`);
    return { ...DEFAULTS };
  }
  const added = Object.keys(DEFAULTS).filter((key) => !(key in user));
  if (added.length) {
    try {
      writeFileSync(file, `${JSON.stringify({ ...DEFAULTS, ...user }, null, 2)}\n`);
      log(`config.json: added new settings ${added.join(', ')}`);
    } catch (err) {
      log(`config.json could not be updated (${err.message})`);
    }
  }
  return { ...DEFAULTS, ...user };
}

export const bandsFor = (config, side) => config[SIDES[side].bandsKey] || DEFAULTS[SIDES[side].bandsKey];
