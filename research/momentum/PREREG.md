# Pre-registration: long-term cross-sectional momentum

Written 2026-12-30, **before any momentum return was computed**. Only data-quality counts had been seen.
Nothing below may be tuned after results exist. The live app is not changed by this study.

**Question.** Does holding the 20 strongest NSE stocks, refreshed monthly, beat a Nifty 50 index
fund after costs *and* Indian tax, in both older and recent years?

## Data
- Daily EQ-series bhavcopies and corporate actions from `../promoter-buying/data` (Sept 2015 – Oct
  2026, includes stocks that later delisted). Nifty 50 closes from `../index-trend/data/nifty50.csv`.
- Daily total return `r = (close × F + D) / prevClose − 1` (F = split/bonus factor, D = dividend).
- |r| > 25% not explained by a parsed split/bonus: if NSE lists any restructuring for that stock and
  day (demerger, rights, scheme, ...) the day counts as 0; otherwise it is treated as a **real** move and
  counts in full. Zeroing real crashes would flatter the strategy. Nine 2016-24 drops that are plainly
  unlabelled splits are listed by hand in `study.py` and count as 0.
- A renamed company's old and new symbols are joined (331 found), because NSE files its old corporate
  actions under the new symbol.
- ETFs and other fund units are removed (list fixed in `study.py`).

## Universe and signal
- Eligible: price ≥ ₹20, 60-day median traded value ≥ ₹1 crore, traded ≥ 50 of the last 60 days; then
  the 500 with the highest 60-day median traded value.
- Needs 252 trading days of history and no |r| > 25% unexplained day in them.
- Score = average of the percentile ranks of the 12-month and the 6-month total return, both
  skipping the latest month (days t−252→t−21 and t−126→t−21).
- Ranked at the last close of each month; traded at the **next trading day's close**.

## Rules tested (two, no others)
- **M1:** hold the top 20; sell anything that drops out of the top 20.
- **M2:** same, but keep a holding until it drops out of the top 40 (less turnover and tax).

Equal money into each new name (sale proceeds split equally); existing winners are not trimmed. Always
fully invested. A holding with no trade for 20 days is sold at its last close at the next monthly refresh.

## Costs and tax
- Per side 0.12% + slippage by liquidity fifth of the eligible list: 0.05/0.10/0.15/0.25/0.40%.
- ₹10 lakh start. STCG 20%, LTCG (> 365 days) 12.5% above ₹1.25 lakh a year, losses carried forward,
  settled each 31 March; dividends taxed at 30%. Today's tax rates are used for every year.
- Nifty fund: index + 1.3% dividends − 0.2% expenses, 0.1% per side, same tax code. Everything is
  sold and taxed at the end of each window.

## Windows (fresh ₹10 lakh each)
A: Oct 2016 – Dec 2020. B: Jan 2021 – Sept 2026. Full: both. Last 12 months: information only.

## Pass mark (a rule must meet every line)
1. After-tax CAGR beats the Nifty fund by ≥ 2 points a year in **A and in B**.
2. Full period: monthly excess over the Nifty fund (after costs, before tax) has one-sided bootstrap
   p < 0.025 (6-month circular blocks, 10,000 draws; 0.05 split over two rules).
3. Full-period max drawdown (after costs, before tax) ≤ 1.25 × the Nifty fund's.
4. Ranking mid-month (10 trading days after month-end) instead also beats the Nifty fund after tax over
   the full period, so the result does not hang on the calendar day.

Failing any line = rejected. Passing would only justify forward paper tracking, not real money.

## Information only
Equal-weight 500-stock universe before costs (is it momentum, or just smaller stocks?), turnover, tax
paid, number of stale exits, calendar years.

## Known limits
- These prices were already used in the promoter study, though never for momentum.
- A rename that also changed the quoted price is not joined; it is sold at its last close.
- One session (1 Feb 2025) is missing from the price files.
- Fills assume the close is tradable; stocks locked at a circuit are not detected.
- Eleven years is one or two market cycles.
