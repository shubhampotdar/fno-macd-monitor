# F&O MACD Monitor

A live scanner for India's NSE stocks. Every few minutes during market hours it checks
three stock lists, the ~220 **F&O** stocks, the **Nifty 500** and **every NSE equity**
(about 2,450), for a **fresh 1-hour MACD crossover that agrees with the 4-hour, 2-day and
weekly MACD**, filters out stocks that aren't safe to trade, builds a trade plan for each
hit, and alerts you on your desktop the moment one appears. Each list has its own tab
with the full dashboard; the rules are the same for all three.

It tracks both directions: **▲ Bullish** (buy) and **▼ Bearish** (sell / short) setups,
and shows which **sectors** are strongest right now, with a closer look at technology.

![The NSE view, bullish side: F&O / Nifty 500 / NSE switch, sector pulse, band tabs, signal cards with each stock's sector and F&O / N500 chips](docs/images/dashboard-bull.png)

## What it does

- **Scans every F&O and Nifty 500 stock** (about 500; a stock in both lists is scanned
  once) with 1-hour candles that include the bar still forming, so a crossover shows up
  within a few minutes of happening.
- **And the rest of NSE**: the ~1,950 NSE equities outside both lists run on their own
  slower cycle that only uses spare request capacity, so F&O and Nifty 500 scanning is
  exactly as fast as before. Stocks their daily data already excludes (penny, illiquid)
  are settled once a day without downloading hourly history.
- **Three universes, one switch**: **F&O | Nifty 500 | NSE** at the top of the
  dashboard. Each has its own Signals, Sectors and Tech views; chips mark stocks that
  are also in a smaller list (`F&O`, `N500`).
- **Checks four timeframes at once**: 1H, 4H, 2-day and weekly MACD (12, 26, 9).
- **Excludes risky stocks first**: penny stocks, illiquid stocks, circuit-type moves,
  news-driven spikes (measured against Nifty, so market-wide rallies don't count),
  whipsaw and high volatility.
- **Writes a trade plan**: entry trigger, structure-based stop loss, targets at
  2× and 3× the risk, setup type, and a score out of 100 with a sizing tier.
- **Alerts only on tradeable setups**: High conviction or Medium risk with a workable
  stop, and only after the setup holds on two scans in a row. A stock in several lists
  alerts once; a stock outside F&O is tagged `[Nifty 500]`, or `[NSE]` when it is in
  neither list.
- **Groups results by MACD band**: where the 1H MACD sat at the crossover, either in
  rupees (0 to −1, −10 to +10) or as a percentage of the share price (±0.3%, ±0.5%,
  ±3%, ±5%). Each band has its own tab and its own alerts.
- **Tracks sectors**: every stock belongs to one of 27 sectors; each sector gets a live
  strength score and a label (Leading, Improving, Weakening, Lagging) from MACD breadth,
  moving averages and returns against the Nifty, next to its NSE sector index. A Tech
  view breaks technology into six sub-sectors.
- **Runs anywhere**: one codebase builds a Windows app, a macOS login item, a Linux
  binary and a password-protected cloud dashboard.

The full rule set is in [docs/strategy.md](docs/strategy.md).

| NSE sectors, strongest first (Unclassified last, unranked) | F&O technology and its six sub-sectors |
| --- | --- |
| ![Sectors view](docs/images/dashboard-sectors.png) | ![Tech view](docs/images/dashboard-tech.png) |

![Nifty 500 view, bearish side: weakest sectors first, F&O chips on stocks that also trade in F&O, tags on alerts outside F&O](docs/images/dashboard-bear.png)

## Sectors and the tech focus

Each stock's sector comes from NSE's industry classification (the Nifty Total Market
list on niftyindices.com, downloaded once a day, with bundled copies in
`data/sectors.tsv` and `data/nifty500.tsv` as a fallback). NSE's broadest groups are split the way traders
rotate between them: Private Banks, PSU Banks, NBFC & Lenders, Insurance & Wealth,
Defence, Renewables Equipment, and so on, 27 sectors in all.

Technology is six sub-sectors: IT Services, Software & ER&D, Internet Platforms,
Fintech & Market Platforms, Electronics & EMS and Telecom. They appear as ordinary
sectors everywhere, and the Tech view adds their combined reading, the tech setups on
both sides, and a 20-day leaderboard against the Nifty.

Each universe has its own sector board: the F&O view scores sectors over F&O stocks
only, the Nifty 500 view over Nifty 500 stocks only, the NSE view over every NSE stock
that gets the full analysis (same sectors, same formulas). NSE classifies about 750
stocks by industry (the Nifty Total Market list); the remaining NSE stocks, mostly
small and illiquid, show as **Unclassified**, a group of its own that is listed last
and never ranked.

A sector's score (0–100, 50 is neutral) blends a trend half (2-day and weekly MACD
breadth, share of stocks above the 50-day EMA, 20-day return vs Nifty) and a right-now
half (1H and 4H breadth, above the 20-day EMA, 5-day return vs Nifty). Strong on both
is **Leading**, weak on both **Lagging**; **Improving** and **Weakening** are the turns.

**Sectors never change signals.** The signal rules, bands, exclusions, stock score and
alerts are exactly the same as without them. A notification just ends with the
stock's sector, e.g. `· IT Services (Leading)`, and signal cards say whether a trade is
with or against its sector. When NSE adds new F&O stocks or rebalances the Nifty 500, run
`bun scripts/refresh-sectors.js`, `bun scripts/refresh-nifty500.js` and
`bun scripts/refresh-nse.js` to refresh the bundled lists (the app downloads fresh ones
every day anyway).

## How it works

```mermaid
flowchart LR
  NSE[NSE F&O and equity lists] --> Data
  NI[niftyindices.com<br/>Nifty 500 and industry lists] --> Data
  Upstox[Upstox candle API] --> Data[MarketData<br/>two-priority rate limit,<br/>retries, daily cache]
  Data --> Monitor[Monitor<br/>F&O + Nifty 500, each stock once<br/>full scan every 3 min<br/>hot list every 45 s]
  Data --> NseCycle[NSE cycle, low priority<br/>other NSE stocks<br/>daily screen, then every 3 min]
  Monitor --> Analyzer[Analyzer<br/>exclusions, 4-timeframe MACD,<br/>bands, trade plan, score]
  NseCycle --> Analyzer
  Analyzer --> Alerts[AlertBook<br/>two-scan rule, grouping,<br/>no repeats]
  Alerts --> Notify[Desktop / phone<br/>notifications]
  Monitor --> Sectors[Sectors<br/>one board per universe]
  Sectors --> Server[HTTP server] --> Dashboard[Dashboard<br/>F&O / Nifty 500 / NSE<br/>Signals / Sectors / Tech]
```

- **History** (3 years daily, 6 months hourly) is downloaded once per trading day and
  cached, so restarts take seconds. The first start of the day takes about five minutes
  for the ~500 F&O and Nifty 500 stocks at the polite request rate; the other NSE stocks
  follow in the background (about 11 minutes on a first start), and a stock their daily bars already exclude
  never downloads hourly bars.
- **Priorities**: every request shares one rate limit (6 per second). F&O and Nifty 500
  requests always go first; the NSE cycle only gets the slots they leave idle, between
  their scans.
- **Live bars** come from Upstox's public intraday endpoint, which includes the hourly
  candle still forming. No broker login or API key is needed.
- **The analyzer is pure**: price history in, statuses and plans out, no network and
  no clock unless one is passed in. That is what makes it testable.

## Install

Download the zip for your platform from the [Releases](../../releases) page.

### Windows

1. Unzip and double-click **MACD Monitor.exe**. The dashboard opens in your browser.
2. Windows shows "Windows protected your PC" the first time because the app isn't
   code-signed: click **More info → Run anyway**.
3. Tick **Start automatically when Windows starts** at the bottom of the dashboard.

It keeps the PC awake during market hours and shows a Windows notification for each
alert. Data and the log live in `%LOCALAPPDATA%\MACD Monitor`.

### macOS

```bash
unzip MACD-Monitor-6.0.0-macos-arm64.zip -d macd-monitor && cd macd-monitor
```

```bash
./install-macos.sh
```

This installs a login item that starts the monitor in the background, restarts it if it
stops, and serves the dashboard at <http://localhost:8765>. Use the `x64` zip on Intel
Macs. Remove it with `./uninstall-macos.sh`.

### Linux

```bash
tar -xzf MACD-Monitor-6.0.0-linux-x64.tar.gz && ./macd-monitor
```

Notifications use `notify-send`.

### Cloud (always on, any device)

The same app runs as a password-protected web dashboard. With Docker:

```bash
docker build -f deploy/Dockerfile -t macd-monitor .
```

```bash
docker run -p 8080:8080 -e DASHBOARD_PASSWORD=change-me macd-monitor
```

[deploy/fly.toml](deploy/fly.toml) has a ready-made Fly.io setup. In server mode the app
has no desktop notifications; set `ntfy_topic` in the config for phone push instead.

## Run from source

Requires [Bun](https://bun.sh) 1.1 or newer. There are no npm dependencies.

```bash
bun src/main.js
```

```bash
bun test
```

## Configuration

On first run the app writes `config.json` to its data folder with the defaults from
[src/config.js](src/config.js). Edit it and restart.

| Key | Default | Meaning |
| --- | --- | --- |
| `host`, `port` | `127.0.0.1`, `8765` | Dashboard address. Use `0.0.0.0` to open it from other devices on your network. |
| `full_scan_seconds` | `180` | Pause between full scans of every F&O and Nifty 500 stock (a full scan of ~500 stocks itself takes about 1.5 minutes). |
| `hot_scan_seconds` | `45` | How often signals and near-signals are rescanned. |
| `hot_list_size` | `40` | F&O stocks closest to a signal that get the fast rescans. |
| `hot_list_size_n500` | `20` | Nifty 500 stocks outside F&O that also get them, on top of the F&O ones. |
| `hot_list_size_nse` | `10` | NSE stocks outside both lists that also get them. |
| `nse_universe` | `true` | The NSE tab: every NSE equity. Set to `false` on a slow PC; the app then works exactly like 5.0 (F&O and Nifty 500 only). |
| `nse_scan_seconds` | `180` | Pause between scans of the NSE stocks outside F&O and the Nifty 500. |
| `cross_window_bars` | `7` | How many hourly bars a 1H crossover stays "fresh" (about one session). |
| `max_stop_atr` | `3` | A structural stop wider than this many daily ATRs is not tradeable. |
| `pco_bands`, `nco_bands` | see source | The bullish and bearish MACD bands. |
| `notifications` | `true` | Desktop notifications. |
| `ntfy_topic` | `""` | Optional phone push via [ntfy.sh](https://ntfy.sh). Anyone who knows the topic can read it. |

Environment variables: `MACD_DATA_DIR` (data folder), `HOST`, `PORT`, and
`DASHBOARD_PASSWORD` (requires a password and switches to server mode).

## Project structure

```
src/
  main.js          entry point: config, single instance, wiring
  monitor.js       daily history load, scan loop, hot list, dashboard snapshot
  universe.js      the F&O, Nifty 500 and NSE lists: merging, membership, counts
  analyzer.js      the strategy: exclusions, MACD confluence, bands, plan, score
  sectors.js       sector strength: breadth, returns vs Nifty, score and label
  sector-map.js    the 27 sectors: NSE industry mapping, curated overrides, sector indices
  alerts.js        alert rules: two-scan confirmation, grouping, no repeats
  indicators.js    EMA, MACD, ATR and per-timeframe MACD state
  market-data.js   F&O, Nifty 500, NSE and industry lists and Upstox candles, with rate limiting and cache
  rate-limiter.js  one request rate shared by a high (F&O, Nifty 500) and a low (NSE cycle) priority
  market-time.js   NSE session clock in IST
  server.js        HTTP server for the dashboard and its API
  platform.js      notifications, keep-awake, start-at-login, data folder
  config.js        defaults and config.json loading
  logger.js        rotating log file
public/index.html  the dashboard (single page, no build step)
data/              bundled F&O, Nifty 500, NSE equity and sector lists, used if NSE or niftyindices.com can't be reached
scripts/           release build, macOS install, refresh-sectors.js, refresh-nifty500.js and refresh-nse.js (regenerate data/)
deploy/            Dockerfile and Fly.io config
test/              unit tests with synthetic market data
docs/              strategy, maintainer notes, screening prompts, screenshots
```

## Testing

`bun test` runs the suite offline in under a second, on generated price data:

- **Indicators**: EMA seeding, MACD and ATR on known inputs.
- **Strategy**: each exclusion rule, trade-plan geometry (stops on the correct side,
  targets at 2R and 3R), nested bands, and the tradeable rule.
- **Mirror test**: flipping a price chart upside down negates every MACD value, so
  the bearish reading of a flipped chart must match the bullish reading of the
  original. The test sweeps 128 charts and checks crossover times, band statuses and
  distances on both sides.
- **Alerts**: the two-scan rule, flicker reset, grouping, quiet weak setups, no
  repeats, fading, and restart recovery.
- **Market clock and data parsing**: NSE hours in IST regardless of the computer's
  time zone, and Upstox/NSE/niftyindices parsing.
- **Sector map**: every bundled F&O stock maps to a curated sector, spot checks, the
  35 tech names, fallbacks for unknown stocks, and the 17 sector index keys.
- **Sector strength**: breadth and medians, the score and its four labels, clamping,
  ranking and tie-breaks, the Technology aggregate, and index readings.
- **Sector annotation**: notifications end with the sector, and are unchanged without one.
- **Universes**: merging the two lists without duplicates (including renamed symbols,
  matched by ISIN), Nifty 500 parsing and instrument mapping, every bundled Nifty 500
  stock mapped to a curated sector, one sector board per universe, the hot list's
  per-universe quotas, `[Nifty 500]` alert tags, one alert for a stock in both lists,
  v4 alert logs loading unchanged, and the dashboard's hash routing (`#bear-wide`,
  `#n500/sectors/…`, `#nse/tech`), tested straight from `public/index.html`.
- **NSE universe**: parsing NSE's equity list (EQ series only) and mapping it to Upstox
  keys, the three-way merge without duplicates, the daily screen proven against the
  full analysis over a sweep of prices, volumes and history lengths (a screened stock is
  always excluded, with the same leading reasons, and no eligible stock is ever
  screened out), a screened stock costing one request, the rate limiter never letting
  NSE requests into a running F&O or Nifty 500 scan, the NSE fast-scan quota, compact
  dashboard rows, `[NSE]` alert tags, 5.0 alert logs loading without re-alerting, and the
  app with `nse_universe: false` loading and reporting exactly the 5.0 lists.

## Building releases

```bash
bash scripts/build.sh
```

This runs the tests, then cross-compiles standalone apps for Windows, macOS (Apple
Silicon and Intel) and Linux into `dist/`. Attach those zips to a GitHub Release; they
are too large to commit. The full release checklist, data sources and known issues are
in [docs/maintaining.md](docs/maintaining.md).

## Data and limits

- **Data source:** prices come from Upstox's public historical-candle API, about one
  minute behind the exchange. Tick-by-tick data would need a logged-in broker API.
- **Band units:** the rupee bands favour low-priced stocks, because MACD scales with
  price. The percentage bands treat every price level the same.
- **Unsigned builds:** the apps aren't code-signed, so Windows and macOS warn on
  first run.

## Disclaimer

This is a rule-based scanner built for research and learning. It is not investment
advice. Check every setup on your own charts before placing an order.

## License

[MIT](LICENSE)
