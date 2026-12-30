"""Build data/panel.pkl from the promoter-buying study's bhavcopies + corporate actions.

No strategy returns are computed here; it only prepares prices and data-quality flags.
Run: python panel.py
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

import pandas as pd

HERE = Path(__file__).parent
SRC = HERE.parent / "promoter-buying"
sys.path.insert(0, str(SRC))
import study as promoter  # noqa: E402

RESTRUCTURE_RE = re.compile(
    r"de-?merg|arrangement|amalgam|spin|hive|capital reduction|reduction of capital|reduction of share"
    r"|split|sub-?division|consolidat|bonus|rights", re.I)


def restructure_days() -> pd.DataFrame:
    """(symbol, exDate) of any action that changes the price basis, parsed or not."""
    rows = []
    for f in sorted((SRC / "data" / "ca").glob("*.json")):
        for r in json.loads(f.read_text(encoding="utf-8")):
            if RESTRUCTURE_RE.search(r.get("subject") or ""):
                d = pd.to_datetime(r.get("exDate"), format="%d-%b-%Y", errors="coerce")
                if pd.notna(d):
                    rows.append((r["symbol"], d, r["subject"]))
    return pd.DataFrame(rows, columns=["symbol", "date", "subject"]).drop_duplicates(["symbol", "date"])


def stitch_renames(bhav: pd.DataFrame) -> tuple[pd.DataFrame, dict]:
    """Relabel a renamed company's old symbol to its new one (NSE files its corporate actions there).

    A rename: old symbol's last day is the trading day before the new symbol's first, and the new
    symbol's first prevClose equals the old symbol's last close, with exactly one such match.
    """
    days = sorted(bhav["date"].unique())
    nxt = dict(zip(days, days[1:]))
    b = bhav.sort_values("date")
    first = b.drop_duplicates("symbol", keep="first")
    last = b.drop_duplicates("symbol", keep="last")
    ends = {}
    for s, d, c in zip(last["symbol"], last["date"], last["close"]):
        if d in nxt:
            ends.setdefault((nxt[d], round(c, 2)), []).append(s)
    starts = {}
    for s, d, pc in zip(first["symbol"], first["date"], first["prevclose"]):
        if d != days[0]:
            starts.setdefault((d, round(pc, 2)), []).append(s)
    ren = {ends[k][0]: v[0] for k, v in starts.items() if len(v) == 1 and len(ends.get(k, [])) == 1}

    def final(s):
        while s in ren:
            s = ren[s]
        return s

    m = {s: final(s) for s in ren}
    out = bhav.copy()
    out["symbol"] = out["symbol"].map(lambda s: m.get(s, s))
    return out, m


def main() -> None:
    raw, renames = stitch_renames(promoter.load_bhav())
    promoter.load_bhav = lambda: raw
    close, value, r, bad, stats = promoter.build_panel()
    ca = promoter.load_corporate_actions()
    D = ca.pivot_table(index="date", columns="symbol", values="D", aggfunc="sum")
    prev = raw.pivot_table(index="date", columns="symbol", values="prevclose", aggfunc="last")
    dy = (D.reindex(index=close.index, columns=close.columns).fillna(0.0) / prev.reindex_like(close)).fillna(0.0)
    stats["renames"] = len(renames)
    pd.to_pickle({"close": close, "value": value, "r": r, "bad": bad, "divyield": dy, "renames": renames,
                  "restructure": restructure_days(), "stats": stats}, HERE / "data" / "panel.pkl")
    print(stats)


if __name__ == "__main__":
    main()
