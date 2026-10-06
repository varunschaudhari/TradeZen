"""
Step 2 of ML-FILTER-PREREG.md — no ML. Per-year results for today's BUY rule (baseline)
and the two pre-registered simple rules V1 (no gap-up chase) and V2 (Nifty > 50-EMA),
judged against the fixed pass mark on Y4 and Y5, plus the step-2 stop rule.

Run:  ../../python-service/venv/Scripts/python baseline.py
"""

from __future__ import annotations

import json
import sys

from common import (
    MIN_TRADES, RESULTS, TABLE_HEAD, TEST_YEARS, YEARS,
    fmt_row, load, no_overlap, pass_check, per_year,
)

GAP_MAX_PCT = 1.0  # V1 — fixed in the pre-registration


def main() -> None:
    df = load()
    buy = df["verdict"] == "BUY"

    variants = {
        "ALL eligible (context only)": df,
        "BASELINE — BUY rule": df[buy],
        "V1 — BUY, skip gap > 1%": df[buy & (df["gapPct"] <= GAP_MAX_PCT)],
        "V2 — BUY, Nifty > 50-EMA": df[buy & (df["niftyDistEma50Pct"] > 0)],
    }
    results = {name: per_year(no_overlap(rows)) for name, rows in variants.items()}
    base = results["BASELINE — BUY rule"]

    lines = [
        "# Step 2 — Baseline and simple rules (no ML)",
        "",
        f"Dataset: {len(df):,} gate-eligible signals with complete windows, "
        f"{df['symbol'].nunique()} symbols, {df['date'].min()} → {df['date'].max()}. "
        f"BUY signals before overlap rule: {int(buy.sum()):,}.",
        "",
        "Net R = gross R − cost R. Trades = signals passing the rule, then one open trade per symbol.",
        "",
    ]

    # Stop rule: the baseline must have enough trades in both test years.
    short = [y for y in TEST_YEARS if base[y].get("n", 0) < MIN_TRADES]
    stop = bool(short)

    verdicts = {}
    for name, yearly in results.items():
        lines += [f"## {name}", "", TABLE_HEAD]
        lines += [fmt_row(y + (" (test)" if y in TEST_YEARS else ""), yearly[y]) for y in YEARS]
        lines.append("")
        if name.startswith("V"):
            checks = {y: pass_check(yearly[y], base[y]) for y in TEST_YEARS}
            ok = all(c["pass"] for c in checks.values())
            verdicts[name] = {"pass": ok, "checks": checks}
            for y, c in checks.items():
                lines.append(f"- {y}: {'PASS' if c['pass'] else 'FAIL — ' + ', '.join(c['failed'])}")
            lines += [f"- **Verdict: {'PASS' if ok else 'REJECTED'}**", ""]

    lines += ["## Stop rule (step 2)", ""]
    if stop:
        lines.append(
            f"**STOP.** Baseline has fewer than {MIN_TRADES} trades in {', '.join(short)} — "
            "the ML pass mark can't be measured. Redesign before any ML."
        )
    else:
        lines.append(
            f"Baseline has ≥ {MIN_TRADES} trades in both test years — the ML step (step 3) is measurable."
        )

    RESULTS.mkdir(exist_ok=True)
    (RESULTS / "baseline.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    (RESULTS / "baseline.json").write_text(
        json.dumps({"results": results, "verdicts": verdicts, "stop": stop}, indent=2), encoding="utf-8"
    )
    print("\n".join(lines))


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")  # Windows console defaults to cp1252
    main()
