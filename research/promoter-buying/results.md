# Promoter-buying study — results

Rules: [PREREG.md](PREREG.md).

## Data

- 2736 trading days, 3742 EQ symbols (incl. later-delisted).
- Corporate actions applied: 818 splits/bonuses, 15194 dividends; 1310 unexplained >25% stock-days treated as bad data.

## Event funnel

| Step | Count |
|---|---|
| rawDisclosures | 337,777 |
| promoterMarketBuys | 30,235 |
| symbolDays | 19,610 |
| valueAtLeast10L | 13,680 |
| afterDedup | 5,403 |
| matchedToPrices | 5,146 |
| eligibleAtEntry | 2,539 |
| droppedBadData | 9 |
| final | 2,530 |

## Net excess return over 60 trading days (vs same-liquidity stocks, after costs)

| Window | Events | Mean net | Median net | Win rate | Mean gross excess |
|---|---|---|---|---|---|
| A 2016-01-01 → 2020-12-31 | 1231 | **+1.71%** | -0.60% | 48.3% | +2.34% |
| B 2021-01-01 → 2026-04-30 | 1298 | **+0.14%** | -2.76% | 43.2% | +0.81% |
| Recent 2025-05-01 → 2026-04-30 | 267 | **-0.16%** | -3.60% | 38.2% | +0.51% |

Full period mean net: **+0.90%**, 90% month-block bootstrap interval **+0.19% … +1.62%**.

Dose-response (full period, mean net by event ₹ value tercile): small +1.29%, mid +0.75%, large +0.67%

### For information

20-day horizon:

| Window | Events | Mean net | Median net | Win rate |
|---|---|---|---|---|
| A | 1231 | +0.31% | -0.27% | 49.1% |
| B | 1298 | +0.13% | -1.35% | 43.4% |
| Recent | 267 | -0.40% | -2.00% | 41.2% |

By liquidity quintile (60-day, full period; Q1 = most liquid):

| Quintile | Events | Mean net | Median net | Win rate |
|---|---|---|---|---|
| Q1 | 377 | +1.11% | -0.53% | 48.3% |
| Q2 | 449 | -1.45% | -3.51% | 41.2% |
| Q3 | 561 | +1.69% | -1.24% | 48.5% |
| Q4 | 567 | +0.83% | -2.54% | 44.4% |
| Q5 | 575 | +1.91% | -1.11% | 46.1% |

## Pass mark

- ✅ 1. enough events
- ❌ 2. mean net > 0 in A, B, Recent
- ✅ 3. full-period 90% CI excludes 0
- ❌ 4. large buys ≥ small buys

## Verdict: **REJECTED**
