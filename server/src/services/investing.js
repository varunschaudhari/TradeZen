/**
 * @file investing.js
 * @description Long-term investing module (index-fund holdings) — the "hold the index fund
 *   well" checklist from EDGE-FINDINGS: yearly tax-free LTCG harvesting, fund-cost checks,
 *   SIP logging and rebalancing advice. Arithmetic + tracking only: it never places orders
 *   and never touches the signal pipeline.
 *
 *   Tax model (FY2024-25 onward, equity-oriented funds): units held MORE than 12 months →
 *   LTCG at 12.5% above ₹1.25L per FY; otherwise STCG at 20%. Redemptions are matched FIFO.
 *   Short-term losses offset short- then long-term gains; long-term losses offset long-term
 *   gains only. Loss carry-forward and grandfathering (pre-2018 cost) are not modelled — the
 *   latter is flagged per lot instead.
 *
 *   Pure functions (dates, lots, tax, harvest, rebalance, AMFI parsing) are exported for
 *   scripts/test-investing.mjs; buildInvestingSummary() is the only DB-touching entry point.
 * @author TradeZen Team
 */

import axios from 'axios';
import {
  AMFI_NAV_CACHE_HOURS,
  AMFI_NAV_URL,
  ASSET_CLASSES,
  DEFAULT_REBALANCE_BAND_PCT,
  DEFAULT_TARGET_EQUITY_PCT,
  EQUITY_LT_HOLDING_MONTHS,
  FUND_MAX_TER_PCT,
  FUND_PLAN_TYPES,
  FUND_TXN_TYPES,
  GRANDFATHER_CUTOFF_DATE,
  LTCG_EXEMPTION_INR,
  LTCG_RATE_PCT,
  REBALANCE_SIP_MONTHS_MAX,
  STCG_RATE_PCT,
} from '../config/constants.js';
import { logger } from '../config/logger.js';
import InvestmentFund from '../models/InvestmentFund.js';
import InvestmentPlan from '../models/InvestmentPlan.js';
import InvestmentTxn from '../models/InvestmentTxn.js';

const round2 = (n) => (n == null ? null : Math.round(n * 100) / 100);
const sum = (arr, fn) => arr.reduce((s, x) => s + fn(x), 0);
const UNIT_EPS = 0.0005; // mutual-fund units carry 3 decimals
const floorUnits = (u) => Math.floor(u * 1000 + 1e-9) / 1000;

// ── Dates (YYYY-MM-DD strings on the IST calendar) ────────────────────────────────────

