"""Post-result checks (not part of the pre-registered pass mark): data errors, an independent M1, fragility."""
import numpy as np
import pandas as pd

from study import Study, WINDOWS, max_dd, month_ends

st = Study()
p = pd.read_pickle("data/panel.pkl")
close, names, D, R = st.close, np.array(st.close.columns), st.dates, st.R

# 1. Large counted moves, including those "explained" by a split/bonus (possible double adjustment)
r_raw = p["close"].pct_change(fill_method=None)[list(names)].to_numpy()
el = np.vstack([np.zeros((1, len(names)), bool), st.elig[:-1]])
adj = np.abs(R - r_raw) > 0.15
big = np.argwhere((np.abs(R) > 0.20) & el & adj)
print("moves >20% on adjusted days:", [(str(D[i].date()), names[c], round(float(R[i, c]), 2), round(float(r_raw[i, c]), 2)) for i, c in big])

# 2. Independent M1: pre-tax, recomputed from prices with a units-based book instead of values
s, e = st.span("Full")
G = pd.DataFrame(1 + R, index=D, columns=names).cumprod()
traded = p["value"][list(names)].where(lambda x: x > 0)
med = traded.rolling(60, min_periods=1).median()
cnt = traded.notna().rolling(60, min_periods=1).sum()
ends = [i for i in range(len(D) - 1) if D[i].month != D[i + 1].month]
badcum = pd.DataFrame(st.badcum, index=D, columns=names)


def picks(t):
    ok = (close.iloc[t] >= 20) & (med.iloc[t] >= 1e7) & (cnt.iloc[t] >= 50)
    m = med.iloc[t][ok].sort_values(ascending=False, kind="stable")
    slip = pd.Series(np.select([np.arange(len(m)) * 5 // len(m) == k for k in range(5)], [.0005, .001, .0015, .0025, .004]), m.index) + .0012
    u = m.index[:500]
    u = [x for x in u if close[x].iloc[: t - 252 + 1].notna().any() and badcum[x].iloc[t] == badcum[x].iloc[t - 252]]
    a, b, c = G.iloc[t][u] * 0 + G.iloc[t - 21][u], G.iloc[t - 252][u], G.iloc[t - 126][u]
    score = (a / b).rank(pct=True) + (a / c).rank(pct=True)
    return list(score.sort_values(ascending=False, kind="stable").index[:20]), slip


def book(skip=frozenset(), lag=1, circuit=False):
    units, cash, vals, pnl = {}, 1e6, [], {}
    sched = {s: max(t for t in ends if t < s)} | {t + lag: t for t in ends if s < t + lag <= e}
    for i in range(s, e + 1):
        if i in sched:
            want, slip = PICK[sched[i]]
            want = [x for x in want if x not in skip]
            for x in list(units):
                if x not in want and not (circuit and R[i, ix[x]] < -0.045):
                    u, paid = units.pop(x)
                    got = u * Gv[i, ix[x]] * (1 - slip.get(x, .0052))
                    pnl[x] = pnl.get(x, 0) + got - paid
                    cash += got
            new = [x for x in want if x not in units and st.has[i, ix[x]]
                   and not (circuit and R[i, ix[x]] > 0.045)][: 20 - len(units)]
            if new:
                each = cash / max(len(new), 1 if not circuit else 20 - len(units))
                for x in new:
                    units[x] = (each * (1 - slip.get(x, .0052)) / Gv[i, ix[x]], each)
                cash -= each * len(new)
        vals.append(cash + sum(u * Gv[i, ix[x]] for x, (u, _) in units.items()))
    for x, (u, paid) in units.items():
        pnl[x] = pnl.get(x, 0) + u * Gv[e, ix[x]] - paid
    y = (D[e] - D[s]).days / 365.25
    v = np.array(vals)
    return (v[-1] / 1e6) ** (1 / y) - 1, max_dd(v), pnl


Gv, ix = G.to_numpy(), {x: i for i, x in enumerate(names)}
PICK = {t: picks(t) for t in ends if max(x for x in ends if x < s) <= t < e}
c0, d0, pnl = book()
print(f"independent M1: cagr {c0:.4f} dd {d0:.4f}   study: {st.run('M1', 'Full', False)['cagr']:.4f}")
top = sorted(pnl.items(), key=lambda z: -z[1])
print("names held", len(pnl), "top profit:", [(x, round(v)) for x, v in top[:15]], "total", round(sum(pnl.values())))
for k in (5, 10):
    c, d, _ = book(skip=frozenset(x for x, _ in top[:k]))
    print(f"never holding the {k} best names (no replacement): cagr {c:.4f}")
c, d, _ = book(circuit=True)
print(f"no buys after +4.5% day, no sells after -4.5% day: cagr {c:.4f} dd {d:.4f}")
c, d, _ = book(lag=6)
print(f"trading 5 days later: cagr {c:.4f} dd {d:.4f}")
# 3. Liquidity of the picks and gross exposure to the signal's own look-ahead (picks must not use t+1)
q = [np.median([med.iloc[t][x] for x in PICK[t][0]]) / 1e7 for t in PICK]
print("median pick turnover, crore/day, by year:", pd.Series(q, index=[D[t].year for t in PICK]).groupby(level=0).median().round(1).to_dict())
