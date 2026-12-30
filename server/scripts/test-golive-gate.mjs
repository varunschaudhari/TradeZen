/**
 * @file test-golive-gate.mjs
 * @description Pure-function unit tests for the go-live gate's "beats Nifty" and
 *   "above luck" checks (services/goLiveGate.js). No DB, no network.
 *   Usage: node scripts/test-golive-gate.mjs
 */

import assert from 'node:assert/strict';
import { buildIntradayLane, buildSwingLane, computeEvidenceStats, computeNiftyBenchmark } from '../src/services/goLiveGate.js';

let pass = 0;
const failures = [];
function check(label, fn) {
  try {
    fn();
    pass += 1;
  } catch (err) {
    failures.push({ label, error: err.message });
  }
}

const bar = (date, close) => ({ time: Date.parse(`${date}T00:00:00Z`) / 1000, close });
const BARS = [bar('2026-08-03', 100), bar('2026-08-10', 105), bar('2026-08-14', 110)];
const trade = (extra = {}) => ({
  entryPrice: 100, exitPrice: 120, shares: 10, realizedPnl: 200, netPnl: 190,
  entryDate: new Date('2026-08-03T05:00:00Z'), exitDate: new Date('2026-08-14T05:00:00Z'), ...extra,
});
const vsNifty = (lane) => lane.checks.find((c) => c.key === 'vsNifty');

check('entry value earns the Nifty move', () => assert.equal(computeNiftyBenchmark([trade()], BARS), 100));
check('sums across trades', () => assert.equal(computeNiftyBenchmark([trade(), trade({ shares: 20 })], BARS), 300));
check('T1 half stops earning on the T1 date', () =>
  assert.equal(computeNiftyBenchmark([trade({
    target1Hit: true, target1ExitPrice: 115, target1Shares: 5, target1HitDate: new Date('2026-08-10T05:00:00Z'),
  })], BARS), 75));
check('weekend exit uses the last close', () =>
  assert.equal(computeNiftyBenchmark([trade({ exitDate: new Date('2026-08-16T05:00:00Z') })], BARS), 100));
check('dates are read in IST', () => // 19:00 UTC on the 9th is already the 10th in IST
  assert.equal(computeNiftyBenchmark([trade({ exitDate: new Date('2026-08-09T19:00:00Z') })], BARS), 50));
check('stale bars give null', () =>
  assert.equal(computeNiftyBenchmark([trade({ exitDate: new Date('2026-08-30T05:00:00Z') })], BARS), null));
check('one unpriceable trade voids the total', () =>
  assert.equal(computeNiftyBenchmark([trade(), trade({ entryDate: new Date('2026-07-01T05:00:00Z') })], BARS), null));
check('no bars or no trades give null', () => {
  assert.equal(computeNiftyBenchmark([trade()], null), null);
  assert.equal(computeNiftyBenchmark([], BARS), null);
});

check('beating Nifty passes the check', () => {
  const c = vsNifty(buildSwingLane([trade()], 1000, BARS));
  assert.equal(c.actual, 90);
  assert.equal(c.pass, true);
});
check('profitable but behind Nifty fails', () => {
  const lane = buildSwingLane([trade({ netPnl: 60 })], 1000, BARS);
  assert.equal(vsNifty(lane).actual, -40);
  assert.equal(vsNifty(lane).pass, false);
});
check('only matching Nifty fails', () =>
  assert.equal(vsNifty(buildSwingLane([trade({ netPnl: 100 })], 1000, BARS)).pass, false));
check('a lane good on everything else is still blocked', () => {
  const start = Date.parse('2026-06-01T05:00:00Z');
  const day = (n) => new Date(start + n * 86_400_000);
  const bars = Array.from({ length: 80 }, (_, i) => ({ time: day(i).getTime() / 1000, close: 100 + i }));
  const many = (netPnl) => Array.from({ length: 30 }, (_, i) =>
    trade({ netPnl, entryDate: day(i * 2), exitDate: day(i * 2 + 5) }));
  assert.equal(buildSwingLane(many(500), 100_000, bars).pass, true);
  const behind = buildSwingLane(many(1), 100_000, bars);
  assert.deepEqual(behind.checks.filter((c) => !c.pass).map((c) => c.key), ['vsNifty']);
  assert.equal(behind.pass, false);
  assert.equal(buildSwingLane(many(500), 100_000, null).pass, false); // no Nifty data
});

const at = (i) => new Date(Date.parse('2026-08-01T05:00:00Z') + i * 2 * 86_400_000);
const stats = (nets) => computeEvidenceStats(nets.map((net, i) => ({ net, at: at(i) })), 100_000);
const intraday = (nets) => buildIntradayLane(
  nets.map((paperPnl, i) => ({ paperPnl, settledAt: at(i), alertLatencyMs: 1000 })), 3_000_000);
const alternate = (win, loss) => Array.from({ length: 30 }, (_, i) => (i % 2 ? win : loss));

check('t-stat is the mean over its standard error', () => {
  assert.equal(stats([1, 2, 3, 4, 5]).tStat, 4.24); // 3 / (1.5811 / √5)
  assert.equal(stats([-1, -2, -3, -4, -5]).tStat, -4.24);
});
check('t-stat edge cases', () => {
  assert.equal(stats([]).tStat, null);
  assert.equal(stats([500]).tStat, null);
  assert.equal(stats([5, 5, 5]).tStat, Infinity);
  assert.equal(stats([0, 0]).tStat, 0);
});
check('a thin profit that passes everything else is blocked in the intraday lane', () => {
  const lane = intraday(alternate(170, -120)); // +25/trade, PF 1.42
  assert.deepEqual(lane.checks.filter((c) => !c.pass).map((c) => c.key), ['tStat']);
  assert.equal(lane.pass, false);
});
check('a clear profit passes the intraday lane', () => assert.equal(intraday(alternate(300, -100)).pass, true));
check('the swing lane has the same check', () => {
  const c = buildSwingLane([trade()], 1000, BARS).checks.find((x) => x.key === 'tStat');
  assert.equal(c.actual, null);
  assert.equal(c.pass, false);
});

console.log(`${pass} passed, ${failures.length} failed`);
for (const f of failures) console.error(`FAIL ${f.label}: ${f.error}`);
process.exit(failures.length ? 1 : 0);
