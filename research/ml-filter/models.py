"""
Step 3 of ML-FILTER-PREREG.md — V3 (logistic regression) and V4 (LightGBM) filters on
today's BUY rule. Every setting below is copied from the pre-registration; nothing here
may be tuned after seeing Y4/Y5.

Run:  .venv/Scripts/python models.py
"""

from __future__ import annotations

import hashlib
import json
import sys
import time

import numpy as np
import pandas as pd
from lightgbm import LGBMClassifier
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from common import RESULTS, TABLE_HEAD, TEST_YEARS, YEARS, fmt_row, load, metrics, no_overlap, pass_check

NUMERIC = [
    "ret1d", "ret5d", "ret20d", "ret60d", "ret120d", "rsi14", "volRatio", "bbPctB", "atrPct",
    "macdHistPct", "distEma20Pct", "distEma50Pct", "distEma200Pct", "ema50Slope10Pct",
    "below52wHighPct", "rs20d", "rs60d", "mom6m", "riskPct", "entryBelowClosePct", "plannedHold",
    "compositeScore", "gatesPassed", "niftyDistEma20Pct", "niftyDistEma50Pct", "niftyDistEma200Pct",
    "niftyRet20d",
]
TIERS = ["NEXT50", "MIDCAP150", "SMALLCAP100"]  # one-hot; NIFTY50 is the reference level
FOLDS = {"Y4": ["Y1", "Y2", "Y3"], "Y5": ["Y1", "Y2", "Y3", "Y4"]}
LGBM_PARAMS = dict(
    num_leaves=15, max_depth=4, learning_rate=0.03, n_estimators=300, min_child_samples=200,
    subsample=0.7, subsample_freq=1, colsample_bytree=0.7, reg_lambda=5.0, verbose=-1,
)
SEEDS = range(5)


def design(df: pd.DataFrame) -> pd.DataFrame:
    X = df[NUMERIC].astype(float).copy()
    for t in TIERS:
        X[f"tier_{t}"] = (df["tier"] == t).astype(float)
    return X


class LgbmSeedAverage:
    """V4: LightGBM averaged over 5 seeds (fixed params, no early stopping)."""

    def fit(self, X, y):
        self.models = [LGBMClassifier(random_state=s, **LGBM_PARAMS).fit(X, y) for s in SEEDS]
        return self

    def predict_proba(self, X):
        return np.mean([m.predict_proba(X) for m in self.models], axis=0)

    def importance(self, columns) -> dict:
        gain = np.mean([m.booster_.feature_importance("gain") for m in self.models], axis=0)
        return dict(sorted(zip(columns, gain.round(1)), key=lambda kv: -kv[1]))


def new_model(kind: str):
    if kind == "V3":
        return make_pipeline(
            SimpleImputer(strategy="median"), StandardScaler(), LogisticRegression(C=0.1, max_iter=2000)
        )
    return LgbmSeedAverage()


def fit(kind: str, train: pd.DataFrame):
    return new_model(kind).fit(design(train), (train["netR"] > 0).astype(int))


def score(model, rows: pd.DataFrame) -> np.ndarray:
    return model.predict_proba(design(rows))[:, 1]


def cutoff(kind: str, train: pd.DataFrame, train_years: list[str]) -> float:
    """Median leave-one-year-out score over training-year BUY rows (pre-registered)."""
    oof = []
    for y in train_years:
        a, b = YEARS[y]
        held = train[(train["year"] == y) & (train["verdict"] == "BUY")]
        rest = train[train["year"] != y]
        rest = rest[~((rest["date"] <= b) & (rest["exitDate"] >= a))]  # purge windows touching y
        if len(held):
            oof.append(score(fit(kind, rest), held))
    return float(np.median(np.concatenate(oof)))


