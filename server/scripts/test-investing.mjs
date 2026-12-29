/**
 * @file test-investing.mjs
 * @description Pure-function unit tests for services/investing.js — FY boundaries, the
 *   "more than 12 months" rule, FIFO lots, tax set-off, the tax-free harvest plan,
 *   rebalancing advice, fund warnings and AMFI parsing. No DB, no network.
 *   Usage: node scripts/test-investing.mjs
 */

import assert from 'node:assert/strict';
import {
  buildLots,
  financialYear,
  fundWarnings,
  fyTaxSummary,
  harvestPlan,
  isLongTerm,
  longTermFrom,
  parseAmfiNavFile,
  rebalanceAdvice,
  suggestAssetClass,
} from '../src/services/investing.js';

let pass = 0;
let fail = 0;
const failures = [];

function check(label, fn) {
  try {
    fn();
    pass += 1;
  } catch (err) {
    fail += 1;
    failures.push({ label, error: err.message });
  }
}

const buy = (date, units, nav, extra = {}) => ({ type: 'BUY', date, units, nav, ...extra });
const sell = (date, units, nav, extra = {}) => ({ type: 'SELL', date, units, nav, ...extra });
const FY26 = financialYear('2026-03-01'); // FY2025-26

// ── Dates ────────────────────────────────────────────────────────────────────────────
check('FY boundary: 31 Mar belongs to the previous FY', () => {
  assert.equal(financialYear('2026-03-31').label, 'FY2025-26');
  assert.equal(financialYear('2026-04-01').label, 'FY2026-27');
  assert.equal(financialYear('2026-04-01').end, '2027-03-31');
});

check('long-term means MORE than 12 months', () => {
  assert.equal(longTermFrom('2025-03-15'), '2026-03-16');
  assert.equal(isLongTerm('2025-03-15', '2026-03-15'), false);
  assert.equal(isLongTerm('2025-03-15', '2026-03-16'), true);
});

check('leap-day purchase: anniversary clamps to 28 Feb', () => {
  assert.equal(longTermFrom('2024-02-29'), '2025-03-01');
});

// ── FIFO lots ────────────────────────────────────────────────────────────────────────
check('FIFO sale splits across lots with correct LT/ST tagging', () => {
  const { openLots, realized, oversold } = buildLots([
    buy('2024-01-10', 100, 10),
    buy('2025-06-01', 50, 12),
    sell('2025-08-01', 120, 15),
  ]);
  assert.equal(oversold, null);
  assert.equal(realized.length, 2);
  assert.deepEqual([realized[0].units, realized[0].gain, realized[0].longTerm], [100, 500, true]);
  assert.deepEqual([realized[1].units, realized[1].gain, realized[1].longTerm], [20, 60, false]);
  assert.equal(openLots.length, 1);
  assert.equal(openLots[0].units, 30);
});

check('oversell is reported, not silently absorbed', () => {
  const { oversold } = buildLots([buy('2025-01-01', 10, 10), sell('2025-02-01', 15, 11)]);
  assert.equal(oversold.units, 5);
});

check('same-day harvest: sell consumes the old lot, buy-back starts a new one', () => {
  const { openLots, realized } = buildLots([
    buy('2024-01-10', 100, 10),
    buy('2025-03-01', 100, 20), // logged first, but SELL applies before same-day BUY
    sell('2025-03-01', 100, 20),
  ]);
  assert.equal(realized[0].buyDate, '2024-01-10');
  assert.equal(realized[0].gain, 1000);
  assert.equal(realized[0].longTerm, true);
  assert.deepEqual(openLots, [{ date: '2025-03-01', units: 100, nav: 20 }]);
});

// ── Tax set-off ──────────────────────────────────────────────────────────────────────
const realizedFund = (rows) => [{ assetClass: 'EQUITY', realized: rows }];
const r = (sellDate, gain, longTerm) => ({ sellDate, gain, longTerm });

check('ST loss offsets LT gain; capacity = 1.25L − net LTCG', () => {
  const t = fyTaxSummary(realizedFund([r('2025-06-01', -10000, false), r('2025-07-01', 50000, true)]), FY26);
  assert.equal(t.netLtcg, 40000);
  assert.equal(t.harvestCapacityInr, 85000);
  assert.equal(t.estTaxStcg, 0);
  assert.equal(t.estTaxLtcg, 0);
});

check('LT loss cannot offset ST gain, but adds harvest capacity', () => {
  const t = fyTaxSummary(realizedFund([r('2025-06-01', 10000, false), r('2025-07-01', -5000, true)]), FY26);
  assert.equal(t.estTaxStcg, 2000);
  assert.equal(t.harvestCapacityInr, 130000);
});

