/**
 * @file goLiveGate.js
 * @description The go-live gate: hard, evidence-based PASS/FAIL per lane (swing /
 *   intraday) computed from the ACTUAL accumulated paper record — so the "am I ready
 *   to trade real money" decision is made by numbers, not mood. Every check judges
 *   NET results (after estimated charges + slippage); older closed trades that predate
 *   the cost fields are netted on the fly.
 *
 *   Thresholds are deliberately strict: passing this gate does not guarantee profits —
 *   it certifies that the paper evidence is at least consistent with a real,
 *   cost-surviving edge. Failing it means the market would probably have taken this
 *   tuition in cash.
 *
 * @author TradeZen Team
 * @created 2026-07-07
 */

import Config from '../models/Config.js';
import MarketState from '../models/MarketState.js';
import IntradaySignal from '../models/IntradaySignal.js';
import Trade from '../models/Trade.js';
import { TRADE_STATUSES, INTRADAY_SETUP_TYPES } from '../config/constants.js';
import { netAfterCosts } from './tradingCosts.js';
import { fetchOhlcv } from './pythonBridge.js';

const round2 = (n) => Math.round(n * 100) / 100;

// Intraday scanner strategies, each judged on its OWN record (split 2026-11-16). A
// blended record let one strategy's losses hide another's edge: ORB was +₹784 over 16
// trades while MOMENTUM_CONTINUATION went 0/5 for −₹2,802, and the blend failed the gate.
// Go-live is a per-strategy decision, so the evidence has to be per-strategy too.
// MANUAL (discretionary) logs are excluded from every strategy.
export const INTRADAY_GATE_STRATEGIES = Object.freeze(
  INTRADAY_SETUP_TYPES.filter((s) => s !== 'MANUAL')
);
// The strategy reported as the headline `intraday` lane — the one the intraday evidence
// window (MarketState.dataCollectionStartedAt) was last reset for (ORB_REL_VOLUME_MIN cutover).
export const PRIMARY_INTRADAY_STRATEGY = 'ORB';

// Gate thresholds — change only with a written reason; loosening a gate to pass it
// defeats its entire purpose.
export const GATE_THRESHOLDS = Object.freeze({
  MIN_SAMPLE: 30, // settled results before any stat is trusted
  MIN_PROFIT_FACTOR: 1.3, // net gross-wins / net gross-losses
  MIN_NET_EXPECTANCY_INR: 0, // mean net P&L per trade must be positive
  // Mean ÷ its standard error. 1.65 = luck alone gets there about 1 time in 20. Added
  // 2026-12-30: ORB passed every other check on ₹24/trade over 30 trades (t ≈ 0.8). The
  // gate is read daily, so repeated looks make a lucky pass likelier than 1 in 20: treat
  // this as a floor and never lower it.
  MIN_T_STAT: 1.65,
  MAX_DRAWDOWN_PCT_OF_CAPITAL: 10, // peak-to-trough of cumulative net P&L
  MIN_SPAN_DAYS: 42, // ≥ 6 weeks — one hot fortnight is not evidence
  MIN_NIFTY_EXCESS_INR: 0, // swing lane only: net P&L must beat Nifty on the same capital & days
  MAX_AVG_ALERT_LATENCY_SEC: 90, // intraday lane only: alerts must be actionable
});

/**
 * Compute the shared evidence checks from a list of net per-trade results (pure).
 *
 * @param {Array<{ net:number, at:Date }>} results - Settled results, any order
 * @param {number} capital - Reference capital for drawdown %
 * @returns {object} { sample, spanDays, netExpectancy, tStat, profitFactor, maxDrawdownPct, totalNet }
 */