def run_fold(kind: str, df: pd.DataFrame, test_year: str, train_syms=None, eval_syms=None) -> dict:
    train_years = FOLDS[test_year]
    start = YEARS[test_year][0]
    train = df[df["year"].isin(train_years) & (df["exitDate"] < start)]  # purge
    if train_syms is not None:
        train = train[train["symbol"].isin(train_syms)]
    cut = cutoff(kind, train, train_years)
    model = fit(kind, train)

    test = df[df["year"] == test_year]
    if eval_syms is not None:
        test = test[test["symbol"].isin(eval_syms)]
    buys = test[test["verdict"] == "BUY"].copy()
    buys["score"] = score(model, buys)
    kept = buys[buys["score"] >= cut]

    out = {
        "trainRows": len(train),
        "cutoff": round(cut, 4),
        "keptShareOfBuys": round(len(kept) / len(buys), 3),
        "aucOnBuys": round(float(roc_auc_score(buys["netR"] > 0, buys["score"])), 3),
        "baseline": metrics(no_overlap(buys)),
        "filtered": metrics(no_overlap(kept)),
    }
    if kind == "V4" and train_syms is None:
        out["topFeatures"] = dict(list(model.importance(design(train).columns).items())[:8])
    return out


def sha_group(symbol: str) -> int:
    return int(hashlib.sha1(symbol.encode()).hexdigest(), 16) % 2


def main() -> None:
    df = load()
    groups = df["symbol"].drop_duplicates().map(lambda s: (s, sha_group(s)))
    group_a = {s for s, g in groups if g == 0}
    group_b = {s for s, g in groups if g == 1}

    names = {"V3": "V3 — Logistic regression filter", "V4": "V4 — LightGBM filter"}
    lines = [
        "# Step 3 — ML filters (V3, V4)",
        "",
        "Train on all gate-eligible signals in earlier years (purged), score test-year BUYs, keep "
        "those at or above the pre-registered cut-off, then one open trade per symbol. Baseline = all "
        "test-year BUYs under the same overlap rule.",
        "",
        f"Fresh-names check: trained on group A ({len(group_a)} symbols), judged on group B "
        f"({len(group_b)} symbols) only.",
        "",
    ]
    report = {}
    for kind in ("V3", "V4"):
        t0 = time.time()
        main_res = {y: run_fold(kind, df, y) for y in TEST_YEARS}
        fresh_res = {y: run_fold(kind, df, y, train_syms=group_a, eval_syms=group_b) for y in TEST_YEARS}

        checks = {y: pass_check(main_res[y]["filtered"], main_res[y]["baseline"]) for y in TEST_YEARS}
        for y in TEST_YEARS:
            f, b = fresh_res[y]["filtered"], fresh_res[y]["baseline"]
            fresh_ok = f.get("n", 0) > 0 and f["expectancy"] > 0 and f["expectancy"] > b["expectancy"]
            if not fresh_ok:
                checks[y]["pass"] = False
                checks[y]["failed"].append("fresh names: expectancy > 0 and > baseline")
        ok = all(c["pass"] for c in checks.values())
        report[kind] = {"main": main_res, "freshNames": fresh_res, "checks": checks, "pass": ok}

        lines += [f"## {names[kind]}", "", TABLE_HEAD]
        for y in TEST_YEARS:
            lines.append(fmt_row(f"{y} baseline", main_res[y]["baseline"]))
            lines.append(fmt_row(f"{y} filtered", main_res[y]["filtered"]))
        lines += ["", "Fresh names (group B):", "", TABLE_HEAD]
        for y in TEST_YEARS:
            lines.append(fmt_row(f"{y} baseline", fresh_res[y]["baseline"]))
            lines.append(fmt_row(f"{y} filtered", fresh_res[y]["filtered"]))
        lines.append("")
        for y in TEST_YEARS:
            r = main_res[y]
            lines.append(
                f"- {y}: cut-off {r['cutoff']}, kept {r['keptShareOfBuys']:.0%} of BUYs, "
                f"AUC on BUYs {r['aucOnBuys']} — "
                + ("PASS" if checks[y]["pass"] else "FAIL — " + ", ".join(checks[y]["failed"]))
            )
        if kind == "V4":
            top = ", ".join(main_res["Y5"]["topFeatures"])
            lines.append(f"- Top features by gain (Y5 model): {top}")
        lines += [f"- **Verdict: {'PASS' if ok else 'REJECTED'}** ({time.time() - t0:.0f}s)", ""]
        print(f"{kind} done in {time.time() - t0:.0f}s", flush=True)

    RESULTS.mkdir(exist_ok=True)
    (RESULTS / "models.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    (RESULTS / "models.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print("\n".join(lines))


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")  # Windows console defaults to cp1252
    main()
