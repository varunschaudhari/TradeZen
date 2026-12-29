/**
 * @file InvestmentTxn.js
 * @description One buy (incl. a SIP instalment) or sell of an InvestmentFund, logged by the
 *   user from their statement. Lots and capital gains are derived FIFO from these rows —
 *   matching how Indian tax law matches mutual-fund redemptions.
 * @author TradeZen Team
 */

import mongoose from 'mongoose';
import { FUND_TXN_TYPES } from '../config/constants.js';

const investmentTxnSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    fundId: { type: mongoose.Schema.Types.ObjectId, ref: 'InvestmentFund', required: true, index: true },
    type: { type: String, enum: Object.values(FUND_TXN_TYPES), required: true },
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ }, // trade date, YYYY-MM-DD
    units: { type: Number, required: true, min: 0 },
    nav: { type: Number, required: true, min: 0 },
    note: { type: String, default: '' },
  },
  { timestamps: true, strict: true }
);

export default mongoose.model('InvestmentTxn', investmentTxnSchema);