/** Today's date in IST as YYYY-MM-DD. */
export function todayIST(now = Date.now()) {
  return new Date(now + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** Indian financial year (Apr–Mar) containing `date`. */
export function financialYear(date) {
  const [y, m] = date.split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return {
    label: `FY${start}-${String((start + 1) % 100).padStart(2, '0')}`,
    start: `${start}-04-01`,
    end: `${start + 1}-03-31`,
  };
}

function addMonthsClamped(date, months) {
  const [y, m, d] = date.split('-').map(Number);
  const total = m - 1 + months;
  const ty = y + Math.floor(total / 12);
  const tm = ((total % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  return new Date(Date.UTC(ty, tm, Math.min(d, lastDay))).toISOString().slice(0, 10);
}

function addDays(date, n) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** First sale date on which units bought on `buyDate` count as long-term (held > 12 months). */
export function longTermFrom(buyDate) {
  return addDays(addMonthsClamped(buyDate, EQUITY_LT_HOLDING_MONTHS), 1);
}

export const isLongTerm = (buyDate, sellDate) => sellDate >= longTermFrom(buyDate);

// ── Lots & realised gains (FIFO) ──────────────────────────────────────────────────────

/**
 * Replay a fund's transactions FIFO. Same-day SELLs are applied before same-day BUYs, so a
 * harvest logged as "sell, then buy back" consumes the old lots, never the new one.
 * @param {Array<{ _id?, type, date, units, nav, createdAt? }>} txns
 * @returns {{ openLots: Array<{date, units, nav}>, realized: object[], oversold: object|null }}
 */
export function buildLots(txns) {
  const sorted = [...txns].sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      (a.type === b.type ? 0 : a.type === FUND_TXN_TYPES.SELL ? -1 : 1) ||
      new Date(a.createdAt ?? 0) - new Date(b.createdAt ?? 0)
  );
  const lots = [];
  const realized = [];
  let oversold = null;
  for (const t of sorted) {
    if (t.type === FUND_TXN_TYPES.BUY) {
      lots.push({ date: t.date, units: t.units, nav: t.nav });
      continue;
    }
    let left = t.units;
    while (left > UNIT_EPS && lots.length) {
      const lot = lots[0];
      const take = Math.min(left, lot.units);
      realized.push({
        sellDate: t.date,
        buyDate: lot.date,
        units: take,
        buyNav: lot.nav,
        sellNav: t.nav,
        gain: take * (t.nav - lot.nav),
        longTerm: isLongTerm(lot.date, t.date),
      });
      lot.units -= take;
      left -= take;
      if (lot.units <= UNIT_EPS) lots.shift();
    }
    if (left > UNIT_EPS && !oversold) oversold = { date: t.date, units: round2(left), txnId: t._id ?? null };
  }
  return { openLots: lots, realized, oversold };
}

/** Gain from selling `units` FIFO out of `lots` at `nav` (lots are not mutated). */
function fifoSaleGain(lots, units, nav) {
  let left = units;
  let gain = 0;
  for (const lot of lots) {
    if (left <= UNIT_EPS) break;
    const take = Math.min(left, lot.units);
    gain += take * (nav - lot.nav);
    left -= take;
  }
  return gain;
}

// ── Tax summary for one financial year ────────────────────────────────────────────────

/**
 * Realised gains in `fy` across all funds, the set-off rules, and how much more LTCG can be
 * realised tax-free (`harvestCapacityInr` — the ₹1.25L exemption plus any losses that
 * would absorb new long-term gains).
 * @param {Array<{ assetClass: string, realized: object[] }>} funds
 * @param {{ label: string }} fy
 * @param {number} otherLtcgInr - LTCG realised outside TradeZen this FY (user-entered)
 */
export function fyTaxSummary(funds, fy, otherLtcgInr = 0) {
  let ltGain = 0;
  let ltLoss = 0;
  let stGain = 0;
  let stLoss = 0;
  let nonEquityGain = 0;
  for (const f of funds) {
    for (const r of f.realized) {
      if (financialYear(r.sellDate).label !== fy.label) continue;
      if (f.assetClass !== ASSET_CLASSES.EQUITY) {
        nonEquityGain += r.gain;
      } else if (r.longTerm) {
        if (r.gain >= 0) ltGain += r.gain;
        else ltLoss += r.gain;
      } else if (r.gain >= 0) {
        stGain += r.gain;
      } else {
        stLoss += r.gain;
      }
    }
  }
  const netSt = stGain + stLoss;
  let netLt = ltGain + ltLoss + otherLtcgInr;
  let stTaxable = netSt;
  if (netSt < 0) {
    netLt += netSt; // short-term loss offsets long-term gain
    stTaxable = 0;
  }
  const ltTaxable = Math.max(0, netLt - LTCG_EXEMPTION_INR);
  return {
    fy,
    realizedLtGain: round2(ltGain),
    realizedLtLoss: round2(ltLoss),
    realizedStGain: round2(stGain),
    realizedStLoss: round2(stLoss),
    otherLtcgInr: round2(otherLtcgInr),
    netLtcg: round2(netLt),
    exemptionUsed: round2(Math.min(LTCG_EXEMPTION_INR, Math.max(0, netLt))),
    harvestCapacityInr: round2(Math.max(0, LTCG_EXEMPTION_INR - netLt)),
    estTaxStcg: round2((stTaxable * STCG_RATE_PCT) / 100),
    estTaxLtcg: round2((ltTaxable * LTCG_RATE_PCT) / 100),
    nonEquityGain: round2(nonEquityGain), // liquid/debt gains: taxed at your slab rate
  };
}

// ── Tax-free LTCG harvest plan ────────────────────────────────────────────────────────

/**
 * Units to redeem (and buy straight back) so realised LTCG fills — but never exceeds — the
 * tax-free capacity. Respects FIFO: a fund's sale walks its oldest lots first and stops
 * before the first lot that is still short-term on `asOf` (selling into it would create
 * 20% STCG). Funds with the largest long-term gain are used first.
 * @param {Array<{ fundId, name, nav: number, openLots: object[] }>} funds - equity funds only
 * @param {number} capacityInr
 * @param {string} asOf - YYYY-MM-DD
 */
export function harvestPlan(funds, capacityInr, asOf) {
  const candidates = funds
    .map((f) => {
      const ltLots = [];
      for (const lot of f.openLots) {
        if (!isLongTerm(lot.date, asOf)) break;
        ltLots.push(lot);
      }
      return { f, ltLots, ltGain: sum(ltLots, (l) => l.units * (f.nav - l.nav)) };
    })
    .filter((c) => c.ltGain > 0)
    .sort((a, b) => b.ltGain - a.ltGain);

  let remaining = capacityInr;
  const actions = [];
  for (const { f, ltLots } of candidates) {
    if (remaining < 1) break;
    let units = 0;
    let gain = 0;
    for (const lot of ltLots) {
      const perUnit = f.nav - lot.nav;
      if (perUnit > 0 && gain + lot.units * perUnit > remaining) {
        units += (remaining - gain) / perUnit; // partial lot fills the capacity exactly
        break;
      }
      units += lot.units;
      gain += lot.units * perUnit;
    }
    units = floorUnits(units);
    gain = fifoSaleGain(f.openLots, units, f.nav);
    if (units <= 0 || gain <= 0) continue;
    remaining -= gain;
    actions.push({
      fundId: f.fundId,
      name: f.name,
      sellUnits: units,
      sellAmount: round2(units * f.nav),
      gain: round2(gain),
      taxSaved: round2((gain * LTCG_RATE_PCT) / 100),
    });
  }

  // When the next short-term lot turns long-term (more room to harvest before FY end).
  const fy = financialYear(asOf);
  const upcoming = funds
    .flatMap((f) => f.openLots.filter((l) => !isLongTerm(l.date, asOf)).map((l) => longTermFrom(l.date)))
    .filter((d) => d <= fy.end)
    .sort();

  return {
    capacityInr: round2(capacityInr),
    actions,
    totalGain: round2(sum(actions, (a) => a.gain)),
    totalTaxSaved: round2(sum(actions, (a) => a.taxSaved)),
    unusedCapacityInr: round2(Math.max(0, remaining)),
    nextLongTermDate: upcoming[0] ?? null,
  };
}

// ── Rebalancing ───────────────────────────────────────────────────────────────────────

/**
 * Advice to bring the equity share back to target. Prefers redirecting new SIP money to the
 * underweight side (no sale → no tax) when that fixes the drift within
 * REBALANCE_SIP_MONTHS_MAX months; otherwise a switch of `moveAmount`.
 */
export function rebalanceAdvice({ equityValue, otherValue }, plan, monthlySip) {
  const total = equityValue + otherValue;
  if (!(total > 0)) return { status: 'NO_DATA' };
  const target = plan.targetEquityPct / 100;
  const equityPct = (equityValue / total) * 100;
  const drift = equityPct - plan.targetEquityPct;
  const base = {
    targetEquityPct: plan.targetEquityPct,
    bandPct: plan.rebalanceBandPct,
    equityPct: round2(equityPct),
    driftPct: round2(drift),
  };
  if (Math.abs(drift) <= plan.rebalanceBandPct) return { ...base, status: 'IN_BAND' };

  const overweight = drift > 0;
  // New money needed if ALL of it goes to the underweight side.
  let newMoneyNeeded = Infinity;
  if (overweight && target > 0) newMoneyNeeded = equityValue / target - total;
  if (!overweight && target < 1) newMoneyNeeded = (target * total - equityValue) / (1 - target);
  const sipMonths = monthlySip > 0 && Number.isFinite(newMoneyNeeded) ? newMoneyNeeded / monthlySip : null;
  return {
    ...base,
    status: overweight ? 'EQUITY_OVERWEIGHT' : 'EQUITY_UNDERWEIGHT',
    moveAmount: round2((Math.abs(drift) / 100) * total),
    newMoneyNeeded: Number.isFinite(newMoneyNeeded) ? round2(newMoneyNeeded) : null,
    sipMonths: sipMonths != null ? round2(sipMonths) : null,
    method: sipMonths != null && sipMonths <= REBALANCE_SIP_MONTHS_MAX ? 'REDIRECT_SIP' : 'SWITCH',
  };
}

// ── Fund cost / structure checks ──────────────────────────────────────────────────────

/** Warnings about a fund's cost or structure, most important first. */
export function fundWarnings(fund, openLots = []) {
  const w = [];
  const isEtf = /etf/i.test(fund.category ?? '');
  if (fund.planType === FUND_PLAN_TYPES.REGULAR) {
    w.push({
      level: 'HIGH',
      message:
        'Regular plan — includes distributor commission (typically ~0.5–1%/yr more than Direct). ' +
        'Point new SIPs to the Direct plan of the same fund; move existing units only once they are ' +
        'long-term and within your tax-free LTCG room.',
    });
  }
  if (fund.optionType === 'IDCW') {
    w.push({
      level: 'MEDIUM',
      message: 'IDCW (dividend) option — payouts are taxed at your slab rate every year. Growth is more tax-efficient for long-term holding.',
    });
  }
  const maxTer = FUND_MAX_TER_PCT[fund.assetClass];
  if (maxTer != null) {
    if (fund.expenseRatioPct == null) {
      w.push({ level: 'INFO', message: 'Expense ratio not entered — check the latest factsheet.' });
    } else if (fund.expenseRatioPct > maxTer) {
      w.push({
        level: 'MEDIUM',
        message: `Expense ratio ${fund.expenseRatioPct}% is above ${maxTer}% — cheaper funds tracking the same index usually exist.`,
      });
    }
  }
  if (fund.planType === FUND_PLAN_TYPES.UNKNOWN && !isEtf) {
    w.push({ level: 'INFO', message: 'Plan type unknown — confirm it is a Direct plan.' });
  }
  if (openLots.some((l) => l.date < GRANDFATHER_CUTOFF_DATE)) {
    w.push({
      level: 'INFO',
      message: 'Some units were bought before 1 Feb 2018 — enter the grandfathered cost (NAV on 31 Jan 2018 if higher) as their NAV for correct gains.',
    });
  }
  return w;
}

// ── AMFI NAV file ─────────────────────────────────────────────────────────────────────

const MONTHS = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' };

function parseAmfiDate(s) {
  const m = /^(\d{2})-([A-Za-z]{3})-(\d{4})$/.exec((s ?? '').trim());
  return m && MONTHS[m[2]] ? `${m[3]}-${MONTHS[m[2]]}-${m[1]}` : null;
}

export function planTypeOf(plan, name) {
  const s = `${plan ?? ''} ${name ?? ''}`;
  if (/direct/i.test(s)) return FUND_PLAN_TYPES.DIRECT;
  if (/regular/i.test(s)) return FUND_PLAN_TYPES.REGULAR;
  return FUND_PLAN_TYPES.UNKNOWN;
}

export function optionTypeOf(option, name) {
  const s = `${option ?? ''} ${name ?? ''}`;
  if (/idcw|dividend|payout|reinvest/i.test(s)) return 'IDCW';
  if (/growth/i.test(s)) return 'GROWTH';
  return 'UNKNOWN';
}

/** Best-guess asset class from AMFI category + name; the user confirms it when adding. */
export function suggestAssetClass(category, name) {
  const c = (category ?? '').toLowerCase();
  const n = (name ?? '').toLowerCase();
  const debtName = /\b(sdl|gilt|g-sec|gsec|bond|crisil ibx|psu|debt|treasury|t-bill|target maturity)\b/.test(n);
  if (/liquid|overnight|money market/.test(c)) return ASSET_CLASSES.LIQUID;
  if (/debt|income|gilt|fixed term/.test(c)) return ASSET_CLASSES.DEBT;
  if (/gold|silver|overseas|fof|fund of funds|hybrid|life cycle|solution/.test(c) || /gold|silver/.test(n)) {
    return ASSET_CLASSES.OTHER;
  }
  if (/equity|elss/.test(c)) return ASSET_CLASSES.EQUITY;
  if (/index funds|etf/.test(c)) return debtName ? ASSET_CLASSES.DEBT : ASSET_CLASSES.EQUITY;
  return ASSET_CLASSES.OTHER;
}

/**
 * Parse AMFI's NAVAll.txt (`Scheme Code;ISIN…;ISIN…;Scheme Name;Plan;Option;NAV;Date`, with
 * an older 6-field variant without Plan/Option). Category header lines set the category for
 * the scheme rows below them.
 * @returns {Map<string, object>} schemeCode → { schemeCode, name, planType, optionType, nav, date, category }
 */
export function parseAmfiNavFile(text) {
  const out = new Map();
  let category = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (!line.includes(';')) {
      const m = /^(?:Open Ended|Close Ended|Interval Fund) Schemes\s*\((.*)\)$/.exec(line);
      if (m) category = m[1].trim();
      continue;
    }
    const f = line.split(';');
    if (!/^\d+$/.test(f[0])) continue; // column header
    const [name, plan, option, nav, date] =
      f.length >= 8 ? [f[3], f[4], f[5], f[6], f[7]] : [f[3], null, null, f[4], f[5]];
    const navNum = Number(nav);
    if (!name || !Number.isFinite(navNum) || navNum <= 0) continue;
    out.set(f[0], {
      schemeCode: f[0],
      name: name.trim(),
      planType: planTypeOf(plan, name),
      optionType: optionTypeOf(option, name),
      nav: navNum,
      date: parseAmfiDate(date),
      category,
    });
  }
  return out;
}

let amfiCache = { at: 0, map: null };

/** AMFI NAVs, cached for AMFI_NAV_CACHE_HOURS. Never throws — falls back to the last good copy. */
export async function getAmfiNavs({ force = false } = {}) {
  const fresh = Date.now() - amfiCache.at < AMFI_NAV_CACHE_HOURS * 3_600_000;
  if (!force && amfiCache.map && fresh) return amfiCache.map;
  try {
    const res = await axios.get(AMFI_NAV_URL, { timeout: 30_000, responseType: 'text' });
    const map = parseAmfiNavFile(res.data);
    if (map.size) amfiCache = { at: Date.now(), map };
    logger.info('AMFI NAV file loaded', { schemes: map.size });
  } catch (err) {
    logger.warn('AMFI NAV fetch failed — using cached/stored NAVs', { error: err.message });
  }
  return amfiCache.map ?? new Map();
}

/**
 * Scheme search by name tokens. Exact-phrase matches rank first (so "nifty 50" doesn't lead
 * with "Nifty Next 50"), then Direct + Growth plans.
 */
export async function searchSchemes(query, limit = 20) {
  const norm = (s) => ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
  const phrase = norm(query); // space-padded → whole-word phrase match ("nifty 50" ≠ "nifty 500")
  const tokens = phrase.trim().split(' ').filter(Boolean);
  const rank = (s) =>
    (norm(s.name).includes(phrase) ? 0 : 4) +
    (s.planType === FUND_PLAN_TYPES.DIRECT ? 0 : 2) +
    (s.optionType === 'GROWTH' ? 0 : 1);
  return [...(await getAmfiNavs()).values()]
    .filter((s) => tokens.every((t) => norm(s.name).includes(` ${t}`))) // word-prefix match
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map((s) => ({ ...s, suggestedAssetClass: suggestAssetClass(s.category, s.name) }));
}

// ── Portfolio summary (DB) ────────────────────────────────────────────────────────────

const DEFAULT_PLAN = {
  targetEquityPct: DEFAULT_TARGET_EQUITY_PCT,
  rebalanceBandPct: DEFAULT_REBALANCE_BAND_PCT,
  otherLtcgInr: 0,
  otherLtcgFy: null,
  remindersEnabled: true,
};

/**
 * Everything the Investing page and the year-end reminder need, in one pass.
 * @param {string} userId
 * @param {{ asOf?: string }} [opts]
 */
export async function buildInvestingSummary(userId, { asOf = todayIST() } = {}) {
  const [planDoc, funds, txns] = await Promise.all([
    InvestmentPlan.findOne({ userId }).lean(),
    InvestmentFund.find({ userId }).sort({ createdAt: 1 }).lean(),
    InvestmentTxn.find({ userId }).lean(),
  ]);
  const plan = { ...DEFAULT_PLAN, ...(planDoc ?? {}) };
  const fy = financialYear(asOf);
  const otherLtcg = plan.otherLtcgFy === fy.label ? plan.otherLtcgInr : 0;
  const navs = funds.length ? await getAmfiNavs() : new Map();
  const month = asOf.slice(0, 7);

  const navUpdates = [];
  const rows = funds.map((fund) => {
    const live = navs.get(fund.schemeCode);
    if (live && live.date && live.date !== fund.latestNavDate) {
      navUpdates.push({
        updateOne: { filter: { _id: fund._id }, update: { $set: { latestNav: live.nav, latestNavDate: live.date } } },
      });
    }
    const nav = live?.nav ?? fund.latestNav;
    const navDate = live?.date ?? fund.latestNavDate;
    const fundTxns = txns.filter((t) => String(t.fundId) === String(fund._id));
    const { openLots, realized, oversold } = buildLots(fundTxns);
    const units = sum(openLots, (l) => l.units);
    const invested = sum(openLots, (l) => l.units * l.nav);
    const ltLots = openLots.filter((l) => isLongTerm(l.date, asOf));
    const value = nav != null ? units * nav : null;
    return {
      fund,
      nav,
      navDate,
      units: round2(units),
      invested: round2(invested),
      value: round2(value),
      unrealizedGain: value != null ? round2(value - invested) : null,
      unrealizedLtGain: nav != null ? round2(sum(ltLots, (l) => l.units * (nav - l.nav))) : null,
      longTermUnits: round2(sum(ltLots, (l) => l.units)),
      openLots,
      realized,
      oversold,
      warnings: fundWarnings(fund, openLots),
      sipLoggedThisMonth: fund.sipAmount
        ? fundTxns.some((t) => t.type === FUND_TXN_TYPES.BUY && t.date.slice(0, 7) === month)
        : null,
    };
  });
  if (navUpdates.length) {
    await InvestmentFund.bulkWrite(navUpdates).catch((err) =>
      logger.warn('Storing latest NAVs failed', { error: err.message })
    );
  }

  const tax = fyTaxSummary(rows.map((r) => ({ assetClass: r.fund.assetClass, realized: r.realized })), fy, otherLtcg);
  const equityRows = rows.filter((r) => r.fund.assetClass === ASSET_CLASSES.EQUITY && r.nav != null);
  const harvest = harvestPlan(
    equityRows.map((r) => ({ fundId: r.fund._id, name: r.fund.name, nav: r.nav, openLots: r.openLots })),
    tax.harvestCapacityInr,
    asOf
  );
  const priced = rows.filter((r) => r.value != null);
  const equityValue = sum(priced.filter((r) => r.fund.assetClass === ASSET_CLASSES.EQUITY), (r) => r.value);
  const otherValue = sum(priced.filter((r) => r.fund.assetClass !== ASSET_CLASSES.EQUITY), (r) => r.value);
  const monthlySip = sum(funds, (f) => f.sipAmount ?? 0);

  return {
    asOf,
    fy,
    plan: {
      targetEquityPct: plan.targetEquityPct,
      rebalanceBandPct: plan.rebalanceBandPct,
      otherLtcgInr: plan.otherLtcgInr,
      otherLtcgFy: plan.otherLtcgFy,
      remindersEnabled: plan.remindersEnabled,
    },
    totals: {
      value: round2(equityValue + otherValue),
      invested: round2(sum(priced, (r) => r.invested)),
      unrealizedGain: round2(sum(priced, (r) => r.unrealizedGain)),
      equityValue: round2(equityValue),
      otherValue: round2(otherValue),
      unpricedFunds: rows.length - priced.length,
    },
    monthlySip: round2(monthlySip),
    tax,
    harvest,
    rebalance: rebalanceAdvice({ equityValue, otherValue }, plan, monthlySip),
    funds: rows.map(({ openLots, realized: _realized, ...r }) => ({ ...r, lots: openLots.length })),
  };
}
