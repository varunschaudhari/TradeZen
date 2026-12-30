# TradeZen — Edge Investigation Findings & Honest Verdict

_Last updated: 2026-12-30 (intraday replay and momentum studies added; original investigation 2026-06-27). This document records the cost-aware, out-of-sample
investigation into whether TradeZen's signals have a tradeable edge, so the work is
preserved and the project is positioned truthfully. **Read this before claiming the
system makes money, or before risking real capital.**_

---

## The question

Does TradeZen's signal stack (8 gates + Simons composite score) have a **real, robust,
cost-surviving edge** — or does it just *look* authoritative?

## How it was tested

Walk-forward backtester (`server/src/services/backtestEngine.js`) with deliberate realism
guards so results can't flatter themselves:

- **Point-in-time** — each bar reconstructs only the data known that day (no look-ahead).
- **Next-bar-open entry** — fills on the open after the signal, never intrabar.
- **Worst-case straddle** — the stop fills before the target on a bar that hits both.
- **Min-stop floor** — prevents tiny-stop R inflation.
- **Live scorers reused verbatim** — the same `runAllGates` + `calculateSimonsSignals` the
  live system uses, so the backtest can't drift from production.
- **NSE cost model** — statutory (STT/exchange/stamp/GST ≈ 0.12%/side) + ATR-scaled
  slippage (volatility as a liquidity proxy), expressed in R.

Outcome metric: **avg R per trade** (gross and **net of costs**), plus win-rate-by-score
bucket for threshold calibration, and a per-signal edge (lift) analysis.

---

## What we found, step by step

**Baseline.** As originally configured, the strategy was ~breakeven gross (**+0.05R**) and
the composite score did **not** separate winners from losers (score buckets were flat).

**Step 1 — Rebuilt the composite from measured edge.** Added RSI sweet-spot scoring (the
biggest measured signal, previously unscored), neutralized an **inverted** volume reward,
tightened the RS bonus to the top tier, added overbought penalties, and recalibrated the
BUY threshold (70 → 60; the old 70 was mathematically unreachable from price signals).
→ In-sample, the score finally became a **filter**: the 60–69 bucket ran +0.20 to +0.35R.

**Step 2 — Universe (large-cap vs mid-cap).** Mid-caps had ~2× the *gross* ambient edge
(+0.08 vs +0.04R), but the composite score only *ranked* large-caps; in mid-caps it was
flat/inverted (their edge is momentum-driven, which our overbought penalties fight).

**Step 3 — Costs.** Round-trip cost ≈ **0.15–0.16R per trade**. After costs:
- Broad trading of **either** tier is **net-negative** (large −0.11R, mid −0.08 to −0.10R).
- **Mid-cap's gross edge vanished** — it was just compensation for higher slippage.
- The **only** net-positive cohort was **large-cap + composite ≥ 60** (+0.14 to +0.36R net)
  — but that was measured partly in-sample.

**Validation — out-of-sample (the decider).** Re-ran the lone survivor on **fresh large-cap
names** (not in the weight-fit set) over **2y and a regime-spanning 5y**:

| large-cap `60–69` (NET avg R) | In-sample | Fresh, 2y | Fresh, 5y |
|---|---|---|---|
| fixed:10 / adaptive | **+0.14 / +0.36** | **−0.19 / −0.23** | **−0.09 / −0.12** |

On unseen names the cohort **loses money after costs**, in both windows, and the score
**stops ranking** (fresh 5y: `<50` gross +0.09 = `60–69` gross +0.07). The in-sample
result was **overfit**.

---

## The verdict

**TradeZen has no robust, cost-surviving, out-of-sample edge in price signals alone on
liquid NSE equities.** Gross edges are thin (~+0.05 to +0.09R) and costs (~0.15R/trade)
eat them. This is the *expected* result for price-only signals on a fairly efficient,
cost-laden market — it is an honest finding, not a bug in the analysis.

