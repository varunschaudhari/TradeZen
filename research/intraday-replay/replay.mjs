// Replays the live ORB rule and the pre-registered variants (see PREREG.md).
// Run from the repo root: docker run --rm --network none -v <repo>/server:/app:ro -v <repo>/research:/research \
//   -v /app/logs --entrypoint node tradezen-server:latest /research/intraday-replay/replay.mjs
import fs from 'node:fs';
const o = await import('file:///app/src/services/orbScanner.js');
const { netAfterCosts } = await import('file:///app/src/services/tradingCosts.js');
const { intradaySuitabilityScore } = await import('file:///app/src/services/intradayUniverse.js');
const C = await import('file:///app/src/config/constants.js');

const DIR = '/research/intraday-replay/';
const END = '2026-12-29';
const r2 = (n) => Math.round(n * 100) / 100;
const ist = (t) => new Date((t + 19800) * 1000);
const dayOf = (t) => ist(t).toISOString().slice(0, 10);
const minOf = (t) => ist(t).getUTCHours() * 60 + ist(t).getUTCMinutes();

const raw = {};
for (const f of fs.readdirSync(`${DIR}data`).filter((x) => x.endsWith('.json'))) raw[f.slice(0, -5)] = JSON.parse(fs.readFileSync(`${DIR}data/${f}`));

// Nifty regime: prior close below its 20-EMA → BEAR
const bearOn = {};
{
  const k = 2 / 21; let e = null, prev = null;
  for (const b of raw.NSEI.day) {
    bearOn[dayOf(b.time)] = prev;
    e = e == null ? b.close : b.close * k + e * (1 - k);
    prev = b.close < e;
  }
}

// Shortlist score per symbol/day from daily bars BEFORE that day
const score = {}; // day -> [[sym, score]]
const stocks = {};
for (const [sym, d] of Object.entries(raw)) {
  if (sym === 'NSEI') continue;
  const days = {};
  for (const b of d.m5) {
    const day = dayOf(b.time), m = minOf(b.time);
    if (day > END || m < 555 || m >= 930) continue;
    (days[day] ??= []).push({ ...b, m, iso: new Date(b.time * 1000).toISOString() });
  }
  stocks[sym] = days;
  for (const day of Object.keys(days)) {
    const h = d.day.filter((b) => dayOf(b.time) < day).slice(-21);
    if (h.length < 21) continue;
    const tr = h.slice(1).map((b, i) => Math.max(b.high - b.low, Math.abs(b.high - h[i].close), Math.abs(b.low - h[i].close)));
    const atrPct = (tr.slice(-14).reduce((s, x) => s + x, 0) / 14 / h.at(-1).close) * 100;
    const turn = h.slice(1).reduce((s, b) => s + b.close * b.volume, 0) / 20;
    if (atrPct >= C.INTRADAY_MIN_ATR_PCT && turn >= C.INTRADAY_MIN_TURNOVER_INR)
      (score[day] ??= []).push([sym, intradaySuitabilityScore({ atrPct, avgTurnoverInr: turn })]);
  }
}
const top25 = Object.fromEntries(Object.entries(score).map(([d, l]) =>
  [d, new Set(l.sort((a, b) => b[1] - a[1]).slice(0, C.INTRADAY_MAX_SYMBOLS).map((x) => x[0]))]));

const VARIANTS = { B: {}, V1: { minRR: 1 }, V2: { midStop: true }, V3: { noTarget: true }, V4: { timeStop: C.INTRADAY_TIME_STOP } };
const trades = Object.fromEntries(Object.keys(VARIANTS).map((k) => [k, []]));
const closeFill = []; // baseline at the signal bar's close, as live books it

