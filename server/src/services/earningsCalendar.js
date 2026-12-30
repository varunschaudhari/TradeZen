/**
 * @file earningsCalendar.js
 * @description NSE earnings-date feed for Gate 3 (no-earnings-within-15-days hard block).
 *   Fetches the official NSE corporate event calendar (board meetings), keeps entries whose
 *   purpose mentions financial results, and stamps the earliest upcoming date onto each
 *   matching Stock master doc (earningsTimestamp in epoch SECONDS — same convention as the
 *   yfinance value from Python /analyze). Companies announce only days to weeks ahead, so
 *   until then the date is estimated from last year's (earningsSource 'NSE_EST').
 *
 *   If the fetch fails the refresh is a no-op (stored and yfinance dates keep flowing) —
 *   never fatal; the hourly job tries again.
 *
 * @author TradeZen Team
 * @created 2026-07-02
 */

import mongoose from 'mongoose';
import Stock from '../models/Stock.js';
import Trade from '../models/Trade.js';
import {
  EARNINGS_ESTIMATE_OVERDUE_DAYS,
  EARNINGS_ESTIMATE_SHIFT_DAYS,
  EARNINGS_MIN_GAP_DAYS,
  NSE_EARNINGS_FRESH_DAYS,
  NSE_EARNINGS_LOOKAHEAD_DAYS,
  NSE_EARNINGS_RETRY_HOURS,
  NSE_EARNINGS_TIMEOUT_MS,
  TRADE_STATUSES,
} from '../config/constants.js';
import { nseFetchJson } from './nseClient.js';
import { logger } from '../config/logger.js';

const NSE_CALENDAR_URL = 'https://www.nseindia.com/api/event-calendar?index=equities';
const NSE_CALENDAR_REFERER =
  'https://www.nseindia.com/companies-listing/corporate-filings-event-calendar';
const DAY_SEC = 86_400;
const RESULTS_PURPOSE_RE = /financial\s*result|results/i;

const MONTHS = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

/**
 * Parse an NSE calendar date ("02-Jul-2026") to epoch SECONDS at 18:00 IST that day, so
 * results day itself still counts as upcoming (0 days) through the whole session.
 *
 * @param {string} raw
 * @returns {number|null}
 */
export function parseNseDate(raw) {
  const m = String(raw ?? '').trim().match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})/);
  if (!m) return null;
  const month = MONTHS[m[2].toLowerCase()];
  if (month == null) return null;
  return Math.floor(Date.UTC(Number(m[3]), month, Number(m[1]), 12, 30) / 1000);
}

/**
 * All results dates per symbol, ascending. Rows about anything else are dropped.
 *
 * @param {object[]} rows - Raw rows from the NSE event calendar
 * @returns {Map<string, number[]>}
 */
function resultsBySymbol(rows) {
  const out = new Map();
  for (const row of rows ?? []) {
    if (!RESULTS_PURPOSE_RE.test(`${row?.purpose ?? ''} ${row?.bm_desc ?? ''}`)) continue;
    const symbol = String(row?.symbol ?? '').toUpperCase().trim();
    const ts = parseNseDate(row?.date);
    if (symbol && ts != null) out.set(symbol, [...(out.get(symbol) ?? []), ts]);
  }
  for (const list of out.values()) list.sort((x, y) => x - y);
  return out;
}

/**
 * Next results date per symbol (pure): the announced one, else last year's shifted forward.
 * An estimate is dropped when the company has just reported (same quarter), and kept for
 * EARNINGS_ESTIMATE_OVERDUE_DAYS after it passes if no results have come out.
 *
 * @param {object[]} rows - Calendar rows from EARNINGS_MIN_GAP_DAYS + overdue days back, onwards
 * @param {object[]} lastYearRows - Rows for the matching window a year earlier
 * @param {number} [nowSec] - Injectable "now" for tests
 * @returns {Map<string, { ts: number, estimated: boolean }>}
 */
