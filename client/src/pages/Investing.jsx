/**
 * @file Investing.jsx
 * @description Long-term index-fund holdings — the "hold the index fund well" checklist:
 *   tax-free LTCG harvesting, rebalancing, fund-cost checks and SIP logging. Deliberately
 *   independent of the signal engine. Records what the user did at their broker/AMC; never
 *   places orders.
 */

import React, { useState, useEffect, useCallback } from 'react';
import PropTypes from 'prop-types';
import { investingApi } from '../services/api.js';
import StatCard from '../components/StatCard.jsx';
import { formatCurrency, formatIndianNumber } from '../utils/formatters.js';

const ASSET_CLASSES = ['EQUITY', 'LIQUID', 'DEBT', 'OTHER'];
const ASSET_LABEL = { EQUITY: 'Equity', LIQUID: 'Liquid', DEBT: 'Debt', OTHER: 'Other' };
const WARN_STYLE = {
  HIGH:   'border-l-red-500 bg-red-500/[0.06] text-red-300',
  MEDIUM: 'border-l-amber-500 bg-amber-500/[0.06] text-amber-200',
  INFO:   'border-l-slate-500 bg-slate-500/[0.06] text-slate-300',
};

const todayIST = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const inr0 = (v) => formatCurrency(v, 0);
const units3 = (v) => (v == null ? '—' : Number(v).toLocaleString('en-IN', { maximumFractionDigits: 3 }));
const nav4 = (v) => (v == null ? '—' : Number(v).toLocaleString('en-IN', { maximumFractionDigits: 4 }));
const signed = (v) => (v == null ? '—' : `${v >= 0 ? '+' : ''}${inr0(v)}`);
const gainColor = (v) => (v == null ? '' : v >= 0 ? 'text-bull' : 'text-bear');

const Section = ({ title, right = null, children }) => (
  <div className="card space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-sm font-semibold text-slate-200">{title}</h2>
      {right}
    </div>
    {children}
  </div>
);
Section.propTypes = { title: PropTypes.node.isRequired, right: PropTypes.node, children: PropTypes.node };

