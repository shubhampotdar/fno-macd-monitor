/**
 * MACD Monitor (F&O, Nifty 500 and all NSE stocks): entry point.
 *
 *   bun src/main.js               run and open the dashboard
 *   bun src/main.js --background  run without opening the browser (login items, services)
 *
 * Environment:
 *   MACD_DATA_DIR       data folder (default: the platform's per-user app-data folder)
 *   HOST, PORT          override the dashboard address from config.json
 *   DASHBOARD_PASSWORD  require a password; also switches to server mode (no desktop features)
 *   MACD_HEADLESS=1     server mode without a password (e.g. behind your own proxy)
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import dashboardHtml from '../public/index.html' with { type: 'text' };
import seedUniverseTsv from '../data/fno-universe.tsv' with { type: 'text' };
import seedSectorsTsv from '../data/sectors.tsv' with { type: 'text' };
import seedNifty500Tsv from '../data/nifty500.tsv' with { type: 'text' };
import seedNseTsv from '../data/nse-equities.tsv' with { type: 'text' };
import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { MarketData } from './market-data.js';
import { Monitor } from './monitor.js';
import {
  IS_WINDOWS, createAutostart, createSleepGuard, defaultDataDir, desktopNotify, openBrowser, phonePush, relaunchWithoutConsole,
} from './platform.js';
import { startServer } from './server.js';

export const VERSION = '6.0.0';

const args = process.argv.filter((a) => a.startsWith('--'));
const background = args.includes('--background');

const dataDir = defaultDataDir();
mkdirSync(dataDir, { recursive: true });
const log = createLogger(join(dataDir, 'monitor.log'));
process.on('uncaughtException', (err) => log(`Unexpected error: ${err?.stack?.split('\n')[0] ?? err}`));
process.on('unhandledRejection', (err) => log(`Unexpected error: ${err?.message ?? err}`));

const config = loadConfig(dataDir, log);
const host = process.env.HOST || config.host;
const port = Number(process.env.PORT || config.port);
const password = process.env.DASHBOARD_PASSWORD || '';
const localUrl = `http://localhost:${port}`;
// Server mode (cloud hosting): no desktop notifications, no keep-awake, no Quit button.
const serverMode = Boolean(password) || process.env.MACD_HEADLESS === '1';
// Quit and start-at-login are only offered when the dashboard is reachable from this computer alone.
const loopbackOnly = ['127.0.0.1', 'localhost', '::1'].includes(host);
const desktopControls = !serverMode && loopbackOnly;

/** Another copy already serving this port? Then just show its dashboard. */
async function alreadyRunning() {
  try {
    const res = await fetch(`${localUrl}/healthz`, { signal: AbortSignal.timeout(1500) });
    return res.ok && (await res.text()) === 'ok';
  } catch {
    return false;
  }
}

if (await alreadyRunning()) {
  if (!background) openBrowser(localUrl);
  process.exit(0);
}
if (relaunchWithoutConsole(args, log)) process.exit(0);

function notify(title, body) {
  if (config.notifications && !serverMode) desktopNotify(title, body);
  const topic = String(config.ntfy_topic || '').trim();
  if (topic) phonePush(topic, title, body, log);
}

const autostart = createAutostart();
const data = new MarketData({
  cacheDir: join(dataDir, 'cache'),
  requestsPerSecond: config.max_requests_per_second,
  seedUniverseTsv,
  seedSectorsTsv,
  seedNifty500Tsv,
  seedNseTsv,
  log,
});
const monitor = new Monitor({
  config,
  data,
  dataDir,
  notify,
  setAwake: serverMode ? async () => {} : createSleepGuard(log),
  log,
  appInfo: {
    version: VERSION,
    platform: process.platform,
    desktop: desktopControls,
    data_dir: desktopControls ? dataDir : null,
    autostart: () => (autostart.supported && desktopControls ? autostart.isOn() : null),
  },
});

try {
  startServer({
    host,
    port,
    html: dashboardHtml,
    snapshot: (universe, part) => monitor.snapshot(universe, part),
    password,
    desktop: !desktopControls ? {} : {
      quit() {
        log('Quit from the dashboard');
        setTimeout(() => process.exit(0), 300);
      },
      setAutostart: autostart.supported
        ? (on) => {
          const state = autostart.set(on);
          log(`Start with ${IS_WINDOWS ? 'Windows' : 'login'}: ${state ? 'on' : 'off'}`);
          monitor.publish();
          return state;
        }
        : undefined,
    },
  });
} catch (err) {
  log(`Could not start the dashboard on port ${port} (${err.message}). Is another copy running?`);
  if (!background) openBrowser(localUrl);
  process.exit(1);
}

log(`Dashboard: ${host === '0.0.0.0' ? `http://<this computer's address>:${port}` : localUrl}${password ? ' (password protected)' : ''}`);
if (!background && !serverMode) openBrowser(localUrl);
monitor.run();