export function resolveResultsDates(rows, lastYearRows, nowSec = Math.floor(Date.now() / 1000)) {
  const out = new Map();
  const current = resultsBySymbol(rows);
  for (const [symbol, dates] of current) {
    const next = dates.find((ts) => ts >= nowSec);
    if (next != null) out.set(symbol, { ts: next, estimated: false });
  }
  for (const [symbol, dates] of resultsBySymbol(lastYearRows)) {
    if (out.has(symbol)) continue;
    const lastReported = (current.get(symbol) ?? []).filter((ts) => ts < nowSec).at(-1) ?? -Infinity;
    const est = dates
      .map((ts) => ts + EARNINGS_ESTIMATE_SHIFT_DAYS * DAY_SEC)
      .find(
        (ts) =>
          ts >= nowSec - EARNINGS_ESTIMATE_OVERDUE_DAYS * DAY_SEC &&
          ts - lastReported >= EARNINGS_MIN_GAP_DAYS * DAY_SEC
      );
    if (est != null) out.set(symbol, { ts: est, estimated: true });
  }
  return out;
}

const pad = (n) => String(n).padStart(2, '0');

/** Fetch calendar rows between two day offsets from now. */
async function fetchCalendar(fromDays, toDays) {
  const day = (offset) => {
    const d = new Date(Date.now() + 5.5 * 3_600_000 + offset * 86_400_000); // IST date
    return `${pad(d.getUTCDate())}-${pad(d.getUTCMonth() + 1)}-${d.getUTCFullYear()}`;
  };
  const data = await nseFetchJson(
    `${NSE_CALENDAR_URL}&from_date=${day(fromDays)}&to_date=${day(toDays)}`,
    { referer: NSE_CALENDAR_REFERER, timeoutMs: NSE_EARNINGS_TIMEOUT_MS }
  );
  return Array.isArray(data) ? data : (data?.data ?? []);
}

let lastSuccessAt = 0;

/**
 * Fetch the NSE event calendar and update earningsTimestamp on existing Stock docs.
 * Never throws — returns a summary and logs on failure so the cron stays healthy.
 *
 * @returns {Promise<{ ok: boolean, fetched: number, results: number, estimated: number, updated: number, reason?: string }>}
 */
export const refreshEarningsCalendar = async () => {
  const fail = (reason) => {
    logger.warn(`Earnings calendar refresh skipped: ${reason}`);
    return { ok: false, fetched: 0, results: 0, estimated: 0, updated: 0, reason };
  };

  try {
    const lookBack = EARNINGS_MIN_GAP_DAYS + EARNINGS_ESTIMATE_OVERDUE_DAYS;
    // Without last year's rows announced dates still go in, and old estimates stay.
    const [rows, lastYearRows] = await Promise.all([
      fetchCalendar(-lookBack, NSE_EARNINGS_LOOKAHEAD_DAYS),
      fetchCalendar(
        -EARNINGS_ESTIMATE_SHIFT_DAYS - EARNINGS_ESTIMATE_OVERDUE_DAYS,
        -EARNINGS_ESTIMATE_SHIFT_DAYS + NSE_EARNINGS_LOOKAHEAD_DAYS
      ).catch((err) => {
        logger.warn(`Earnings estimates not refreshed: ${err.message}`);
        return null;
      }),
    ]);
    const bySymbol = resolveResultsDates(rows, lastYearRows);
    if (!bySymbol.size) return fail('NSE calendar returned no upcoming results dates');

    if (mongoose.connection.readyState !== 1) return fail('MongoDB not connected');

    const now = new Date();
    // Update only symbols already in the Stock master — never seed new docs from NSE.
    const ops = [...bySymbol.entries()].map(([symbol, { ts, estimated }]) => ({
      updateOne: {
        filter: { symbol },
        update: {
          $set: {
            earningsTimestamp: ts,
            earningsSource: estimated ? 'NSE_EST' : 'NSE',
            earningsRefreshedAt: now,
          },
        },
      },
    }));
    const result = await Stock.bulkWrite(ops, { ordered: false });
    if (lastYearRows) {
      // Estimates not renewed above belong to companies that have since reported.
      await Stock.updateMany(
        { earningsSource: 'NSE_EST', earningsRefreshedAt: { $lt: now } },
        { $set: { earningsSource: '' }, $unset: { earningsTimestamp: 1 } }
      );
    }
    // Open trades get the announced date too, so the exit reminder before results can fire.
    const open = await Trade.find({ status: TRADE_STATUSES.OPEN }).select('symbol earningsTimestamp').lean();
    for (const trade of open) {
      const next = bySymbol.get(trade.symbol);
      if (!next || next.estimated || next.ts === trade.earningsTimestamp) continue;
      await Trade.updateOne(
        { _id: trade._id, status: TRADE_STATUSES.OPEN },
        { $set: { earningsTimestamp: next.ts, earningsAlertSent: false } }
      );
    }
    lastSuccessAt = Date.now();
    const updated = result.matchedCount ?? 0;
    const estimated = [...bySymbol.values()].filter((v) => v.estimated).length;
    logger.info('Earnings calendar refreshed from NSE', {
      fetched: rows.length,
      results: bySymbol.size - estimated,
      estimated,
      updated,
    });
    return { ok: true, fetched: rows.length, results: bySymbol.size - estimated, estimated, updated };
  } catch (err) {
    return fail(err.message);
  }
};

