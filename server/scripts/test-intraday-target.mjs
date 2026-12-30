/**
 * @file test-intraday-target.mjs
 * @description Tests for skipping intraday setups whose target has passed, and for the
 *   settlement maths (services/orbScanner.js). Pure: no DB, no network.
 *   Usage: node scripts/test-intraday-target.mjs
 */

import assert from 'node:assert/strict';
import { INTRADAY_SETUP_TYPES } from '../src/config/constants.js';
import { PRIMARY_INTRADAY_STRATEGY } from '../src/services/goLiveGate.js';
import { buildSettlement, STRATEGIES, targetAlreadyPassed } from '../src/services/orbScanner.js';

let pass = 0;
const failures = [];
function check(label, fn) {
  try { fn(); pass += 1; } catch (err) { failures.push({ label, error: err.message }); }
}
const live = (price, source = 'YAHOO_LIVE') => ({ price, source });

check('the two real bad trades are skipped', () => {
  assert.equal(targetAlreadyPassed('LONG', 772.85, 758.35), true); // INDHOTEL 2026-10-16
  assert.equal(targetAlreadyPassed('LONG', 1294, 1260.4), true); // NAUKRI 2026-12-09
});
check('normal setups go through', () => {
  assert.equal(targetAlreadyPassed('LONG', 5577.5, 5624, live(5580)), false);
  assert.equal(targetAlreadyPassed('SHORT', 2007.1, 1983.4, live(2005)), false);
});
check('short with its target above the entry is skipped', () =>
  assert.equal(targetAlreadyPassed('SHORT', 95, 96), true));
check('live price already at the target is skipped; a delayed quote is ignored', () => {
  assert.equal(targetAlreadyPassed('LONG', 100, 102, live(102)), true);
  assert.equal(targetAlreadyPassed('LONG', 100, 102, live(103, 'YFINANCE')), false);
  assert.equal(targetAlreadyPassed('LONG', 100, 102, null), false);
});

const bar = (time, high, low, close) => ({ time: `2026-11-06T${time}:00+00:00`, open: close, high, low, close });
const sig = {
  direction: 'LONG', breakoutPrice: 100, suggestedStop: 98, suggestedTarget: 104, shares: 100,
  barTime: '2026-11-06T05:00:00Z', sessionDate: '2026-11-06',
};
check('settles a target, net of costs, with a shadow result', () => {
  const f = buildSettlement(sig, [bar('05:00', 110, 90, 100), bar('05:05', 104.5, 99, 103)]);
  assert.equal(f.exitReason, 'TARGET');
  assert.equal(f.grossPnl, 400);
  assert.equal(f.rMultiple, 2);
  assert.ok(f.paperPnl < 400 && Math.abs(f.grossPnl - f.estCosts - f.paperPnl) < 0.02);
  assert.equal(f.shadowTimeStop.exitReason, 'TARGET');
});
check('settles a short at square-off', () => {
  const f = buildSettlement({ ...sig, direction: 'SHORT', suggestedStop: 103, suggestedTarget: 95 },
    [bar('05:05', 101, 99, 100), bar('09:40', 102, 101, 101)]);
  assert.equal(f.exitReason, 'SQUAREOFF');
  assert.equal(f.grossPnl, -100);
});
check('no bars after entry: left unsettled', () =>
  assert.equal(buildSettlement(sig, [bar('05:00', 101, 99, 100)]), null));

check('momentum continuation opens nothing new, but stays a known type for past results', () => {
  assert.deepEqual(STRATEGIES.map((s) => s.setupType), ['ORB', 'VWAP_REVERSION']);
  assert.ok(STRATEGIES.some((s) => s.setupType === PRIMARY_INTRADAY_STRATEGY));
  assert.ok(INTRADAY_SETUP_TYPES.includes('MOMENTUM_CONTINUATION'));
});

console.log(`${pass} passed, ${failures.length} failed`);
for (const f of failures) console.log(`  ✗ ${f.label}: ${f.error}`);
process.exit(failures.length ? 1 : 0);
