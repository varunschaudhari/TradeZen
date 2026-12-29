"""
Download the promoter-buying study's raw data (see PREREG.md) — resumable, rate-limited.

  data/pit/YYYY-MM.json   insider-trading disclosures (NSE corporates-pit), monthly
  data/ca/YYYY-Qn.json    corporate actions (splits, bonuses, dividends), quarterly
  data/bhav/YYYY-MM-DD.csv  EQ-series close / prev close / traded value, one file per trading day

Re-running skips anything already downloaded (and remembered holidays).
Run:  ../ml-filter/.venv/Scripts/python fetch_data.py [pit|ca|bhav|all]
"""

from __future__ import annotations

import csv
import datetime as dt
import gzip
import io
import json
import sys
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

DATA = Path(__file__).parent / "data"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36"
API_HDR = {"User-Agent": UA, "Accept": "application/json", "Accept-Encoding": "gzip"}
PIT_START, PIT_END = dt.date(2016, 1, 1), dt.date(2026, 5, 31)
BHAV_START, BHAV_END = dt.date(2015, 9, 1), dt.date(2026, 10, 5)  # 60-day warm-up + 60-day holds
UDIFF_FROM = dt.date(2024, 7, 8)


def log(msg: str) -> None:
    line = f"{dt.datetime.now():%H:%M:%S} {msg}"
    print(line, flush=True)
    with open(DATA / "fetch.log", "a", encoding="utf-8") as f:
        f.write(line + "\n")


def fetch(url: str, headers: dict, tries: int = 4) -> bytes | None:
    """GET with retry/backoff; None on 404 (holiday / no file)."""
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=60) as r:
                data = r.read()
                return gzip.decompress(data) if r.headers.get("Content-Encoding") == "gzip" else data
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            err = e
        except Exception as e:  # noqa: BLE001 — network hiccups: retry
            err = e
        time.sleep(2 * (i + 1))
    raise RuntimeError(f"{url}: {err}")


def month_ranges(start: dt.date, end: dt.date):
    d = start.replace(day=1)
    while d <= end:
        nxt = (d.replace(day=28) + dt.timedelta(days=4)).replace(day=1)
        yield d, min(nxt - dt.timedelta(days=1), end)
        d = nxt


def get_pit() -> None:
    out = DATA / "pit"
    out.mkdir(parents=True, exist_ok=True)
    referer = {"Referer": "https://www.nseindia.com/companies-listing/corporate-filings-insider-trading"}
    for a, b in month_ranges(PIT_START, PIT_END):
        f = out / f"{a:%Y-%m}.json"
        if f.exists():
            continue
        url = f"https://www.nseindia.com/api/corporates-pit?index=equities&from_date={a:%d-%m-%Y}&to_date={b:%d-%m-%Y}"
        j = json.loads(fetch(url, {**API_HDR, **referer}) or b"{}")
        rows = j.get("data", []) if isinstance(j, dict) else j
        f.write_text(json.dumps(rows), encoding="utf-8")
        log(f"pit {a:%Y-%m}: {len(rows)} rows")
        time.sleep(1.5)


def get_ca() -> None:
    out = DATA / "ca"
    out.mkdir(parents=True, exist_ok=True)
    referer = {"Referer": "https://www.nseindia.com/companies-listing/corporate-filings-actions"}
    for year in range(BHAV_START.year, BHAV_END.year + 1):
        for q in range(4):
            a = dt.date(year, 3 * q + 1, 1)
            b = (dt.date(year + (q == 3), (3 * q + 4) % 12 or 12, 1) - dt.timedelta(days=1)) if q < 3 else dt.date(year, 12, 31)
            if a > BHAV_END:
                continue
            f = out / f"{year}-Q{q + 1}.json"
            if f.exists():
                continue
            url = f"https://www.nseindia.com/api/corporates-corporateActions?index=equities&from_date={a:%d-%m-%Y}&to_date={b:%d-%m-%Y}"
            rows = json.loads(fetch(url, {**API_HDR, **referer}) or b"[]")
            f.write_text(json.dumps(rows), encoding="utf-8")
            log(f"ca {year}-Q{q + 1}: {len(rows)} rows")
            time.sleep(1.5)


def bhav_url(d: dt.date) -> str:
    if d >= UDIFF_FROM:
        return f"https://nsearchives.nseindia.com/content/cm/BhavCopy_NSE_CM_0_0_0_{d:%Y%m%d}_F_0000.csv.zip"
    mon = d.strftime("%b").upper()
    return f"https://nsearchives.nseindia.com/content/historical/EQUITIES/{d.year}/{mon}/cm{d:%d}{mon}{d.year}bhav.csv.zip"


def parse_bhav(raw: bytes) -> list[tuple]:
    z = zipfile.ZipFile(io.BytesIO(raw))
    rows = csv.DictReader(io.StringIO(z.read(z.namelist()[0]).decode("utf-8", "replace")))
    out = []
    for r in rows:
        if "TckrSymb" in r:
            if r.get("SctySrs") != "EQ":
                continue
            out.append((r["TckrSymb"], r["ClsPric"], r["PrvsClsgPric"], r["TtlTrfVal"]))
        elif r.get("SERIES") == "EQ":
            out.append((r["SYMBOL"], r["CLOSE"], r["PREVCLOSE"], r["TOTTRDVAL"]))
    return out


def get_bhav() -> None:
    out = DATA / "bhav"
    out.mkdir(parents=True, exist_ok=True)
    missing_file = out / "_missing.txt"
    missing = set(missing_file.read_text().split()) if missing_file.exists() else set()
    d, done = BHAV_START, 0
    while d <= BHAV_END:
        key = d.isoformat()
        f = out / f"{key}.csv"
        if d.weekday() < 5 and not f.exists() and key not in missing:
            raw = fetch(bhav_url(d), {"User-Agent": UA})
            if raw is None:
                missing.add(key)
                with open(missing_file, "a") as m:
                    m.write(key + "\n")
            else:
                rows = parse_bhav(raw)
                with open(f, "w", newline="", encoding="utf-8") as fh:
                    w = csv.writer(fh)
                    w.writerow(["symbol", "close", "prevclose", "value"])
                    w.writerows(rows)
                done += 1
                if done % 50 == 0:
                    log(f"bhav {key}: {done} days fetched this run")
            time.sleep(0.35)
        d += dt.timedelta(days=1)
    log(f"bhav done: {done} new days, {len(missing)} holidays/missing")


if __name__ == "__main__":
    DATA.mkdir(exist_ok=True)
    what = sys.argv[1] if len(sys.argv) > 1 else "all"
    if what in ("pit", "all"):
        get_pit()
    if what in ("ca", "all"):
        get_ca()
    if what in ("bhav", "all"):
        get_bhav()
    log(f"FINISHED {what}")
