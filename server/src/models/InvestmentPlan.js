/**
 * @file InvestmentPlan.js
 * @description Per-user settings for the long-term investing module (index-fund holdings):
 *   target equity share, rebalance band, and any LTCG realised OUTSIDE TradeZen this
 *   financial year (it shares the same ₹1.25L exemption). Independent of the trading Config.
 * @author TradeZen Team
 */

import mongoose from 'mongoose';
import { DEFAULT_REBALANCE_BAND_PCT, DEFAULT_TARGET_EQUITY_PCT } from '../config/constants.js';

const investmentPlanSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true, index: true },
    targetEquityPct: { type: Number, min: 0, max: 100, default: DEFAULT_TARGET_EQUITY_PCT },
    rebalanceBandPct: { type: Number, min: 1, max: 25, default: DEFAULT_REBALANCE_BAND_PCT },
    // LTCG booked elsewhere (direct stocks, other platforms) in `otherLtcgFy` — ignored once
    // the financial year rolls over, so a stale number never eats next year's exemption.
    otherLtcgInr: { type: Number, default: 0 },
    otherLtcgFy: { type: String, default: null }, // e.g. 'FY2026-27'
    remindersEnabled: { type: Boolean, default: true },
  },
  { timestamps: true, strict: true }
);

export default mongoose.model('InvestmentPlan', investmentPlanSchema);
