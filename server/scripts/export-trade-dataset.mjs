/**
 * @file export-trade-dataset.mjs
 * @description Build the ML trade-filter dataset (see ML-FILTER-PREREG.md): every
 *   gate-eligible bar for the frozen universe, each simulated on its own (no overlap
 *   cursor) with the exact live gates/verdict/exits, plus entry-time features.
 *   Read-only: prices come from the Python service; no DB reads or writes
 *   (regime = Nifty-EMA proxy for every day, per the pre-registration).
 *
 *   Output is JSONL (one trade per line), appended per chunk, so a crashed run resumes:
 *   symbols already present in the output are skipped on re-run.
 *
 *   Usage (host, Node ≥ 18, market closed — it loads the live Python service):
 *     PYTHON_SERVICE_URL=http://localhost:8001 node scripts/export-trade-dataset.mjs
 *       [--universe ../research/ml-filter/universe.csv]
 *       [--out ../research/ml-filter/data/trades.jsonl]
 *       [--period 10y] [--from 2021-10-01] [--chunk 24] [--limit N]
 * @author TradeZen Team
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { collectBacktestTrades } from '../src/services/backtestEngine.js';
import { fetchNiftySeries } from '../src/services/pythonBridge.js';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const UNIVERSE = arg('universe', '../research/ml-filter/universe.csv');
const OUT = arg('out', '../research/ml-filter/data/trades.jsonl');
const PERIOD = arg('period', '10y');
const FROM = arg('from', '2021-10-01');
const CHUNK = Number(arg('chunk', '24'));
const LIMIT = Number(arg('limit', '0'));
const PROGRESS = path.join(path.dirname(OUT), 'export-progress.log');

const log = (msg) => {
  const line = `${new Date().toISOString()} ${msg}`;
  console.log(line);
  fs.appendFileSync(PROGRESS, `${line}\n`);
};

/** Symbols already written (resume support). */
async function doneSymbols(file) {
  const done = new Set();
  if (!fs.existsSync(file)) return done;
  const rl = readline.createInterface({ input: fs.createReadStream(file) });
  for await (const line of rl) {
    if (line.startsWith('{"__done":')) done.add(JSON.parse(line).__done);
  }
  return done;
}

const run = async () => {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const rows = fs.readFileSync(UNIVERSE, 'utf8').trim().split(/\r?\n/).slice(1);
  const tierOf = new Map(rows.map((r) => r.split(',')).map(([s, t]) => [s, t]));
  let symbols = [...tierOf.keys()];
  if (LIMIT > 0) symbols = symbols.slice(0, LIMIT);

  const done = await doneSymbols(OUT);
  const todo = symbols.filter((s) => !done.has(s));
  log(`universe=${symbols.length} alreadyDone=${done.size} todo=${todo.length} period=${PERIOD} from=${FROM}`);

  const niftySeries = await fetchNiftySeries(PERIOD);
  if (!niftySeries.dates.length) throw new Error('No Nifty series — aborting (RS/Gate 1 would be wrong)');
  log(`nifty bars=${niftySeries.dates.length} ${niftySeries.dates[0]} → ${niftySeries.dates.at(-1)}`);

  let trades = 0;
  for (let i = 0; i < todo.length; i += CHUNK) {
    const chunk = todo.slice(i, i + CHUNK);
    const res = await collectBacktestTrades(chunk, {
      period: PERIOD,
      holdMode: 'adaptive',
      noOverlap: false,
      fromDate: FROM,
      withFeatures: true,
      useRegimeArchive: false,
      niftySeries,
    });
    const bySymbol = new Map(chunk.map((s) => [s, []]));
    for (const t of res) bySymbol.get(t.symbol)?.push(t);
    let text = '';
    for (const [sym, list] of bySymbol) {
      for (const t of list) text += `${JSON.stringify({ ...t, tier: tierOf.get(sym) })}\n`;
      text += `${JSON.stringify({ __done: sym, n: list.length })}\n`; // resume marker
    }
    fs.appendFileSync(OUT, text);
    trades += res.length;
    log(`${Math.min(i + CHUNK, todo.length)}/${todo.length} symbols, +${res.length} rows (run total ${trades})`);
  }
  log(`FINISHED rows=${trades}`);
  process.exit(0);
};

run().catch((err) => {
  log(`FATAL ${err.stack ?? err.message}`);
  process.exit(1);
});
