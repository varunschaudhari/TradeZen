"""
Index trend-following study — see PREREG.md. Every constant below is copied from the
pre-registration; nothing here may be tuned after results exist.

Run:  ../ml-filter/.venv/Scripts/python trend.py
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).parent
END = "2026-09-30"

DIV, TER = 0.013, 0.002
CASH, CASH_TER = 0.060, 0.002
SWITCH = 0.001
STCG, LTCG, LTCG_EXEMPT, SLAB = 0.20, 0.125, 125_000, 0.30
CAPITAL = 1_000_000

MAX_DD_RATIO = 0.60
MAX_CAGR_GIVEUP = 0.010


def load(name: str) -> tuple[pd.Series, pd.Series]:
    s = pd.read_csv(HERE / "data" / f"{name}.csv", parse_dates=["date"]).set_index("date")["Close"]
    s = s[s.index <= END].astype(float)
    return s, s.rolling(200).mean()


# ── Signals: desired state after each close (True = equity) ─────────────────────
def t1_monthly(close: pd.Series, sma: pd.Series) -> pd.Series:
    above = close > sma
    month_end = pd.Series(close.index.month, index=close.index) != pd.Series(
        close.index.month, index=close.index
    ).shift(-1)
    return above.where(month_end)  # NaN between month-ends; filled per window


def t2_band(close: pd.Series, sma: pd.Series) -> pd.Series:
    out, state = [], None
    for c, m in zip(close.to_numpy(), sma.to_numpy()):
        if np.isnan(m):
            out.append(np.nan)
            continue
        if state is None:
            state = c > m
        elif not state and c > 1.02 * m:
            state = True
        elif state and c < 0.98 * m:
            state = False
        out.append(state)
    return pd.Series(out, index=close.index, dtype="object")


def held_state(signal: pd.Series, close: pd.Series, sma: pd.Series, idx: pd.DatetimeIndex) -> np.ndarray:
    """State held after each close in the window: day-one allocation, then trades at t+1's close."""
    target = signal.reindex(idx)
    target.iloc[0] = bool(close.loc[idx[0]] > sma.loc[idx[0]]) if pd.isna(target.iloc[0]) else target.iloc[0]
    target = target.ffill().astype(bool)
    executed = target.shift(1)
    executed.iloc[0] = target.iloc[0]
    return executed.astype(bool).to_numpy()


# ── Portfolio simulation ─────────────────────────────────────────────────────────
def fy(d: pd.Timestamp) -> int:
    return d.year if d.month >= 4 else d.year - 1


def simulate(close: pd.Series, state: np.ndarray, tax: bool) -> dict:
    dates, px = close.index, close.to_numpy()
    n = len(px)
    eq_carry, cash_rate = 1 + DIV - TER, 1 + CASH - CASH_TER
    ledger = {"st": 0.0, "lt": 0.0, "cash": 0.0}

    def realize(gain: float, was_eq: bool, bought: pd.Timestamp, d: pd.Timestamp) -> None:
        if not was_eq:
            ledger["cash"] += gain
        elif (d - bought).days > 365:
            ledger["lt"] += gain
        else:
            ledger["st"] += gain

    def settle() -> float:
        st, lt = ledger["st"], ledger["lt"]
        if st < 0:
            lt, st = lt + st, 0.0
        due = STCG * st + LTCG * max(0.0, lt - LTCG_EXEMPT) + SLAB * max(0.0, ledger["cash"])
        ledger.update(st=0.0, lt=0.0, cash=0.0)
        return due

    hold = bool(state[0])
    V = CAPITAL * (1 - SWITCH) if hold else CAPITAL
    basis, bought = V, dates[0]
    values, taxes = np.empty(n), 0.0
    values[0] = V
    switches = 0
    for i in range(1, n):
        d = dates[i]
        yrs = (d - dates[i - 1]).days / 365
        V *= (px[i] / px[i - 1]) * eq_carry**yrs if hold else cash_rate**yrs
        if bool(state[i]) != hold:
            if hold:
                V *= 1 - SWITCH
            realize(V - basis, hold, bought, d)
            hold = bool(state[i])
            if hold:
                V *= 1 - SWITCH
            basis, bought = V, d
            switches += 1
        if tax and i + 1 < n and fy(dates[i + 1]) != fy(d):
            due = settle()
            if due:
                basis *= (V - due) / V
                V -= due
                taxes += due
        values[i] = V

    final = V * (1 - SWITCH) if hold else V  # liquidate at the end (both strategies)
    realize(final - basis, hold, bought, dates[-1])
    if tax:
        due = settle()
        final -= due
        taxes += due
    return {"final": final, "values": values, "switches": switches, "taxes": taxes}


def simulate_mix(close: pd.Series, w: float) -> np.ndarray:
    """Pretax static mix, rebalanced on each FY's last trading day."""
    dates, px = close.index, close.to_numpy()
    eq_carry, cash_rate = 1 + DIV - TER, 1 + CASH - CASH_TER
    E, C = CAPITAL * w, CAPITAL * (1 - w)
    values = np.empty(len(px))
    values[0] = CAPITAL
    for i in range(1, len(px)):
        yrs = (dates[i] - dates[i - 1]).days / 365
        E *= (px[i] / px[i - 1]) * eq_carry**yrs
        C *= cash_rate**yrs
        if i + 1 < len(px) and fy(dates[i + 1]) != fy(dates[i]):
            E, C = (E + C) * w, (E + C) * (1 - w)
        values[i] = E + C
    return values


