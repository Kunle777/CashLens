import { useState } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AlertTriangle, BookmarkPlus, CheckCircle2, Trash2 } from 'lucide-react';
import {
  formatCompactCurrency,
  formatCurrency,
  minorToMajor,
  parseToMinorUnits,
  simulateScenario,
  subMinor,
} from '../lib/finance';
import type {
  BusinessSettings,
  ForecastAssumptions,
  Payable,
  Receivable,
  ScenarioConfig,
  ScenarioType,
  TransactionRecord,
} from '../types/finance';

interface ScenariosPageProps {
  settings: BusinessSettings;
  transactions: TransactionRecord[];
  receivables: Receivable[];
  payables: Payable[];
  assumptions: ForecastAssumptions;
  savedScenarios: ScenarioConfig[];
  onSaveScenario: (scenario: ScenarioConfig) => Promise<void> | void;
  onDeleteScenario: (scenarioId: string) => Promise<void> | void;
}

const SCENARIO_LABELS: Array<{ id: ScenarioType; label: string; desc: string }> = [
  {
    id: 'stock_purchase',
    label: 'Stock Purchase',
    desc: 'Simulate bulk inventory restocking and resale cash recovery.',
  },
  {
    id: 'large_expense',
    label: 'Large Business Expense',
    desc: 'Test impact of a capital purchase (generator, van, warehouse deposit).',
  },
  {
    id: 'delayed_receivable',
    label: 'Delayed Customer Payment',
    desc: 'Measure liquidity gap if a customer invoice is delayed.',
  },
  {
    id: 'opex_change',
    label: 'Monthly Operating Expense Change',
    desc: 'Model higher or lower monthly diesel, transport, or payroll costs.',
  },
];