check('LTCG above the exemption is taxed at 12.5%', () => {
  const t = fyTaxSummary(realizedFund([r('2025-06-01', 225000, true)]), FY26);
  assert.equal(t.estTaxLtcg, 12500);
  assert.equal(t.harvestCapacityInr, 0);
});

check('gains outside the FY and outside TradeZen are handled', () => {
  const t = fyTaxSummary(realizedFund([r('2025-03-31', 90000, true)]), FY26, 100000);
  assert.equal(t.realizedLtGain, 0); // 31 Mar 2025 is FY2024-25
  assert.equal(t.harvestCapacityInr, 25000);
});

check('liquid/debt gains are reported separately (slab rate), not as LTCG', () => {
  const t = fyTaxSummary([{ assetClass: 'LIQUID', realized: [r('2025-06-01', 8000, true)] }], FY26);
  assert.equal(t.nonEquityGain, 8000);
  assert.equal(t.harvestCapacityInr, 125000);
});

// ── Harvest plan ─────────────────────────────────────────────────────────────────────
const fund = (openLots, nav = 20) => ({ fundId: 'F1', name: 'Nifty 50 Index Fund', nav, openLots });
const LOTS = [
  { date: '2023-01-01', units: 100, nav: 10 },
  { date: '2024-01-01', units: 100, nav: 15 },
  { date: '2026-01-01', units: 100, nav: 18 }, // short-term on 2026-03-01
];

check('harvest fills capacity exactly across FIFO lots', () => {
  const h = harvestPlan([fund(LOTS)], 1200, '2026-03-01');
  assert.equal(h.actions.length, 1);
  assert.equal(h.actions[0].sellUnits, 140);
  assert.equal(h.actions[0].gain, 1200);
  assert.equal(h.actions[0].taxSaved, 150);
  assert.equal(h.unusedCapacityInr, 0);
});

check('harvest never sells into a short-term lot', () => {
  const h = harvestPlan([fund(LOTS)], 1e9, '2026-03-01');
  assert.equal(h.actions[0].sellUnits, 200);
  assert.equal(h.actions[0].gain, 1500);
  assert.equal(h.nextLongTermDate, null); // 2027-01-02 is after this FY
});

check('a leading loss lot is sold first (FIFO) and nets against gains', () => {
  const lots = [{ date: '2023-01-01', units: 100, nav: 25 }, { date: '2023-06-01', units: 100, nav: 10 }];
  const h = harvestPlan([fund(lots)], 1000, '2026-03-01');
  assert.equal(h.actions[0].sellUnits, 200);
  assert.equal(h.actions[0].gain, 500);
});

check('units are floored to 3 decimals so gain never exceeds capacity', () => {
  const h = harvestPlan([fund([{ date: '2023-01-01', units: 1000, nav: 10 }], 13)], 1000, '2026-03-01');
  assert.equal(h.actions[0].sellUnits, 333.333);
  assert.ok(h.actions[0].gain <= 1000);
});

check('no capacity → no actions; upcoming LT date reported within FY', () => {
  const h = harvestPlan([fund([{ date: '2025-02-10', units: 10, nav: 10 }])], 0, '2026-01-15');
  assert.equal(h.actions.length, 0);
  assert.equal(h.nextLongTermDate, '2026-02-11');
});

// ── Rebalancing ──────────────────────────────────────────────────────────────────────
const PLAN = { targetEquityPct: 70, rebalanceBandPct: 5 };

check('inside the band → no action', () => {
  assert.equal(rebalanceAdvice({ equityValue: 72, otherValue: 28 }, PLAN, 5).status, 'IN_BAND');
});

check('overweight equity fixed by SIP redirection when quick enough', () => {
  const a = rebalanceAdvice({ equityValue: 80, otherValue: 20 }, PLAN, 5);
  assert.equal(a.status, 'EQUITY_OVERWEIGHT');
  assert.equal(a.moveAmount, 10);
  assert.equal(a.newMoneyNeeded, 14.29);
  assert.equal(a.method, 'REDIRECT_SIP');
});

check('large underweight needs a switch', () => {
  const a = rebalanceAdvice({ equityValue: 50, otherValue: 50 }, PLAN, 5);
  assert.equal(a.status, 'EQUITY_UNDERWEIGHT');
  assert.equal(a.newMoneyNeeded, 66.67);
  assert.equal(a.method, 'SWITCH');
});

check('empty portfolio → NO_DATA', () => {
  assert.equal(rebalanceAdvice({ equityValue: 0, otherValue: 0 }, PLAN, 0).status, 'NO_DATA');
});

