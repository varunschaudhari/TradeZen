/**
 * @file investing.js
 * @description REST routes for the long-term investing module (index-fund holdings) —
 *   independent of the signal/gate/verdict pipeline and of the trading Config. Records what
 *   the user did at their broker/AMC; never places orders.
 *   GET    /api/investing/summary          — portfolio, FY tax, harvest plan, rebalance, warnings
 *   GET    /api/investing/plan             — settings (or defaults)
 *   PUT    /api/investing/plan             — save settings
 *   GET    /api/investing/schemes?q=       — AMFI scheme search
 *   POST   /api/investing/funds            — add a fund by AMFI scheme code
 *   PATCH  /api/investing/funds/:id        — edit asset class / expense ratio / SIP
 *   DELETE /api/investing/funds/:id        — remove a fund and its transactions
 *   GET    /api/investing/transactions     — all transactions (optionally ?fundId=)
 *   POST   /api/investing/transactions     — log a buy/SIP or sell
 *   DELETE /api/investing/transactions/:id — remove one
 *   POST   /api/investing/harvest/log      — log a harvest (sell + same-day buy-back) in one step
 * @author TradeZen Team
 */

import express from 'express';
import mongoose from 'mongoose';
import Joi from 'joi';
import InvestmentPlan from '../models/InvestmentPlan.js';
import InvestmentFund from '../models/InvestmentFund.js';
import InvestmentTxn from '../models/InvestmentTxn.js';
import { ASSET_CLASSES, FUND_PLAN_TYPES, FUND_TXN_TYPES } from '../config/constants.js';
import { validateBody } from '../middleware/validateRequest.js';
import { logger } from '../config/logger.js';
import {
  buildInvestingSummary,
  buildLots,
  financialYear,
  getAmfiNavs,
  searchSchemes,
  suggestAssetClass,
  todayIST,
} from '../services/investing.js';

const router = express.Router();
const DATE = Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/);

const notFound = (res, what) => res.status(404).json({ success: false, error: `${what} not found`, code: 404 });
const badRequest = (res, error) => res.status(400).json({ success: false, error, code: 400 });

async function ownFund(req, id) {
  if (!mongoose.isValidObjectId(id)) return null;
  return InvestmentFund.findOne({ _id: id, userId: req.userId }).lean();
}

/** Would this fund's transaction list sell more units than held at any point? */
function oversellError(txns) {
  const { oversold } = buildLots(txns);
  return oversold
    ? `This would sell ${oversold.units} more units than held on ${oversold.date}. Log the missing buys first.`
    : null;
}

// ── Summary ─────────────────────────────────────────────────────────────────────────
router.get('/summary', async (req, res, next) => {
  try {
    res.json({ success: true, data: await buildInvestingSummary(req.userId) });
  } catch (err) {
    next(err);
  }
});

// ── Plan ────────────────────────────────────────────────────────────────────────────
router.get('/plan', async (req, res, next) => {
  try {
    const plan = await InvestmentPlan.findOne({ userId: req.userId }).lean();
    res.json({ success: true, data: plan ?? null });
  } catch (err) {
    next(err);
  }
});

const planSchema = Joi.object({
  targetEquityPct: Joi.number().min(0).max(100),
  rebalanceBandPct: Joi.number().min(1).max(25),
  otherLtcgInr: Joi.number(),
  remindersEnabled: Joi.boolean(),
}).min(1);

router.put('/plan', validateBody(planSchema), async (req, res, next) => {
  try {
    const update = { ...req.body };
    // The outside-LTCG figure always belongs to the CURRENT financial year.
    if (update.otherLtcgInr != null) update.otherLtcgFy = financialYear(todayIST()).label;
    const plan = await InvestmentPlan.findOneAndUpdate(
      { userId: req.userId },
      { $set: update },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    ).lean();
    res.json({ success: true, data: plan, message: 'Plan saved' });
  } catch (err) {
    next(err);
  }
});

// ── Schemes & funds ─────────────────────────────────────────────────────────────────
router.get('/schemes', async (req, res, next) => {
  try {
    const q = String(req.query.q ?? '').trim();
    if (q.length < 3) return badRequest(res, 'Type at least 3 characters');
    res.json({ success: true, data: await searchSchemes(q) });
  } catch (err) {
    next(err);
  }
});

const fundFields = {
  assetClass: Joi.string().valid(...Object.values(ASSET_CLASSES)),
  expenseRatioPct: Joi.number().min(0).max(5).allow(null),
  sipAmount: Joi.number().min(0).allow(null),
  sipDay: Joi.number().integer().min(1).max(28).allow(null),
};

router.post(
  '/funds',
  validateBody(Joi.object({ schemeCode: Joi.string().pattern(/^\d+$/).required(), name: Joi.string(), ...fundFields })),
  async (req, res, next) => {
    try {
      const { schemeCode } = req.body;
      if (await InvestmentFund.exists({ userId: req.userId, schemeCode })) {
        return badRequest(res, 'This fund is already in your list');
      }
      const amfi = (await getAmfiNavs()).get(schemeCode);
      // AMFI unreachable or scheme unknown → accept a manual name + asset class.
      if (!amfi && !(req.body.name && req.body.assetClass)) {
        return notFound(res, 'Scheme code in AMFI (enter name and asset class manually)');
      }
      const fund = await InvestmentFund.create({
        userId: req.userId,
        schemeCode,
        name: amfi?.name ?? req.body.name,
        category: amfi?.category ?? null,
        planType: amfi?.planType ?? FUND_PLAN_TYPES.UNKNOWN,
        optionType: amfi?.optionType ?? 'UNKNOWN',
        assetClass: req.body.assetClass ?? suggestAssetClass(amfi?.category, amfi?.name),
        expenseRatioPct: req.body.expenseRatioPct ?? null,
        sipAmount: req.body.sipAmount ?? null,
        sipDay: req.body.sipDay ?? null,
        latestNav: amfi?.nav ?? null,
        latestNavDate: amfi?.date ?? null,
      });
      logger.info('Investment fund added', { userId: req.userId, schemeCode, name: fund.name });
      res.status(201).json({ success: true, data: fund, message: 'Fund added' });
    } catch (err) {
      next(err);
    }
  }
);