export function ScenariosPage({
  settings,
  transactions,
  receivables,
  payables,
  assumptions,
  savedScenarios,
  onSaveScenario,
  onDeleteScenario,
}: ScenariosPageProps) {
  const cur = settings.currency;
  const openReceivables = receivables
    .map((r) => ({
      rec: r,
      remaining: minorToMajor(
        subMinor(parseToMinorUnits(r.amount) ?? 0, parseToMinorUnits(r.amountPaid) ?? 0)
      ),
    }))
    .filter(({ rec, remaining }) => rec.status !== 'paid' && rec.status !== 'voided' && remaining > 0);

  const [scenarioType, setScenarioType] = useState<ScenarioType>('stock_purchase');
  const [name, setName] = useState('Festive Stock Restock Simulation');
  const [amount, setAmount] = useState<number>(2500000);
  const [delayDays, setDelayDays] = useState<number>(30);
  const [percentChange, setPercentChange] = useState<number>(15);
  const [resaleUpliftPct, setResaleUpliftPct] = useState<number>(18);
  const [sellThroughWeeks, setSellThroughWeeks] = useState<number>(6);
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const simResult = simulateScenario(transactions, receivables, payables, settings, assumptions, {
    scenarioType,
    amount,
    delayDays,
    percentChange,
    resaleUpliftPct,
    sellThroughWeeks,
  });

  function loadScenario(s: ScenarioConfig) {
    setScenarioType(s.scenarioType);
    setName(s.name);
    setAmount(s.amount);
    setDelayDays(s.delayDays);
    setPercentChange(s.percentChange);
    setNotes(s.notes);
  }

  async function handleSave() {
    if (!name.trim()) return;
    setSaving(true);
    try {
      await onSaveScenario({
        id: `scen-${Date.now()}`,
        businessId: settings.id,
        name: name.trim().slice(0, 120),
        scenarioType,
        amount,
        delayDays,
        percentChange,
        notes: notes.trim().slice(0, 300) || simResult.explanation.slice(0, 300),
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold text-[#0F1E36] tracking-tight">
          Cash Impact Scenarios
        </h1>
        <p className="text-xs sm:text-sm text-slate-500 mt-1">
          Simulate business decisions before committing cash. Scenarios never modify your actual
          ledger records.
        </p>
      </div>

      {/* Scenario Type Selector */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {SCENARIO_LABELS.map((item) => {
          const active = scenarioType === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setScenarioType(item.id);
                setName(`${item.label} Simulation`);
                if (item.id === 'delayed_receivable' && openReceivables.length > 0) {
                  setAmount(openReceivables[0].remaining);
                  setDelayDays(30);
                } else if (item.id === 'large_expense') {
                  setAmount(1800000);
                  setDelayDays(14);
                } else if (item.id === 'opex_change') {
                  setAmount(0);
                  setPercentChange(20);
                } else {
                  setAmount(2500000);
                }
              }}
              className={`text-left p-4 rounded-xl border transition-colors ${
                active
                  ? 'bg-[#0F294A] border-[#0F294A] text-white shadow-sm'
                  : 'bg-white border-slate-200/90 text-[#0F1E36] hover:bg-slate-50'
              }`}
            >
              <div className="text-xs font-semibold">{item.label}</div>
              <p className={`text-xs mt-1 leading-relaxed ${active ? 'text-slate-200' : 'text-slate-500'}`}>
                {item.desc}
              </p>
            </button>
          );
        })}
      </div>

      {/* Editable Assumptions + Chart */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
        <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-5 space-y-4">
          <div className="pb-2.5 border-b border-slate-100">
            <h2 className="text-sm font-semibold text-[#0F1E36]">Scenario Assumptions</h2>
            <p className="text-[11px] text-slate-500 mt-0.5">Simulated parameters (Estimate)</p>
          </div>

          <div className="space-y-3.5 text-xs">
            <div>
              <label htmlFor="scen-name" className="block font-medium text-slate-700 mb-1">
                Scenario Title
              </label>
              <input
                id="scen-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>

            {scenarioType !== 'opex_change' && (
              <div>
                <label htmlFor="scen-amt" className="block font-medium text-slate-700 mb-1">
                  {scenarioType === 'stock_purchase'
                    ? `Stock Purchase Cost (${cur})`
                    : scenarioType === 'large_expense'
                      ? `Expense Amount (${cur})`
                      : `Delayed Invoice Amount (${cur})`}
                </label>
                <input
                  id="scen-amt"
                  type="number"
                  min={0}
                  step={50000}
                  value={amount}
                  onChange={(e) => setAmount(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>
            )}

            {scenarioType === 'stock_purchase' && (
              <>
                <div>
                  <div className="flex justify-between mb-1">
                    <label htmlFor="scen-uplift" className="font-medium text-slate-700">
                      Expected Gross Margin Uplift
                    </label>
                    <span className="font-mono tabular-nums font-semibold text-[#0F1E36]">
                      {resaleUpliftPct}%
                    </span>
                  </div>
                  <input
                    id="scen-uplift"
                    type="range"
                    min={0}
                    max={50}
                    value={resaleUpliftPct}
                    onChange={(e) => setResaleUpliftPct(Number(e.target.value))}
                    className="w-full accent-emerald-600"
                  />
                </div>
                <div>
                  <div className="flex justify-between mb-1">
                    <label htmlFor="scen-weeks" className="font-medium text-slate-700">
                      Sell-Through Period
                    </label>
                    <span className="font-mono tabular-nums font-semibold text-[#0F1E36]">
                      {sellThroughWeeks} weeks
                    </span>
                  </div>
                  <input
                    id="scen-weeks"
                    type="range"
                    min={2}
                    max={12}
                    value={sellThroughWeeks}
                    onChange={(e) => setSellThroughWeeks(Number(e.target.value))}
                    className="w-full accent-emerald-600"
                  />
                </div>
              </>
            )}

            {scenarioType === 'large_expense' && (
              <div>
                <div className="flex justify-between mb-1">
                  <label htmlFor="scen-timing" className="font-medium text-slate-700">
                    Scheduled Payment Timing
                  </label>
                  <span className="font-mono tabular-nums font-semibold text-[#0F1E36]">
                    In {delayDays} days
                  </span>
                </div>
                <input
                  id="scen-timing"
                  type="range"
                  min={7}
                  max={60}
                  step={7}
                  value={delayDays}
                  onChange={(e) => setDelayDays(Number(e.target.value))}
                  className="w-full accent-[#0F294A]"
                />
              </div>
            )}

            {scenarioType === 'delayed_receivable' && (
              <>
                {openReceivables.length > 0 && (
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">
                      Select Customer Invoice
                    </label>
                    <select
                      onChange={(e) => {
                        const found = openReceivables.find((r) => r.rec.id === e.target.value);
                        if (found) setAmount(found.remaining);
                      }}
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg bg-white"
                    >
                      <option value="">Custom amount</option>
                      {openReceivables.map(({ rec, remaining }) => (
                        <option key={rec.id} value={rec.id}>
                          {rec.customerName} ({rec.invoiceReference}) —{' '}
                          {formatCurrency(remaining, cur)}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <div>
                  <div className="flex justify-between mb-1">
                    <label htmlFor="scen-delay" className="font-medium text-slate-700">
                      Payment Delay Duration
                    </label>
                    <span className="font-mono tabular-nums font-semibold text-[#0F1E36]">
                      {delayDays} days
                    </span>
                  </div>
                  <input
                    id="scen-delay"
                    type="range"
                    min={7}
                    max={75}
                    step={7}
                    value={delayDays}
                    onChange={(e) => setDelayDays(Number(e.target.value))}
                    className="w-full accent-amber-600"
                  />
                </div>
              </>
            )}

            {scenarioType === 'opex_change' && (
              <div>
                <div className="flex justify-between mb-1">
                  <label htmlFor="scen-opex-pct" className="font-medium text-slate-700">
                    Monthly Operating Expense Change
                  </label>
                  <span className="font-mono tabular-nums font-semibold text-[#0F1E36]">
                    {percentChange >= 0 ? '+' : ''}
                    {percentChange}%
                  </span>
                </div>
                <input
                  id="scen-opex-pct"
                  type="range"
                  min={-30}
                  max={60}
                  step={5}
                  value={percentChange}
                  onChange={(e) => setPercentChange(Number(e.target.value))}
                  className="w-full accent-[#0F294A]"
                />
              </div>
            )}

            <button
              type="button"
              disabled={saving}
              onClick={handleSave}
              className="w-full flex items-center justify-center gap-1.5 px-4 py-2.5 text-xs font-semibold text-white bg-[#0F294A] rounded-lg hover:bg-[#17365E] disabled:opacity-50 whitespace-nowrap"
            >
              <BookmarkPlus className="w-3.5 h-3.5" />
              <span>{saving ? 'Saving...' : 'Save Scenario Snapshot'}</span>
            </button>
          </div>
        </div>

        {/* Simulation Output */}
        <div className="lg:col-span-2 space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-4">
              <div className="text-xs text-slate-500">Baseline Ending Cash</div>
              <div className="text-base font-bold font-mono tabular-nums text-[#0F1E36] mt-1">
                {formatCurrency(simResult.baselineEndingCash, cur)}
              </div>
            </div>
            <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-4">
              <div className="text-xs text-slate-500">Scenario Ending Cash</div>
              <div className="text-base font-bold font-mono tabular-nums text-[#0F1E36] mt-1">
                {formatCurrency(simResult.scenarioEndingCash, cur)}
              </div>
            </div>
            <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-4">
              <div className="text-xs text-slate-500">Net Cash Impact</div>
              <div
                className={`text-base font-bold font-mono tabular-nums mt-1 ${
                  simResult.netCashImpact >= 0 ? 'text-emerald-700' : 'text-red-700'
                }`}
              >
                {simResult.netCashImpact >= 0 ? '+' : ''}
                {formatCurrency(simResult.netCashImpact, cur)}
              </div>
            </div>
            <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-4">
              <div className="text-xs text-slate-500">Lowest Cash Point</div>
              <div
                className={`text-base font-bold font-mono tabular-nums mt-1 ${
                  simResult.breachesThreshold ? 'text-red-700' : 'text-emerald-700'
                }`}
              >
                {formatCurrency(simResult.scenarioMinCash, cur)}
              </div>
            </div>
          </div>

          <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[#0F1E36]">
                  Baseline vs Simulated Cash Trajectory ({assumptions.horizonDays} Days · Estimate)
                </h2>
                <div className="flex items-center gap-1.5 text-xs mt-1">
                  {simResult.breachesThreshold ? (
                    <>
                      <AlertTriangle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                      <span className="text-red-700 font-medium">
                        Liquidity dips below your {formatCurrency(settings.lowCashThreshold, cur)}{' '}
                        safety buffer.
                      </span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span className="text-emerald-800">
                        Liquidity stays above your {formatCurrency(settings.lowCashThreshold, cur)}{' '}
                        safety buffer.
                      </span>
                    </>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-3 text-[11px] text-slate-600 shrink-0">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-3 h-0.5 bg-slate-500 inline-block" aria-hidden="true" />
                  <span>Baseline</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-3 h-0.5 bg-emerald-600 inline-block" aria-hidden="true" />
                  <span>Scenario</span>
                </span>
              </div>
            </div>

            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={simResult.points} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" vertical={false} />
                  <XAxis
                    dataKey="weekLabel"
                    tick={{ fontSize: 11, fill: '#64748B' }}
                    tickLine={false}
                    axisLine={{ stroke: '#E5E7EB' }}
                  />
                  <YAxis
                    tickFormatter={(v) => formatCompactCurrency(Number(v), cur)}
                    tick={{ fontSize: 11, fill: '#64748B' }}
                    tickLine={false}
                    axisLine={false}
                    width={68}
                  />
                  <Tooltip
                    formatter={(value, key) => [
                      formatCurrency(Number(value), cur),
                      key === 'projectedBalance' ? 'Baseline Cash' : 'Scenario Cash (Estimate)',
                    ]}
                    contentStyle={{
                      borderRadius: '8px',
                      border: '1px solid #E2E8F0',
                      fontSize: '12px',
                    }}
                  />
                  <ReferenceLine
                    y={settings.lowCashThreshold}
                    stroke="#D97706"
                    strokeDasharray="4 4"
                  />
                  <Line
                    type="monotone"
                    dataKey="projectedBalance"
                    stroke="#64748B"
                    strokeWidth={2}
                    strokeDasharray="4 4"
                    dot={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="scenarioBalance"
                    stroke="#047857"
                    strokeWidth={2.5}
                    dot={{ r: 3 }}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>

            <div className="pt-3 border-t border-slate-100 text-xs text-slate-700 leading-relaxed">
              <strong className="text-[#0F1E36]">Calculation Explanation: </strong>
              {simResult.explanation}
            </div>
          </div>
        </div>
      </div>

      {/* Saved Scenarios */}
      {savedScenarios.length > 0 && (
        <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-5 space-y-3">
          <h2 className="text-sm font-semibold text-[#0F1E36]">Saved Scenario Snapshots</h2>
          <div className="divide-y divide-slate-100">
            {savedScenarios.map((s) => (
              <div
                key={s.id}
                className="py-3 first:pt-1 last:pb-1 flex items-start justify-between gap-3"
              >
                <button
                  type="button"
                  onClick={() => loadScenario(s)}
                  className="text-left flex-1"
                >
                  <div className="text-xs font-semibold text-[#0F1E36] hover:text-emerald-700">
                    {s.name}
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">{s.notes}</p>
                </button>
                <button
                  type="button"
                  aria-label={`Delete scenario ${s.name}`}
                  onClick={() => onDeleteScenario(s.id)}
                  className="p-1.5 text-slate-400 hover:text-red-700 rounded"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
