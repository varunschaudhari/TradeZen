# ML Trade-Filter Study — Pre-Registration

_Written 2026-10-05, **before** the dataset was built or any result was seen. Nothing in
this file may be changed after results exist. A new idea is a new study and needs data this
one has not touched (i.e. forward / shadow data). Read with [EDGE-FINDINGS.md](EDGE-FINDINGS.md)._

## Question

Can a filter on top of today's swing BUY rule (gates + `decideVerdict` = BUY) make the
traded set **net-profitable out of sample**, by more than the BUY rule alone?

Prior expectation, stated plainly: **probably not.** EDGE-FINDINGS found gross edges of
~+0.05–0.09R against ~0.15R costs, and both the reweighted score and PEAD failed
out-of-sample. A fail is a useful, expected answer.

## Data

- **Engine:** `collectBacktestTrades()` — exact live `runAllGates` + `decideVerdict` +
  exits, NSE cost model, `adaptive` hold window. Live swing trades have no time stop; the
  adaptive window is the backtest's standard stand-in (same as signal-edge / champion-challenger).
- **Rows:** every gate-eligible bar (gates ≥ 5, no hard block), each simulated **on its own**
  (no per-symbol overlap cursor). The overlap rule is applied afterwards, per variant, so a
  blocked trade frees its slot.
- **Universe:** frozen list of 529 symbols (NIFTY50 + NEXT50 + MIDCAP150 + SMALLCAP100 as of
  2026-10-05) → `research/ml-filter/universe.csv`.
- **History:** 10y fetched (warm-up only); signals used from **2021-10-01**. Data through the
  latest close Yahoo served on 2026-10-05 (Nifty: 2026-10-01). Signals whose full hold window runs past the last bar are excluded.
- **Code state:** working copy as of 2026-10-05, including the uncommitted RS fix
  (`simonsSignals.js`, `RS_GATE2_MIN = 0.99`).

| Year | Signal dates | Role |
|---|---|---|
| Y1 | 2021-10-01 → 2022-09-30 | train |
| Y2 | 2022-10-01 → 2023-09-30 | train |
| Y3 | 2023-10-01 → 2024-09-30 | train |
| Y4 | 2024-10-01 → 2025-09-30 | **test (fold A: train Y1–Y3)** |
| Y5 | 2025-10-01 → 2026-09-30 | **test (fold B: train Y1–Y4)** |

**Purge:** training rows whose exit date is on/after the test year's first day are dropped.

## Metrics

- Net R per trade = `rMultiple − costInR`. Expectancy = mean net R. Total = Σ net R
  (∝ P&L at fixed 0.4% risk). Profit factor = Σ positive net R ÷ |Σ negative net R|.
- Trades = rows passing the variant's rule, then per-symbol no-overlap (next trade only
  after the previous one's exit date).
- **Baseline** = `verdict === 'BUY'` with the same no-overlap rule.
- Bootstrap 90% intervals (2,000 resamples) are reported for information, not judged.

## Variants (the complete list — nothing else is tested)

| ID | Rule | Parameters (fixed now) |
|---|---|---|
| V1 | **No gap-up chase:** BUY, but skip if the next open is > 1.0% above the signal-day close | gap > 1.0% |
| V2 | **Stricter market filter:** BUY, only if Nifty close > its 50-day EMA | EMA 50 |
| V3 | **Logistic regression filter** on BUY | see below |
| V4 | **LightGBM filter** on BUY | see below |

V1 uses the gap, which is only known at the next open — valid because entry is at the open.
V3/V4 use **signal-time features only** (no gap, no cost).

### ML details (V3, V4)

- **Training rows:** all gate-eligible signals in the training years (not just BUYs — more
  data), complete windows, purged. **Label:** net R > 0.
- **Features:** ret1d/5d/20d/60d/120d, RSI14, volume ratio, Bollinger %B, ATR %, MACD
  histogram %, distance to EMA20/50/200 %, EMA50 10-day slope %, distance below 52-week
  high %, RS20d, RS60d, 6-month momentum, planned risk %, entry-below-close %, planned hold,
  composite score, gates passed, Nifty distance to EMA20/50/200 %, Nifty 20-day return,
  market-cap tier.
- **V3:** median imputation + standardisation (fit on train), L2, C = 0.1.
- **V4:** num_leaves 15, max_depth 4, learning_rate 0.03, n_estimators 300 (no early
  stopping), min_child_samples 200, subsample 0.7 (bagging_freq 1), colsample_bytree 0.7,
  reg_lambda 5; average of 5 seeds (0–4).
- **Cut-off:** leave-one-year-out predictions inside the training years; cut-off = median
  of those scores over training-year BUY rows (keeps ~half of BUYs). Frozen before the test
  year is scored.
- **Fresh-names check:** symbols split by `sha1(symbol)` parity into groups A/B. Retrain
  each fold on group A only, evaluate on group B.

## Pass mark (each of Y4 **and** Y5)

1. ≥ **50** trades
2. Net expectancy **> 0**
3. Net expectancy **> baseline**
4. Total net R **≥ baseline**
5. Profit factor **≥ 1.3**
6. V3/V4 only: on fresh names (group B), net expectancy > 0 and > group-B baseline.

Failing any condition in either year = **rejected**. If several pass, prefer the simplest
(V1/V2 over V3 over V4).

## Stop rules

- **After step 2:** if the baseline BUY rule has < 50 trades in Y4 or Y5, the pass mark
  can't be measured → stop and redesign before any ML.
- **After step 3:** all variants rejected → stop. Record the result in EDGE-FINDINGS.md.
- No parameter in this file is re-tuned after seeing Y4/Y5.

## If something passes: shadow mode (criteria fixed now)

The filter scores every live swing BUY but blocks nothing. Promote only when ≥ 30 live BUYs
are settled with ≥ 10 in each of allowed/blocked, and: allowed net expectancy > 0, allowed >
blocked, and allowed profit factor ≥ 1.3. 30 is a minimum, not proof — keep collecting if
the result is borderline. Retrain at most quarterly; every retrain re-runs this file's checks
before its scores are used.

## Known limitations (accepted up front)

- Universe = today's constituents → survivorship bias (flatters every variant equally;
  don't trust absolute numbers on their own).
- Earnings (G3) and news (G8) gates can't be replayed → assumed pass.
- Market regime = Nifty-vs-20EMA proxy for **all** years; the real regime archive (from
  2026-08-21) is deliberately not used, so every year is judged the same way.
- Levels are the backtest's JS heuristic, not the live Python S/R engine.
- Portfolio caps (25 positions, capital, sector) are not modelled.
