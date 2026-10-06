"""
Shared helpers for the ML trade-filter study. Every rule here is fixed by
ML-FILTER-PREREG.md — change that file first (and only before results exist).
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).parent
DATA = HERE / "data" / "trades.jsonl"
RESULTS = HERE / "results"

YEARS = {
    "Y1": ("2021-10-01", "2022-09-30"),
    "Y2": ("2022-10-01", "2023-09-30"),
    "Y3": ("2023-10-01", "2024-09-30"),
    "Y4": ("2024-10-01", "2025-09-30"),
    "Y5": ("2025-10-01", "2026-09-30"),
}
TEST_YEARS = ("Y4", "Y5")

MIN_TRADES = 50
MIN_PF = 1.3
BOOT_N = 2000


def load(path: Path = DATA) -> pd.DataFrame:
    """All gate-eligible signals with complete hold windows, one row each, plus netR and year."""
    rows = []
    with open(path, encoding="utf-8") as f:
        for line in f:
            if line.startswith('{"__done":'):
                continue
            rows.append(json.loads(line))
    df = pd.json_normalize(rows, sep="_")
    df.columns = [c.removeprefix("features_") for c in df.columns]
    df = df.loc[:, ~df.columns.duplicated()]  # plannedHold is both top-level and a feature (same value)
    df = df[~df["windowTruncated"]].copy()
    df["netR"] = df["rMultiple"] - df["costInR"]
    df["year"] = None
    for y, (a, b) in YEARS.items():
        df.loc[(df["date"] >= a) & (df["date"] <= b), "year"] = y
    return df[df["year"].notna()].sort_values(["symbol", "date"]).reset_index(drop=True)


def no_overlap(df: pd.DataFrame) -> pd.DataFrame:
    """Per symbol, take a signal only after the previous taken trade's exit date."""
    keep = []
    for _, g in df.sort_values(["symbol", "date"]).groupby("symbol", sort=False):
        last_exit = ""
        for idx, date, exit_date in zip(g.index, g["date"], g["exitDate"]):
            if date > last_exit:
                keep.append(idx)
                last_exit = exit_date
    return df.loc[keep]


def _pf(x: np.ndarray) -> float:
    gains, losses = x[x > 0].sum(), -x[x < 0].sum()
    return float("inf") if losses == 0 else float(gains / losses)


def metrics(trades: pd.DataFrame, seed: int = 0) -> dict:
    x = trades["netR"].to_numpy()
    n = len(x)
    if n == 0:
        return {"n": 0}
    out = {
        "n": n,
        "winRate": round(float((x > 0).mean() * 100), 1),
        "grossR": round(float(trades["rMultiple"].mean()), 3),
        "cost": round(float(trades["costInR"].mean()), 3),
        "expectancy": round(float(x.mean()), 3),
        "totalR": round(float(x.sum()), 1),
        "pf": round(_pf(x), 2),
    }
    if n >= 10:
        rng = np.random.default_rng(seed)
        samples = x[rng.integers(0, n, size=(BOOT_N, n))]
        exp_b = samples.mean(axis=1)
        pf_b = np.array([_pf(s) for s in samples])
        out["expectancyCI90"] = [round(float(v), 3) for v in np.percentile(exp_b, [5, 95])]
        out["pfCI90"] = [round(float(v), 2) for v in np.percentile(pf_b, [5, 95])]
    return out


def pass_check(m: dict, base: dict) -> dict:
    """Pre-registered pass mark conditions 1–5 for one test year."""
    if m.get("n", 0) == 0:
        return {"pass": False, "failed": ["no trades"]}
    checks = {
        f"n >= {MIN_TRADES}": m["n"] >= MIN_TRADES,
        "expectancy > 0": m["expectancy"] > 0,
        "expectancy > baseline": m["expectancy"] > base["expectancy"],
        "totalR >= baseline": m["totalR"] >= base["totalR"],
        f"PF >= {MIN_PF}": m["pf"] >= MIN_PF,
    }
    return {"pass": all(checks.values()), "failed": [k for k, ok in checks.items() if not ok]}


def per_year(trades: pd.DataFrame) -> dict:
    return {y: metrics(trades[trades["year"] == y]) for y in YEARS}


def fmt_row(label: str, m: dict) -> str:
    if m.get("n", 0) == 0:
        return f"| {label} | 0 | | | | | | | |"
    ci = m.get("expectancyCI90", ["", ""])
    return (
        f"| {label} | {m['n']} | {m['winRate']}% | {m['grossR']:+.3f} | {m['cost']:.3f} | "
        f"**{m['expectancy']:+.3f}** | {ci[0]} … {ci[1]} | {m['totalR']:+.1f} | {m['pf']} |"
    )


TABLE_HEAD = (
    "| Year | Trades | Win | Gross R | Cost R | Net R / trade | 90% CI | Total net R | PF |\n"
    "|---|---|---|---|---|---|---|---|---|"
)
