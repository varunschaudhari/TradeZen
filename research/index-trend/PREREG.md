# Index Trend-Following Study — Pre-Registration

_Written 2026-10-06, before any strategy result was computed (only data coverage was checked).
Nothing here changes after results exist._

## Question

For a ₹10L investor, is "hold a Nifty index fund when Nifty is above its 200-day average,
otherwise a liquid fund" a better choice than simply holding the index fund, **after costs
and tax**? It doesn't need to earn more. The pass mark asks whether it **cuts crash risk a
lot, costs little return, and does better than simply holding less equity.**

The 200-day rule was picked because it's the standard textbook version, not fitted to this
data. It's well known that it tends to sidestep long bear markets and lose to whipsaws in
choppy ones. This study measures whether that trade-off is worth it in India after tax.

## Data

- **Primary:** Nifty 50 price index (`^NSEI`, Yahoo), 2007-09-17 → **2026-09-30**.
- **Robustness:** Sensex (`^BSESN`), 1997-07-01 → 2026-09-30 (adds the 2000–03 bear market).
- Each simulation starts on the first day with a valid 200-day SMA.

## Assumptions (fixed)

| Item | Value |
|---|---|
| Dividends (price index excludes them) | 1.3% p.a., accrued daily while in equity |
| Index fund expense ratio | 0.20% p.a. |
| Liquid fund | 6.0% p.a. gross, 0.20% p.a. expense ratio |
| Switch cost | 0.10% of value on each equity buy and each equity sell |
| Execution | Signal at day *t*'s close → trade at day *t+1*'s close |
| Starting capital | ₹10,00,000 |

## Strategies

| ID | Rule |
|---|---|
| **B&H** | Hold the index fund throughout (comparator) |
| **T1** | On each month's last trading day: in equity if close > 200-day SMA, else liquid fund |
| **T2** | Daily with a ±2% band: enter when close > 1.02 × SMA, exit when close < 0.98 × SMA |
| **MIX** | Static equity/liquid mix with the same average equity weight as the trend variant it's compared to, rebalanced every 31 March, pretax (comparator) |

The starting position is the rule applied on day one (T2 uses close > SMA with no band on day one).

## Tax (current rules, applied to the whole history)

- Equity fund sales: held > 365 days → LTCG 12.5% above the ₹1.25L-per-FY exemption;
  otherwise STCG 20%. Set-off within a financial year (Apr–Mar): short-term losses offset
  short-term then long-term gains; long-term losses offset long-term gains only. No
  carry-forward.
- Liquid fund gains: 30% slab rate on redemption.
- Tax is settled on each FY's last trading day by reducing the holding (second-order tax on
  that reduction is ignored). At the end, everything is sold and that FY is settled.
- B&H sells only once, at the end. Its annual ₹1.25L tax-harvesting is **not** modelled,
  which slightly **favours the trend strategies**.

## Metrics

Pretax CAGR, after-tax CAGR (from final after-tax wealth), max drawdown (pretax, daily),
worst calendar year (pretax), % of days in equity, number of round trips.

## Pass mark (per variant T1, T2)

In **every** test window — Nifty full period, Nifty H1 (start → 2017-06-30), Nifty H2
(2017-07-01 → 2026-09-30), and Sensex full period — each simulated fresh with ₹10L:

1. **Crash protection:** max drawdown ≤ **60%** of B&H's max drawdown (in size).
2. **Small cost:** after-tax CAGR ≥ B&H's after-tax CAGR **− 1.0 percentage point**.
3. **Beats holding less equity:** pretax CAGR ≥ MIX's pretax CAGR at the same average
   equity weight.

If both pass, prefer T1 (fewer trades). If neither passes: **just hold the index fund**, or
hold less equity if crashes are the worry.

## Known limitations

- Constant cash rate (real liquid-fund yields ranged ~3.5–9%) and a constant dividend yield.
- Today's tax rules are applied retroactively (before 2018, LTCG on equity was 0%).
- Close-to-close execution; index funds have tracking error, ignored here.
- Not modelling B&H tax-harvesting favours the trend variants (see above).
