/**
 * @file test-earnings-calendar.mjs
 * @description Tests for the Gate 3 earnings feed (earningsCalendar.js, nseClient.js).
 *   fetch and the models are stubbed: no DB, no network.
 *   Usage: node scripts/test-earnings-calendar.mjs
 */

import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import Stock from '../src/models/Stock.js';
import Trade from '../src/models/Trade.js';
import {
  getNseEarnings, parseNseDate, refreshEarningsCalendar, refreshEarningsIfStale, resolveEarnings, resolveResultsDates,
} from '../src/services/earningsCalendar.js';
import { nseFetchJson } from '../src/services/nseClient.js';
import { runAllGates } from '../src/services/gateChecker.js';

let pass = 0;
const failures = [];
async function check(label, fn) {
  try { await fn(); pass += 1; } catch (err) { failures.push({ label, error: err.message }); }
}

const row = (symbol, date, purpose = 'Financial Results') => ({ symbol, date, purpose, bm_desc: '' });
const now = Date.UTC(2026, 11, 30, 5) / 1000; // 30 Dec 2026, 10:30 IST
const day = (ts) => new Date(ts * 1000).toISOString().slice(0, 10);
const one = (rows, last, sym = 'AAA') => {
  const r = resolveResultsDates(rows, last, now).get(sym);
  return r && `${day(r.ts)}${r.estimated ? ' est' : ''}`;
};

await check('announced date beats the estimate', () =>
  assert.equal(one([row('AAA', '28-Jan-2027')], [row('AAA', '13-Feb-2026')]), '2027-01-28'));
await check('no announcement: last year + 364 days', () =>
  assert.equal(one([], [row('AAA', '12-Jan-2026')]), '2027-01-11 est'));
await check('already reported this quarter: estimate dropped', () =>
  assert.equal(one([row('AAA', '20-Dec-2026')], [row('AAA', '12-Jan-2026')]), undefined));
await check('reported last quarter: estimate kept', () =>
  assert.equal(one([row('AAA', '14-Nov-2026')], [row('AAA', '12-Jan-2026')]), '2027-01-11 est'));
await check('overdue estimate kept 14 days, then dropped', () => {
  assert.equal(one([], [row('AAA', '25-Dec-2025')]), '2026-12-24 est');
  assert.equal(one([], [row('AAA', '10-Dec-2025')]), undefined);
});
await check('non-results meetings and bad rows ignored', () =>
  assert.equal(resolveResultsDates([row('AAA', '05-Jan-2027', 'Dividend'), row('', '05-Jan-2027'), row('B', 'x')], null, now).size, 0));
await check('results day counts as upcoming through the session', () =>
  assert.equal(one([row('AAA', '30-Dec-2026')], []), '2026-12-30'));

const est = (iso) => ({ ts: Date.parse(iso) / 1000, estimated: true });
await check('gate input: announced wins, else the earlier upcoming date', () => {
  const y = Date.parse('2027-01-08T00:00Z') / 1000;
  assert.equal(resolveEarnings({ ts: 5, estimated: false }, y, now).earningsTimestamp, 5);
  assert.equal(resolveEarnings(est('2027-01-20'), y, now).earningsTimestamp, y);
  assert.equal(resolveEarnings(est('2027-01-05'), y, now).earningsEstimated, true);
  assert.equal(day(resolveEarnings(est('2027-01-20'), now - 9e6, now).earningsTimestamp), '2027-01-20', 'old yahoo date ignored');
  assert.ok(resolveEarnings(est('2026-12-24'), null, now).earningsTimestamp > now, 'overdue counts as due now');
  assert.equal(resolveEarnings(null, null, now).earningsTimestamp, null);
});

const gate3 = (extra) => runAllGates({ symbol: 'AAA', indicators: {}, ...extra }, {}, {}).gateDetails.gate3;
await check('gate 3 blocks an estimated date inside 15 days and says so', () => {
  const g = gate3({ earningsTimestamp: Date.now() / 1000 + 10.5 * 86400, earningsEstimated: true });
  assert.equal(g.passed, false);
  assert.match(g.reason, /estimated/);
  assert.equal(gate3({ earningsTimestamp: Date.now() / 1000 + 30 * 86400, earningsEstimated: true }).passed, true);
  assert.match(gate3({}).reason, /unknown/);
});

