# Index trend-following — results

Rules: [PREREG.md](PREREG.md). ₹10L start.

## Nifty full (2008-07-07 → 2026-09-30)

| Strategy | Pretax CAGR | After-tax CAGR | Final after tax | Max drawdown | Worst year | In equity | Switches |
|---|---|---|---|---|---|---|---|
| B&H | +11.1% | +10.5% | ₹61.2L | -45.2% | -26.3% | 100% | 0 |
| T1 | +9.6% | +8.3% | ₹43.0L | -24.3% | -11.6% | 71% | 34 |
| MIX@T1 | +10.1% | — | — | -33.1% | -17.8% | 71% | 0 |
| T2 | +8.6% | +7.3% | ₹36.1L | -24.4% | -12.0% | 70% | 38 |
| MIX@T2 | +10.1% | — | — | -32.4% | -17.4% | 70% | 0 |

- T1: FAIL — after-tax CAGR >= B&H - 1pp, pretax CAGR >= MIX
- T2: FAIL — after-tax CAGR >= B&H - 1pp, pretax CAGR >= MIX

## Nifty H1 (2008-07-07 → 2017-06-30)

| Strategy | Pretax CAGR | After-tax CAGR | Final after tax | Max drawdown | Worst year | In equity | Switches |
|---|---|---|---|---|---|---|---|
| B&H | +11.2% | +10.3% | ₹24.2L | -45.2% | -26.3% | 100% | 0 |
| T1 | +9.8% | +8.5% | ₹20.7L | -24.3% | -11.6% | 67% | 15 |
| MIX@T1 | +10.1% | — | — | -31.3% | -16.7% | 67% | 0 |
| T2 | +8.7% | +7.2% | ₹18.7L | -24.4% | -12.0% | 64% | 21 |
| MIX@T2 | +9.9% | — | — | -29.8% | -15.7% | 64% | 0 |

- T1: FAIL — after-tax CAGR >= B&H - 1pp, pretax CAGR >= MIX
- T2: FAIL — after-tax CAGR >= B&H - 1pp, pretax CAGR >= MIX

## Nifty H2 (2017-07-03 → 2026-09-30)

| Strategy | Pretax CAGR | After-tax CAGR | Final after tax | Max drawdown | Worst year | In equity | Switches |
|---|---|---|---|---|---|---|---|
| B&H | +10.9% | +10.0% | ₹24.1L | -38.3% | -12.7% | 100% | 0 |
| T1 | +9.3% | +8.0% | ₹20.3L | -16.4% | -4.9% | 75% | 19 |
| MIX@T1 | +10.1% | — | — | -28.7% | -8.7% | 75% | 0 |
| T2 | +8.3% | +7.2% | ₹19.1L | -18.4% | -2.3% | 75% | 17 |
| MIX@T2 | +10.1% | — | — | -28.8% | -8.8% | 75% | 0 |

- T1: FAIL — after-tax CAGR >= B&H - 1pp, pretax CAGR >= MIX
- T2: FAIL — after-tax CAGR >= B&H - 1pp, pretax CAGR >= MIX

## Sensex full (1998-04-28 → 2026-09-30)

| Strategy | Pretax CAGR | After-tax CAGR | Final after tax | Max drawdown | Worst year | In equity | Switches |
|---|---|---|---|---|---|---|---|
| B&H | +11.9% | +11.4% | ₹213.0L | -60.4% | -51.9% | 100% | 0 |
| T1 | +12.9% | +11.0% | ₹196.7L | -29.1% | -19.5% | 70% | 43 |
| MIX@T1 | +10.8% | — | — | -44.5% | -38.1% | 70% | 0 |
| T2 | +11.3% | +9.6% | ₹136.3L | -44.3% | -15.5% | 69% | 59 |
| MIX@T2 | +10.7% | — | — | -44.1% | -37.7% | 69% | 0 |

- T1: PASS
- T2: FAIL — maxDD <= 60% of B&H, after-tax CAGR >= B&H - 1pp

## Verdict

- **T1: REJECTED** (failed in: Nifty full, Nifty H1, Nifty H2)
- **T2: REJECTED** (failed in: Nifty full, Nifty H1, Nifty H2, Sensex full)
