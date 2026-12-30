"""Download 5-minute and daily Yahoo bars for the study. Slow on purpose: the live app shares this feed."""
import ast, json, pathlib, re, sys, time, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor

HERE = pathlib.Path(__file__).parent
SRC = (HERE.parents[1] / "python-service/app/services/universe.py").read_text(encoding="utf-8")
tier = lambda n: ast.literal_eval(re.search(rf"^{n}: list\[str\] = (\[.*?\])", SRC, re.S | re.M)[1])
SYMS = [s + ".NS" for s in dict.fromkeys(tier("NIFTY50") + tier("NEXT50"))] + ["^NSEI"]


def get(sym, rng, itv):
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(sym)}?range={rng}&interval={itv}"
    r = json.load(urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"}), timeout=20))
    r = r["chart"]["result"][0]
    q = r["indicators"]["quote"][0]
    return [
        dict(time=t, open=o, high=h, low=l, close=c, volume=v or 0)
        for t, o, h, l, c, v in zip(r["timestamp"], q["open"], q["high"], q["low"], q["close"], q["volume"])
        if None not in (o, h, l, c)
    ]


def one(sym):
    f = HERE / "data" / f"{sym.strip('^').replace('.NS', '')}.json"
    if f.exists():
        return None
    try:
        out = dict(m5=get(sym, "60d", "5m") if sym != "^NSEI" else [], day=get(sym, "1y", "1d"))
        f.write_text(json.dumps(out))
        time.sleep(0.4)
    except Exception as e:
        return f"{sym}: {e!r}"


with ThreadPoolExecutor(3) as ex:
    errs = [e for e in ex.map(one, SYMS) if e]
print("symbols", len(SYMS), "saved", len(list((HERE / "data").glob("*.json"))), "errors", errs)
