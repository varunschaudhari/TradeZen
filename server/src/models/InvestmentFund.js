/**
 * @file InvestmentFund.js
 * @description A mutual fund / ETF the user holds for the long term, identified by its AMFI
 *   scheme code. Name, category and plan type come from AMFI's NAV file; asset class is
 *   suggested from the category and confirmed by the user (AMFI's "Index Funds" category
 *   mixes equity and debt index funds). Expense ratio is user-entered from the factsheet.
 * @author TradeZen Team
 */

import mongoose from 'mongoose';
import { ASSET_CLASSES, FUND_PLAN_TYPES } from '../config/constants.js';

const investmentFundSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    schemeCode: { type: String, required: true },
    name: { type: String, required: true },
    category: { type: String, default: null },
    planType: { type: String, enum: Object.values(FUND_PLAN_TYPES), default: FUND_PLAN_TYPES.UNKNOWN },
    optionType: { type: String, enum: ['GROWTH', 'IDCW', 'UNKNOWN'], default: 'UNKNOWN' },
    assetClass: { type: String, enum: Object.values(ASSET_CLASSES), required: true },
    expenseRatioPct: { type: Number, min: 0, max: 5, default: null },
    sipAmount: { type: Number, min: 0, default: null }, // monthly; tracking only (no orders)
    sipDay: { type: Number, min: 1, max: 28, default: null },
    // Last NAV seen from AMFI — fallback when the AMFI file is unreachable.
    latestNav: { type: Number, default: null },
    latestNavDate: { type: String, default: null }, // YYYY-MM-DD
  },
  { timestamps: true, strict: true }
);

investmentFundSchema.index({ userId: 1, schemeCode: 1 }, { unique: true });

export default mongoose.model('InvestmentFund', investmentFundSchema);
