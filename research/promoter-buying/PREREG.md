# Promoter-Buying Study — Pre-Registration

_Written 2026-10-06, after checking only data availability and formats (no prices or returns
downloaded or computed). Nothing here changes after results exist. Read with
[EDGE-FINDINGS.md](../../EDGE-FINDINGS.md); the same honesty bar applies._

## Question

When a company's **promoters buy its shares in the open market**, does the stock beat
similar-sized stocks over the next ~3 months, **after costs**, consistently across time?

Why this, and not more price signals: insiders buying with their own money is one of the
best-documented anomalies, it uses information that price charts don't contain, and it trades
rarely (low cost). Prior expectation: **uncertain, leaning sceptical.** It is widely known, and
in India promoter buying is also used to support share prices.

## Data (all free, NSE)

| What | Source | Coverage found |
|---|---|---|
| Insider disclosures (SEBI PIT Reg 7) | `nseindia.com/api/corporates-pit` | Jan 2016 → **2 May 2026** (the feed returns nothing after that) |
| Prices, traded value | Daily CM bhavcopy (old format to 5 Jul 2024, UDiFF from 8 Jul 2024) | Every listed stock each day, **including later-delisted ones** → no survivorship bias |
| Splits, bonuses, dividends | `nseindia.com/api/corporates-corporateActions` | 2016 → 2026 |

Previous close in the bhavcopy is **not** adjusted (checked: TATASTEEL 1:10 split, 28 Jul 2022:
close 100.35 vs prev-close 959.4), so returns are built as below.

## Daily total return

Series EQ only. On each stock-day: `r = (close × F + D) / prevClose − 1`, where on an ex-date
`F` = shares after ÷ before (split from ₹X to ₹Y face value → X/Y; bonus a:b → (a+b)/b) and
`D` = dividend per share; otherwise F = 1, D = 0. A stock-day with |r| > 25% that isn't
explained by a parsed corporate action is treated as **bad data**: any event whose holding
window contains one is dropped, and that stock-day is excluded from the benchmark. The number
dropped is reported.

## Events

- Disclosure rows with: person category containing "promoter" (case-insensitive), transaction
  type "Buy", mode containing "market purchase", security type containing "equity".
- One event per symbol per broadcast date; **value** = sum of the disclosed ₹ value.
- Kept only if value ≥ **₹10 lakh**, and if the symbol had no kept event in the previous
  **20 trading days** (repeat filings of one buying spree don't count twice).
- **Entry:** close of the first trading day **after** the broadcast date (the public time,
  so no look-ahead; conservative even for intraday broadcasts).
- **Hold:** 60 trading days (primary). 20 days is reported for information only. If the stock
  stops trading earlier (suspension/delisting), the return runs to its last close.

## Eligibility at entry (using only data up to the entry day)

Price ≥ ₹20; median daily traded value over the prior 60 trading days ≥ **₹1 crore**; traded
on ≥ 50 of those 60 days. These are the stocks a ₹10L investor can actually buy.

## Benchmark and costs

- Each day, eligible stocks are ranked into 5 **liquidity quintiles** by 60-day median traded
  value (a size proxy). The benchmark for an event is the equal-weight return of its entry-day
  quintile over the same 60 days. **Excess** = stock return − benchmark.
- **Cost** per side = 0.12% statutory + slippage by quintile (Q1 most liquid → Q5):
  0.05 / 0.10 / 0.15 / 0.25 / 0.40%. **Net excess** = excess − 2 × per-side cost.

## Test windows

| Window | Event entry dates |
|---|---|
| A | 2016-01-01 → 2020-12-31 |
| B | 2021-01-01 → 2026-04-30 |
| Recent | 2025-05-01 → 2026-04-30 |

## Pass mark (all must hold)

1. ≥ 100 events in A and in B; ≥ 40 in Recent.
2. Mean net excess > 0 in **A, B and Recent**.
3. Full period: the 90% interval of mean net excess **excludes 0**, using a bootstrap that
   resamples whole calendar months of entry dates (events cluster in time), 2,000 draws.
4. **Dose-response:** the top third of events by ₹ value has mean net excess ≥ the bottom third
   (full period). Bigger insider bets should not do worse, or the effect is likely noise.

Reported for information only: median net excess, win rate, the 20-day horizon, and results
by quintile.

**If it passes**, the next step is a separately pre-registered portfolio test (₹10L, limited
positions, tax), then paper trading. **If it fails**, record the result and stop.

## Known limitations

- The disclosure feed stops on 2 May 2026, so "Recent" ends there.
- NSE only (BSE-only companies are excluded); rights issues are not adjusted.
- The person-category text varies across years. Matching uses "promoter" substrings, so a few
  mislabelled rows may slip in or out.
- Liquidity quintiles are a rough proxy for size and don't capture sector effects.
- Entry at the next close assumes you can act within a day of the broadcast.
