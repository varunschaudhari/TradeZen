/**
 * @file paperEntry.js
 * @description Opens AUTO paper trades at prices that were actually available. A BUY's
 *   suggested entry is often the EMA20, up to 5% below the market; paper trades used to be
 *   booked there the moment the signal was saved, even when the stock never traded that low
 *   (11 of the 59 closed trades by 2026-12-29 sat below the whole day's range). Now a BUY
 *   waits: every entry-watch cycle, a trade opens only if a FRESH LIVE quote is inside the
 *   entry zone, and it is booked at that quote. If the price never gets there before the
 *   signal expires, there is no trade.
 *
 *   Paper only: this never places an order.
 *
 * @author TradeZen Team
 * @created 2026-12-29
 */

import Config from '../models/Config.js';
import MarketState from '../models/MarketState.js';
import Signal from '../models/Signal.js';
import {
  LIVE_QUOTES_MAX_SYMBOLS,
  MARKET_MODES,
  PAPER_FILL_MAX_QUOTE_AGE_MS,
  VERDICTS,
} from '../config/constants.js';
import { logger } from '../config/logger.js';
import { effectiveVerdict, resolveGuards } from '../scheduler/scanPipeline.js';
import { isEntryTriggered } from './entryWatcher.js';
import { getQuotes } from './quoteService.js';
import { autoOpenPaperTrade } from './tradeTracker.js';

/**
 * Whether a paper trade could honestly be filled at this quote (pure): a live-feed price
 * (the yfinance fallback lags ~15 min), recent, and inside the signal's entry zone.
 *
 * @param {object} signal - Signal with entryZone { low, high }
 * @param {{ price:number, source:string, asOf:string|null }|undefined} quote
 * @param {number} [nowMs]
 * @returns {boolean}
 */
export function isPaperFillable(signal, quote, nowMs = Date.now()) {
  if (quote?.source !== 'YAHOO_LIVE' || !quote.asOf) return false;
  const ageMs = nowMs - new Date(quote.asOf).getTime();
  if (!(ageMs <= PAPER_FILL_MAX_QUOTE_AGE_MS)) return false;
  return isEntryTriggered(signal, quote.price);
}

/** getLiveQuotes serves at most LIVE_QUOTES_MAX_SYMBOLS per call, so ask in batches. */
async function fetchInBatches(symbols, quoteFn) {
  const out = {};
  for (let i = 0; i < symbols.length; i += LIVE_QUOTES_MAX_SYMBOLS) {
    Object.assign(out, await quoteFn(symbols.slice(i, i + LIVE_QUOTES_MAX_SYMBOLS)));
  }
  return out;
}

/**
 * One cycle: open paper trades for active BUY signals whose live price is in the entry zone.
 * The caller must check market hours. Never throws, so the cron stays healthy.
 *
 * @param {object} [deps]
 * @param {Function} [deps.quoteFn] - Quote source (injectable for tests)
 * @returns {Promise<{ pending:number, inZone:number, opened:number }>}
 */
export const fillPaperEntries = async ({ quoteFn = getQuotes } = {}) => {
  const summary = { pending: 0, inZone: 0, opened: 0 };
  try {
    const configs = await Config.find({ paperTradeMode: true, autoPaperTrade: true }).lean();
    const watched = new Set(configs.flatMap((c) => (c.watchlist ?? []).map((w) => w.symbol)));
    if (!watched.size) return summary;

    // The regime NOW, not when the signal was saved: it can turn BEAR while a BUY waits.
    const marketMode = (await MarketState.findOne().select('marketMode').lean())?.marketMode ?? null;
    if (marketMode === MARKET_MODES.BEAR) return summary;

    const active = await Signal.find({
      symbol: { $in: [...watched] },
      verdict: VERDICTS.BUY,
      isActive: true,
      signalValidTill: { $gt: new Date() },
    })
      .sort({ createdAt: 1 })
      .lean();
    // Latest signal per symbol, keeping first-come order across symbols.
    const signals = [...new Map(active.map((s) => [s.symbol, s])).values()];
    summary.pending = signals.length;
    if (!signals.length) return summary;

    const quotes = await fetchInBatches(signals.map((s) => s.symbol), quoteFn);
    const fillable = signals.filter((s) => isPaperFillable(s, quotes[s.symbol]));
    summary.inZone = fillable.length;
    if (!fillable.length) return summary;

    for (const config of configs) {
      const mine = new Set((config.watchlist ?? []).map((w) => w.symbol));
      for (const signal of fillable) {
        if (!mine.has(signal.symbol)) continue;
        try {
          const guards = await resolveGuards(config, marketMode);
          const { verdict } = effectiveVerdict(VERDICTS.BUY, null, guards, signal.sector ?? null);
          if (verdict !== VERDICTS.BUY) continue; // already on the discipline ledger from the scan
          const { price } = quotes[signal.symbol];
          if (await autoOpenPaperTrade(signal, config, { price, marketMode })) summary.opened += 1;
        } catch (err) {
          logger.error(`Paper entry failed for ${signal.symbol}`, {
            userId: config.userId,
            error: err.message,
          });
        }
      }
    }
  } catch (err) {
    logger.error('fillPaperEntries failed', { error: err.message });
  }
  return summary;
};