for (const [sym, days] of Object.entries(stocks)) {
  const list = Object.keys(days).sort();
  for (let di = 4; di < list.length; di++) {
    const day = list[di], bars = days[day];
    if (bars[0].m !== 555 || bars.length < 60) continue; // broken or half session
    const prior = list.slice(di - 4, di).map((d) => days[d]);
    const or = bars.filter((b) => b.m < 555 + C.ORB_WINDOW_MINUTES);
    const orHigh = r2(Math.max(...or.map((b) => b.high))), orLow = r2(Math.min(...or.map((b) => b.low)));
    const simBars = bars.map((b) => ({ ...b, time: b.iso }));
    let pv = 0, vol = 0;
    const snaps = bars.map((b, i) => {
      pv += ((b.high + b.low + b.close) / 3) * b.volume; vol += b.volume;
      const pc = prior.map((p) => p.slice(0, i + 1).reduce((s, x) => s + x.volume, 0)).filter((x) => x > 0);
      return {
        lastPrice: r2(b.close), orHigh, orLow, orComplete: b.m >= 555 + C.ORB_WINDOW_MINUTES,
        vwap: vol > 0 ? r2(pv / vol) : null,
        relVolume: pc.length >= 2 ? r2(vol / (pc.reduce((s, x) => s + x, 0) / pc.length)) : null,
      };
    });
    for (const [id, v] of Object.entries(VARIANTS)) {
      const done = new Set();
      for (let i = 0; i < bars.length - 1; i++) {
        if (bars[i].m < C.ORB_SCAN_START_MINUTES || bars[i].m + 5 > C.ORB_SCAN_END_MINUTES) continue;
        const s = snaps[i], sig = o.evaluateOrbSetup(s), dir = sig.direction;
        if (!sig.triggered || done.has(dir) || (dir === 'LONG' && bearOn[day])) continue;
        const lv = o.orbLevels(s, dir);
        const stop = v.midStop ? r2((orHigh + orLow) / 2) : lv.stop;
        const px = s.lastPrice;
        if (o.targetAlreadyPassed(dir, px, lv.target)) continue;
        if (v.minRR && Math.abs(lv.target - px) < v.minRR * Math.abs(px - stop)) continue;
        const { shares } = o.computePaperPosition(px, stop);
        if (!shares || !o.checkRiskCostFloor(px, stop, shares, dir).pass) continue;
        const target = o.applyTargetCostFloor(px, lv.target, dir, shares).target;
        done.add(dir);
        const run = (entry, tgt) => {
          const x = o.simulateIntradayExit(simBars, bars[i].iso, entry, stop, tgt, dir, true, v.timeStop ?? null);
          const g = r2(shares * (dir === 'LONG' ? x.exitPrice - entry : entry - x.exitPrice));
          const { netPnl, costs } = netAfterCosts(g, entry, x.exitPrice, shares, 'INTRADAY', dir);
          return { sym, day, dir, why: x.exitReason, gross: g, cost: costs.total, net: netPnl, pct: (netPnl / (shares * entry)) * 100, top: !!top25[day]?.has(sym) };
        };
        trades[id].push(run(bars[i + 1].open, v.noTarget ? (dir === 'LONG' ? Infinity : -Infinity) : target));
        if (id === 'B') closeFill.push(run(px, target));
      }
    }
  }
}

const sessions = [...new Set(Object.values(stocks).flatMap((d) => Object.keys(d)))].sort().slice(4);
const mid = sessions[Math.floor(sessions.length / 2)];
const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);
function stats(t) {
  if (!t.length) return { n: 0 };
  const w = sum(t.filter((x) => x.net > 0), (x) => x.net), l = -sum(t.filter((x) => x.net <= 0), (x) => x.net);
  const daily = {}; for (const x of t) daily[x.day] = (daily[x.day] ?? 0) + x.net;
  const d = sessions.map((s) => daily[s] ?? 0), m = sum(d, (x) => x) / d.length;
  const se = Math.sqrt(sum(d, (x) => (x - m) ** 2) / (d.length - 1) / d.length);
  const why = {}; for (const x of t) why[x.why] = (why[x.why] ?? 0) + 1;
  const h = (f) => { const q = t.filter(f); return q.length ? r2(sum(q, (x) => x.net) / q.length) : null; };
  return { n: t.length, win: Math.round((100 * t.filter((x) => x.net > 0).length) / t.length), gross: r2(sum(t, (x) => x.gross) / t.length),
    cost: r2(sum(t, (x) => x.cost) / t.length), net: r2(sum(t, (x) => x.net) / t.length), pct: Math.round(1000 * sum(t, (x) => x.pct) / t.length) / 1000,
    pf: r2(w / l), t: r2(m / se), h1: h((x) => x.day < mid), h2: h((x) => x.day >= mid), long: h((x) => x.dir === 'LONG'), short: h((x) => x.dir === 'SHORT'), total: Math.round(sum(t, (x) => x.net)), why };
}
const out = { sessions: [sessions[0], sessions.at(-1), sessions.length], mid, bearSessions: sessions.filter((d) => bearOn[d]).length, all: {}, top25: {}, baselineCloseFill: stats(closeFill) };
for (const id of Object.keys(VARIANTS)) { out.all[id] = stats(trades[id]); out.top25[id] = stats(trades[id].filter((x) => x.top)); }
const b = out.all.B;
out.pass = Object.fromEntries(['V1', 'V2', 'V3', 'V4'].map((id) => { const s = out.all[id];
  return [id, { halves: s.h1 > 0 && s.h2 > 0, pf: s.pf >= 1.3, beatsB: s.net > b.net, t: s.t >= 2.24, n: s.n >= 100 }]; }));
fs.writeFileSync(`${DIR}results.json`, JSON.stringify(out, null, 1));
fs.writeFileSync(`${DIR}data/_trades.jsonl.txt`, Object.entries(trades).flatMap(([id, l]) => l.map((x) => JSON.stringify({ id, ...x }))).join('\n'));
console.log('OUT ' + JSON.stringify({ ...out, all: undefined, top25: undefined }));
for (const k of ['all', 'top25']) for (const [id, s] of Object.entries(out[k])) console.log('OUT', k, id, JSON.stringify(s));
process.exit(0);
