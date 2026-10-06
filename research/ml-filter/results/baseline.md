# Step 2 — Baseline and simple rules (no ML)

Dataset: 167,662 gate-eligible signals with complete windows, 503 symbols, 2021-10-01 → 2026-08-25. BUY signals before overlap rule: 52,865.

Net R = gross R − cost R. Trades = signals passing the rule, then one open trade per symbol.

## ALL eligible (context only)

| Year | Trades | Win | Gross R | Cost R | Net R / trade | 90% CI | Total net R | PF |
|---|---|---|---|---|---|---|---|---|
| Y1 | 3455 | 49.9% | +0.055 | 0.115 | **-0.061** | -0.096 … -0.024 | -210.0 | 0.9 |
| Y2 | 3550 | 60.5% | +0.377 | 0.112 | **+0.265** | 0.228 … 0.302 | +940.8 | 1.63 |
| Y3 | 4240 | 58.4% | +0.327 | 0.109 | **+0.218** | 0.183 … 0.252 | +923.5 | 1.49 |
| Y4 (test) | 3430 | 47.9% | -0.037 | 0.123 | **-0.160** | -0.196 … -0.124 | -547.4 | 0.74 |
| Y5 (test) | 3592 | 47.5% | -0.009 | 0.126 | **-0.134** | -0.17 … -0.097 | -482.3 | 0.79 |

## BASELINE — BUY rule

| Year | Trades | Win | Gross R | Cost R | Net R / trade | 90% CI | Total net R | PF |
|---|---|---|---|---|---|---|---|---|
| Y1 | 1224 | 42.4% | -0.023 | 0.077 | **-0.100** | -0.156 … -0.046 | -122.7 | 0.81 |
| Y2 | 1737 | 59.4% | +0.386 | 0.081 | **+0.304** | 0.258 … 0.351 | +528.2 | 1.88 |
| Y3 | 2169 | 58.1% | +0.334 | 0.078 | **+0.256** | 0.213 … 0.299 | +556.1 | 1.67 |
| Y4 (test) | 1021 | 45.3% | -0.022 | 0.089 | **-0.111** | -0.169 … -0.055 | -113.3 | 0.79 |
| Y5 (test) | 1181 | 45.9% | +0.000 | 0.092 | **-0.091** | -0.145 … -0.033 | -108.0 | 0.83 |

## V1 — BUY, skip gap > 1%

| Year | Trades | Win | Gross R | Cost R | Net R / trade | 90% CI | Total net R | PF |
|---|---|---|---|---|---|---|---|---|
| Y1 | 1160 | 42.2% | +0.005 | 0.077 | **-0.072** | -0.127 … -0.015 | -83.6 | 0.86 |
| Y2 | 1691 | 59.2% | +0.387 | 0.081 | **+0.306** | 0.258 … 0.354 | +517.1 | 1.89 |
| Y3 | 2103 | 58.0% | +0.329 | 0.077 | **+0.252** | 0.209 … 0.295 | +529.0 | 1.66 |
| Y4 (test) | 1005 | 45.6% | -0.019 | 0.088 | **-0.107** | -0.164 … -0.048 | -107.6 | 0.8 |
| Y5 (test) | 1151 | 45.7% | +0.001 | 0.091 | **-0.090** | -0.147 … -0.033 | -103.0 | 0.83 |

- Y4: FAIL — expectancy > 0, PF >= 1.3
- Y5: FAIL — expectancy > 0, PF >= 1.3
- **Verdict: REJECTED**

## V2 — BUY, Nifty > 50-EMA

| Year | Trades | Win | Gross R | Cost R | Net R / trade | 90% CI | Total net R | PF |
|---|---|---|---|---|---|---|---|---|
| Y1 | 1152 | 42.0% | -0.026 | 0.077 | **-0.103** | -0.16 … -0.046 | -119.0 | 0.81 |
| Y2 | 1691 | 59.9% | +0.397 | 0.080 | **+0.317** | 0.267 … 0.365 | +535.8 | 1.94 |
| Y3 | 2135 | 57.6% | +0.309 | 0.077 | **+0.232** | 0.19 … 0.274 | +495.8 | 1.6 |
| Y4 (test) | 977 | 44.2% | -0.054 | 0.088 | **-0.142** | -0.202 … -0.084 | -139.1 | 0.74 |
| Y5 (test) | 1090 | 44.9% | -0.035 | 0.091 | **-0.126** | -0.184 … -0.07 | -137.1 | 0.77 |

- Y4: FAIL — expectancy > 0, expectancy > baseline, totalR >= baseline, PF >= 1.3
- Y5: FAIL — expectancy > 0, expectancy > baseline, totalR >= baseline, PF >= 1.3
- **Verdict: REJECTED**

## Stop rule (step 2)

Baseline has ≥ 50 trades in both test years — the ML step (step 3) is measurable.
