# Maintaining the monitor

Notes for whoever works on this code next: how the pieces fit, where the data comes
from, how a release is made, and what is known to be open. The trading rules
themselves are in [strategy.md](strategy.md).

## Map of the code

| File | Role |
| --- | --- |
| `src/main.js` | Entry point and `VERSION`. Reads environment variables, picks desktop or server mode, starts the monitor and the web server. |
| `src/monitor.js` | Scan loops: the full scan, the fast ("hot") rescans, and the separate low-priority NSE cycle. Builds the per-universe snapshots. |
| `src/analyzer.js` | Everything rule-based for one stock: exclusions, the four-timeframe confluence, bands, trade plan, score and tier. `screenDaily` settles cheap exclusions from daily bars alone. |
| `src/indicators.js` | EMA, MACD, ATR and the other maths. |
| `src/market-data.js` | Downloads and caches candles and stock lists, retries, and the 429 pause. |
| `src/rate-limiter.js` | One shared request budget (default 6/s) with two priorities. Low priority (NSE-only stocks) only gets slots the main scan leaves idle. |
| `src/universe.js` | The three lists (F&O, Nifty 500, NSE): loading, merging by symbol or ISIN, and which universes a stock belongs to. |
| `src/sector-map.js`, `src/sectors.js` | Each stock's sector, and the sector strength score and label. Information only: sectors never change a signal or an alert. |
| `src/alerts.js` | When a notification fires, how it is worded, and the alert log that stops repeats. |
| `src/server.js` | HTTP server: the dashboard, `/api/state?u=fno|n500|nse` (gzipped), `/healthz`, optional Basic auth. |
| `src/platform.js` | Data folder per OS, notifications, keep-awake, start-at-login, hiding the console on Windows. |
| `src/market-time.js` | NSE session times and holidays, in IST. |
| `src/config.js` | Defaults and loading of `config.json`. New default keys are merged into an existing file without touching the user's values. |
| `public/index.html` | The whole dashboard in one file: no build step and no framework. |

## Data sources

All free and without a login:

| What | Where | Refreshed |
| --- | --- | --- |
| Candles (1H, 4H, daily, weekly; 2D is built from daily) | Upstox public v3 historical and intraday candle API | Each scan |
| F&O list and lot sizes | NSE `fo_mktlots.csv` | Daily |
| Nifty 500 list | niftyindices.com CSV | Daily |
| Industry and sector of each stock | niftyindices.com Nifty Total Market list | Daily |
| All NSE equities (EQ series) | NSE `EQUITY_L.csv` | Daily |

Stocks are mapped to Upstox instrument keys by ISIN, falling back to the symbol. If a
list download fails, the app uses the last saved copy, then the copy bundled in
`data/`. Refresh the bundled copies before a release:

```bash
bun scripts/refresh-sectors.js
bun scripts/refresh-nifty500.js
bun scripts/refresh-nse.js
```

## Running a second copy safely

The installed app owns port 8765 and the default data folder. To try a change without
disturbing it, give the test copy its own port and data folder:

```bash
PORT=8770 MACD_DATA_DIR="$HOME/macd-test-data" bun src/main.js
```

Keep the number of copies small (see "Rate limiting" below).

## App identity

Every release keeps the same data folder name (`MACD Monitor`), port (8765) and
start-at-login entry. That is what lets a Windows user upgrade by quitting the app and
replacing `MACD Monitor.exe` in the same folder, with settings, alert history and
start-at-login carried over. Don't change these without a migration.

## Making a release

1. Bump `VERSION` in `src/main.js` and `version` in `package.json`, and add a
   `CHANGELOG.md` entry.
2. Refresh the bundled lists (above) if they are more than a few weeks old.
3. `bash scripts/build.sh`: runs the tests, then builds all four downloads into `dist/`.
   Make sure `dist/` is newer than your last source edit.
4. Commit and push to `main`. Never force-push: earlier versions stay in the history.
5. Create a GitHub Release tagged `vX.Y.Z` and attach the four files from `dist/`.
   The notes cover what's new, a downloads table, and upgrade steps (Windows: Quit app,
   replace the exe; macOS: run `./install-macos.sh` again).
6. Check that each uploaded file has the same size as the one in `dist/`.

`dist/` is not committed: the Windows build alone is over 100 MB unzipped.

## Known issues

- **Rate limiting when several copies share one connection.** Upstox answers `429 Too
  Many Requests` when too many requests arrive from the same IP address. Each copy of
  the app keeps itself to 6 requests a second, but four copies running side by side on
  one computer were limited repeatedly. One morning's history download stretched from
  about 1.5 minutes to about 28 minutes. On a 429 the app pauses all requests for 30
  seconds (`src/market-data.js`), so it recovers, but slowly. A single copy has not been
  seen to hit the limit. Run one copy per computer. Ideas if it comes back with one copy:
  - back off for longer after repeated 429s
  - spread the first NSE history download over more time
  - lower `max_requests_per_second` in `config.json`
- **CI.** `.github/workflows/test.yml` runs `bun test` on every push. Runs for this repo
  are currently blocked by a billing hold on the account, not by failing tests; all
  tests pass locally.
- **Windows-specific code** (notifications, keep-awake, start-at-login, hidden console)
  can't be tested by the cross-compiling build. Check it on a real Windows PC after
  changes there.
- **NSE sectors.** NSE publishes an industry for about 750 stocks. The rest of the NSE
  list shows as Unclassified, which is listed last and never ranked.
- **First start of the day with NSE on** downloads history for about 2,000 extra stocks
  in the background, which takes roughly 11 more minutes when the data source isn't
  rate-limiting. F&O and Nifty 500 are ready first. Set `nse_universe` to `false` on a
  slow computer.

## Ideas not yet built

- Phone alerts are supported through ntfy.sh (set `ntfy_topic` in `config.json`; anyone
  who knows the topic can read it). Telegram or another private channel is not built.
- A price-scaled version of the rupee "0 to −1" band.
- A hosted read-only demo.