### What TradeZen **is**
A genuinely strong **risk-managed paper-trading / discipline tool**: it enforces
no-downtrend / no-earnings / R:R ≥ 2 / position & capital caps / daily-loss pause, and it
can rigorously **measure itself** (backtest, signal-edge, cost model). That discipline is
the part most retail setups get wrong, and it's correct here.

### What TradeZen **is not (yet)**
A validated alpha engine. **Do not trade real capital on its signals.** Treat every "BUY"
as a hypothesis, not an instruction. `scoreConfidence` (HIGH/MEDIUM/LOW) is a heuristic,
**not** a validated edge predictor — the score did not generalize out-of-sample.

---

## Forward paper-trade protocol (the only test left)

Backtests can be wrong; the one truly out-of-sample test is live-forward. Run it **honestly,
expecting breakeven**, as the system's own go-live guard (`performanceEngine.evaluateGoLive`):

1. **`paperTradeMode: true`** (default — never flip to live based on backtests).
2. Let the scanner run in market hours; it records signals + tracked (paper) trades.
3. After **≥ 3 weeks**, check `evaluateGoLive`: it requires **positive realized expectancy
   AND win rate ≥ 50%** before it would even suggest going live.
4. **Expectation, stated plainly:** the backtests predict this gate will **not** pass with
   the current price-only signals. If it somehow does, treat it as a hypothesis to re-test,
   not a green light.

> Safety invariants (never remove): no auto-execution / no broker order submission;
> `paperTradeMode` default true; BUY requires Claude HIGH; max 3 open trades; ≤60% capital
> deployed; ≤1% risk/trade; 3% daily-loss pause.

---

## PEAD investigation (the one evidence-backed lever — tested 2026-06-27)

PEAD (post-earnings-announcement drift) was the most defensible remaining lever: a
documented academic anomaly, event-driven, and low-turnover (30-day hold → costs barely
bite). yfinance gave free, complete NSE earnings dates + Surprise% (24 quarters/stock).

- **Raw test:** large positive surprises (>10%) drifted strongly (+0.67R net) — but the
  MISS bucket was *also* positive, a tell that **market beta** (a 6-year bull market) was
  inflating raw returns.
- **Market-adjusted (excess over Nifty):** ~60% of the raw edge was beta. BIG_BEAT survived
  at +0.28R net (first basket), and held +0.14R in 2024–26 — looked promising.
- **OOS + sensitivity (fresh 38-name basket) — FAILED:**
  - Recent (2024–26) BIG_BEAT collapsed from +0.14 → **−0.01** on fresh names.
  - Surprise→drift was **non-monotonic** (2–5: −0.26, 5–10: +0.36, 10–15: −0.21, >15: +0.21)
    — the signature of noise, not a dose-response.
  - Recent net was **flat-to-negative across all hold windows**; only ALL-period numbers
    were positive and grew with hold length (residual beta).

**Verdict: no robust, current, market-adjusted, cost-surviving PEAD edge in liquid NSE
names.** It worked in 2020–23 and is gone by 2024–26 — a documented anomaly arbitraged away
in the liquid universe. (Scratch scripts: `scratchpad/pead_bt*.py`.)

## Both evidence-based levers have now failed the same bar

| Lever | Result |
|---|---|
| Price-signal composite (reweighted) | No OOS edge; in-sample gradient was overfit |
| PEAD (earnings drift) | Promising, then failed OOS + monotonicity + recent-period |
| Promoter open-market buying (2026-10-06) | Worked 2016–20, faded 2021–26, negative in the latest year; dose-response inverted — see below |
| ML / simple-rule filters on the BUY rule (2026-10-06) | All 4 pre-registered variants rejected — see the ML section below |

**The signal-based, free-data, liquid-NSE path to alpha is exhausted.** Stop tuning; the
honest conclusion stands.

## Where any remaining edge would have to come from (worse tradeability — diminishing returns)

These are long shots requiring terrain that's harder to trade and harder to get data for:

