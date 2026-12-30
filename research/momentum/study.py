"""Cross-sectional momentum study: implements PREREG.md. Nothing here may be tuned after results exist.

Run (after panel.py):  python study.py
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd

from study_funds import is_fund

HERE = Path(__file__).parent

CAPITAL = 1_000_000
STATUTORY, SLIP = 0.0012, {1: .0005, 2: .0010, 3: .0015, 4: .0025, 5: .0040}
STCG, LTCG, LT_EXEMPT, DIV_TAX = 0.20, 0.125, 125_000, 0.30
NIFTY_CARRY, NIFTY_COST = 0.013 - 0.002, 0.001
TOP, RULES = 20, {"M1": 20, "M2": 40}
UNIVERSE, STALE = 500, 20
UNLABELLED_SPLITS = [("2017-01-04", "JSWSTEEL"), ("2017-02-07", "LTFOODS"), ("2016-11-11", "ICIL"),
                     ("2024-10-18", "HEG"), ("2016-11-17", "KARURVYSYA"), ("2016-10-19", "CAPLIPOINT"),
                     ("2016-10-26", "BHAGERIA"), ("2016-11-29", "KPRMILL"), ("2016-12-15", "ALANKIT")]
WINDOWS = {"A": ("2016-10-01", "2020-12-31"), "B": ("2021-01-01", "2026-09-30"),
           "Full": ("2016-10-01", "2026-09-30"), "Last12m": ("2025-10-01", "2026-09-30")}


class Tax:
    """Capital-gains ledger with loss carry-forward."""

    def __init__(self):
        self.st = self.lt = self.cf_st = self.cf_lt = self.paid = 0.0

    def add(self, gain, days):
        if days > 365:
            self.lt += gain
        else:
            self.st += gain

    def settle(self):
        st, lt = self.st - self.cf_st, self.lt - self.cf_lt
        if st < 0 and lt > 0:  # short-term losses may offset long-term gains, not the reverse
            use = min(-st, lt)
            st, lt = st + use, lt - use
        self.cf_st, self.cf_lt = max(0.0, -st), max(0.0, -lt)
        due = STCG * max(0.0, st) + LTCG * max(0.0, lt - LT_EXEMPT)
        self.st = self.lt = 0.0
        self.paid += due
        return due


def fy(d):
    return d.year if d.month >= 4 else d.year - 1


def load():
    p = pd.read_pickle(HERE / "data" / "panel.pkl")
    keep = [s for s in p["close"].columns if not is_fund(s)]
    close, value, r, bad = (p[k][keep] for k in ("close", "value", "r", "bad"))
    rs = p["restructure"]
    noticed = pd.DataFrame(False, index=close.index, columns=keep)
    cols, rows = {s: i for i, s in enumerate(keep)}, {d: i for i, d in enumerate(close.index)}
    arr = noticed.to_numpy(copy=True)
    for s, d in zip(rs["symbol"], rs["date"]):
        if s in cols and d in rows:
            arr[rows[d], cols[s]] = True
    for d, s in UNLABELLED_SPLITS:
        arr[rows[pd.Timestamp(d)], cols[s]] = True
    R = np.where(bad.to_numpy() & arr, 0.0, r.to_numpy())
    R = np.nan_to_num(R, nan=0.0)
    return close, value, R, bad.to_numpy() & ~arr, p["divyield"][keep].to_numpy()


def month_ends(dates):
    m = dates.year * 12 + dates.month
    return [i for i in range(len(dates) - 1) if m[i] != m[i + 1]]


class Study:
    def __init__(self):
        self.close, value, self.R, bad, self.dy = load()
        self.dates = self.close.index
        traded = value.where(value > 0)
        self.med = traded.rolling(60, min_periods=1).median()
        n = traded.notna().rolling(60, min_periods=1).sum()
        self.elig = ((self.close >= 20) & (self.med >= 1e7) & (n >= 50)).to_numpy()
        self.med = self.med.to_numpy()
        self.logG = np.log1p(np.maximum(self.R, -0.999)).cumsum(axis=0)
        self.badcum = bad.cumsum(axis=0)
        self.has = self.close.notna().to_numpy()
        self.first = np.where(self.has.any(axis=0), self.has.argmax(axis=0), 10**9)
        n_days = np.arange(len(self.dates))[:, None]
        self.last = np.maximum.accumulate(np.where(self.has, n_days, -1), axis=0)
        nif = pd.read_csv(HERE.parent / "index-trend/data/nifty50.csv", parse_dates=["date"]).set_index("date")["Close"]
        self.nifty = nif.reindex(self.dates).ffill().to_numpy()
        self._rank = {}

    def rank(self, t):
        """(ordered candidate columns, cost per side by column, universe columns) using data up to t."""
        if t not in self._rank:
            el = np.flatnonzero(self.elig[t])
            order = el[np.argsort(-self.med[t, el], kind="stable")]
            cost = np.full(self.R.shape[1], STATUTORY + SLIP[5])
            for k, c in enumerate(order):
                cost[c] = STATUTORY + SLIP[min(5, 1 + k * 5 // len(order))]
            uni = order[:UNIVERSE]
            ok = uni[(self.first[uni] <= t - 252) & (self.badcum[t, uni] == self.badcum[t - 252, uni])]
            m12 = self.logG[t - 21, ok] - self.logG[t - 252, ok]
            m6 = self.logG[t - 21, ok] - self.logG[t - 126, ok]
            score = pd.Series(m12).rank(pct=True).to_numpy() + pd.Series(m6).rank(pct=True).to_numpy()
            self._rank[t] = (ok[np.argsort(-score, kind="stable")], cost, uni)
        return self._rank[t]

    def span(self, w):
        a, b = (pd.Timestamp(x) for x in WINDOWS[w])
        i = np.flatnonzero((self.dates >= a) & (self.dates <= b))
        return i[0], i[-1]

    def run(self, rule, w, tax, offset=0):
        s, e = self.span(w)
        forms = [t + offset for t in month_ends(self.dates)]
        exec_at = {t + 1: t for t in forms if s < t + 1 <= e}
        exec_at[s] = max(t for t in forms if t < s)  # opening portfolio from the last ranking before s
        keep_n, led = RULES[rule], Tax()
        pos, cash = {}, float(CAPITAL)  # col -> [value, basis, buy index]
        vals, traded, stale = [], 0.0, 0
        for i in range(s, e + 1):
            if i > s:
                for c, p in pos.items():
                    p[0] *= 1 + self.R[i, c] - (DIV_TAX * self.dy[i, c] if tax else 0.0)
            if i in exec_at:
                order, cost, _ = self.rank(exec_at[i])
                stay = set(order[:keep_n].tolist())
                for c in list(pos):
                    dead = i - self.last[i, c] >= STALE
                    if dead or c not in stay:
                        v, basis, b = pos.pop(c)
                        net = v * (1 - cost[c])
                        led.add(net - basis, (self.dates[i] - self.dates[b]).days)
                        cash += net
                        traded += v
                        stale += dead
                new = [c for c in order.tolist() if c not in pos and self.has[i, c]][: TOP - len(pos)]
                if new:
                    each = cash / len(new)
                    for c in new:
                        pos[c] = [each * (1 - cost[c]), each, i]
                    cash = 0.0
            total = cash + sum(p[0] for p in pos.values())
            if tax and i < e and fy(self.dates[i + 1]) != fy(self.dates[i]):
                due = led.settle()
                k = 1 - due / total
                for p in pos.values():
                    p[0] *= k
                    p[1] *= k
                cash *= k
                total -= due
            vals.append(total)
        final = cash
        for c, (v, basis, b) in pos.items():
            net = v * (1 - cost[c])
            led.add(net - basis, (self.dates[e] - self.dates[b]).days)
            final += net
        if tax:
            final -= led.settle()
        yrs = (self.dates[e] - self.dates[s]).days / 365.25
        return dict(final=final, cagr=(final / CAPITAL) ** (1 / yrs) - 1, vals=np.array(vals),
                    turnover=traded / np.mean(vals) / yrs, tax=led.paid, stale=int(stale))

    def index_fund(self, w, tax):
        s, e = self.span(w)
        yrs = np.array([(self.dates[i] - self.dates[s]).days / 365 for i in range(s, e + 1)])
        vals = CAPITAL * (1 - NIFTY_COST) * self.nifty[s:e + 1] / self.nifty[s] * (1 + NIFTY_CARRY) ** yrs
        final = vals[-1] * (1 - NIFTY_COST)
        if tax:
            led = Tax()
            led.add(final - CAPITAL, (self.dates[e] - self.dates[s]).days)
            final -= led.settle()
        y = (self.dates[e] - self.dates[s]).days / 365.25
        return dict(final=final, cagr=(final / CAPITAL) ** (1 / y) - 1, vals=vals)

    def universe(self, w):
        """Equal-weight 500, monthly refresh, before costs and tax."""
        s, e = self.span(w)
        forms = month_ends(self.dates)
        exec_at = {t + 1: t for t in forms if s < t + 1 <= e}
        cur, v, vals = self.rank(max(t for t in forms if t < s))[2], float(CAPITAL), [float(CAPITAL)]
        g = np.ones(len(cur))
        for i in range(s + 1, e + 1):
            g = g * (1 + self.R[i, cur])
            vals.append(v * g.mean())
            if i in exec_at:
                v, cur = vals[-1], self.rank(exec_at[i])[2]
                g = np.ones(len(cur))
        y = (self.dates[e] - self.dates[s]).days / 365.25
        return dict(cagr=(vals[-1] / CAPITAL) ** (1 / y) - 1, vals=np.array(vals))

    def periodic(self, vals, w, freq):
        s, e = self.span(w)
        x = pd.Series(vals, index=self.dates[s:e + 1]).resample(freq).last()
        return x / x.shift(1).fillna(CAPITAL) - 1


def max_dd(v):
    return float((v / np.maximum.accumulate(v) - 1).min())


def boot_p(x, n=10_000, block=6):
    """One-sided p for mean > 0: circular block bootstrap of the mean-centred series."""
    x = np.asarray(x)
    rng = np.random.default_rng(20261230)
    k = int(np.ceil(len(x) / block))
    idx = (rng.integers(0, len(x), (n, k))[:, :, None] + np.arange(block)) % len(x)
    m = (x - x.mean())[idx.reshape(n, -1)[:, :len(x)]].mean(axis=1)
    return float((m >= x.mean()).mean())


def main():
    st = Study()
    out = {"windows": {}, "rules": {}}
    for w in WINDOWS:
        row = {"NIFTY": {}, "UNIVERSE": {}}
        npre, ntax, u = st.index_fund(w, False), st.index_fund(w, True), st.universe(w)
        row["NIFTY"] = dict(pre=npre["cagr"], post=ntax["cagr"], final=ntax["final"], dd=max_dd(npre["vals"]))
        row["UNIVERSE"] = dict(pre=u["cagr"], dd=max_dd(u["vals"]))
        for rule in RULES:
            a, b = st.run(rule, w, False), st.run(rule, w, True)
            row[rule] = dict(pre=a["cagr"], post=b["cagr"], final=b["final"], dd=max_dd(a["vals"]),
                             turnover=a["turnover"], tax=b["tax"], stale=a["stale"])
            if w == "Full":
                x = st.periodic(a["vals"], w, "ME") - st.periodic(npre["vals"], w, "ME")
                xu = st.periodic(a["vals"], w, "ME") - st.periodic(u["vals"], w, "ME")
                mid = st.run(rule, w, True, offset=10)
                out["rules"][rule] = dict(
                    p=boot_p(x), excessMonthly=float(x.mean()), excessVsUniverseMonthly=float(xu.mean()),
                    midMonthPost=mid["cagr"],
                    years={str(d.year): float(v) for d, v in st.periodic(a["vals"], w, "YE").items()})
                out["niftyYears"] = {str(d.year): float(v) for d, v in st.periodic(npre["vals"], w, "YE").items()}
        out["windows"][w] = row
    W = out["windows"]
    for rule in RULES:
        c = {
            "1A": W["A"][rule]["post"] - W["A"]["NIFTY"]["post"] >= 0.02,
            "1B": W["B"][rule]["post"] - W["B"]["NIFTY"]["post"] >= 0.02,
            "2": out["rules"][rule]["p"] < 0.025,
            "3": abs(W["Full"][rule]["dd"]) <= 1.25 * abs(W["Full"]["NIFTY"]["dd"]),
            "4": out["rules"][rule]["midMonthPost"] > W["Full"]["NIFTY"]["post"],
        }
        out["rules"][rule].update(checks={k: bool(v) for k, v in c.items()}, passed=bool(all(c.values())))
    (HERE / "results.json").write_text(json.dumps(out, indent=1))
    print(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
