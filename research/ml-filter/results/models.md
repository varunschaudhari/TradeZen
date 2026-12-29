# Step 3 — ML filters (V3, V4)

Train on all gate-eligible signals in earlier years (purged), score test-year BUYs, keep those at or above the pre-registered cut-off, then one open trade per symbol. Baseline = all test-year BUYs under the same overlap rule.

Fresh-names check: trained on group A (248 symbols), judged on group B (255 symbols) only.

## V3 — Logistic regression filter

| Year | Trades | Win | Gross R | Cost R | Net R / trade | 90% CI | Total net R | PF |
|---|---|---|---|---|---|---|---|---|
| Y4 baseline | 1093 | 43.3% | -0.062 | 0.087 | **-0.149** | -0.205 … -0.091 | -163.3 | 0.73 |
| Y4 filtered | 833 | 46.9% | -0.049 | 0.087 | **-0.137** | -0.202 … -0.077 | -113.9 | 0.74 |
| Y5 baseline | 1206 | 46.4% | +0.017 | 0.091 | **-0.074** | -0.13 … -0.017 | -89.8 | 0.86 |
| Y5 filtered | 1077 | 47.5% | +0.027 | 0.088 | **-0.061** | -0.118 … -0.006 | -66.1 | 0.88 |

Fresh names (group B):

| Year | Trades | Win | Gross R | Cost R | Net R / trade | 90% CI | Total net R | PF |
|---|---|---|---|---|---|---|---|---|
| Y4 baseline | 587 | 42.2% | -0.079 | 0.089 | **-0.168** | -0.248 … -0.091 | -98.4 | 0.7 |
| Y4 filtered | 434 | 45.2% | -0.073 | 0.087 | **-0.160** | -0.249 … -0.072 | -69.2 | 0.71 |
| Y5 baseline | 639 | 45.7% | +0.007 | 0.092 | **-0.085** | -0.165 … -0.01 | -54.3 | 0.84 |
| Y5 filtered | 564 | 45.6% | +0.004 | 0.088 | **-0.084** | -0.166 … 0.001 | -47.2 | 0.84 |

- Y4: cut-off 0.5649, kept 80% of BUYs, AUC on BUYs 0.583 — FAIL — expectancy > 0, PF >= 1.3, fresh names: expectancy > 0 and > baseline
- Y5: cut-off 0.5344, kept 90% of BUYs, AUC on BUYs 0.554 — FAIL — expectancy > 0, PF >= 1.3, fresh names: expectancy > 0 and > baseline
- **Verdict: REJECTED** (26s)

## V4 — LightGBM filter

| Year | Trades | Win | Gross R | Cost R | Net R / trade | 90% CI | Total net R | PF |
|---|---|---|---|---|---|---|---|---|
| Y4 baseline | 1093 | 43.3% | -0.062 | 0.087 | **-0.149** | -0.205 … -0.091 | -163.3 | 0.73 |
| Y4 filtered | 890 | 45.3% | -0.048 | 0.081 | **-0.128** | -0.191 … -0.067 | -114.2 | 0.75 |
| Y5 baseline | 1206 | 46.4% | +0.017 | 0.091 | **-0.074** | -0.13 … -0.017 | -89.8 | 0.86 |
| Y5 filtered | 1060 | 48.6% | +0.050 | 0.086 | **-0.037** | -0.096 … 0.022 | -38.7 | 0.93 |

Fresh names (group B):

| Year | Trades | Win | Gross R | Cost R | Net R / trade | 90% CI | Total net R | PF |
|---|---|---|---|---|---|---|---|---|
| Y4 baseline | 587 | 42.2% | -0.079 | 0.089 | **-0.168** | -0.248 … -0.091 | -98.4 | 0.7 |
| Y4 filtered | 463 | 44.3% | -0.058 | 0.082 | **-0.140** | -0.227 … -0.056 | -64.8 | 0.73 |
| Y5 baseline | 639 | 45.7% | +0.007 | 0.092 | **-0.085** | -0.165 … -0.01 | -54.3 | 0.84 |
| Y5 filtered | 562 | 47.3% | +0.024 | 0.087 | **-0.064** | -0.141 … 0.018 | -35.8 | 0.88 |

- Y4: cut-off 0.5256, kept 80% of BUYs, AUC on BUYs 0.55 — FAIL — expectancy > 0, PF >= 1.3, fresh names: expectancy > 0 and > baseline
- Y5: cut-off 0.4988, kept 82% of BUYs, AUC on BUYs 0.558 — FAIL — expectancy > 0, PF >= 1.3, fresh names: expectancy > 0 and > baseline
- Top features by gain (Y5 model): niftyDistEma200Pct, niftyRet20d, niftyDistEma50Pct, entryBelowClosePct, niftyDistEma20Pct, riskPct, below52wHighPct, atrPct
- **Verdict: REJECTED** (143s)