// ── NSE client ──────────────────────────────────────────────────────────────────
let calls;
const res = (status, body, cookies = []) => ({
  ok: status < 400, status, json: async () => body, headers: { getSetCookie: () => cookies },
});
await check('NSE requests carry no cookies', async () => {
  calls = [];
  globalThis.fetch = async (url, o) => { calls.push({ url, o }); return res(200, [1]); };
  assert.deepEqual(await nseFetchJson('https://x/api'), [1]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].o.headers.Cookie, undefined);
});
await check('a 403 falls back to the cookie handshake once', async () => {
  calls = [];
  globalThis.fetch = async (url, o) => {
    calls.push(o.headers.Cookie);
    if (url === 'https://www.nseindia.com/') return res(200, '', ['a=1; Path=/']);
    return o.headers.Cookie ? res(200, ['ok']) : res(403);
  };
  assert.deepEqual(await nseFetchJson('https://x/api'), ['ok']);
  assert.deepEqual(calls, [undefined, undefined, 'a=1']);
});

// ── Refresh ─────────────────────────────────────────────────────────────────────
const nse = (offset) => {
  const d = new Date(Date.now() + offset * 86400e3);
  return `${String(d.getUTCDate()).padStart(2, '0')}-${d.toLocaleString('en', { month: 'short', timeZone: 'UTC' })}-${d.getUTCFullYear()}`;
};
Object.defineProperty(mongoose.connection, 'readyState', { get: () => 1 });
let ops, cleared, tradeUpdates, lastYearFails = false;
Stock.bulkWrite = async (o) => { ops = o; return { matchedCount: o.length }; };
Stock.updateMany = async (f) => { cleared = f; };
Trade.find = () => ({ select: () => ({ lean: async () => [{ _id: 1, symbol: 'AAA' }, { _id: 2, symbol: 'BBB' }] }) });
Trade.updateOne = async (f, u) => { tradeUpdates.push([f._id, u.$set.earningsTimestamp]); };
const feed = async (url) => {
  const lastYear = Number(/from_date=\d+-\d+-(\d+)/.exec(url)[1]) < new Date(Date.now() - 200 * 86400e3).getUTCFullYear()
    || Date.now() - Date.UTC(...((m) => [m[3], m[2] - 1, m[1]])(/from_date=(\d+)-(\d+)-(\d+)/.exec(url))) > 200 * 86400e3;
  if (lastYear && lastYearFails) throw new Error('down');
  return res(200, lastYear ? [row('BBB', nse(-364 + 20))] : [row('AAA', nse(10))]);
};
const reset = () => { ops = []; cleared = null; tradeUpdates = []; };

await check('a failed refresh is retried by the hourly job', async () => {
  reset();
  globalThis.fetch = async () => { throw new Error('aborted'); };
  assert.equal((await refreshEarningsCalendar()).ok, false);
  globalThis.fetch = feed;
  assert.equal((await refreshEarningsIfStale()).ok, true);
  assert.equal(await refreshEarningsIfStale(), null, 'no refetch right after a success');
});
await check('stores announced and estimated dates; only announced reach open trades', async () => {
  reset();
  const r = await refreshEarningsCalendar();
  assert.equal(r.results, 1); assert.equal(r.estimated, 1);
  assert.deepEqual(ops.map((o) => o.updateOne.update.$set.earningsSource), ['NSE', 'NSE_EST']);
  assert.equal(cleared.earningsSource, 'NSE_EST');
  assert.deepEqual(tradeUpdates, [[1, parseNseDate(nse(10))]]);
});
await check('last year unavailable: announced dates still saved, estimates kept', async () => {
  reset(); lastYearFails = true;
  assert.equal((await refreshEarningsCalendar()).results, 1);
  assert.equal(cleared, null);
});
await check('stored dates: fresh NSE only', async () => {
  const doc = (d) => { Stock.findOne = () => ({ select: () => ({ lean: async () => d }) }); };
  doc({ earningsTimestamp: 9, earningsSource: 'NSE_EST', earningsRefreshedAt: new Date() });
  assert.deepEqual(await getNseEarnings('A'), { ts: 9, estimated: true });
  doc({ earningsTimestamp: 9, earningsSource: 'NSE', earningsRefreshedAt: new Date(Date.now() - 8 * 86400e3) });
  assert.equal(await getNseEarnings('A'), null);
  doc({ earningsTimestamp: 9, earningsSource: '', earningsRefreshedAt: new Date() });
  assert.equal(await getNseEarnings('A'), null);
});

console.log(`${pass} passed, ${failures.length} failed`);
for (const f of failures) console.log(`  ✗ ${f.label}: ${f.error}`);
process.exit(failures.length ? 1 : 0);