- **PEAD / anomalies in small-caps** — academically stronger, but worse liquidity/data and
  higher costs (which already killed mid-caps here).
- **The other unwired signals** — FII/DII flows, sector rotation, promoter activity (scored
  in the composite but never fire without a data feed). Lower prior than PEAD, now tested.
- **Alternative data / intraday / event-driven** beyond daily price + earnings.
- **Alternative data / shorter timeframe / event-driven** setups, or options-based
  strategies — different edges than daily price technicals.
- **Cost reduction** — wider stops (lower cost-in-R), lower turnover, longer holds; the
  score≥60 filter already reduces trade count, which helps net even without gross edge.

Any new candidate must clear the **same bar this investigation set**: positive **net-of-cost**
expectancy that **holds out-of-sample** (fresh names + a different period). Nothing less.

## Promoter-buying study (pre-registered, tested 2026-10-06)

The best-documented remaining lever, using information price charts don't contain: promoters
buying their own company's shares in the open market. Rules fixed before any price was
downloaded: [research/promoter-buying/PREREG.md](research/promoter-buying/PREREG.md); results:
[research/promoter-buying/results.md](research/promoter-buying/results.md).

Data: every NSE insider-trading disclosure Jan 2016 → Apr 2026 (337,777 rows → 2,530 qualifying
promoter purchases ≥ ₹10L in liquid stocks), daily bhavcopies **including delisted stocks**
(no survivorship bias), total returns adjusted for splits/bonuses/dividends. Each event is held
60 trading days and compared with same-liquidity stocks, after costs.

| Window | Events | Mean net excess | Median | Win rate |
|---|---|---|---|---|
| 2016–2020 | 1,231 | **+1.71%** | −0.60% | 48% |
| 2021–Apr 2026 | 1,298 | **+0.14%** | −2.76% | 43% |
| May 2025–Apr 2026 | 267 | **−0.16%** | −3.60% | 38% |

Bigger purchases did *worse* (top third +0.67% vs bottom third +1.29%), and the median event
lost money in every window, so the positive means come from a few large winners.

**Verdict: rejected** (fails "positive in every window" and the dose-response check). Like PEAD,
it was a real effect in 2016–20 and has been arbitraged away since. It is not a tradeable edge
today.

## ML trade-filter study (pre-registered, tested 2026-10-06)

Rules fixed before any data: [ML-FILTER-PREREG.md](ML-FILTER-PREREG.md). Dataset: every
gate-eligible signal, 503 symbols (NIFTY50/NEXT50/MIDCAP150/SMALLCAP100), Oct 2021 → Aug
2026, exact live gates/verdict/exits + cost model. Test years Y4 (Oct 24–Sep 25) and Y5
(Oct 25–Aug 26). Scripts and full tables: `research/ml-filter/` (`results/baseline.md`,
`results/models.md`).

**The BUY rule's results track the market, not stock selection:**

| Year | Nifty | BUY trades | Net R / trade | PF |
|---|---|---|---|---|
| Y1 | −3.0% | 1,224 | −0.10 | 0.81 |
| Y2 | +14.9% | 1,737 | +0.30 | 1.88 |
| Y3 | +31.4% | 2,169 | +0.26 | 1.67 |
| Y4 | −4.6% | 1,021 | −0.11 | 0.79 |
| Y5 | −1.1% | 1,181 | −0.09 | 0.83 |

All gate-eligible signals show the same pattern; the BUY rule's only advantage is lower cost.

**Filters (pass mark: in both Y4 and Y5, net expectancy > 0, PF ≥ 1.3, beat baseline):**

| Variant | Y4 net R (base → filtered) | Y5 net R (base → filtered) | Verdict |
|---|---|---|---|
| V1 skip gap-up > 1% | −0.11 → −0.11 | −0.09 → −0.09 | Rejected (no effect) |
| V2 Nifty > 50-EMA | −0.11 → −0.14 | −0.09 → −0.13 | Rejected (worse) |
| V3 logistic regression | −0.15 → −0.14 | −0.07 → −0.06 | Rejected (PF 0.74 / 0.88) |
| V4 LightGBM | −0.15 → −0.13 | −0.07 → −0.04 | Rejected (PF 0.75 / 0.93) |

