# Strategy

The monitor looks for positional setups where a fresh MACD crossover on the 1-hour chart
agrees with the trend on the 4-hour, 2-day and weekly charts. Everything below is
implemented in [src/analyzer.js](../src/analyzer.js); numbers in `code` are defaults from
[src/config.js](../src/config.js).

MACD is 12, 26, 9 on closing prices. A **green histogram** means the MACD line is above
its signal line; a **red histogram** means it is below.

## 1. Universe

Three stock lists, with exactly the same rules:

- **F&O**: every single-stock underlying in NSE's current F&O lot-size file (about 220
  stocks). If NSE can't be reached, the last saved list is used, then the list bundled
  in [data/fno-universe.tsv](../data/fno-universe.tsv).
- **Nifty 500**: the index constituents from niftyindices.com (`ind_nifty500list.csv`),
  joined to Upstox instrument keys by ISIN (then by symbol). Fallbacks: the last saved
  list, then [data/nifty500.tsv](../data/nifty500.tsv).

- **NSE**: every NSE-listed equity in the regular `EQ` series, from NSE's list of listed
  companies (`EQUITY_L.csv`), joined to Upstox instrument keys by ISIN (then by symbol).
  About 2,450 stocks. Fallbacks: the last saved list, then
  [data/nse-equities.tsv](../data/nse-equities.tsv). The `BE` and `BZ` series are left
  out: they trade for trade (no intraday squaring off), and none would pass the
  liquidity rule anyway. ETFs, SME stocks, bonds, REITs and InvITs are not in the list.
  `nse_universe: false` in config.json turns this universe off.

About 217 stocks are in both F&O and the Nifty 500, so about 500 are on the main scan. A
stock in several lists is fetched and analysed once and shows in each of their views.
Stocks outside F&O have no lot size, so their plan has no "risk per lot"; everything
else (exclusions, bands, plan, score, tiers, alerts) is identical. The same ₹25 Cr
liquidity rule applies, so on a typical day about a quarter of the Nifty 500 (its
smaller names) and most of the rest of NSE shows as Excluded.

### Scan cycles

- **Main scan** (F&O and Nifty 500): a full scan every `full_scan_seconds` (180) after
  the previous one, the fast list every `hot_scan_seconds` (45).
- **NSE cycle** (the ~1,950 NSE stocks in neither list): a scan every
  `nse_scan_seconds` (180) after the previous one. Its requests have low priority: they
  share the same 6-per-second limit but only take a slot when no main-scan request is
  waiting or running, so the main scan runs exactly as fast as without it.
- **Daily screen**: an NSE-cycle stock's daily bars arrive first. When they already
  settle an exclusion, the stock is done for the day (no hourly history, no rescans):
  too little clean history even with today's bar; illiquid (the median turnover uses
  completed days only, so today cannot change it); or a close so far below ₹50 that a
  full day's 20% price band can't lift it to ₹50 (stocks outside F&O always have a band).
  Such a stock is excluded by the full analysis too, with the same leading reasons; a
  test sweeps prices, volumes and history lengths to prove it. The screen is never used
  for F&O or Nifty 500 stocks.
- **Fast list quotas**: signals, then up to `hot_list_size` (40) F&O, `hot_list_size_n500`
  (20) Nifty 500 and `hot_list_size_nse` (10) NSE-cycle stocks closest to a signal.

## 2. Exclusions

A stock is skipped, on both sides, if any of these hold:

| Rule | Test |
| --- | --- |
| Penny stock | Price below ₹50 |
| Illiquid | Median daily traded value below ₹25 Cr over the last 20 sessions |
| Circuit-type move | A daily move of 9.5% or more, either way, in the last 10 sessions |
| News or irregular spike | In the last 10 sessions: a daily move more than 4.5% (and 3 standard deviations) away from Nifty's that day on 2.5× normal volume; or an opening gap more than 5% away from Nifty's; or a 2-day move more than 9% away from Nifty's |
| Whipsaw | 8 or more 1H MACD crossovers in the last 10 sessions |
| Too volatile | Daily ATR above 5% of price |

Moves are measured **relative to Nifty**, so a stock that simply rose with a market-wide
rally isn't mistaken for news.

Price data isn't adjusted for demergers. A one-day move below −35% or above +60% is
treated as a corporate action: only history after it is used, and the stock is skipped
until there is enough clean history for the weekly MACD.

## 3. Confluence