export function computeEvidenceStats(results, capital) {
  const ordered = [...results].sort((a, b) => new Date(a.at) - new Date(b.at));
  const sample = ordered.length;
  const totalNet = ordered.reduce((s, r) => s + r.net, 0);
  const wins = ordered.filter((r) => r.net > 0).reduce((s, r) => s + r.net, 0);
  const losses = Math.abs(ordered.filter((r) => r.net <= 0).reduce((s, r) => s + r.net, 0));
  const spanDays = sample >= 2
    ? Math.round((new Date(ordered[sample - 1].at) - new Date(ordered[0].at)) / 86_400_000)
    : 0;

  // How many standard errors the mean sits above zero; null until there are 2 results.
  const mean = sample ? totalNet / sample : 0;
  const stdErr = sample >= 2
    ? Math.sqrt(ordered.reduce((s, r) => s + (r.net - mean) ** 2, 0) / (sample - 1) / sample)
    : null;
  let tStat = null;
  if (stdErr > 0) tStat = round2(mean / stdErr);
  else if (stdErr === 0) tStat = mean > 0 ? Infinity : 0; // identical results

  let peak = 0;
  let cum = 0;
  let maxDd = 0;
  for (const r of ordered) {
    cum += r.net;
    peak = Math.max(peak, cum);
    maxDd = Math.max(maxDd, peak - cum);
  }

  return {
    sample,
    spanDays,
    netExpectancy: sample ? round2(totalNet / sample) : null,
    tStat,
    profitFactor: losses > 0 ? round2(wins / losses) : wins > 0 ? Infinity : null,
    maxDrawdownPct: capital > 0 ? round2((maxDd / capital) * 100) : null,
    totalNet: round2(totalNet),
  };
}

// A Nifty bar older than this vs the date being priced means the history is stale or doesn't
// reach that far back. Covers weekends plus holiday clusters.
const MAX_NIFTY_BAR_AGE_DAYS = 7;
// The gate is read by page loads: don't let a hung Python service hold it for minutes.
const NIFTY_FETCH_TIMEOUT_MS = 15_000;
const DAY_MS = 86_400_000;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/**
 * What the same capital would have made in Nifty 50 over the same holding days (pure).
 * Each trade's entry value earns Nifty's close-to-close move from its entry date to its
 * exit date. The half booked at T1 stops earning on the T1 date, as in tradeTracker.js.
 *
 * Nifty is left GROSS of costs: the real alternative is one index-fund purchase held
 * throughout, not a round trip per trade. Dividends are ignored, which favours the system.
 *
 * @param {object[]} trades - Closed trades (entryPrice, shares, entryDate, exitDate, T1 fields)
 * @param {Array<{ time:number, close:number }>} niftyBars - Daily bars, time in unix seconds
 * @returns {number|null} Benchmark P&L in ₹; null if any trade can't be priced (never a
 *   partial total, which would compare the system against only some of its trades)
 */
export function computeNiftyBenchmark(trades, niftyBars) {
  const bars = (niftyBars ?? [])
    .filter((b) => b?.close > 0 && Number.isFinite(b.time))
    .map((b) => ({ day: Math.floor((b.time * 1000 + IST_OFFSET_MS) / DAY_MS), close: b.close }))
    .sort((a, b) => a.day - b.day);
  if (!trades.length || !bars.length) return null;

  const closeOn = (date) => {
    const ms = date == null ? NaN : new Date(date).getTime();
    if (!Number.isFinite(ms)) return null;
    const day = Math.floor((ms + IST_OFFSET_MS) / DAY_MS);
    const bar = bars.findLast((b) => b.day <= day);
    return bar && day - bar.day <= MAX_NIFTY_BAR_AGE_DAYS ? bar.close : null;
  };

  let total = 0;
  for (const t of trades) {
    const from = closeOn(t.entryDate);
    const to = closeOn(t.exitDate);
    if (from == null || to == null || !(t.entryPrice > 0) || !(t.shares > 0)) return null;

    const bookedT1 = Boolean(t.target1Hit) && t.target1ExitPrice != null && t.target1HitDate != null;
    const t1Shares = bookedT1 ? Math.min(t.target1Shares ?? Math.floor(t.shares / 2), t.shares) : 0;
    const t1Close = bookedT1 ? closeOn(t.target1HitDate) : to;
    if (t1Close == null) return null;

    total += t.entryPrice * t1Shares * (t1Close / from - 1);
    total += t.entryPrice * (t.shares - t1Shares) * (to / from - 1);
  }
  return round2(total);
}