/** Hourly retry: refresh unless one succeeded in the last NSE_EARNINGS_RETRY_HOURS. */
export const refreshEarningsIfStale = async () =>
  Date.now() - lastSuccessAt < NSE_EARNINGS_RETRY_HOURS * 3_600_000 ? null : refreshEarningsCalendar();

/**
 * The stored NSE results date for a symbol (announced or estimated), if fresh.
 *
 * @param {string} symbol - NSE symbol
 * @returns {Promise<{ ts: number, estimated: boolean }|null>} Epoch seconds, or null
 */
export const getNseEarnings = async (symbol) => {
  if (mongoose.connection.readyState !== 1) return null;
  try {
    const doc = await Stock.findOne({ symbol })
      .select('earningsTimestamp earningsSource earningsRefreshedAt')
      .lean();
    if (!doc?.earningsTimestamp || !['NSE', 'NSE_EST'].includes(doc.earningsSource)) return null;
    const ageMs = Date.now() - new Date(doc.earningsRefreshedAt ?? 0).getTime();
    if (ageMs > NSE_EARNINGS_FRESH_DAYS * 86_400_000) return null;
    return { ts: doc.earningsTimestamp, estimated: doc.earningsSource === 'NSE_EST' };
  } catch (err) {
    logger.debug('NSE earnings lookup failed', { symbol, error: err.message });
    return null;
  }
};

/**
 * The date Gate 3 judges (pure). Announced NSE date wins. Otherwise the earlier of the
 * estimate and yfinance's date, ignoring a yfinance date already past. An overdue estimate
 * counts as due now: results have not come out, so the risk is still ahead.
 *
 * @param {{ ts: number, estimated: boolean }|null} nse - From getNseEarnings()
 * @param {number|null} yahooTs - yfinance earningsTimestamp, epoch seconds
 * @param {number} [nowSec]
 * @returns {{ earningsTimestamp: number|null, earningsEstimated: boolean }}
 */
export function resolveEarnings(nse, yahooTs, nowSec = Math.floor(Date.now() / 1000)) {
  if (nse && !nse.estimated) return { earningsTimestamp: nse.ts, earningsEstimated: false };
  const est = nse ? Math.max(nse.ts, nowSec + 60) : null;
  if (est != null && !(yahooTs > nowSec && yahooTs < est)) {
    return { earningsTimestamp: est, earningsEstimated: true };
  }
  return { earningsTimestamp: yahooTs ?? null, earningsEstimated: false };
}
