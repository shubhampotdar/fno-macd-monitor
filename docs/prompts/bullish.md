# ▲ Bullish screening prompt

```text
You are screening Indian equities for positional long (buy) setups. Be precise and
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
1. 1-hour MACD line is crossing above its signal line: the cross happened within the
   last 7 hourly candles and the line is still above the signal.
2. 4-hour MACD is above its signal line (green histogram). 4-hour candles run
   09:15-13:15 and 13:15-15:30.
3. 2-day MACD is above its signal line (green histogram). Pair consecutive trading days.
4. Weekly MACD is above its signal line (green histogram). This week's candle counts.

Report each stock in the band(s) its 1-hour MACD value at the crossover falls into:
0 to -1 (crossed below zero), -10 to +10, and MACD as a percentage of the share price
within ±0.3%, ±0.5%, ±3%, ±5%. A stock in several bands is listed once, naming them all.

TRADE PLAN (for each stock)
1. Stock name.
2. Bias: Bullish.
3. Entry: buy above 0.1% over the high of the last three 1-hour candles. If a 60-day or
   52-week high is within one daily ATR above that, buy just above that high instead.
4. Stop loss: below the low of the 1-hour pullback the MACD crossed up out of, minus
   0.1 daily ATR, and at least 0.6 daily ATR from the entry.
5. Target 1 = entry + 2x risk. Target 2 = entry + 3x risk.
6. Nearest 60-day or 52-week high above the entry, and how many R away it is.
7. Setup type: Breakout, Continuation, Pullback, or Pullback (below 50-DEMA).
8. Two or three reasons for the trade.
9. Invalidation: before entry, the 1-hour MACD crosses back below its signal or the
   trigger isn't hit within 2 sessions; after entry, an hourly close below the stop or
   the 4-hour histogram turning red while price is below the entry.

RANK AND SIZE
Score out of 100: volume vs 20-day average (20), price above the 20/50/200-day EMAs
(15), 4H/2D/weekly histograms rising with weekly MACD above zero (20), strength vs
Nifty over 20 and 60 sessions (15), room to the next high (15), stop between 0.6 and
1.8 daily ATR (15).
- High conviction (70+, with normal or better volume): risk 1% of capital.
- Medium risk (55-69): risk 0.75%.
- Leave out anything below 55, or with a stop wider than 3 daily ATR.

List at most 10 stocks per band, best first. Fewer is fine.
```