| | ▲ Bullish | ▼ Bearish |
| --- | --- | --- |
| 1 hour | MACD crosses **above** its signal line | MACD crosses **below** its signal line |
| 4 hour | Histogram green | Histogram red |
| 2 day | Histogram green | Histogram red |
| Weekly | Histogram green | Histogram red |

- **Fresh crossover:** the 1H cross happened within the last `7` hourly bars (about one
  session) and is still on the same side.
- **All four together:** all four conditions must hold at the same time. In live
  scanning they must also hold on **two consecutive scans** before an alert fires, so a
  condition that flickers on a still-forming candle doesn't count.
- **Candles:** 4H candles follow NSE sessions (09:15–13:15 and 13:15–15:30). 2-day
  candles pair consecutive trading days. The current week's candle counts while it is
  still forming.

### Bands

Each side is reported in six bands, by where the 1H MACD sat at the crossover:

| Band | ▲ Bullish | ▼ Bearish |
| --- | --- | --- |
| Rupees, tight | 0 to −1 (crossed below zero) | 0 to +1 (crossed above zero) |
| Rupees, wide | −10 to +10 | −10 to +10 |
| % of price | ±0.3%, ±0.5%, ±3%, ±5% | ±0.3%, ±0.5%, ±3%, ±5% |

The percentage bands use MACD ÷ closing price × 100 at the crossover candle. Across
6,500 recent 1H crossovers, MACD was typically 0.4% of the price: about 57% fall within
±0.5% and over 99% within ±3%. So ±0.3% and ±0.5% are selective, while ±3% and ±5% act
almost like "any crossover". The rupee bands favour low-priced stocks, because MACD
scales with price.

## 4. Trade plan

| | ▲ Bullish | ▼ Bearish |
| --- | --- | --- |
| Entry | Buy above a trigger 0.1% over the high of the last three 1H candles | Sell below a trigger 0.1% under the low of the last three 1H candles |
| Breakout / breakdown | If a 60-day or 52-week high is within one daily ATR above, the trigger moves just above it | If a 60-day or 52-week low is within one daily ATR below, the trigger moves just below it |
| Stop loss | Below the low of the 1H pullback the MACD crossed out of, less 0.1 ATR | Above the high of the 1H bounce the MACD crossed out of, plus 0.1 ATR |
| Minimum stop | 0.6 ATR from entry | 0.6 ATR from entry |
| Targets | Entry + 2R and + 3R | Entry − 2R and − 3R |

A stop wider than `3` daily ATRs makes the setup not tradeable.

**Setup types:**

- **Breakout / Breakdown:** closed beyond the prior 20-session high (or low), or the
  trigger was moved to a 60-day or 52-week level.
- **Continuation:** within 3% of the 20-session extreme, on the right side of the 20-day EMA.
- **Pullback:** on the right side of the 50-day EMA.
- **Pullback beyond the 50-DEMA:** everything else.

**Invalidation:**

- **Before entry:** the 1H MACD crosses back, or the trigger isn't hit within 2 sessions.
- **After entry:** an hourly close beyond the stop, or the 4H histogram flipping colour
  while price is on the wrong side of the entry.

## 5. Score and sizing

Score out of 100, mirrored for the bearish side:

| Component | Points | ▲ Bullish rewards | ▼ Bearish rewards |
| --- | --- | --- | --- |
| Volume | 20 | Today's volume pace and the 5-day average vs the 20-day average | same |
| Trend | 15 | Price above the 20, 50 and 200-day EMAs, 20 above 50 | Price below them, 20 below 50 |
| MACD quality | 20 | 4H, 2D, weekly histograms rising; weekly MACD above zero; weekly cross confirmed on a completed week | Histograms falling; weekly MACD below zero; weekly bearish cross confirmed |
| Relative strength | 15 | Beating Nifty over 20 and 60 sessions | Lagging Nifty |
| Room | 15 | Distance to the next 60-day or 52-week high, in R | Distance to the next low |
| Stop width | 15 | Stop between 0.6 and 1.8 daily ATR | same |

| Tier | Score | Risk per trade | Alerts |
| --- | --- | --- | --- |
| High conviction | 70+ (and volume at or above normal) | 1% of capital | Yes |
| Medium risk | 55–69 | 0.75% | Yes |
| Low risk | below 55, or stop wider than 3 ATR | 0.5% | Shown on the dashboard only |

## 6. Sectors (information only)

