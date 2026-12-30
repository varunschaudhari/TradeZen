# Results: long-term cross-sectional momentum

Run 2026-12-30. Rules fixed first in [PREREG.md](PREREG.md); numbers from `study.py` (`results.json`), checks
from `verify.py`.

**Verdict: both rules rejected under the pre-registered pass mark. M1 missed one line of five.**
Returns were far above the Nifty fund, but so were the falls.

| | Nifty fund | M1 (top 20) | M2 (keep to top 40) |
|---|---|---|---|
| After-tax CAGR, A (Oct 2016 – Dec 2020) | 11.8% | 19.9% | 17.9% |
| After-tax CAGR, B (Jan 2021 – Sept 2026) | 9.0% | 31.0% | 25.1% |
| After-tax CAGR, full | 10.3% | 26.2% | 22.2% |
| ₹10 lakh becomes, full, after tax | ₹26.6 lakh | ₹102.2 lakh | ₹74.2 lakh |
| Max drawdown, full | −38.3% | −49.8% | −49.4% |

| Pass line | M1 | M2 |
|---|---|---|
| 1. ≥ 2 points a year over Nifty in A and in B | pass | pass |
| 2. Bootstrap p < 0.025 | pass (0.016) | **fail** (0.040) |
| 3. Drawdown ≤ 1.25 × Nifty's (−47.9%) | **fail** (1.30×) | **fail** (1.29×) |
| 4. Mid-month ranking also beats Nifty | pass (26.9%) | pass (23.0%) |

The limit is not being moved to let M1 through.

## What the ride looked like
Before tax, M1 trailed the Nifty fund in 2016 (three months), 2018, 2019 and 2025. It peaked in August 2018, was
down 50% by March 2020 and recovered in August 2020: two years under water. 2017, 2020, 2021 and 2023 made most
of the gain.

## Checks made after the result (not part of the pass mark)
- A separate units-based rebuild gives 30.8% a year before tax, the same as the study (30.8%).
- No double-counted split was found among moves above 20%.
- Skipping buys after a +4.5% day and sells after a −4.5% day (possible circuits): 27.4% before tax.
- Trading five days later: 29.3% before tax.
- One stock, CUPID, made ₹35 lakh of M1's ₹136 lakh pre-tax profit. Never holding the five best stocks (known only
  in hindsight): 25.3% before tax. Without the best ten: 21.6%. The Nifty fund made 11.2%.
- The equal-weight 500-stock universe made 15.1% before costs, so part of the gain is just smaller stocks.
  M1's monthly excess over that universe has p = 0.006.

## Reasons for caution
- Momentum is a famous published effect; choosing to test it already uses hindsight about what worked.
- One bull run in small and mid caps (2020–24) drives much of period B.
- Stocks moved out of the EQ series (surveillance) vanish from the data and are sold at their last EQ close.
  That is optimistic, but it happened only 4 times in M1.
- Real fills in fast-moving small caps may be worse than the assumed slippage.
- About 490% turnover a year, with every trade placed by hand.
