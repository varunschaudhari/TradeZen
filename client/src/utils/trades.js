/**
 * @file trades.js
 * @description Trade helpers shared by the position views (mirrors the server's tradeTracker.js)
 */

/**
 * The stop that actually closes a trade: the trailed level once trailing has started,
 * otherwise the original stop.
 * @param {object} trade
 * @returns {number|undefined}
 */
export const effectiveStop = (trade) =>
  trade.slTrailed && trade.slTrailedTo != null ? trade.slTrailedTo : trade.stopLoss;
