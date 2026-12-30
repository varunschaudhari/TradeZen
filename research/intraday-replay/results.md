# Intraday Breakout Replay — Results

_Run 2026-12-30 under [PREREG.md](PREREG.md). 100 symbols downloaded (99 stocks plus Nifty),
55 usable sessions, 2026-10-08 → 2026-12-29. Raw numbers: `results.json`._

Paper sizing as in the live app (₹1L virtual capital, 0.5% risk). ₹ per trade, net of costs.

| ID | Trades | Win | Gross | Cost | **Net** | PF | t (daily) | 1st half | 2nd half | Verdict |
|---|---|---|---|---|---|---|---|---|---|---|
| B live rule | 134 | 49% | +43.5 | 51.6 | **−8.1** | 0.90 | −0.43 | −21.0 | +1.8 | baseline |
| V1 target ≥ stop | 0 | – | – | – | – | – | – | – | – | Rejected (cannot trade) |
| V2 mid-range stop | 131 | 50% | +82.7 | 87.4 | **−4.7** | 0.97 | −0.18 | −31.4 | +15.9 | Rejected |
| V3 no target | 134 | 44% | +35.2 | 51.6 | **−16.4** | 0.81 | −0.89 | −25.1 | −9.8 | Rejected |
| V4 time stop | 134 | 46% | +33.8 | 51.6 | **−17.8** | 0.78 | −1.09 | −28.0 | −10.0 | Rejected |

**No variant passes. The live rule itself loses after costs:** gross profit exists (+₹5,832 over
134 trades) but costs (₹6,912) are larger.

- **V1 was a badly formed idea.** The target is one range-height beyond the range and the stop is
  the opposite edge, so once price has broken out the target is always nearer than the stop.
- **V4** has now lost here as well; don't promote the shadow time stop on the current evidence.
- **Top 25 by live shortlist score (secondary, not a pass test):** 29 trades, B +31.9 net/trade,
  t 0.87; V3 +65.9, t 1.37. Too few trades, and picked out after the fact. Not evidence.

**Check against live:** 17 of the 23 live ORB trades in this period appear in the replay, all 17
with the same exit reason. Two of the six missing are the target-already-passed trades now skipped.

**Limits:** under three months, one market phase, today's index members, no live-quote "faded"
check or earnings filter.