router.patch('/funds/:id', validateBody(Joi.object(fundFields).min(1)), async (req, res, next) => {
  try {
    if (!(await ownFund(req, req.params.id))) return notFound(res, 'Fund');
    const fund = await InvestmentFund.findByIdAndUpdate(req.params.id, { $set: req.body }, { new: true }).lean();
    res.json({ success: true, data: fund, message: 'Fund updated' });
  } catch (err) {
    next(err);
  }
});

router.delete('/funds/:id', async (req, res, next) => {
  try {
    if (!(await ownFund(req, req.params.id))) return notFound(res, 'Fund');
    const { deletedCount } = await InvestmentTxn.deleteMany({ userId: req.userId, fundId: req.params.id });
    await InvestmentFund.deleteOne({ _id: req.params.id });
    res.json({ success: true, data: null, message: `Fund removed with ${deletedCount} transaction(s)` });
  } catch (err) {
    next(err);
  }
});

// ── Transactions ────────────────────────────────────────────────────────────────────
router.get('/transactions', async (req, res, next) => {
  try {
    const filter = { userId: req.userId };
    if (req.query.fundId) {
      if (!mongoose.isValidObjectId(req.query.fundId)) return badRequest(res, 'Invalid fundId');
      filter.fundId = req.query.fundId;
    }
    const txns = await InvestmentTxn.find(filter).sort({ date: -1, createdAt: -1 }).lean();
    res.json({ success: true, data: txns });
  } catch (err) {
    next(err);
  }
});

const txnSchema = Joi.object({
  fundId: Joi.string().required(),
  type: Joi.string().valid(...Object.values(FUND_TXN_TYPES)).required(),
  date: DATE.required(),
  units: Joi.number().positive().required(),
  nav: Joi.number().positive().required(),
  note: Joi.string().allow('').max(200),
});

router.post('/transactions', validateBody(txnSchema), async (req, res, next) => {
  try {
    const { fundId, type, date, units, nav, note } = req.body;
    if (date > todayIST()) return badRequest(res, 'Date cannot be in the future');
    if (!(await ownFund(req, fundId))) return notFound(res, 'Fund');
    const existing = await InvestmentTxn.find({ userId: req.userId, fundId }).lean();
    const error = oversellError([...existing, { type, date, units, nav, createdAt: new Date() }]);
    if (error) return badRequest(res, error);
    const txn = await InvestmentTxn.create({ userId: req.userId, fundId, type, date, units, nav, note: note ?? '' });
    res.status(201).json({ success: true, data: txn, message: `${type === 'BUY' ? 'Buy' : 'Sell'} logged` });
  } catch (err) {
    next(err);
  }
});

router.delete('/transactions/:id', async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return notFound(res, 'Transaction');
    const txn = await InvestmentTxn.findOne({ _id: req.params.id, userId: req.userId }).lean();
    if (!txn) return notFound(res, 'Transaction');
    const rest = await InvestmentTxn.find({ userId: req.userId, fundId: txn.fundId, _id: { $ne: txn._id } }).lean();
    const error = oversellError(rest);
    if (error) return badRequest(res, `Can't delete this buy — a later sell depends on it. ${error}`);
    await InvestmentTxn.deleteOne({ _id: txn._id });
    res.json({ success: true, data: null, message: 'Transaction deleted' });
  } catch (err) {
    next(err);
  }
});

// ── Harvest (sell + same-day buy-back) ──────────────────────────────────────────────
const harvestSchema = Joi.object({
  fundId: Joi.string().required(),
  date: DATE.required(),
  units: Joi.number().positive().required(),
  sellNav: Joi.number().positive().required(),
  buyNav: Joi.number().positive().required(), // proceeds are reinvested at this NAV
});

router.post('/harvest/log', validateBody(harvestSchema), async (req, res, next) => {
  try {
    const { fundId, date, units, sellNav, buyNav } = req.body;
    if (date > todayIST()) return badRequest(res, 'Date cannot be in the future');
    if (!(await ownFund(req, fundId))) return notFound(res, 'Fund');
    const buyUnits = Math.floor(((units * sellNav) / buyNav) * 1000) / 1000;
    const sellTxn = { type: FUND_TXN_TYPES.SELL, date, units, nav: sellNav, note: 'Tax-free LTCG harvest' };
    const buyTxn = { type: FUND_TXN_TYPES.BUY, date, units: buyUnits, nav: buyNav, note: 'Harvest buy-back' };
    const existing = await InvestmentTxn.find({ userId: req.userId, fundId }).lean();
    const error = oversellError([...existing, sellTxn, buyTxn]);
    if (error) return badRequest(res, error);
    const created = await InvestmentTxn.insertMany([
      { userId: req.userId, fundId, ...sellTxn },
      { userId: req.userId, fundId, ...buyTxn },
    ]);
    logger.info('Harvest logged', { userId: req.userId, fundId, units, date });
    res.status(201).json({ success: true, data: created, message: 'Harvest logged (sell + buy-back)' });
  } catch (err) {
    next(err);
  }
});

export default router;