// ── Tax-free LTCG harvest ───────────────────────────────────────────────────────────
const HarvestSection = ({ summary, onLogged, setError }) => {
  const { tax, harvest, fy } = summary;
  const [logging, setLogging] = useState(null); // action being logged
  const [form, setForm] = useState({});
  const [saving, setSaving] = useState(false);
  const navOf = (fundId) => summary.funds.find((f) => f.fund._id === fundId)?.nav ?? '';

  const startLog = (a) => {
    setLogging(a.fundId);
    setForm({ date: todayIST(), units: a.sellUnits, sellNav: navOf(a.fundId), buyNav: navOf(a.fundId) });
  };

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await investingApi.logHarvest({
        fundId: logging,
        date: form.date,
        units: Number(form.units),
        sellNav: Number(form.sellNav),
        buyNav: Number(form.buyNav),
      });
      setLogging(null);
      await onLogged();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const usedPct = Math.min(100, (tax.exemptionUsed / 125000) * 100);
  return (
    <Section title={`Tax-free LTCG harvest — ${fy.label} (ends ${fy.end})`}>
      <div>
        <div className="flex justify-between text-xs text-slate-400 mb-1">
          <span>₹1,25,000 exemption: {inr0(tax.exemptionUsed)} used</span>
          <span className="text-slate-200 font-semibold">{inr0(tax.harvestCapacityInr)} room left</span>
        </div>
        <div className="h-2 bg-slate-700 rounded">
          <div className="h-2 bg-emerald-500 rounded" style={{ width: `${usedPct}%` }} />
        </div>
        <p className="text-xs text-slate-500 mt-1">
          Realised this FY — long-term {signed(tax.realizedLtGain + tax.realizedLtLoss)}, short-term{' '}
          {signed(tax.realizedStGain + tax.realizedStLoss)}
          {tax.otherLtcgInr ? `, outside TradeZen ${inr0(tax.otherLtcgInr)}` : ''}. Estimated tax:{' '}
          {inr0(tax.estTaxLtcg + tax.estTaxStcg)}
          {tax.nonEquityGain ? ` (+ slab-rate tax on ${inr0(tax.nonEquityGain)} liquid/debt gains)` : ''}.
        </p>
      </div>

      {harvest.actions.length === 0 ? (
        <p className="text-sm text-slate-400">
          {tax.harvestCapacityInr < 1
            ? 'Your tax-free room for this year is used up — nothing more to harvest.'
            : 'No long-term gains to harvest right now (units must be held more than 12 months).'}
          {harvest.nextLongTermDate && ` More units turn long-term on ${harvest.nextLongTermDate}.`}
        </p>
      ) : (
        <>
          <p className="text-sm text-slate-300">
            Sell these units and buy straight back to reset your cost — saves{' '}
            <span className="text-emerald-400 font-semibold">{inr0(harvest.totalTaxSaved)}</span> of future tax.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="text-slate-400 border-b border-slate-700">
                  <th className="pb-2 pr-4 min-w-[9rem]">Fund</th>
                  <th className="pb-2 pr-4">Sell units</th>
                  <th className="pb-2 pr-4">≈ Amount</th>
                  <th className="pb-2 pr-4">Tax-free gain</th>
                  <th className="pb-2 pr-4">Tax saved</th>
                  <th className="pb-2" />
                </tr>
              </thead>
              <tbody>
                {harvest.actions.map((a) => (
                  <tr key={a.fundId} className="border-b border-slate-800">
                    <td className="py-2 pr-4">{a.name}</td>
                    <td className="py-2 pr-4 font-mono">{units3(a.sellUnits)}</td>
                    <td className="py-2 pr-4 font-mono">{inr0(a.sellAmount)}</td>
                    <td className="py-2 pr-4 font-mono text-bull">{inr0(a.gain)}</td>
                    <td className="py-2 pr-4 font-mono text-emerald-400">{inr0(a.taxSaved)}</td>
                    <td className="py-2 text-right">
                      <button onClick={() => startLog(a)} className="btn-ghost text-xs px-2 py-1">Log as done</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ol className="text-xs text-slate-400 list-decimal list-inside space-y-0.5">
            <li>Redeem the units above at your broker/AMC (FIFO sells your oldest units first).</li>
            <li>Reinvest the full proceeds in the same fund the same or next day.</li>
            <li>Click “Log as done” with the actual NAVs from your statement.</li>
          </ol>
        </>
      )}

      {logging && (
        <form onSubmit={submit} className="grid grid-cols-2 md:grid-cols-5 gap-2 items-end bg-surface-elevated/40 rounded-lg p-3">
          {[
            ['date', 'Date', 'date'],
            ['units', 'Units sold', 'number'],
            ['sellNav', 'Sell NAV', 'number'],
            ['buyNav', 'Buy-back NAV', 'number'],
          ].map(([k, label, type]) => (
            <label key={k} className="text-xs text-slate-400">
              {label}
              <input
                type={type} step="any" required value={form[k]}
                onChange={(e) => setForm((f) => ({ ...f, [k]: e.target.value }))}
                className="input w-full mt-1"
              />
            </label>
          ))}
          <div className="flex gap-2">
            <button type="submit" disabled={saving} className="btn-primary text-xs px-3 py-2">{saving ? 'Saving…' : 'Save'}</button>
            <button type="button" onClick={() => setLogging(null)} className="btn-ghost text-xs px-3 py-2">Cancel</button>
          </div>
        </form>
      )}
    </Section>
  );
};
HarvestSection.propTypes = {
  summary: PropTypes.object.isRequired,
  onLogged: PropTypes.func.isRequired,
  setError: PropTypes.func.isRequired,
};

// ── Rebalance ───────────────────────────────────────────────────────────────────────
const RebalanceSection = ({ rebalance, monthlySip, harvestAmount = 0 }) => {
  if (rebalance.status === 'NO_DATA') return null;
  const inBand = rebalance.status === 'IN_BAND';
  const toSide = rebalance.status === 'EQUITY_OVERWEIGHT' ? 'liquid/debt' : 'equity';
  return (
    <Section title="Rebalance">
      <div>
        <div className="flex justify-between text-xs text-slate-400 mb-1">
          <span>Equity {rebalance.equityPct}%</span>
          <span>Target {rebalance.targetEquityPct}% (±{rebalance.bandPct})</span>
        </div>
        <div className="relative h-2 bg-slate-700 rounded">
          <div className={`h-2 rounded ${inBand ? 'bg-blue-500' : 'bg-amber-500'}`} style={{ width: `${Math.min(100, rebalance.equityPct)}%` }} />
          <div className="absolute top-[-3px] h-3.5 w-0.5 bg-slate-100" style={{ left: `${rebalance.targetEquityPct}%` }} />
        </div>
      </div>
      <p className="text-sm text-slate-300">
        {inBand && 'Within your band — no action needed. Rebalancing only when drift is large keeps taxes and effort low.'}
        {!inBand && rebalance.method === 'REDIRECT_SIP' && (
          <>
            Drifted {Math.abs(rebalance.driftPct)} pts. Point new money to the {toSide} side:{' '}
            <span className="font-semibold">{inr0(rebalance.newMoneyNeeded)}</span> (about{' '}
            {Math.ceil(rebalance.sipMonths)} month{Math.ceil(rebalance.sipMonths) === 1 ? '' : 's'} of your{' '}
            {inr0(monthlySip)} SIP). No selling, so no tax.
          </>
        )}
        {!inBand && rebalance.method === 'SWITCH' && (
          <>
            Drifted {Math.abs(rebalance.driftPct)} pts — too far to fix with SIPs alone. Move about{' '}
            <span className="font-semibold">{inr0(rebalance.moveAmount)}</span> to the {toSide} side.
            {rebalance.status === 'EQUITY_OVERWEIGHT' &&
              ' Sell long-term equity units first, ideally within your tax-free LTCG room above.'}
          </>
        )}
      </p>
      {rebalance.status === 'EQUITY_OVERWEIGHT' && harvestAmount > 0 && (
        <p className="text-xs text-emerald-300">
          Tip: put the {inr0(harvestAmount)} from this year&rsquo;s harvest into your liquid/debt fund instead of
          buying equity back — that harvests tax-free and rebalances in one step.
        </p>
      )}
    </Section>
  );
};
RebalanceSection.propTypes = {
  rebalance: PropTypes.object.isRequired,
  monthlySip: PropTypes.number,
  harvestAmount: PropTypes.number,
};

// ── Fund checks ─────────────────────────────────────────────────────────────────────
const FundChecks = ({ funds }) => {
  const items = funds.flatMap((f) => f.warnings.map((w, i) => ({ key: `${f.fund._id}-${i}`, name: f.fund.name, ...w })));
  return (
    <Section title="Fund cost check">
      {items.length === 0 ? (
        <p className="text-sm text-emerald-400">✓ All funds are low-cost Direct Growth plans.</p>
      ) : (
        <div className="space-y-2">
          {items.map((w) => (
            <div key={w.key} className={`border-l-4 rounded px-3 py-2 text-xs ${WARN_STYLE[w.level]}`}>
              <span className="font-semibold">{w.name}:</span> {w.message}
            </div>
          ))}
        </div>
      )}
      <p className="text-xs text-slate-500">
        Also compare tracking error on the AMC factsheet — for index funds, lower is better.
      </p>
    </Section>
  );
};
FundChecks.propTypes = { funds: PropTypes.array.isRequired };

// ── Add fund (AMFI search) ──────────────────────────────────────────────────────────
const AddFund = ({ onAdded, setError }) => {
  const [q, setQ] = useState('');
  const [results, setResults] = useState([]);
  const [picked, setPicked] = useState(null);
  const [form, setForm] = useState({ assetClass: 'EQUITY', expenseRatioPct: '', sipAmount: '', sipDay: '' });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (q.trim().length < 3 || picked) return undefined;
    const t = setTimeout(() => {
      investingApi.searchSchemes(q.trim()).then((r) => setResults(r.data)).catch((err) => setError(err.message));
    }, 400);
    return () => clearTimeout(t);
  }, [q, picked, setError]);

  const pick = (s) => {
    setPicked(s);
    setResults([]);
    setForm((f) => ({ ...f, assetClass: s.suggestedAssetClass }));
  };

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    const num = (v) => (v === '' ? null : Number(v));
    try {
      await investingApi.addFund({
        schemeCode: picked.schemeCode,
        assetClass: form.assetClass,
        expenseRatioPct: num(form.expenseRatioPct),
        sipAmount: num(form.sipAmount),
        sipDay: num(form.sipDay),
      });
      setPicked(null);
      setQ('');
      setForm({ assetClass: 'EQUITY', expenseRatioPct: '', sipAmount: '', sipDay: '' });
      await onAdded();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Section title="Add a fund">
      {!picked ? (
        <>
          <input
            value={q} onChange={(e) => setQ(e.target.value)}
            placeholder="Search AMFI — e.g. “uti nifty 50 index” or “parag parikh liquid”"
            className="input w-full"
          />
          {results.length > 0 && (
            <ul className="divide-y divide-slate-800 max-h-72 overflow-y-auto text-sm">
              {results.map((s) => (
                <li key={s.schemeCode}>
                  <button type="button" onClick={() => pick(s)} className="w-full text-left px-2 py-2 hover:bg-slate-800/60 rounded">
                    <span className="text-slate-200">{s.name}</span>
                    <span className="block text-xs text-slate-500">
                      {s.planType} · {s.optionType} · {s.category} · NAV {s.nav} ({s.date})
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <form onSubmit={submit} className="space-y-3">
          <p className="text-sm text-slate-200">
            {picked.name} <span className="text-xs text-slate-500">({picked.planType} · {picked.optionType})</span>
          </p>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
            <label className="text-xs text-slate-400">
              Asset class
              <select value={form.assetClass} onChange={(e) => setForm((f) => ({ ...f, assetClass: e.target.value }))} className="input w-full mt-1">
                {ASSET_CLASSES.map((c) => <option key={c} value={c}>{ASSET_LABEL[c]}</option>)}
              </select>
            </label>
            {[
              ['expenseRatioPct', 'Expense ratio % (factsheet)'],
              ['sipAmount', 'Monthly SIP ₹ (optional)'],
              ['sipDay', 'SIP day 1–28 (optional)'],
            ].map(([k, label]) => (
              <label key={k} className="text-xs text-slate-400">
                {label}
                <input type="number" step="any" min="0" value={form[k]} onChange={(e) => setForm((f) => ({ ...f, [k]: e.target.value }))} className="input w-full mt-1" />
              </label>
            ))}
          </div>
          <p className="text-xs text-slate-500">
            Equity = index funds and equity ETFs (≥65% Indian equity) — only these get the ₹1.25L LTCG exemption.
          </p>
          <div className="flex gap-2">
            <button type="submit" disabled={saving} className="btn-primary text-sm px-4 py-2">{saving ? 'Adding…' : 'Add fund'}</button>
            <button type="button" onClick={() => setPicked(null)} className="btn-ghost text-sm px-4 py-2">Back</button>
          </div>
        </form>
      )}
    </Section>
  );
};
AddFund.propTypes = { onAdded: PropTypes.func.isRequired, setError: PropTypes.func.isRequired };

// ── Log a buy/SIP or sell ───────────────────────────────────────────────────────────
const TxnForm = ({ funds, preset, onSaved, onCancel, setError }) => {
  const [form, setForm] = useState(() => ({
    fundId: preset?.fundId ?? funds[0]?.fund._id ?? '',
    type: preset?.type ?? 'BUY',
    date: todayIST(),
    amount: preset?.amount ?? '',
    nav: preset?.nav ?? '',
    units: '',
    note: preset?.note ?? '',
  }));
  const [saving, setSaving] = useState(false);
  // Units follow amount ÷ NAV unless typed directly (statements show exact units).
  const derivedUnits = form.units !== '' ? form.units : form.amount && form.nav ? (Number(form.amount) / Number(form.nav)).toFixed(3) : '';

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await investingApi.addTxn({
        fundId: form.fundId, type: form.type, date: form.date,
        units: Number(derivedUnits), nav: Number(form.nav), note: form.note,
      });
      await onSaved();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <form onSubmit={submit} className="grid grid-cols-2 md:grid-cols-7 gap-2 items-end bg-surface-elevated/40 rounded-lg p-3">
      <label className="text-xs text-slate-400 col-span-2">
        Fund
        <select value={form.fundId} onChange={set('fundId')} className="input w-full mt-1">
          {funds.map((f) => <option key={f.fund._id} value={f.fund._id}>{f.fund.name}</option>)}
        </select>
      </label>
      <label className="text-xs text-slate-400">
        Type
        <select value={form.type} onChange={set('type')} className="input w-full mt-1">
          <option value="BUY">Buy / SIP</option>
          <option value="SELL">Sell</option>
        </select>
      </label>
      <label className="text-xs text-slate-400">
        Date
        <input type="date" required max={todayIST()} value={form.date} onChange={set('date')} className="input w-full mt-1" />
      </label>
      <label className="text-xs text-slate-400">
        Amount ₹
        <input type="number" step="any" min="0" value={form.amount} onChange={set('amount')} className="input w-full mt-1" />
      </label>
      <label className="text-xs text-slate-400">
        NAV
        <input type="number" step="any" min="0" required value={form.nav} onChange={set('nav')} className="input w-full mt-1" />
      </label>
      <label className="text-xs text-slate-400">
        Units
        <input type="number" step="any" min="0" required value={derivedUnits} onChange={set('units')} className="input w-full mt-1" />
      </label>
      <div className="flex gap-2 col-span-2 md:col-span-7">
        <button type="submit" disabled={saving} className="btn-primary text-xs px-3 py-2">{saving ? 'Saving…' : 'Save'}</button>
        <button type="button" onClick={onCancel} className="btn-ghost text-xs px-3 py-2">Cancel</button>
        <span className="text-xs text-slate-500 self-center">Use the exact units and NAV from your statement.</span>
      </div>
    </form>
  );
};
TxnForm.propTypes = {
  funds: PropTypes.array.isRequired,
  preset: PropTypes.object,
  onSaved: PropTypes.func.isRequired,
  onCancel: PropTypes.func.isRequired,
  setError: PropTypes.func.isRequired,
};

// ── Holdings table (with inline edit) ───────────────────────────────────────────────
const Holdings = ({ funds, onChanged, onLogSip, setError }) => {
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState({});

  const startEdit = (f) => {
    setEditing(f.fund._id);
    setForm({
      assetClass: f.fund.assetClass,
      expenseRatioPct: f.fund.expenseRatioPct ?? '',
      sipAmount: f.fund.sipAmount ?? '',
      sipDay: f.fund.sipDay ?? '',
    });
  };
  const save = async () => {
    const num = (v) => (v === '' ? null : Number(v));
    try {
      await investingApi.updateFund(editing, {
        assetClass: form.assetClass,
        expenseRatioPct: num(form.expenseRatioPct),
        sipAmount: num(form.sipAmount),
        sipDay: num(form.sipDay),
      });
      setEditing(null);
      await onChanged();
    } catch (err) {
      setError(err.message);
    }
  };
  const remove = async (f) => {
    if (!window.confirm(`Remove ${f.fund.name} and all its logged transactions?`)) return;
    try {
      await investingApi.removeFund(f.fund._id);
      await onChanged();
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs text-left">
        <thead>
          <tr className="text-slate-400 border-b border-slate-700">
            <th className="pb-2 pr-4 min-w-[9rem]">Fund</th>
            <th className="pb-2 pr-4">Units</th>
            <th className="pb-2 pr-4">NAV</th>
            <th className="pb-2 pr-4">Value</th>
            <th className="pb-2 pr-4">Gain</th>
            <th className="pb-2 pr-4">Long-term units</th>
            <th className="pb-2 pr-4">SIP</th>
            <th className="pb-2" />
          </tr>
        </thead>
        <tbody>
          {funds.map((f) => (
            <React.Fragment key={f.fund._id}>
              <tr className="border-b border-slate-800 hover:bg-slate-800/40">
                <td className="py-2 pr-4">
                  <span className="text-slate-200">{f.fund.name}</span>
                  <span className="block text-[11px] text-slate-500">
                    {ASSET_LABEL[f.fund.assetClass]} · {f.fund.planType} · {f.fund.optionType}
                    {f.fund.expenseRatioPct != null && ` · TER ${f.fund.expenseRatioPct}%`}
                  </span>
                  {f.oversold && <span className="block text-[11px] text-red-400">Sells exceed buys — log missing purchases</span>}
                </td>
                <td className="py-2 pr-4 font-mono">{units3(f.units)}</td>
                <td className="py-2 pr-4 font-mono">
                  {nav4(f.nav)}
                  <span className="block text-[11px] text-slate-500">{f.navDate}</span>
                </td>
                <td className="py-2 pr-4 font-mono">{inr0(f.value)}</td>
                <td className={`py-2 pr-4 font-mono ${gainColor(f.unrealizedGain)}`}>{signed(f.unrealizedGain)}</td>
                <td className="py-2 pr-4 font-mono">{units3(f.longTermUnits)}</td>
                <td className="py-2 pr-4">
                  {f.fund.sipAmount ? (
                    <>
                      {inr0(f.fund.sipAmount)}{f.fund.sipDay ? ` on day ${f.fund.sipDay}` : ''}
                      {f.sipLoggedThisMonth ? (
                        <span className="block text-[11px] text-emerald-400">✓ logged this month</span>
                      ) : (
                        <button onClick={() => onLogSip(f)} className="block text-[11px] text-blue-400 hover:underline">
                          Log this month&rsquo;s SIP
                        </button>
                      )}
                    </>
                  ) : '—'}
                </td>
                <td className="py-2 text-right whitespace-nowrap">
                  <button onClick={() => startEdit(f)} className="btn-ghost text-xs px-2 py-1">Edit</button>
                  <button onClick={() => remove(f)} className="btn-ghost text-xs px-2 py-1 text-red-400">Remove</button>
                </td>
              </tr>
              {editing === f.fund._id && (
                <tr className="border-b border-slate-800">
                  <td colSpan={8} className="py-2">
                    <div className="grid grid-cols-2 md:grid-cols-5 gap-2 items-end">
                      <label className="text-xs text-slate-400">
                        Asset class
                        <select value={form.assetClass} onChange={(e) => setForm((x) => ({ ...x, assetClass: e.target.value }))} className="input w-full mt-1">
                          {ASSET_CLASSES.map((c) => <option key={c} value={c}>{ASSET_LABEL[c]}</option>)}
                        </select>
                      </label>
                      {[['expenseRatioPct', 'Expense ratio %'], ['sipAmount', 'Monthly SIP ₹'], ['sipDay', 'SIP day']].map(([k, label]) => (
                        <label key={k} className="text-xs text-slate-400">
                          {label}
                          <input type="number" step="any" min="0" value={form[k]} onChange={(e) => setForm((x) => ({ ...x, [k]: e.target.value }))} className="input w-full mt-1" />
                        </label>
                      ))}
                      <div className="flex gap-2">
                        <button onClick={save} className="btn-primary text-xs px-3 py-2">Save</button>
                        <button onClick={() => setEditing(null)} className="btn-ghost text-xs px-3 py-2">Cancel</button>
                      </div>
                    </div>
                  </td>
                </tr>
              )}
            </React.Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
};
Holdings.propTypes = {
  funds: PropTypes.array.isRequired,
  onChanged: PropTypes.func.isRequired,
  onLogSip: PropTypes.func.isRequired,
  setError: PropTypes.func.isRequired,
};

// ── Settings ────────────────────────────────────────────────────────────────────────
const PlanSettings = ({ summary, onSaved, setError }) => {
  const { plan, fy } = summary;
  const [form, setForm] = useState({
    targetEquityPct: plan.targetEquityPct,
    rebalanceBandPct: plan.rebalanceBandPct,
    otherLtcgInr: plan.otherLtcgFy === fy.label ? plan.otherLtcgInr : 0,
    remindersEnabled: plan.remindersEnabled,
  });
  const [saving, setSaving] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await investingApi.savePlan({
        targetEquityPct: Number(form.targetEquityPct),
        rebalanceBandPct: Number(form.rebalanceBandPct),
        otherLtcgInr: Number(form.otherLtcgInr),
        remindersEnabled: form.remindersEnabled,
      });
      await onSaved();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Section title="Settings">
      <form onSubmit={submit} className="grid grid-cols-2 md:grid-cols-5 gap-3 items-end">
        <label className="text-xs text-slate-400">
          Target equity %
          <input type="number" min="0" max="100" value={form.targetEquityPct} onChange={(e) => setForm((f) => ({ ...f, targetEquityPct: e.target.value }))} className="input w-full mt-1" />
        </label>
        <label className="text-xs text-slate-400">
          Rebalance band ± pts
          <input type="number" min="1" max="25" value={form.rebalanceBandPct} onChange={(e) => setForm((f) => ({ ...f, rebalanceBandPct: e.target.value }))} className="input w-full mt-1" />
        </label>
        <label className="text-xs text-slate-400 col-span-2 md:col-span-1">
          LTCG booked elsewhere in {fy.label} ₹
          <input type="number" step="any" value={form.otherLtcgInr} onChange={(e) => setForm((f) => ({ ...f, otherLtcgInr: e.target.value }))} className="input w-full mt-1" />
        </label>
        <label className="text-xs text-slate-400 flex items-center gap-2 pb-2">
          <input type="checkbox" checked={form.remindersEnabled} onChange={(e) => setForm((f) => ({ ...f, remindersEnabled: e.target.checked }))} />
          Feb/Mar reminders
        </label>
        <button type="submit" disabled={saving} className="btn-primary text-xs px-3 py-2">{saving ? 'Saving…' : 'Save settings'}</button>
      </form>
      <p className="text-xs text-slate-500">
        LTCG from direct stocks or other platforms shares the same ₹1.25L exemption — enter it so the harvest plan
        doesn&rsquo;t overshoot. Reminders go out on 15 Feb, 15 Mar and 25 Mar by Telegram/email.
      </p>
    </Section>
  );
};
PlanSettings.propTypes = { summary: PropTypes.object.isRequired, onSaved: PropTypes.func.isRequired, setError: PropTypes.func.isRequired };

// ── Page ────────────────────────────────────────────────────────────────────────────
const Investing = () => {
  const [summary, setSummary] = useState(null);
  const [txns, setTxns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [txnPreset, setTxnPreset] = useState(null); // null = form closed

  const load = useCallback(async () => {
    try {
      const [s, t] = await Promise.all([investingApi.summary(), investingApi.transactions()]);
      setSummary(s.data);
      setTxns(t.data);
      setError(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const removeTxn = async (t) => {
    if (!window.confirm('Delete this transaction?')) return;
    try {
      await investingApi.removeTxn(t._id);
      await load();
    } catch (err) {
      setError(err.message);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-screen">
        <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-500" />
      </div>
    );
  }

  const funds = summary?.funds ?? [];
  const fundName = Object.fromEntries(funds.map((f) => [f.fund._id, f.fund.name]));
  const t = summary?.totals;

  return (
    <div className="min-h-screen bg-surface p-4 space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-100">Investing</h1>
        <p className="text-sm text-slate-400">Long-term index-fund holdings — hold them cheaply and tax-efficiently.</p>
      </div>

      {error && (
        <div className="card border-red-500/30 bg-red-500/10 text-red-400 flex justify-between gap-2">
          <span>{error}</span>
          <button onClick={() => setError(null)} className="text-xs">✕</button>
        </div>
      )}

      <div className="card border-l-4 border-l-wait bg-wait/[0.06] text-sm text-slate-400">
        <span className="font-semibold text-slate-200">Tracking and arithmetic only.</span> TradeZen never places orders —
        do buys, sells and harvests at your broker/AMC, then log them here. Tax figures use the rules in force from
        FY2024-25 (12.5% LTCG above ₹1.25L, 20% STCG). Not tax advice — confirm with a CA.
      </div>

      {summary && funds.length > 0 && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <StatCard label="Portfolio value" value={formatIndianNumber(t.value)} sub={`invested ${formatIndianNumber(t.invested)}`} />
            <StatCard
              label="Unrealised gain"
              value={signed(t.unrealizedGain)}
              color={t.unrealizedGain >= 0 ? 'text-emerald-400' : 'text-red-400'}
            />
            <StatCard
              label="Equity share"
              value={summary.rebalance.equityPct != null ? `${summary.rebalance.equityPct}%` : '—'}
              sub={`target ${summary.plan.targetEquityPct}%`}
              color={summary.rebalance.status === 'IN_BAND' ? 'text-blue-400' : 'text-amber-400'}
            />
            <StatCard
              label={`Tax-free room ${summary.fy.label}`}
              value={inr0(summary.tax.harvestCapacityInr)}
              sub={summary.harvest.totalTaxSaved ? `harvest saves ${inr0(summary.harvest.totalTaxSaved)}` : 'of ₹1,25,000'}
              color="text-emerald-400"
            />
          </div>
          {t.unpricedFunds > 0 && (
            <p className="text-xs text-amber-400">{t.unpricedFunds} fund(s) have no NAV yet and are left out of the totals.</p>
          )}

          <HarvestSection summary={summary} onLogged={load} setError={setError} />
          <RebalanceSection
            rebalance={summary.rebalance}
            monthlySip={summary.monthlySip}
            harvestAmount={summary.harvest.actions.reduce((s, a) => s + a.sellAmount, 0)}
          />
          <FundChecks funds={funds} />

          <Section
            title="Holdings"
            right={<button onClick={() => setTxnPreset({})} className="btn-primary text-xs px-3 py-1.5">Log buy / sell</button>}
          >
            {txnPreset && (
              <TxnForm
                key={JSON.stringify(txnPreset)}
                funds={funds}
                preset={txnPreset}
                onSaved={async () => { setTxnPreset(null); await load(); }}
                onCancel={() => setTxnPreset(null)}
                setError={setError}
              />
            )}
            <Holdings
              funds={funds}
              onChanged={load}
              setError={setError}
              onLogSip={(f) => setTxnPreset({ fundId: f.fund._id, type: 'BUY', amount: f.fund.sipAmount, nav: f.nav ?? '', note: 'SIP' })}
            />
          </Section>

          <Section title="Transactions">
            {txns.length === 0 ? (
              <p className="text-sm text-slate-500">No transactions yet — log your purchases (including past SIPs) from your statement.</p>
            ) : (
              <div className="overflow-x-auto max-h-96 overflow-y-auto">
                <table className="w-full text-xs text-left">
                  <thead>
                    <tr className="text-slate-400 border-b border-slate-700">
                      <th className="pb-2 pr-4">Date</th>
                      <th className="pb-2 pr-4 min-w-[9rem]">Fund</th>
                      <th className="pb-2 pr-4">Type</th>
                      <th className="pb-2 pr-4">Units</th>
                      <th className="pb-2 pr-4">NAV</th>
                      <th className="pb-2 pr-4">Amount</th>
                      <th className="pb-2 pr-4">Note</th>
                      <th className="pb-2" />
                    </tr>
                  </thead>
                  <tbody>
                    {txns.map((x) => (
                      <tr key={x._id} className="border-b border-slate-800">
                        <td className="py-1.5 pr-4 font-mono">{x.date}</td>
                        <td className="py-1.5 pr-4">{fundName[x.fundId] ?? '—'}</td>
                        <td className={`py-1.5 pr-4 font-semibold ${x.type === 'BUY' ? 'text-bull' : 'text-bear'}`}>{x.type}</td>
                        <td className="py-1.5 pr-4 font-mono">{units3(x.units)}</td>
                        <td className="py-1.5 pr-4 font-mono">{nav4(x.nav)}</td>
                        <td className="py-1.5 pr-4 font-mono">{inr0(x.units * x.nav)}</td>
                        <td className="py-1.5 pr-4 text-slate-500">{x.note}</td>
                        <td className="py-1.5 text-right">
                          <button onClick={() => removeTxn(x)} className="text-slate-500 hover:text-red-400">✕</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>
        </>
      )}

      {summary && funds.length === 0 && (
        <div className="card text-sm text-slate-400">
          Add the index fund(s) you hold — e.g. a Nifty 50 index fund (Direct, Growth) and, if you keep a cash buffer, a
          liquid fund. Then log your purchases from your statement.
        </div>
      )}

      <AddFund onAdded={load} setError={setError} />
      {summary && <PlanSettings key={JSON.stringify(summary.plan)} summary={summary} onSaved={load} setError={setError} />}
    </div>
  );
};

export default Investing;
