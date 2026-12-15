# Changelog

## 4.0.0 — 2026-12-13

- **Sector tracking.** Every F&O stock belongs to one of 27 sectors, from NSE's industry
  list (niftyindices.com, refreshed daily, with a bundled copy in `data/sectors.tsv`)
  plus curated groups: Private Banks, PSU Banks, NBFC & Lenders, Insurance & Wealth,
  Defence, Renewables Equipment and more. Each sector gets a live 0–100 strength score
  and a label (Leading, Improving, Weakening, Lagging) from MACD breadth on four
  timeframes, the share of stocks above their 20/50-day EMAs, and returns against the
  Nifty. Its NSE sector index is shown alongside (17 indices).
- **Tech focus.** Technology is split into six sub-sectors (IT Services, Software &
  ER&D, Internet Platforms, Fintech & Market Platforms, Electronics & EMS, Telecom). A
  new Tech view shows their combined strength, the tech setups on both sides, and a
  20-day leaderboard against the Nifty.
- **Sector on every stock**: on signal cards (with "with / against the sector"), in
  every table, as a filter and in search, and at the end of single-stock notifications,
  e.g. `· IT Services (Leading)`. Sectors never change signals, scores or alerts.
- **Dashboard redesign.** Three views (Signals, Sectors, Tech) with links that work
  (`#sectors/IT%20Services`, `#tech`; old `#bear-wide` links still open). A sector pulse
  strip; shorter band tabs on one row with a one-line explanation of each band; a "How
  to read this page" legend; clickable summary tiles that filter the stock table; a
  sortable All F&O stocks table with sector filter, 5-day return and "Showing N of M";
  today's alerts from every band of the side; a coloured freshness indicator and "Data
  as of" time after the close; a compact header and one-row tiles on phones.
- **No external fonts.** The dashboard uses system fonts and makes no request outside
  the app (it used to load Google Fonts).
- **Fixed:** during the first scan of the day the dashboard kept showing the last
  history-loading count; it now says the first scan is running.

## 3.0.0 — 2026-12-09

- **Single codebase.** The Mac and Windows versions were two separate programs (Ruby
  and JavaScript) kept in step by parity tests. They are now one modular JavaScript
  codebase that builds for Windows, macOS, Linux and Docker.
- **Unit tests** with synthetic market data, including a mirror test that checks the
  bearish logic against the bullish logic.
- **Fixed:** alert times on the dashboard showed UTC instead of IST.
- **Fixed:** the "near miss" fast-scan list only considered bullish setups.
- **New:** a red banner when scanning stalls during market hours.
- **New:** dashboard links can open a side and band directly, e.g. `#bear-wide`.
- **New:** the log file rotates at 5 MB instead of growing forever.
- **New:** password protection and server mode for cloud hosting.
- **New:** macOS keeps the computer awake only during market hours, not all day.
- **New:** macOS install and uninstall scripts for the compiled app.

## 2.0.0 — 2026-11-13

- **▼ Bearish setups:** the mirror image of the bullish rules: 1H MACD crossing below
  its signal line with 4H, 2D and weekly histograms red. Sell-below entries, stops
  above the 1H bounce high, targets 2R and 3R lower.
- The dashboard gets two parent tabs, ▲ Bullish and ▼ Bearish, each with its own
  band tabs, counts and alerts.

## 1.3.0 — 2026-11-13

- Percentage bands **±0.3%** and **±0.5%** of the share price.

## 1.2.0 — 2026-11-13

- Percentage bands **±3%** and **±5%**, measuring MACD as a percentage of the share
  price.

## 1.1.0 — 2026-11-12

- Second MACD band **−10 to +10** alongside 0 to −1, each with its own tab and alerts.
- A stock that hits several bands at once gets one notification naming all of them.

## 1.0.0 — 2026-11-11

- Live scanner for all NSE F&O stocks with a browser dashboard and Mac notifications.
- 1H MACD crossover below zero (0 to −1) confirmed by 4H, 2D and weekly MACD.
- All four conditions must hold on two consecutive scans before alerting.
- Alerts only for High conviction or Medium risk setups with a workable stop.
- Exclusions measured against Nifty; demerger-adjusted history.
- Windows app with toast notifications, keep-awake and start-at-login.
