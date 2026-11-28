import { useEffect, useState } from 'react';
import { Check, RotateCcw } from 'lucide-react';
import {
  BUSINESS_TYPE_TEMPLATES,
  CURRENCY_OPTIONS,
  REPORTING_PERIOD_OPTIONS,
} from '../data/businessTemplates';
import {
  BLUEPRINT_LIMITS,
  type BusinessSettings,
  type BusinessType,
  type CurrencyCode,
  type ReportingPeriod,
} from '../types/finance';

interface SettingsPageProps {
  settings: BusinessSettings;
  isAuthenticated: boolean;
  onSaveSettings: (next: BusinessSettings) => Promise<void> | void;
  onResetDemo: () => void;
  onStartBlankWorkspace: (
    businessType: BusinessType,
    name: string,
    openingCashBalance?: number
  ) => Promise<void> | void;
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export function SettingsPage({
  settings,
  isAuthenticated,
  onSaveSettings,
  onResetDemo,
  onStartBlankWorkspace,
}: SettingsPageProps) {
  const [name, setName] = useState(settings.name);
  const [businessType, setBusinessType] = useState<BusinessType>(settings.businessType);
  const [currency, setCurrency] = useState<CurrencyCode>(settings.currency);
  const [openingCashBalance, setOpeningCashBalance] = useState(
    String(settings.openingCashBalance)
  );
  const [reportingPeriod, setReportingPeriod] = useState<ReportingPeriod>(settings.reportingPeriod);
  const [ownedAccountsText, setOwnedAccountsText] = useState(
    (settings.ownedAccounts || []).join(', ')
  );
  const [lowCashThreshold, setLowCashThreshold] = useState(String(settings.lowCashThreshold));
  const [paymentTermsDays, setPaymentTermsDays] = useState(String(settings.paymentTermsDays));
  const [fiscalYearStartMonth, setFiscalYearStartMonth] = useState(
    settings.fiscalYearStartMonth
  );

  const [saving, setSaving] = useState(false);
  const [savedBanner, setSavedBanner] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [newBizName, setNewBizName] = useState('');
  const [newBizType, setNewBizType] = useState<BusinessType>('retail_store');
  const [newBizOpeningBalance, setNewBizOpeningBalance] = useState('0');
  const [creatingWorkspace, setCreatingWorkspace] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  useEffect(() => {
    setName(settings.name);
    setBusinessType(settings.businessType);
    setCurrency(settings.currency);
    setOpeningCashBalance(String(settings.openingCashBalance));
    setReportingPeriod(settings.reportingPeriod);
    setOwnedAccountsText((settings.ownedAccounts || []).join(', '));
    setLowCashThreshold(String(settings.lowCashThreshold));
    setPaymentTermsDays(String(settings.paymentTermsDays));
    setFiscalYearStartMonth(settings.fiscalYearStartMonth);
  }, [settings]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSavedBanner(false);

    if (name.trim().length < 2) {
      setError('Business name must be at least 2 characters.');
      return;
    }
    const opening = Number(openingCashBalance);
    const threshold = Number(lowCashThreshold);
    const terms = Number(paymentTermsDays);
    if (!Number.isFinite(opening) || opening < 0) {
      setError('Opening cash balance must be zero or positive.');
      return;
    }
    if (!Number.isFinite(threshold) || threshold < 0) {
      setError('Low cash alert threshold must be zero or positive.');
      return;
    }
    if (!Number.isInteger(terms) || terms < 0 || terms > 365) {
      setError('Payment terms must be an integer between 0 and 365 days.');
      return;
    }

    const parsedAccounts = Array.from(
      new Set(
        ownedAccountsText
          .split(',')
          .map((s) => s.trim().slice(0, BLUEPRINT_LIMITS.MAX_ACCOUNT))
          .filter(Boolean)
      )
    ).slice(0, 20);

    setSaving(true);
    try {
      await onSaveSettings({
        ...settings,
        name: name.trim().slice(0, BLUEPRINT_LIMITS.MAX_BUSINESS_NAME),
        businessType,
        currency,
        openingCashBalance: opening,
        reportingPeriod,
        ownedAccounts: parsedAccounts.length > 0 ? parsedAccounts : ['Main Bank Account'],
        lowCashThreshold: threshold,
        paymentTermsDays: terms,
        fiscalYearStartMonth,
      });
      setSavedBanner(true);
      setTimeout(() => setSavedBanner(false), 3000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save settings.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold text-[#0F1E36] tracking-tight">
          Business Settings
        </h1>
        <p className="text-xs sm:text-sm text-slate-500 mt-1">
          Configure your SME profile, sector category presets, opening cash balance, and alerts.
        </p>
      </div>

      <form
        onSubmit={handleSubmit}
        className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-6 space-y-5"
      >
        <div className="flex items-center justify-between pb-3.5 border-b border-slate-100">
          <div>
            <h2 className="text-sm font-semibold text-[#0F1E36]">Active Workspace Profile</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {settings.isDemo
                ? 'You are editing the isolated Demo Business session. Demo changes are never mixed with registered accounts.'
                : isAuthenticated
                  ? 'Changes sync directly to your protected cloud business workspace.'
                  : 'Local browser workspace: saved automatically in this browser only. Sign in with Google for cloud backup across devices.'}
            </p>
          </div>
          {savedBanner && (
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 whitespace-nowrap shrink-0">
              <Check className="w-4 h-4" />
              <span>Saved</span>
            </span>
          )}
        </div>

        {error && (
          <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="set-name" className="block text-xs font-medium text-slate-700 mb-1">
              Business Name
            </label>
            <input
              id="set-name"
              type="text"
              required
              maxLength={BLUEPRINT_LIMITS.MAX_BUSINESS_NAME}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
            />
          </div>

          <div>
            <label htmlFor="set-type" className="block text-xs font-medium text-slate-700 mb-1">
              Business Type / Industry Sector
            </label>
            <select
              id="set-type"
              value={businessType}
              onChange={(e) => setBusinessType(e.target.value as BusinessType)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
            >
              {Object.values(BUSINESS_TYPE_TEMPLATES).map((tpl) => (
                <option key={tpl.id} value={tpl.id}>
                  {tpl.label}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-slate-500 mt-1">
              {BUSINESS_TYPE_TEMPLATES[businessType]?.description}
            </p>
          </div>

          <div>
            <label htmlFor="set-currency" className="block text-xs font-medium text-slate-700 mb-1">
              Reporting Currency
            </label>
            <select
              id="set-currency"
              value={currency}
              onChange={(e) => setCurrency(e.target.value as CurrencyCode)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
            >
              {CURRENCY_OPTIONS.map((opt) => (
                <option key={opt.code} value={opt.code}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="set-opening" className="block text-xs font-medium text-slate-700 mb-1">
              Opening Cash Balance ({currency}) — Before First Recorded Transaction
            </label>
            <input
              id="set-opening"
              type="number"
              min={0}
              step={1000}
              value={openingCashBalance}
              onChange={(e) => setOpeningCashBalance(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-600"
            />
            <p className="text-[11px] text-slate-600 mt-1.5 leading-relaxed">
              This is the cash you had <strong>before</strong> your oldest recorded transaction.
              CashLens adds all inflows and subtracts all expenses after this starting point.
            </p>
            <div className="mt-1.5 p-2 rounded-md bg-amber-50/85 border border-amber-200/90 text-[11px] text-amber-950 leading-relaxed">
              <strong>Importing historical bank statements?</strong> Do not enter today&apos;s
              closing balance here—enter the starting balance from the beginning of your earliest
              statement period, or past transactions will be counted twice.
            </div>
          </div>

          <div>
            <label htmlFor="set-period" className="block text-xs font-medium text-slate-700 mb-1">
              Default Reporting Period
            </label>
            <select
              id="set-period"
              value={reportingPeriod}
              onChange={(e) => setReportingPeriod(e.target.value as ReportingPeriod)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
            >
              {REPORTING_PERIOD_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="set-threshold" className="block text-xs font-medium text-slate-700 mb-1">
              Low Cash Alert Threshold ({currency})
            </label>
            <input
              id="set-threshold"
              type="number"
              min={0}
              step={50000}
              value={lowCashThreshold}
              onChange={(e) => setLowCashThreshold(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-600"
            />
          </div>

          <div>
            <label htmlFor="set-terms" className="block text-xs font-medium text-slate-700 mb-1">
              Standard Customer Payment Terms (Days)
            </label>
            <input
              id="set-terms"
              type="number"
              min={0}
              max={365}
              value={paymentTermsDays}
              onChange={(e) => setPaymentTermsDays(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-600"
            />
          </div>

          <div>
            <label htmlFor="set-fiscal" className="block text-xs font-medium text-slate-700 mb-1">
              Fiscal Year Start Month
            </label>
            <select
              id="set-fiscal"
              value={fiscalYearStartMonth}
              onChange={(e) => setFiscalYearStartMonth(Number(e.target.value))}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
            >
              {MONTHS.map((m, idx) => (
                <option key={m} value={idx + 1}>
                  {m}
                </option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-2">
            <label htmlFor="set-accounts" className="block text-xs font-medium text-slate-700 mb-1">
              Business-Owned Accounts (comma-separated)
            </label>
            <input
              id="set-accounts"
              type="text"
              placeholder="e.g. Zenith Commercial Main, GTBank Operations, Petty Cash Vault"
              value={ownedAccountsText}
              onChange={(e) => setOwnedAccountsText(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
            />
            <p className="text-[11px] text-slate-500 mt-1">
              Transfers between two accounts listed here are automatically excluded from income and
              expense totals.
            </p>
          </div>
        </div>

        <div className="pt-3 border-t border-slate-100 flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="px-5 py-2.5 text-xs font-semibold text-white bg-[#0F294A] rounded-lg hover:bg-[#17365E] disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save Settings'}
          </button>
        </div>
      </form>

      {/* Switch Industry / Workspace Management */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-5 space-y-3">
          <h2 className="text-sm font-semibold text-[#0F1E36]">
            Configure Another Business Sector
          </h2>
          <p className="text-xs text-slate-600 leading-relaxed">
            {isAuthenticated
              ? 'Create a cloud-saved ledger tailored to Retail, Hospitality, Professional Services, Logistics, or Manufacturing to import your own CSV or Excel records.'
              : 'Start a clean local ledger saved in this browser for Retail, Hospitality, Services, Logistics, or Manufacturing. Sign in anytime to save to cloud storage.'}
          </p>

          <div className="space-y-2.5 pt-1">
            {createError && (
              <div className="p-2.5 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
                {createError}
              </div>
            )}
            <input
              type="text"
              placeholder="e.g. Lekki Prime Pharmacy Ltd."
              value={newBizName}
              onChange={(e) => setNewBizName(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
            />
            <select
              value={newBizType}
              onChange={(e) => setNewBizType(e.target.value as BusinessType)}
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
            >
              {Object.values(BUSINESS_TYPE_TEMPLATES).map((tpl) => (
                <option key={tpl.id} value={tpl.id}>
                  {tpl.label}
                </option>
              ))}
            </select>
            <div>
              <label
                htmlFor="new-biz-opening"
                className="block text-[11px] font-medium text-slate-600 mb-1"
              >
                Opening Cash Balance (NGN, optional)
              </label>
              <input
                id="new-biz-opening"
                type="number"
                min={0}
                step="any"
                placeholder="0"
                value={newBizOpeningBalance}
                onChange={(e) => setNewBizOpeningBalance(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg font-mono tabular-nums"
              />
            </div>
            <button
              type="button"
              disabled={creatingWorkspace}
              onClick={async () => {
                setCreateError(null);
                const parsedOpening = newBizOpeningBalance.trim()
                  ? Number(newBizOpeningBalance)
                  : 0;
                if (!Number.isFinite(parsedOpening) || parsedOpening < 0) {
                  setCreateError('Opening cash balance must be zero or positive.');
                  return;
                }
                setCreatingWorkspace(true);
                try {
                  const chosenName =
                    newBizName.trim() ||
                    `My ${BUSINESS_TYPE_TEMPLATES[newBizType].shortLabel} Business`;
                  await onStartBlankWorkspace(newBizType, chosenName, parsedOpening);
                  setNewBizName('');
                  setNewBizOpeningBalance('0');
                } catch (err) {
                  setCreateError(
                    err instanceof Error ? err.message : 'Unable to create business workspace.'
                  );
                } finally {
                  setCreatingWorkspace(false);
                }
              }}
              className="w-full px-4 py-2.5 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50"
            >
              {creatingWorkspace ? 'Creating Workspace...' : 'Launch Clean SME Workspace'}
            </button>
          </div>
        </div>

        <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-5 space-y-3 flex flex-col justify-between">
          <div className="space-y-2">
            <h2 className="text-sm font-semibold text-[#0F1E36]">
              Isolated Demonstration Sandbox
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed">
              Explore or reset the fictional Nigerian wholesale &amp; distribution demo dataset at
              any time. Demo records remain strictly isolated and are never copied into registered
              business accounts.
            </p>
          </div>

          <div className="space-y-2 pt-2">
            <button
              type="button"
              onClick={onResetDemo}
              className="w-full flex items-center justify-center gap-1.5 px-4 py-2.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Explore / Reset Demo Business</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