/** Nifty daily bars, or null on failure/timeout. The benchmark check then fails, never passes. */
async function fetchNiftyBars() {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), NIFTY_FETCH_TIMEOUT_MS);
  });
  try {
    // Same symbol/period as routes/performance.js, so both share one cached download.
    const history = fetchOhlcv('^NSEI', '3y', '1d').then((r) => r?.data ?? null, () => null);
    return await Promise.race([history, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const check = (key, label, actual, required, pass) => ({ key, label, actual, required, pass });

function evidenceChecks(stats) {
  const T = GATE_THRESHOLDS;
  return [
    check('sample', 'Settled results', stats.sample, `≥ ${T.MIN_SAMPLE}`, stats.sample >= T.MIN_SAMPLE),
    check('span', 'Track-record span (days)', stats.spanDays, `≥ ${T.MIN_SPAN_DAYS}`, stats.spanDays >= T.MIN_SPAN_DAYS),
    check(
      'expectancy', 'Net expectancy per trade (₹)', stats.netExpectancy,
      `> ${T.MIN_NET_EXPECTANCY_INR}`,
      stats.netExpectancy != null && stats.netExpectancy > T.MIN_NET_EXPECTANCY_INR
    ),
    check(
      'tStat', 'Profit clearly above luck (t-stat)',
      stats.tStat === Infinity ? '∞' : stats.tStat,
      `≥ ${T.MIN_T_STAT}`,
      stats.tStat != null && stats.tStat >= T.MIN_T_STAT
    ),
    check(
      'profitFactor', 'Profit factor (net)',
      stats.profitFactor === Infinity ? '∞' : stats.profitFactor,
      `≥ ${T.MIN_PROFIT_FACTOR}`,
      stats.profitFactor != null && stats.profitFactor >= T.MIN_PROFIT_FACTOR
    ),
    check(
      'drawdown', 'Max drawdown (% of capital)', stats.maxDrawdownPct,
      `≤ ${T.MAX_DRAWDOWN_PCT_OF_CAPITAL}`,
      stats.maxDrawdownPct != null && stats.maxDrawdownPct <= T.MAX_DRAWDOWN_PCT_OF_CAPITAL
    ),
  ];
}

/**
 * The swing lane: the shared evidence checks plus "beats Nifty" (pure). A positive net
 * result isn't enough on its own: if an index fund would have made more with the same money
 * over the same days, the system added risk and effort for nothing.
 *
 * @param {object[]} trades - Closed system trades with exitPrice and realizedPnl set
 * @param {number} capital - Reference capital for drawdown %
 * @param {Array<{ time:number, close:number }>|null} niftyBars - Nifty daily bars
 * @returns {{ pass:boolean, checks:object[], stats:object }}
 */
export function buildSwingLane(trades, capital, niftyBars) {
  const stats = computeEvidenceStats(
    trades.map((t) => ({
      net:
        t.netPnl ??
        netAfterCosts(t.realizedPnl, t.entryPrice, t.exitPrice, t.shares, 'DELIVERY').netPnl,
      at: t.exitDate ?? t.createdAt,
    })),
    capital
  );
  const niftyPnl = computeNiftyBenchmark(trades, niftyBars);
  const niftyExcess = niftyPnl == null ? null : round2(stats.totalNet - niftyPnl);
  const checks = [
    ...evidenceChecks(stats),
    check(
      'vsNifty', 'Net P&L vs Nifty, same capital & days (₹)', niftyExcess,
      `> ${GATE_THRESHOLDS.MIN_NIFTY_EXCESS_INR}`,
      niftyExcess != null && niftyExcess > GATE_THRESHOLDS.MIN_NIFTY_EXCESS_INR
    ),
  ];
  return { pass: checks.every((c) => c.pass), checks, stats: { ...stats, niftyPnl, niftyExcess } };
}

/**
 * One intraday strategy's lane: the shared evidence checks plus alert latency (pure).
 *
 * @param {Array<{ paperPnl:number, settledAt:Date, sessionDate:string, alertLatencyMs:number }>} settled
 *   Settled scanner signals of a single strategy (paperPnl is already net)
 * @param {number} capital - Reference capital for drawdown %
 * @returns {{ pass:boolean, checks:object[], stats:object }}
 */
export function buildIntradayLane(settled, capital) {
  const results = settled.map((s) => ({ net: s.paperPnl ?? 0, at: s.settledAt ?? s.sessionDate }));
  // Intraday paper capital is the ORB virtual container, but drawdown vs the same
  // reference capital keeps the two lanes comparable on one scale.
  const stats = computeEvidenceStats(results, capital);
  const latencies = settled.filter((s) => s.alertLatencyMs != null);
  const avgLatencySec = latencies.length
    ? Math.round(latencies.reduce((s, x) => s + x.alertLatencyMs, 0) / latencies.length / 1000)
    : null;
  const checks = [
    ...evidenceChecks(stats),
    check(
      'latency', 'Avg alert latency (sec)', avgLatencySec,
      `≤ ${GATE_THRESHOLDS.MAX_AVG_ALERT_LATENCY_SEC}`,
      avgLatencySec != null && avgLatencySec <= GATE_THRESHOLDS.MAX_AVG_ALERT_LATENCY_SEC
    ),
  ];
  return { pass: checks.every((c) => c.pass), checks, stats: { ...stats, avgLatencySec } };
}

/**
 * Evaluate both lanes against the gate. Never throws — DB errors surface as a
 * zero-evidence gate (all checks failing), which is the safe answer.
 *
 * @param {string} userId - Swing lane is this user's own paper-trading record;
 *   intraday stays shared (its own global evidence window, not per-user).
 * @returns {Promise<{ swing:object, intraday:object, intradayByStrategy:object, thresholds:object }>}
 *   `intraday` is the PRIMARY_INTRADAY_STRATEGY lane; `intradayByStrategy` has one lane
 *   (with a `strategy` field) per INTRADAY_GATE_STRATEGIES entry.
 */
export const evaluateGoLiveGate = async (userId) => {
  const [config, marketState] = await Promise.all([
    Config.findOne({ userId }).lean().catch(() => null),
    MarketState.findOne().select('dataCollectionStartedAt').lean().catch(() => null),
  ]);
  const capital = config?.capital ?? 1_000_000;
  // Records older than this predate the current clean observation window (e.g. trades
  // recovered from a pre-existing backup/CSV after data loss, or an earlier prototype's
  // signals) — excluded so the gate judges only what the system has actually produced
  // since measurement began. Null = no cutoff (measure everything, the pre-window default).
  const windowStart = config?.dataCollectionStartedAt ?? null;
  const windowFilter = windowStart ? { createdAt: { $gte: windowStart } } : {};
  const intradayWindowStart = marketState?.dataCollectionStartedAt ?? null;
  const intradayWindowFilter = intradayWindowStart ? { createdAt: { $gte: intradayWindowStart } } : {};

  // ── Swing lane: closed trades, netted (on the fly for docs predating netPnl) ──
  // System evidence only, mirroring the intraday lane: MANUAL trades are hand-logged
  // discretionary entries (no signal behind them), so they say nothing about whether
  // the scanner's own decisions have an edge — and must not inflate or dilute it.
  const closedQuery = Trade.find({
    userId,
    status: TRADE_STATUSES.CLOSED,
    source: { $ne: 'MANUAL' },
    ...windowFilter,
  })
    .select(
      'entryPrice exitPrice shares realizedPnl netPnl entryDate exitDate createdAt target1Hit target1HitDate target1ExitPrice target1Shares'
    )
    .lean()
    .catch(() => []);
  const [closed, niftyBars] = await Promise.all([closedQuery, fetchNiftyBars()]);
  const swing = buildSwingLane(
    closed.filter((t) => t.exitPrice != null && t.realizedPnl != null),
    capital,
    niftyBars
  );

  // ── Intraday: one lane PER STRATEGY over settled scanner paper trades ──
  // MANUAL (discretionary) logs are excluded. A doc without `source` predates the field
  // and counts as ORB, the schema default.
  const settled = await IntradaySignal.find({
    exitReason: { $ne: null },
    source: { $ne: 'MANUAL' },
    ...intradayWindowFilter,
  })
    .select('source paperPnl settledAt alertLatencyMs sessionDate')
    .lean()
    .catch(() => []);
  const intradayByStrategy = Object.fromEntries(
    INTRADAY_GATE_STRATEGIES.map((strategy) => [
      strategy,
      {
        strategy,
        ...buildIntradayLane(
          settled.filter((s) => (s.source ?? PRIMARY_INTRADAY_STRATEGY) === strategy),
          capital
        ),
      },
    ])
  );

  return {
    swing,
    // Headline intraday lane = the primary strategy alone (never a blend). Kept under
    // `intraday` so existing consumers read a single, honest lane.
    intraday: intradayByStrategy[PRIMARY_INTRADAY_STRATEGY],
    intradayByStrategy,
    thresholds: GATE_THRESHOLDS,
    windowStart,
    intradayWindowStart,
  };
};
