/**
 * @file test-trail-stop.mjs
 * @description Tests for trailing a stop by hand (PATCH /api/trades/:id + trailStop).
 *   The Trade model is stubbed in memory: no DB, no network beyond localhost.
 *   Usage: node scripts/test-trail-stop.mjs
 */

import assert from 'node:assert/strict';
import express from 'express';
import Trade from '../src/models/Trade.js';
import tradesRouter from '../src/routes/trades.js';
import { computeTarget1Fields, effectiveStop, evaluateTrade } from '../src/services/tradeTracker.js';

const ID = '6b2387fa90ed53fec1e3e2da';
const base = {
  _id: ID, userId: ID, symbol: 'AAA', status: 'OPEN', source: 'AUTO', entryPrice: 1334.42,
  stopLoss: 1279.8, target1: 1443.67, target2: 1498.29, shares: 219, target1Shares: 109,
  capitalDeployed: 292237.98, atr14: 57.1617, highWaterMark: 1594.5,
};
const trailing = { ...base, target1Hit: true, target1ExitPrice: 1445.5, slTrailed: true, slTrailedTo: 1437.31 };

let row; // the stored document
let saved; // paths written by doc.save()
Trade.findOne = async () => Trade.hydrate({ ...row });
Trade.findOneAndUpdate = async (filter, update) => {
  const level = filter.$or[1].slTrailedTo.$lt;
  if (row.status !== filter.status || (row.slTrailedTo != null && !(row.slTrailedTo < level))) return null;
  row = { ...row, ...update.$set };
  return Trade.hydrate({ ...row });
};
Trade.prototype.save = async function save() {
  saved = this.modifiedPaths();
  for (const p of saved) row[p] = this.get(p);
  return this;
};

const app = express();
app.use(express.json());
app.use((req, _res, next) => { req.userId = ID; next(); });
app.use('/', tradesRouter);
app.use((err, _req, res, _next) => res.status(500).json({ error: err.message }));
const server = app.listen(0);
const patch = async (body) => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/${ID}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};

let pass = 0;
const failures = [];
async function check(label, start, fn) {
  row = { ...start };
  saved = [];
  try { await fn(); pass += 1; } catch (err) { failures.push({ label, error: err.message }); }
}

await check('button after T1 moves the stop the monitor acts on', trailing, async () => {
  const r = await patch({ stopLoss: 1443.67, slTrailed: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.slTrailedTo, 1443.67);
  assert.equal(row.slTrailedTo, 1443.67);
  assert.equal(row.stopLoss, 1279.8, 'original stop kept');
  assert.equal(evaluateTrade(row, 1440).slHit, true, 'closes between the old and new stop');
  assert.equal(evaluateTrade(trailing, 1440).slHit, false);
});
await check('button before T1 moves the active stop to entry', base, async () => {
  assert.equal((await patch({ stopLoss: 1334.42, slTrailed: true })).status, 200);
  assert.equal(effectiveStop(row), 1334.42);
  assert.equal(row.stopLoss, 1279.8);
});
await check('a trailing stop cannot be lowered, and says so', trailing, async () => {
  const r = await patch({ stopLoss: 1400, slTrailed: true });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /1437\.31/);
  assert.equal(row.slTrailedTo, 1437.31);
});
await check('stopLoss alone on a trailing trade also moves the active stop', trailing, async () => {
  assert.equal((await patch({ stopLoss: 1450 })).status, 200);
  assert.equal(effectiveStop(row), 1450);
});
await check('plain stop edit before trailing is unchanged', base, async () => {
  assert.equal((await patch({ stopLoss: 1290 })).status, 200);
  assert.equal(row.stopLoss, 1290);
  assert.equal(row.slTrailedTo, undefined);
});
await check('other fields save alongside a trail without rewriting the stop', trailing, async () => {
  assert.equal((await patch({ stopLoss: 1450, slTrailed: true, notes: 'x' })).status, 200);
  assert.equal(row.notes, 'x');
  assert.ok(!saved.includes('slTrailedTo') && !saved.includes('stopLoss'), `saved ${saved}`);
});
await check('the automatic trail still ratchets above a manual level', trailing, async () => {
  await patch({ stopLoss: 1443.67, slTrailed: true });
  assert.equal(evaluateTrade(row, 1700).trailAdvanceTo, 1542.81);
  assert.equal(evaluateTrade(row, 1595).trailAdvanceTo, null, 'never proposes a lower stop');
});
await check('hitting T1 never lowers a stop already trailed higher', base, async () => {
  assert.equal(computeTarget1Fields({ ...base, slTrailed: true, slTrailedTo: 1440 }, 1445.5).slTrailedTo, 1440);
  assert.equal(computeTarget1Fields(base, 1445.5).slTrailedTo, 1334.42);
  assert.equal(computeTarget1Fields({ ...base, atr14: null }, 1445.5).slTrailedTo, 1334.42);
});

server.close();
console.log(`${pass} passed, ${failures.length} failed`);
for (const f of failures) console.log(`  ✗ ${f.label}: ${f.error}`);
process.exit(failures.length ? 1 : 0);
