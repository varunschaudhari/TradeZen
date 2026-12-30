# Intraday Breakout Replay — Pre-Registration

_Written 2026-12-30, before any price in this study was downloaded. Nothing here changes after
results exist._

## Question

Does any of four simple changes make the live opening-range-breakout (ORB) rule profitable
after costs on past 5-minute prices?

**Known contamination:** the ideas came from 30 live ORB trades (Aug–Dec 2026), which overlap
this period. A pass therefore earns a paper trial, not real money.

## Data

- Current NIFTY50 + NEXT50 symbols (`python-service/app/services/universe.py`), Yahoo 5-minute
  bars, about 60 sessions (the most that is free), up to 2026-12-29. Daily bars for ATR and turnover.
- Survivorship: index membership is today's. Small over three months, but it is there.

## Rules (fixed)

Decisions, levels, sizing, exits and costs come from the live code (`orbScanner.js`,
`tradingCosts.js`): 60-minute range, 0.1% buffer, right side of VWAP, relative volume ≥ 3.0
against the 4 prior sessions, signals on closed bars from 10:15 to 13:55, one trade per
stock/direction/day, stop too tight for costs rejected, target widened to the cost floor,
target already passed skipped, no LONG when Nifty's prior close is below its 20-EMA,
square-off at the 15:10 bar.

- **Fill:** open of the next bar (live books the signal bar's close; a real order can't get it).
- **Not replayable:** the live-quote "faded" check, the earnings filter, scan outages.

| ID | Change to the live rule |
|---|---|
| **B** | None (baseline) |
| **V1** | Enter only if the target is at least as far from entry as the stop |
| **V2** | Stop at the middle of the opening range |
| **V3** | No target: hold to the stop or square-off |
| **V4** | Existing time stop: at 13:30, exit if held ≥ 60 min and < 25% of the way to target |

## Pass mark (all must hold, on all ~100 stocks)

1. Net P&L per trade > 0 in the first half **and** the second half of the sessions
2. Profit factor ≥ 1.3
3. Better net P&L per trade than B
4. t-stat ≥ 2.24, computed on **daily** totals because same-day trades move together (5% level
   split across four variants)
5. At least 100 trades

Reported but not used for passing: the daily top 25 by the live shortlist score, long against
short, and the share of gross profit taken by costs. No combinations or other thresholds are tried.