(V3/V4 baselines apply the overlap rule within the test year only, hence slightly different
from V1/V2's.) The ML filters improve the BUY rule a little but stay net-negative; AUC on
BUYs was 0.55–0.58 (0.50 = random). LightGBM's top features were all **Nifty-context**
(distance to 200/50/20-EMA, 20-day return) — it learned market timing, not stock selection,
and the simple market-timing rule (V2) had already failed.

**Verdict: no ML or rule-based filter turns the BUY rule net-positive out of sample.** Per
the pre-registration the study stops here: no shadow mode, nothing added to python-service,
no live change. Any new idea needs a new pre-registration and data this study didn't touch.

## Index trend-following (pre-registered, tested 2026-10-06)

Not a TradeZen signal, but the one idea the ML study's data pointed to (results track the
market's direction). Rules: [research/index-trend/PREREG.md](research/index-trend/PREREG.md);
results: [research/index-trend/results.md](research/index-trend/results.md). ₹10L, current
Indian tax rules, liquid fund at 6% when out of the market.

| Nifty, Jul 2008 → Sep 2026 | After-tax CAGR | Final after tax | Max drawdown |
|---|---|---|---|
| Buy & hold index fund | **+10.5%** | **₹61.2L** | −45% |
| T1: monthly, Nifty > 200-day SMA | +8.3% | ₹43.0L | −24% |
| T2: daily, ±2% band | +7.3% | ₹36.1L | −24% |

**Verdict: both rejected.** Trend-following roughly halved the worst drawdown, but gave up
~2.2–3.2 points a year after tax (switching realises gains, often as 20% STCG), and it
didn't beat a static mix with the same average equity weight (~70%) on return. T1 passed
only on Sensex 1998–2026, which contains two full bear markets (2000–03, 2008); the Nifty
data starts mid-2008, after the first 36% of that crash. It works as expensive crash
insurance that pays off only in long bear markets. **For a long-term investor, a plain
index fund (or a lower fixed equity share if crashes are the worry) did better.**

## Intraday breakout replay (pre-registered, tested 2026-12-30)

Rules: [research/intraday-replay/PREREG.md](research/intraday-replay/PREREG.md); results:
[research/intraday-replay/results.md](research/intraday-replay/results.md). Live ORB rule on 99
large caps, 55 sessions of 5-minute bars, 134 trades: **net −₹8 per trade, PF 0.90**. Gross profit
(₹5,832) is smaller than costs (₹6,912). A mid-range stop, no target, and the 13:30 time stop
all failed too. **Verdict: rejected.** Under three months of data, so weak evidence either way.

## Long-term momentum (pre-registered, tested 2026-12-30)

Not a TradeZen signal. Rules: [research/momentum/PREREG.md](research/momentum/PREREG.md); results:
[research/momentum/results.md](research/momentum/results.md). Each month, hold the 20 strongest of the
500 most-traded NSE stocks (6- and 12-month return, latest month skipped), delisted stocks included,
after costs and tax.

| Oct 2016 → Sep 2026 | After-tax CAGR | Max drawdown |
|---|---|---|
| Nifty index fund | +10.3% | **−38%** |
| M1: top 20 | **+26.2%** | −50% |
| M2: keep until out of the top 40 | +22.2% | −49% |

**Verdict: both rejected by the pre-set rules, but M1 is the strongest result so far.** It beat Nifty in
both periods and passed the luck check (p = 0.016), then failed the drawdown limit (1.30× Nifty's fall,
limit 1.25×). M2 failed that and the luck check. It is a backtest with heavy small-cap exposure, so it
is not a reason to risk real money.