// ── Fund warnings ────────────────────────────────────────────────────────────────────
check('regular plan is the top warning; high TER flagged', () => {
  const w = fundWarnings({ planType: 'REGULAR', optionType: 'GROWTH', assetClass: 'EQUITY', expenseRatioPct: 0.9 });
  assert.equal(w[0].level, 'HIGH');
  assert.ok(w.some((x) => x.level === 'MEDIUM' && x.message.includes('0.9%')));
});

check('cheap direct growth index fund → no warnings', () => {
  const w = fundWarnings({ planType: 'DIRECT', optionType: 'GROWTH', assetClass: 'EQUITY', expenseRatioPct: 0.15 });
  assert.equal(w.length, 0);
});

check('ETF with no plan type is not nagged about Direct', () => {
  const w = fundWarnings({
    planType: 'UNKNOWN', optionType: 'UNKNOWN', assetClass: 'EQUITY', expenseRatioPct: 0.04,
    category: 'Exchange Traded Funds (ETFs) - Equity ETF',
  });
  assert.equal(w.length, 0);
});

check('pre-2018 lots and IDCW option are flagged', () => {
  const w = fundWarnings(
    { planType: 'DIRECT', optionType: 'IDCW', assetClass: 'EQUITY', expenseRatioPct: 0.2 },
    [{ date: '2017-05-01', units: 1, nav: 10 }]
  );
  assert.ok(w.some((x) => x.message.includes('IDCW')));
  assert.ok(w.some((x) => x.message.includes('1 Feb 2018')));
});

// ── AMFI parsing & asset class ───────────────────────────────────────────────────────
const SAMPLE = [
  'Scheme Code;ISIN Div Payout/ ISIN Growth;ISIN Div Reinvestment;Scheme Name;Plan;Option;Net Asset Value;Date',
  ' ',
  'Open Ended Schemes(Other Scheme - Index Funds)',
  ' ',
  'Axis Mutual Fund',
  '149373;INF846K013D2;-;Axis Nifty 50 Index Fund;Direct Plan;Growth Option;13.7272;05-Oct-2026',
  '149374;INF846K013E0;-;Axis Nifty 50 Index Fund;Regular Plan;IDCW;13.1;05-Oct-2026',
  'Open Ended Schemes(Debt Scheme - Liquid Fund)',
  '118364;INF194K01I60;-;BANDHAN LIQUID Fund;Direct Plan;Growth;3442.9872;05-Oct-2026',
  '999999;-;-;Broken Fund;Direct Plan;Growth;N.A.;05-Oct-2026',
].join('\r\n');

check('AMFI file parses plan, option, NAV, date and category', () => {
  const m = parseAmfiNavFile(SAMPLE);
  assert.equal(m.size, 3); // N.A. NAV skipped
  const a = m.get('149373');
  assert.deepEqual(
    [a.name, a.planType, a.optionType, a.nav, a.date, a.category],
    ['Axis Nifty 50 Index Fund', 'DIRECT', 'GROWTH', 13.7272, '2026-10-05', 'Other Scheme - Index Funds']
  );
  assert.deepEqual([m.get('149374').planType, m.get('149374').optionType], ['REGULAR', 'IDCW']);
  assert.equal(m.get('118364').category, 'Debt Scheme - Liquid Fund');
});

check('asset-class suggestions', () => {
  assert.equal(suggestAssetClass('Other Scheme - Index Funds', 'HDFC Nifty 50 Index Fund'), 'EQUITY');
  assert.equal(suggestAssetClass('Other Scheme - Index Funds', 'Bandhan CRISIL IBX Gilt June 2027 Index Fund'), 'DEBT');
  assert.equal(suggestAssetClass('Debt Scheme - Liquid Fund', 'BANDHAN LIQUID Fund'), 'LIQUID');
  assert.equal(suggestAssetClass('Exchange Traded Funds (ETFs) - Gold ETF', 'Nippon India ETF Gold BeES'), 'OTHER');
  assert.equal(suggestAssetClass('Exchange Traded Funds (ETFs) - Equity ETF', 'Nippon India ETF Nifty 50 BeES'), 'EQUITY');
  assert.equal(suggestAssetClass('Hybrid Scheme - Arbitrage Fund', 'Some Arbitrage Fund'), 'OTHER');
});

// ── Report ───────────────────────────────────────────────────────────────────────────
console.log(`\ninvesting.js — ${pass} passed, ${fail} failed`);
for (const f of failures) console.log(`  ✗ ${f.label}\n      ${f.error}`);
process.exit(fail ? 1 : 0);