Sectors are context. **They do not affect signals, bands, exclusions, the stock score,
tiers, the tradeable rule or alerts.** A notification only gains the stock's sector at
the end of its text.

### Taxonomy

Each stock's NSE industry comes from niftyindices.com's Nifty Total Market list
(refreshed daily; `data/sectors.tsv` is the bundled copy of that list, and
`data/nifty500.tsv` carries the industry of every Nifty 500 member). That list is the
broadest NSE publishes by industry (about 750 stocks); an NSE stock outside it, and outside
the curated lists, is `Unclassified`. The sector is, in order:
a curated override for the stock (`SECTOR_OVERRIDES` in `src/sector-map.js`), else the
mapped NSE industry, else the industry name itself, else `Unclassified`. The curated
groups split NSE's broad Financial Services and Capital Goods industries (Private Banks,
PSU Banks, NBFC & Lenders, Insurance & Wealth, Defence, Renewables Equipment) and gather
the technology names into six sub-sectors: IT Services, Software & ER&D, Internet
Platforms, Fintech & Market Platforms, Electronics & EMS, and Telecom. Their union is the
**Technology** aggregate.

### Metrics

A sector's members are its stocks with enough history for MACD on all four timeframes;
excluded stocks still count (exclusion is about trade safety, their price action is
still evidence).

| Metric | Definition |
| --- | --- |
| Breadth 1H / 4H / 2D / W | % of members with a green MACD histogram on that timeframe |
| Above 20 / 50 EMA | % of members whose close is above their 20- / 50-day EMA |
| 1D, 5D, 20D | median return of the members, % |
| RS 5D, RS 20D | median of each member's return minus the Nifty 50's, percentage points |
| Signals, coming, aligned | members at each status, per side |
| Leaders, laggards | the members with the highest and lowest 5-day RS (up to 3 each) |

### Score and label

```
clamp(x) = min(100, max(0, x))
long  = 0.4 × mean(breadth 2D, breadth W) + 0.3 × above50 + 0.3 × clamp(50 + 10 × RS 20D)
short = 0.4 × mean(breadth 1H, breadth 4H) + 0.3 × above20 + 0.3 × clamp(50 + 20 × RS 5D)
score = round((long + short) / 2)      // 0..100, 50 is neutral
```

| Label | Rule | Meaning |
| --- | --- | --- |
| Leading | long ≥ 50 and short ≥ 50 | Strong trend and strong right now |
| Improving | long < 50 and short ≥ 50 | Weak trend, turning up now |
| Weakening | long ≥ 50 and short < 50 | Strong trend, losing steam now |
| Lagging | long < 50 and short < 50 | Weak trend and weak now |

Each universe has its own board: F&O sectors are computed over F&O members only, Nifty
500 sectors over Nifty 500 members only, NSE sectors over NSE members, with the same
taxonomy and formulas. A stock in several lists counts in each. A notification uses the
board of the stock's smallest list: F&O, else Nifty 500, else NSE.

On the NSE board, stocks the daily screen settled (penny, illiquid, too new) have no
timeframe data and so do not count; the other excluded stocks do, as everywhere. This
keeps over a thousand untradeable micro-caps from swamping the sector readings.
`Unclassified` is shown as its own group, listed last, never ranked or labelled.

A sector with fewer than 3 members gets no label ("Too few stocks") and ranks after the
labelled ones. Ranking is by score, then RS 20D, then name. Each sector is shown next to
its NSE sector index (returns and MACD colour on the four timeframes) where one exists;
indices are not part of the score.

## Statuses on the dashboard

| Status | Meaning |
| --- | --- |
| Live signal | All conditions met and the crossover is inside this band |
| Coming up | 4H, 2D and weekly agree; the 1H MACD is inside the band and closing in on its signal line |
| 1H cross outside band | All conditions met, but the crossover happened outside this band |
| Aligned | 4H, 2D and weekly agree and the 1H is already on the same side, but the crossover isn't fresh |
| Aligned, 1H on the other side | 4H, 2D and weekly agree; the 1H hasn't crossed yet |
| Not aligned | The higher timeframes don't agree |
| Excluded | Failed a Step 2 rule (the reason is shown) |

Sector labels (Sectors and Tech views, sector chips): **Leading**, **Improving**,
**Weakening**, **Lagging** or "Too few stocks"; see section 6. A signal card says
"with the sector" when a bullish trade sits in a Leading or Improving sector (or a
bearish one in a Weakening or Lagging sector) and "against the sector" otherwise.