# ── Metrics ──────────────────────────────────────────────────────────────────────
def cagr(final: float, idx: pd.DatetimeIndex) -> float:
    return (final / CAPITAL) ** (365.25 / (idx[-1] - idx[0]).days) - 1


def max_dd(values: np.ndarray) -> float:
    return float((values / np.maximum.accumulate(values) - 1).min())


def worst_year(values: np.ndarray, idx: pd.DatetimeIndex) -> float:
    s = pd.Series(values, index=idx)
    year_end = s.groupby(s.index.year).last()
    prev = year_end.shift(1)
    prev.iloc[0] = CAPITAL
    return float((year_end / prev - 1).min())


def evaluate(name: str, close: pd.Series, sma: pd.Series, start: str | None, end: str) -> dict:
    first_valid = sma.first_valid_index()
    s = max(pd.Timestamp(start), first_valid) if start else first_valid
    idx = close.loc[s:end].index
    c = close.loc[idx]
    rows = {}

    bh_state = np.ones(len(idx), dtype=bool)
    bh_pre, bh_tax = simulate(c, bh_state, False), simulate(c, bh_state, True)
    rows["B&H"] = summarize(bh_pre, bh_tax, idx, bh_state)

    for vid, fn in (("T1", t1_monthly), ("T2", t2_band)):
        state = held_state(fn(close, sma), close, sma, idx)
        pre, post = simulate(c, state, False), simulate(c, state, True)
        rows[vid] = summarize(pre, post, idx, state)
        w = rows[vid]["inEquity"]
        mix = simulate_mix(c, w)
        rows[f"MIX@{vid}"] = {
            "pretaxCagr": cagr(mix[-1], idx), "afterTaxCagr": None, "finalAfterTax": None,
            "maxDD": max_dd(mix), "worstYear": worst_year(mix, idx), "inEquity": w, "switches": 0,
        }
    return {"window": name, "from": str(idx[0].date()), "to": str(idx[-1].date()), "rows": rows}


def summarize(pre: dict, post: dict, idx, state) -> dict:
    return {
        "pretaxCagr": cagr(pre["final"], idx),
        "afterTaxCagr": cagr(post["final"], idx),
        "finalAfterTax": post["final"],
        "maxDD": max_dd(pre["values"]),
        "worstYear": worst_year(pre["values"], idx),
        "inEquity": float(state.mean()),
        "switches": pre["switches"],
    }


def check(win: dict, vid: str) -> dict:
    r, bh, mix = win["rows"][vid], win["rows"]["B&H"], win["rows"][f"MIX@{vid}"]
    conds = {
        "maxDD <= 60% of B&H": abs(r["maxDD"]) <= MAX_DD_RATIO * abs(bh["maxDD"]),
        "after-tax CAGR >= B&H - 1pp": r["afterTaxCagr"] >= bh["afterTaxCagr"] - MAX_CAGR_GIVEUP,
        "pretax CAGR >= MIX": r["pretaxCagr"] >= mix["pretaxCagr"],
    }
    return {"pass": all(conds.values()), "failed": [k for k, ok in conds.items() if not ok]}


def pct(x) -> str:
    return "—" if x is None else f"{x * 100:+.1f}%"


def main() -> None:
    nifty, nifty_sma = load("nifty50")
    sensex, sensex_sma = load("sensex")
    windows = [
        evaluate("Nifty full", nifty, nifty_sma, None, END),
        evaluate("Nifty H1", nifty, nifty_sma, None, "2017-06-30"),
        evaluate("Nifty H2", nifty, nifty_sma, "2017-07-01", END),
        evaluate("Sensex full", sensex, sensex_sma, None, END),
    ]

    lines = ["# Index trend-following — results", "", "Rules: [PREREG.md](PREREG.md). ₹10L start.", ""]
    verdicts = {}
    for win in windows:
        lines += [
            f"## {win['window']} ({win['from']} → {win['to']})", "",
            "| Strategy | Pretax CAGR | After-tax CAGR | Final after tax | Max drawdown | Worst year | In equity | Switches |",
            "|---|---|---|---|---|---|---|---|",
        ]
        for k, r in win["rows"].items():
            final = "—" if r["finalAfterTax"] is None else f"₹{r['finalAfterTax'] / 1e5:,.1f}L"
            lines.append(
                f"| {k} | {pct(r['pretaxCagr'])} | {pct(r['afterTaxCagr'])} | {final} | "
                f"{pct(r['maxDD'])} | {pct(r['worstYear'])} | {r['inEquity']:.0%} | {r['switches']} |"
            )
        lines.append("")
        for vid in ("T1", "T2"):
            c = check(win, vid)
            verdicts.setdefault(vid, []).append((win["window"], c))
            lines.append(f"- {vid}: " + ("PASS" if c["pass"] else "FAIL — " + ", ".join(c["failed"])))
        lines.append("")

    lines += ["## Verdict", ""]
    for vid, results in verdicts.items():
        ok = all(c["pass"] for _, c in results)
        failed_in = [w for w, c in results if not c["pass"]]
        lines.append(f"- **{vid}: {'PASS' if ok else 'REJECTED'}**" + ("" if ok else f" (failed in: {', '.join(failed_in)})"))

    (HERE / "results.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    (HERE / "results.json").write_text(
        json.dumps(windows, indent=2, default=lambda o: None), encoding="utf-8"
    )
    print("\n".join(lines))


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
