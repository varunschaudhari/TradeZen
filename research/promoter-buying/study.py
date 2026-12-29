"""
Promoter-buying study — implements PREREG.md exactly. Every constant below is copied from
the pre-registration; nothing here may be tuned after results exist.

Run (after fetch_data.py):  ../ml-filter/.venv/Scripts/python study.py
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).parent
DATA = HERE / "data"

MIN_EVENT_VALUE = 1_000_000  # ₹10 lakh
DEDUP_DAYS = 20
HOLD, HOLD_INFO = 60, 20
MIN_PRICE = 20.0
MIN_MEDIAN_VALUE = 10_000_000  # ₹1 crore
LIQ_WINDOW, MIN_TRADED = 60, 50
BAD_ABS_RET = 0.25
STATUTORY_PCT = 0.12
SLIPPAGE_PCT = {1: 0.05, 2: 0.10, 3: 0.15, 4: 0.25, 5: 0.40}
WINDOWS = {"A": ("2016-01-01", "2020-12-31"), "B": ("2021-01-01", "2026-04-30"), "Recent": ("2025-05-01", "2026-04-30")}
MIN_EVENTS = {"A": 100, "B": 100, "Recent": 40}
BOOT_N = 2000


# ── Prices → daily total returns ───────────────────────────────────────────────────────
def load_bhav() -> pd.DataFrame:
    frames = []
    for f in sorted((DATA / "bhav").glob("*.csv")):
        df = pd.read_csv(f, dtype={"symbol": str})
        df["date"] = pd.Timestamp(f.stem)
        frames.append(df)
    df = pd.concat(frames, ignore_index=True)
    for c in ("close", "prevclose", "value"):
        df[c] = pd.to_numeric(df[c], errors="coerce")
    return df


AMOUNT = r"R[se]\.?\s*-?\s*(\d+(?:\.\d+)?|\.\d+)"  # "Rs 10", "Re. 1", "Rs. - 2.80", "Rs..50"
SPLIT_RE = re.compile(r"From\s+" + AMOUNT + r".*?To\s+" + AMOUNT, re.I)
BONUS_RE = re.compile(r"Bonus\s+(\d+)\s*:\s*(\d+)", re.I)
DIV_RE = re.compile(r"Dividend\s*-?\s*" + AMOUNT, re.I)


def load_corporate_actions() -> pd.DataFrame:
    """(symbol, exDate) → F (share multiplier) and D (dividend per share)."""
    rows = []
    for f in sorted((DATA / "ca").glob("*.json")):
        for r in json.loads(f.read_text(encoding="utf-8")):
            if r.get("series") not in (None, "", "EQ"):
                continue
            subj = r.get("subject") or ""
            F, D = 1.0, 0.0
            if re.search(r"split|sub-?division|consolidat", subj, re.I) and (m := SPLIT_RE.search(subj)):
                old, new = float(m.group(1)), float(m.group(2))
                if old > 0 and new > 0:
                    F *= old / new
            if m := BONUS_RE.search(subj):
                a, b = int(m.group(1)), int(m.group(2))
                if b > 0:
                    F *= (a + b) / b
            D += sum(float(x) for x in DIV_RE.findall(subj))
            if F == 1.0 and D == 0.0:
                continue
            try:
                ex = pd.Timestamp(pd.to_datetime(r["exDate"], format="%d-%b-%Y"))
            except (KeyError, ValueError):
                continue
            rows.append((r["symbol"], ex, F, D))
    ca = pd.DataFrame(rows, columns=["symbol", "date", "F", "D"])
    return ca.groupby(["symbol", "date"], as_index=False).agg(F=("F", "prod"), D=("D", "sum"))


def build_panel():
    bhav = load_bhav()
    ca = load_corporate_actions()
    df = bhav.merge(ca, on=["symbol", "date"], how="left")
    df["F"] = df["F"].fillna(1.0)
    df["D"] = df["D"].fillna(0.0)
    df["r"] = (df["close"] * df["F"] + df["D"]) / df["prevclose"] - 1
    df.loc[~(df["prevclose"] > 0) | ~(df["close"] > 0), "r"] = np.nan
    explained = df["F"] != 1.0
    df["bad"] = (df["r"].abs() > BAD_ABS_RET) & ~explained
    wide = lambda col: df.pivot_table(index="date", columns="symbol", values=col, aggfunc="last").sort_index()
    close, value, r = wide("close"), wide("value"), wide("r")
    bad = wide("bad").reindex_like(r).fillna(False).astype(bool)
    stats = {
        "tradingDays": len(close),
        "symbols": close.shape[1],
        "caSplitBonus": int((ca["F"] != 1).sum()),
        "caDividends": int((ca["D"] > 0).sum()),
        "badStockDays": int(bad.values.sum()),
    }
    return close, value, r, bad, stats


# ── Events ─────────────────────────────────────────────────────────────────────────────
def load_events() -> tuple[pd.DataFrame, dict]:
    rows = []
    for f in sorted((DATA / "pit").glob("*.json")):
        rows += json.loads(f.read_text(encoding="utf-8"))
    df = pd.DataFrame(rows)
    n_raw = len(df)
    s = lambda c: df[c].fillna("").astype(str)
    keep = (
        s("personCategory").str.contains("promoter", case=False)
        & s("tdpTransactionType").str.strip().str.lower().eq("buy")
        & s("acqMode").str.contains("market purchase", case=False)
        & s("secType").str.contains("equity", case=False)
    )
    df = df[keep].copy()
    df["value"] = pd.to_numeric(s("secVal").str.replace(",", ""), errors="coerce")
    df["bdate"] = pd.to_datetime(df["date"].str[:11], format="%d-%b-%Y", errors="coerce")
    df = df.dropna(subset=["value", "bdate"])
    ev = df.groupby(["symbol", "bdate"], as_index=False)["value"].sum()
    return ev, {"rawDisclosures": n_raw, "promoterMarketBuys": int(keep.sum()), "symbolDays": len(ev)}


def main() -> None:
    close, value, r, bad, stats = build_panel()
    dates = close.index
    pos = {d: i for i, d in enumerate(dates)}

    # Eligibility & liquidity quintiles (data up to and including each day)
    traded = value.where(value > 0)
    med_val = traded.rolling(LIQ_WINDOW, min_periods=1).median()
    n_traded = traded.notna().rolling(LIQ_WINDOW, min_periods=1).sum()
    eligible = (close >= MIN_PRICE) & (med_val >= MIN_MEDIAN_VALUE) & (n_traded >= MIN_TRADED)
    pct = med_val.where(eligible).rank(axis=1, pct=True, ascending=False)
    quintile = np.ceil(pct * 5).clip(1, 5)

    # Growth index: bad / missing days contribute 0 (benchmark exclusion; delisted → flat)
    r_clean = r.where(~bad).fillna(0.0)
    G = (1 + r_clean).cumprod()
    bad_cum = bad.astype(int).cumsum()

    ev, ev_stats = load_events()
    ev = ev[ev["value"] >= MIN_EVENT_VALUE].copy()
    ev_stats["valueAtLeast10L"] = len(ev)
    # Entry: first trading day strictly after the broadcast date
    idx = np.searchsorted(dates.values, ev["bdate"].values, side="right")
    ev = ev[idx < len(dates)].copy()
    ev["e"] = idx[idx < len(dates)]
    ev = ev.sort_values(["symbol", "e"])
    kept, last = [], {}
    for i, row in ev.iterrows():  # de-dup repeated filings of one buying spree
        if row["symbol"] in last and row["e"] - last[row["symbol"]] <= DEDUP_DAYS:
            continue
        kept.append(i)
        last[row["symbol"]] = row["e"]
    ev = ev.loc[kept]
    ev_stats["afterDedup"] = len(ev)

    sym_cols = set(close.columns)
    ev = ev[ev["symbol"].isin(sym_cols)]
    ev_stats["matchedToPrices"] = len(ev)
    ev = ev[ev["e"] + HOLD < len(dates)]
    ev["eligible"] = [bool(eligible.iat[e, close.columns.get_loc(s)]) for s, e in zip(ev["symbol"], ev["e"])]
    ev = ev[ev["eligible"]].copy()
    ev_stats["eligibleAtEntry"] = len(ev)

    out = []
    bench_cache: dict[tuple[int, int, int], float] = {}
    for s, e, val, bd in zip(ev["symbol"], ev["e"], ev["value"], ev["bdate"]):
        c = close.columns.get_loc(s)
        q = int(quintile.iat[e, c])
        if bad_cum.iat[e + HOLD, c] - bad_cum.iat[e, c] > 0:
            out.append({"symbol": s, "dropped": "bad data"})
            continue
        rec = {"symbol": s, "entry": dates[e], "bdate": bd, "value": val, "quintile": q, "dropped": None}
        for h in (HOLD, HOLD_INFO):
            key = (e, q, h)
            if key not in bench_cache:
                cohort = (quintile.iloc[e] == q).to_numpy()
                bench_cache[key] = float(np.nanmean(G.iloc[e + h].to_numpy()[cohort] / G.iloc[e].to_numpy()[cohort] - 1))
            ret = G.iat[e + h, c] / G.iat[e, c] - 1
            cost = 2 * (STATUTORY_PCT + SLIPPAGE_PCT[q]) / 100
            rec[f"ret{h}"] = ret
            rec[f"excess{h}"] = ret - bench_cache[key]
            rec[f"net{h}"] = ret - bench_cache[key] - cost
        out.append(rec)
    res = pd.DataFrame(out)
    ev_stats["droppedBadData"] = int((res["dropped"] == "bad data").sum())
    res = res[res["dropped"].isna()].copy()
    ev_stats["final"] = len(res)

    # ── Metrics ──
    def summ(df: pd.DataFrame, h: int = HOLD) -> dict:
        x = df[f"net{h}"]
        return {
            "n": int(len(df)),
            "meanNet": round(float(x.mean()) * 100, 2) if len(df) else None,
            "medianNet": round(float(x.median()) * 100, 2) if len(df) else None,
            "winRate": round(float((x > 0).mean()) * 100, 1) if len(df) else None,
            "meanExcessGross": round(float(df[f"excess{h}"].mean()) * 100, 2) if len(df) else None,
        }

    windows = {k: res[(res["entry"] >= a) & (res["entry"] <= b)] for k, (a, b) in WINDOWS.items()}
    by_window = {k: summ(v) for k, v in windows.items()}
    by_window_20 = {k: summ(v, HOLD_INFO) for k, v in windows.items()}

    full = res[(res["entry"] >= WINDOWS["A"][0]) & (res["entry"] <= WINDOWS["B"][1])].copy()
    full["month"] = full["entry"].dt.to_period("M")
    months = full.groupby("month")["net60"].agg(["sum", "count"])
    rng = np.random.default_rng(0)
    picks = rng.integers(0, len(months), size=(BOOT_N, len(months)))
    sums, counts = months["sum"].to_numpy(), months["count"].to_numpy()
    boot = sums[picks].sum(axis=1) / counts[picks].sum(axis=1)
    ci = [round(float(v) * 100, 2) for v in np.percentile(boot, [5, 95])]

    terc = pd.qcut(full["value"], 3, labels=["small", "mid", "large"])
    dose = {k: round(float(full.loc[terc == k, "net60"].mean()) * 100, 2) for k in ["small", "mid", "large"]}
    by_quintile = {int(q): summ(g) for q, g in full.groupby("quintile")}

    checks = {
        "1. enough events": all(by_window[k]["n"] >= MIN_EVENTS[k] for k in WINDOWS),
        "2. mean net > 0 in A, B, Recent": all((by_window[k]["meanNet"] or -1) > 0 for k in WINDOWS),
        "3. full-period 90% CI excludes 0": ci[0] > 0,
        "4. large buys ≥ small buys": dose["large"] >= dose["small"],
    }
    verdict = "PASS" if all(checks.values()) else "REJECTED"

    # ── Report ──
    p = lambda v: "—" if v is None or (isinstance(v, float) and np.isnan(v)) else f"{v:+.2f}%"
    L = ["# Promoter-buying study — results", "", "Rules: [PREREG.md](PREREG.md).", ""]
    L += ["## Data", "", f"- {stats['tradingDays']} trading days, {stats['symbols']} EQ symbols (incl. later-delisted).",
          f"- Corporate actions applied: {stats['caSplitBonus']} splits/bonuses, {stats['caDividends']} dividends; "
          f"{stats['badStockDays']} unexplained >25% stock-days treated as bad data.", ""]
    L += ["## Event funnel", "", "| Step | Count |", "|---|---|"]
    L += [f"| {k} | {v:,} |" for k, v in ev_stats.items()] + [""]
    L += ["## Net excess return over 60 trading days (vs same-liquidity stocks, after costs)", "",
          "| Window | Events | Mean net | Median net | Win rate | Mean gross excess |", "|---|---|---|---|---|---|"]
    for k, m in by_window.items():
        L.append(f"| {k} {WINDOWS[k][0]} → {WINDOWS[k][1]} | {m['n']} | **{p(m['meanNet'])}** | {p(m['medianNet'])} | {m['winRate']}% | {p(m['meanExcessGross'])} |")
    L += ["", f"Full period mean net: **{p(summ(full)['meanNet'])}**, 90% month-block bootstrap interval "
          f"**{p(ci[0])} … {p(ci[1])}**.", ""]
    L += ["Dose-response (full period, mean net by event ₹ value tercile): "
          + ", ".join(f"{k} {p(v)}" for k, v in dose.items()), ""]
    L += ["### For information", "", "20-day horizon:", "", "| Window | Events | Mean net | Median net | Win rate |", "|---|---|---|---|---|"]
    L += [f"| {k} | {m['n']} | {p(m['meanNet'])} | {p(m['medianNet'])} | {m['winRate']}% |" for k, m in by_window_20.items()]
    L += ["", "By liquidity quintile (60-day, full period; Q1 = most liquid):", "", "| Quintile | Events | Mean net | Median net | Win rate |", "|---|---|---|---|---|"]
    L += [f"| Q{q} | {m['n']} | {p(m['meanNet'])} | {p(m['medianNet'])} | {m['winRate']}% |" for q, m in by_quintile.items()]
    L += ["", "## Pass mark", ""] + [f"- {'✅' if ok else '❌'} {k}" for k, ok in checks.items()]
    L += ["", f"## Verdict: **{verdict}**", ""]
    (HERE / "results.md").write_text("\n".join(L), encoding="utf-8")
    (HERE / "results.json").write_text(json.dumps({
        "stats": stats, "events": ev_stats, "byWindow": by_window, "byWindow20": by_window_20,
        "ci90": ci, "dose": dose, "byQuintile": by_quintile, "checks": checks, "verdict": verdict,
    }, indent=2, default=str), encoding="utf-8")
    print("\n".join(L))


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
