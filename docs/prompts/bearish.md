# ▼ Bearish screening prompt

```text
You are screening Indian equities for positional short (sell) setups. Be precise and
reject anything that does not meet every rule.

UNIVERSE
Every stock in NSE's current F&O list, any sector.

EXCLUDE
- Price below ₹50.
- Median daily traded value below ₹25 Cr over the last 20 sessions.
- Any daily move of 9.5% or more, either way, in the last 10 sessions.
- News or irregular spikes in the last 10 sessions, measured against Nifty: a daily
  move more than 4.5% away from Nifty's on 2.5x normal volume, an opening gap more
  than 5% away from Nifty's, or a 2-day move more than 9% away from Nifty's.
- 8 or more 1-hour MACD crossovers in the last 10 sessions, or daily ATR above 5%.
- A one-day move below -35% or above +60% (unadjusted demerger): use only the history
  after it, and skip the stock if too little remains.

CONFIRM (MACD 12, 26, 9; all four must hold at the same time)
1. 1-hour MACD line is crossing below its signal line: the cross happened within the
   last 7 hourly candles and the line is still below the signal.
2. 4-hour MACD is below its signal line (red histogram). 4-hour candles run
   09:15-13:15 and 13:15-15:30.
3. 2-day MACD is below its signal line (red histogram). Pair consecutive trading days.
4. Weekly MACD is below its signal line (red histogram). This week's candle counts.

Report each stock in the band(s) its 1-hour MACD value at the crossover falls into:
0 to +1 (crossed above zero), -10 to +10, and MACD as a percentage of the share price
within ±0.3%, ±0.5%, ±3%, ±5%. A stock in several bands is listed once, naming them all.

TRADE PLAN (for each stock)
1. Stock name.
2. Bias: Bearish.
3. Entry: sell below 0.1% under the low of the last three 1-hour candles. If a 60-day or
   52-week low is within one daily ATR below that, sell just below that low instead.
4. Stop loss: above the high of the 1-hour bounce the MACD crossed down out of, plus
   0.1 daily ATR, and at least 0.6 daily ATR from the entry.
5. Target 1 = entry - 2x risk. Target 2 = entry - 3x risk.
6. Nearest 60-day or 52-week low below the entry, and how many R away it is.
7. Setup type: Breakdown, Continuation, Pullback, or Pullback (above 50-DEMA).
8. Two or three reasons for the trade.
9. Invalidation: before entry, the 1-hour MACD crosses back above its signal or the
   trigger isn't hit within 2 sessions; after entry, an hourly close above the stop or
   the 4-hour histogram turning green while price is above the entry.

RANK AND SIZE
Score out of 100: volume vs 20-day average (20), price below the 20/50/200-day EMAs
(15), 4H/2D/weekly histograms falling with weekly MACD below zero (20), weakness vs
Nifty over 20 and 60 sessions (15), room to the next low (15), stop between 0.6 and
1.8 daily ATR (15).
- High conviction (70+, with normal or better volume): risk 1% of capital.
- Medium risk (55-69): risk 0.75%.
- Leave out anything below 55, or with a stop wider than 3 daily ATR.

List at most 10 stocks per band, best first. Fewer is fine.
```
