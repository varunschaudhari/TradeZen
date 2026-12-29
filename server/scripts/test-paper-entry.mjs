/**
 * @file test-paper-entry.mjs
 * @description Unit tests for realistic paper fills (services/paperEntry.js + the opener in
 *   tradeTracker.js). Models are stubbed in memory: no DB, no network.
 *   Usage: node scripts/test-paper-entry.mjs
 */

import assert from 'node:assert/strict';
import Config from '../src/models/Config.js';
import MarketState from '../src/models/MarketState.js';
import Signal from '../src/models/Signal.js';
import Trade from '../src/models/Trade.js';
import { fillPaperEntries, isPaperFillable } from '../src/services/paperEntry.js';

let pass = 0;
const failures = [];
async function check(label, fn) {
  try {
    await fn();
    pass += 1;
  } catch (err) {
    failures.push({ label, error: err.message });
  }
}

// ── In-memory stand-ins ─────────────────────────────────────────────────────────
let db;
const query = (rows) => {
  const q = { select: () => q, sort: () => q, lean: async () => rows };
  return q;
};
Config.find = () => query(db.configs);
MarketState.findOne = () => query({ marketMode: db.mode });
Signal.find = () => query(db.signals);
Trade.find = (f) => query(db.trades.filter((t) => t.status === f.status));
Trade.exists = async (f) =>
  db.trades.some((t) => (t.symbol === f.$or[0].symbol && t.status === 'OPEN') || t.signalId === f.$or[1].signalId);
Trade.create = async (doc) => {
  db.trades.push(doc);
  return doc;
};

const signal = (extra = {}) => ({
  _id: 's1', symbol: 'TITAN', verdict: 'BUY', sector: 'Consumer',
  entryZone: { low: 990, high: 1000 }, stopLoss: 900, target1: 1200, target2: 1300,
  indicators: { atr: 40 }, marketContext: { marketMode: 'BULL' }, ...extra,
});
const reset = (extra = {}) => {
  db = {
    configs: [{ userId: 'u1', paperTradeMode: true, autoPaperTrade: true, capital: 1_000_000, riskPercentage: 0.4, watchlist: [{ symbol: 'TITAN' }] }],
    mode: 'BULL', signals: [signal()], trades: [], ...extra,
  };
};
const live = (price, ageMs = 1000) => ({ price, source: 'YAHOO_LIVE', asOf: new Date(Date.now() - ageMs).toISOString() });
const run = (quote) => fillPaperEntries({ quoteFn: async (syms) => Object.fromEntries(syms.map((s) => [s, quote])) });

// ── Quote rules ─────────────────────────────────────────────────────────────────
await check('fresh live price in the zone is fillable, edges included', () => {
  for (const p of [990, 995, 1000]) assert.equal(isPaperFillable(signal(), live(p)), true);
});
await check('price above or below the zone is not', () => {
  assert.equal(isPaperFillable(signal(), live(1000.05)), false);
  assert.equal(isPaperFillable(signal(), live(989)), false);
});
await check('delayed, stale, undated or missing quotes are not', () => {
  assert.equal(isPaperFillable(signal(), { ...live(995), source: 'YFINANCE' }), false);
  assert.equal(isPaperFillable(signal(), live(995, 6 * 60_000)), false);
  assert.equal(isPaperFillable(signal(), { ...live(995), asOf: null }), false);
  assert.equal(isPaperFillable(signal(), undefined), false);
});

// ── Opening ─────────────────────────────────────────────────────────────────────
await check('books at the live price and sizes from it', async () => {
  reset();
  assert.deepEqual(await run(live(992)), { pending: 1, inZone: 1, opened: 1 });
  const [t] = db.trades;
  assert.equal(t.entryPrice, 992);
  assert.equal(t.shares, Math.floor(4000 / 92)); // ₹4,000 risk ÷ (992 − 900)
  assert.equal(t.highWaterMark, 992);
  assert.equal(t.source, 'AUTO');
});
await check('market above the zone (the old bug) opens nothing', async () => {
  reset();
  await run(live(1029));
  assert.equal(db.trades.length, 0);
});
await check('opens later when the price comes back to the zone', async () => {
  reset();
  await run(live(1029));
  await run(live(998));
  assert.equal(db.trades[0].entryPrice, 998);
});
await check('one trade per signal: no second fill, no reopen after a stop-out', async () => {
  reset();
  await run(live(995));
  await run(live(995));
  assert.equal(db.trades.length, 1);
  db.trades[0].status = 'CLOSED';
  await run(live(995));
  assert.equal(db.trades.length, 1);
});
await check('BEAR now blocks a BUY saved in BULL', async () => {
  reset({ mode: 'BEAR' });
  assert.equal((await run(live(995))).opened, 0);
});
await check('caps use the current regime, not the one at signal time', async () => {
  // 48% already deployed: fine under BULL (80%), over the cap in CAUTION (50%).
  const held = [{ symbol: 'X', status: 'OPEN', capitalDeployed: 480_000, sector: 'IT' }];
  reset({ mode: 'CAUTION', trades: [...held] });
  assert.equal((await run(live(995))).opened, 0);
  reset({ trades: [...held] });
  assert.equal((await run(live(995))).opened, 1);
});
await check('symbols off the watchlist are ignored', async () => {
  reset({ signals: [signal({ symbol: 'OTHER' })] });
  assert.equal((await run(live(995))).opened, 0);
});
await check('every symbol gets a live quote past the 40-per-call cap', async () => {
  const signals = Array.from({ length: 68 }, (_, i) => signal({ _id: `s${i}`, symbol: `S${i}` }));
  reset({ signals });
  const sizes = [];
  const r = await fillPaperEntries({
    quoteFn: async (syms) => { sizes.push(syms.length); return Object.fromEntries(syms.map((s) => [s, live(995)])); },
  });
  assert.deepEqual(sizes, [40, 28]);
  assert.equal(r.inZone, 68);
});

console.log(`${pass} passed, ${failures.length} failed`);
for (const f of failures) console.error(`FAIL ${f.label}: ${f.error}`);
process.exit(failures.length ? 1 : 0);
