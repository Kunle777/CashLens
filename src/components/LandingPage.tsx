import type { User } from 'firebase/auth';
import {
  AlertCircle,
  ArrowRight,
  BarChart3,
  Bot,
  FileSpreadsheet,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import {
  DEMO_BUSINESS_SETTINGS,
  DEMO_PAYABLES,
  DEMO_RECEIVABLES,
  DEMO_TRANSACTIONS,
} from '../data/demoBusiness';
import { calculateFinancialMetrics, formatCurrency } from '../lib/finance';
import { GoogleMark } from './GoogleMark';

interface LandingPageProps {
  user: User | null;
  authInitializing: boolean;
  authLoading: boolean;
  authError: string | null;
  hasSavedLocalWorkspace?: boolean;
  savedLocalBusinessName?: string;
  onExploreDemo: () => void;
  onContinueWithGoogle: () => void;
  onOpenCloudWorkspace: () => void;
  onResumeLocalWorkspace?: () => void;
  onSignOut: () => void;
  onDismissAuthError: () => void;
}

const CAPABILITIES = [
  {
    number: '01.',
    title: 'Cash Position vs. Profit Clarity',
    summary:
      'Separates real cash received and paid from unpaid customer credit invoices, supplier bills, and internal account transfers so balances never double-count.',
    detail: 'Every summary card expands to show the deterministic ledger arithmetic behind the total.',
    icon: BarChart3,
    wide: true,
  },
  {
    number: '02.',
    title: 'Bank Statement Import & Reconciliation',
    summary:
      'Upload CSV or Excel records with automatic duplicate file detection, row validation, and guided matching against manually logged entries.',
    detail: 'Catches overlapping bank transfers before they distort monthly cash movement.',
    icon: FileSpreadsheet,
    wide: false,
  },
  {
    number: '03.',
    title: 'Receivables, Payables & Cash-Flow Scenarios',
    summary:
      'Track overdue customer invoices, upcoming supplier bills, and test stock purchases or delayed payments across 30 to 90 day horizons.',
    detail: 'Partial and full settlements update outstanding invoice balances automatically.',
    icon: ShieldCheck,
    wide: false,
  },
  {
    number: '04.',
    title: 'Evidence-Grounded AI Financial Analyst',
    summary:
      'Ask plain-language questions about your period performance or log transactions conversationally with mandatory human review before saving.',
    detail: 'AI explanations cite your actual ledger totals and distinguish verified records from estimates.',
    icon: Bot,
    wide: true,
  },
];

export function LandingPage({
  user,
  authInitializing,
  authLoading,
  authError,
  hasSavedLocalWorkspace,
  savedLocalBusinessName,
  onExploreDemo,
  onContinueWithGoogle,
  onOpenCloudWorkspace,
  onResumeLocalWorkspace,
  onSignOut,
  onDismissAuthError,
}: LandingPageProps) {
  const demoMetrics = calculateFinancialMetrics(
    DEMO_TRANSACTIONS,
    DEMO_RECEIVABLES,
    DEMO_PAYABLES,
    DEMO_BUSINESS_SETTINGS,
    '30d'
  );
  const currency = DEMO_BUSINESS_SETTINGS.currency;
  const authBusy = authLoading || authInitializing;

  return (
    <div id="top" className="min-h-[100dvh] bg-[#F7F8F6] text-[#0F1E36] flex flex-col">
      {/* Three-Zone Top Bar */}
      <header className="border-b border-slate-200/90 bg-white">
        <div className="max-w-[1200px] mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-3 sm:gap-8">
          <a
            href="#top"
            className="flex items-center gap-2.5 text-[#0F1E36] whitespace-nowrap shrink-0"
          >
            <span
              aria-hidden="true"
              className="w-8 h-8 rounded-lg bg-[#0C1F38] flex items-center justify-center shrink-0"
            >
              <svg viewBox="0 0 24 24" className="w-4 h-4 text-emerald-400" fill="none">
                <path
                  d="M4 17L9.5 11.5L13.5 14.5L20 7"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d="M15.5 7H20V11.5"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
            <span className="font-display text-base font-bold tracking-tight">CashLens AI</span>
          </a>

          <nav
            aria-label="Landing navigation"
            className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600"
          >
            <a
              href="#overview"
              className="hover:text-[#0F1E36] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Overview
            </a>
            <a
              href="#capabilities"
              className="hover:text-[#0F1E36] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Capabilities
            </a>
            <a
              href="#access-paths"
              className="hover:text-[#0F1E36] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Access Paths
            </a>
            <a
              href="#security"
              className="hover:text-[#0F1E36] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Security
            </a>
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={onExploreDemo}
              aria-label="Explore the live demo"
              className="px-3 sm:px-4 py-2 text-xs sm:text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors whitespace-nowrap shrink-0 min-h-[44px] sm:min-h-[40px]"
            >
              <span className="sm:hidden">Live demo</span>
              <span className="hidden sm:inline">Explore the live demo</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1">
        {/* Hero Section */}
        <section id="overview" className="border-b border-slate-200/80 bg-white">
          <div className="max-w-[1200px] mx-auto px-4 sm:px-6 lg:px-8 py-12 sm:py-16 lg:py-20">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
              {/* Left Narrative & Entry Actions */}
              <div className="lg:col-span-7 flex flex-col justify-center space-y-6">
                <div className="text-xs font-medium text-slate-600 flex flex-wrap items-center gap-2">
                  <span>Financial Intelligence for SMEs</span>
                  <span aria-hidden="true">·</span>
                  <span>Cash Flow &amp; Ledger Clarity</span>
                  <span aria-hidden="true">·</span>
                  <span>Deterministic Calculations</span>
                </div>

                <div className="space-y-4">
                  <h1
                    className="font-display font-bold tracking-tight text-[#0C1F38] leading-[1.08]"
                    style={{
                      fontSize: 'clamp(2.25rem, 4vw, 3.5rem)',
                      textWrap: 'balance',
                    }}
                  >
                    Your business finances, understood.
                  </h1>
                  <p className="text-base sm:text-lg text-slate-600 leading-relaxed max-w-[58ch]">
                    Turn scattered business records into clear financial insights, cash-flow
                    visibility and smarter decisions.
                  </p>
                </div>

                {/* Two Primary Entry Paths */}
                <div className="space-y-3 pt-1">
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                    <button
                      type="button"
                      onClick={onExploreDemo}
                      className="inline-flex items-center justify-center gap-2 px-5 py-3 min-h-[46px] text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
                    >
                      <span>Explore the live demo</span>
                      <ArrowRight className="w-4 h-4 shrink-0" />
                    </button>

                    {user ? (
                      <button
                        type="button"
                        onClick={onOpenCloudWorkspace}
                        className="inline-flex items-center justify-center gap-2 px-5 py-3 min-h-[46px] text-sm font-semibold text-[#0F1E36] bg-[#F7F8F6] hover:bg-slate-100 border border-slate-300 rounded-lg transition-colors whitespace-nowrap shrink-0"
                      >
                        <GoogleMark className="w-4 h-4 shrink-0" />
                        <span className="truncate max-w-[240px]">
                          Open Workspace ({user.displayName || user.email?.split('@')[0] || 'Account'})
                        </span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={authBusy}
                        onClick={onContinueWithGoogle}
                        aria-busy={authLoading}
                        className="inline-flex items-center justify-center gap-2.5 px-5 py-3 min-h-[46px] text-sm font-semibold text-[#0F1E36] bg-white hover:bg-slate-50 border border-slate-300 rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 disabled:cursor-not-allowed"
                      >
                        {authLoading ? (
                          <Loader2 className="w-4 h-4 animate-spin text-[#0F294A] shrink-0" />
                        ) : (
                          <GoogleMark className="w-4 h-4 shrink-0" />
                        )}
                        <span>
                          {authLoading
                            ? 'Signing in with Google...'
                            : authInitializing
                              ? 'Checking session...'
                              : 'Continue with Google'}
                        </span>
                      </button>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                    <span className="inline-flex items-center gap-1.5">
                      <Lock className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                      <span>Google is used for secure account access.</span>
                    </span>
                    <span aria-hidden="true" className="text-slate-300">
                      ·
                    </span>
                    <span>
                      The live demo opens fictional NGN data with no sign-in required.
                    </span>
                    {user && (
                      <>
                        <span aria-hidden="true" className="text-slate-300">
                          ·
                        </span>
                        <button
                          type="button"
                          onClick={onSignOut}
                          className="font-medium text-slate-700 hover:text-[#0F1E36] hover:underline"
                        >
                          Sign out ({user.email})
                        </button>
                      </>
                    )}
                  </div>

                  {hasSavedLocalWorkspace && onResumeLocalWorkspace && (
                    <div className="pt-1 text-xs text-slate-600">
                      <span>Saved in this browser: </span>
                      <button
                        type="button"
                        onClick={onResumeLocalWorkspace}
                        className="font-semibold text-[#0F294A] hover:underline"
                      >
                        Resume local workspace ({savedLocalBusinessName || 'Local Workspace'})
                      </button>
                    </div>
                  )}
                </div>

                {/* Auth Error Alert — Only rendered after an explicit failed sign-in attempt */}
                {authError && (
                  <div
                    role="alert"
                    className="rounded-xl border border-red-200 bg-red-50/90 p-4 space-y-2.5"
                  >
                    <div className="flex items-start gap-2.5">
                      <AlertCircle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                      <div className="space-y-1 text-xs text-red-900">
                        <p className="font-semibold">Google sign-in could not be completed</p>
                        <p className="leading-relaxed text-red-800">{authError}</p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 pl-6 text-xs">
                      <button
                        type="button"
                        disabled={authBusy}
                        onClick={onContinueWithGoogle}
                        className="inline-flex items-center gap-1.5 font-semibold text-[#0F294A] hover:underline disabled:opacity-50"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Try Google Sign-In Again</span>
                      </button>
                      <span aria-hidden="true" className="text-red-300">
                        ·
                      </span>
                      <button
                        type="button"
                        onClick={onExploreDemo}
                        className="font-semibold text-emerald-800 hover:underline"
                      >
                        Explore the live demo instead
                      </button>
                      <span aria-hidden="true" className="text-red-300">
                        ·
                      </span>
                      <button
                        type="button"
                        onClick={onDismissAuthError}
                        className="font-medium text-red-800 hover:underline"
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Right Column: Prepared Demo Intelligence Snapshot */}
              <div className="lg:col-span-5 flex flex-col">
                <div className="h-full bg-[#F7F8F6] border border-slate-200 rounded-xl p-5 sm:p-6 flex flex-col justify-between space-y-5">
                  <div className="space-y-1 pb-4 border-b border-slate-200/90">
                    <div className="text-xs font-medium text-amber-800">
                      Prepared Live Demo Preview · Fictional NGN Records
                    </div>
                    <div className="font-display text-base font-bold text-[#0F1E36]">
                      {DEMO_BUSINESS_SETTINGS.name}
                    </div>
                    <p className="text-xs text-slate-600">
                      Last 30 days snapshot computed from the demo ledger.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 min-[380px]:grid-cols-2 gap-3.5">
                    <div className="bg-white border border-slate-200/90 rounded-lg p-3.5">
                      <div className="text-xs text-slate-500">Recorded Cash Position</div>
                      <div className="font-display text-lg sm:text-xl font-bold text-[#0F1E36] mt-1 tabular-nums">
                        {formatCurrency(demoMetrics.recordedCashPosition, currency)}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-1">
                        Opening cash + net movement
                      </div>
                    </div>

                    <div className="bg-white border border-slate-200/90 rounded-lg p-3.5">
                      <div className="text-xs text-slate-500">30-Day Net Cash Flow</div>
                      <div
                        className={`font-display text-lg sm:text-xl font-bold mt-1 tabular-nums ${
                          demoMetrics.netCashMovement >= 0 ? 'text-emerald-700' : 'text-amber-800'
                        }`}
                      >
                        {demoMetrics.netCashMovement >= 0 ? '+' : ''}
                        {formatCurrency(demoMetrics.netCashMovement, currency)}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-1">
                        Excludes internal transfers
                      </div>
                    </div>

                    <div className="bg-white border border-slate-200/90 rounded-lg p-3.5">
                      <div className="text-xs text-slate-500">Cash Collected</div>
                      <div className="font-display text-base font-bold text-[#0F1E36] mt-1 tabular-nums">
                        {formatCurrency(demoMetrics.totalMoneyReceived, currency)}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-1">
                        Paid inflows only
                      </div>
                    </div>

                    <div className="bg-white border border-slate-200/90 rounded-lg p-3.5">
                      <div className="text-xs text-slate-500">Unpaid Invoices</div>
                      <div className="font-display text-base font-bold text-[#0F1E36] mt-1 tabular-nums">
                        {formatCurrency(demoMetrics.outstandingReceivables, currency)}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-1">
                        Owed by customers
                      </div>
                    </div>
                  </div>

                  <div className="pt-3 border-t border-slate-200/90 flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-3 text-xs">
                    <span className="text-slate-600">
                      Payables due:{' '}
                      <strong className="text-[#0F1E36] tabular-nums">
                        {formatCurrency(demoMetrics.outstandingPayables, currency)}
                      </strong>
                    </span>
                    <button
                      type="button"
                      onClick={onExploreDemo}
                      className="font-semibold text-emerald-700 hover:underline whitespace-nowrap shrink-0 self-start sm:self-auto py-1"
                    >
                      Inspect full demo ledger →
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Capabilities Bento Grid */}
        <section id="capabilities" className="py-14 sm:py-16 border-b border-slate-200/80">
          <div className="max-w-[1200px] mx-auto px-4 sm:px-6 lg:px-8 space-y-8">
            <div className="max-w-2xl space-y-2">
              <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#0C1F38]">
                Built for how small businesses actually track cash
              </h2>
              <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
                CashLens AI separates deterministic accounting math from AI explanations so owners
                can reconcile records, monitor credit exposure, and plan upcoming obligations.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              {CAPABILITIES.map((cap) => {
                const Icon = cap.icon;
                return (
                  <div
                    key={cap.number}
                    className={`bg-white border border-slate-200/90 rounded-xl p-6 flex flex-col justify-between space-y-4 ${
                      cap.wide ? 'md:col-span-2' : 'md:col-span-1'
                    }`}
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-3">
                        <span className="font-mono text-xs font-semibold text-emerald-700">
                          {cap.number}
                        </span>
                        <Icon className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
                      </div>
                      <h3 className="font-display text-lg font-bold text-[#0F1E36]">{cap.title}</h3>
                      <p className="text-sm text-slate-600 leading-relaxed">{cap.summary}</p>
                    </div>
                    <p className="text-xs text-slate-500 pt-3 border-t border-slate-100">
                      {cap.detail}
                    </p>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* Two Isolated Access Paths */}
        <section id="access-paths" className="py-14 sm:py-16 bg-white border-b border-slate-200/80">
          <div className="max-w-[1200px] mx-auto px-4 sm:px-6 lg:px-8 space-y-8">
            <div className="max-w-2xl space-y-2">
              <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#0C1F38]">
                Choose how you want to start
              </h2>
              <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
                Explore the full financial intelligence workspace immediately with fictional data,
                or sign in with Google to create or resume your own private business ledger.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="border border-slate-200 rounded-xl p-6 sm:p-7 bg-[#F7F8F6] flex flex-col justify-between space-y-6">
                <div className="space-y-3">
                  <div className="text-xs font-medium text-amber-800">
                    No Account Required · Fictional Demonstration Dataset
                  </div>
                  <h3 className="font-display text-xl font-bold text-[#0F1E36]">
                    Explore the live demo
                  </h3>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    Inspect {DEMO_BUSINESS_SETTINGS.name}, a 5-month wholesale distribution dataset
                    including bank transfers, POS settlements, voided duplicates, unpaid credit
                    invoices, supplier payables, and cash-flow scenarios.
                  </p>
                  <ul className="text-xs text-slate-600 space-y-1.5 pt-1">
                    <li>· Opens directly with zero sign-in friction</li>
                    <li>· Clearly marked as Demo Data throughout every screen</li>
                    <li>· Changes stay isolated in temporary browser state</li>
                  </ul>
                </div>

                <div>
                  <button
                    type="button"
                    onClick={onExploreDemo}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2.5 min-h-[42px] text-xs sm:text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <span>Explore the live demo</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="border border-slate-200 rounded-xl p-6 sm:p-7 bg-white flex flex-col justify-between space-y-6">
                <div className="space-y-3">
                  <div className="text-xs font-medium text-emerald-700">
                    Private Account Access · Cloud-Backed Business Workspaces
                  </div>
                  <h3 className="font-display text-xl font-bold text-[#0F1E36]">
                    Continue with Google
                  </h3>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    Sign in securely with your Google account. New users start guided workspace
                    onboarding for their business name and industry sector; returning owners open
                    their existing saved ledger right away.
                  </p>
                  <ul className="text-xs text-slate-600 space-y-1.5 pt-1">
                    <li>· Verified Google identity with no separate password to manage</li>
                    <li>· New accounts enter clean SME onboarding without duplicate records</li>
                    <li>· Cloud workspaces remain strictly private to the signed-in owner</li>
                  </ul>
                </div>

                <div>
                  {user ? (
                    <button
                      type="button"
                      onClick={onOpenCloudWorkspace}
                      className="inline-flex items-center justify-center gap-2 px-4 py-2.5 min-h-[42px] text-xs sm:text-sm font-semibold text-white bg-[#0F294A] hover:bg-[#17365E] rounded-lg transition-colors whitespace-nowrap"
                    >
                      <GoogleMark className="w-4 h-4" />
                      <span>Open My Workspace</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={authBusy}
                      onClick={onContinueWithGoogle}
                      className="inline-flex items-center justify-center gap-2.5 px-4 py-2.5 min-h-[42px] text-xs sm:text-sm font-semibold text-[#0F1E36] bg-white hover:bg-slate-50 border border-slate-300 rounded-lg transition-colors whitespace-nowrap disabled:opacity-60"
                    >
                      {authLoading ? (
                        <Loader2 className="w-4 h-4 animate-spin text-[#0F294A]" />
                      ) : (
                        <GoogleMark className="w-4 h-4" />
                      )}
                      <span>
                        {authLoading ? 'Signing in with Google...' : 'Continue with Google'}
                      </span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Security & Data Isolation */}
        <section id="security" className="py-12 sm:py-14">
          <div className="max-w-[1200px] mx-auto px-4 sm:px-6 lg:px-8">
            <div className="bg-white border border-slate-200/90 rounded-xl p-6 sm:p-8 flex flex-col md:flex-row md:items-center justify-between gap-6">
              <div className="space-y-2 max-w-2xl">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#0F294A]">
                  <ShieldCheck className="w-4 h-4 text-emerald-700" />
                  <span>Workspace Isolation &amp; Deterministic Accounting</span>
                </div>
                <h2 className="font-display text-lg sm:text-xl font-bold text-[#0F1E36]">
                  Demo exploration never touches registered business records
                </h2>
                <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                  Public demo visitors cannot read, query, or write to registered cloud workspaces.
                  Authenticated API and database requests validate account ownership on every
                  business ledger, and financial totals are calculated deterministically rather than
                  invented by AI.
                </p>
              </div>
              <div className="shrink-0">
                <button
                  type="button"
                  onClick={onExploreDemo}
                  className="px-4 py-2.5 min-h-[42px] text-xs sm:text-sm font-semibold text-[#0F1E36] bg-[#F7F8F6] hover:bg-slate-100 border border-slate-300 rounded-lg transition-colors whitespace-nowrap"
                >
                  Open Demo Workspace
                </button>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-slate-200 bg-white">
        <div className="max-w-[1200px] mx-auto px-4 sm:px-6 lg:px-8 py-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs text-slate-600">
          <div className="space-y-0.5">
            <div className="font-display font-bold text-[#0F1E36]">CashLens AI</div>
            <div>Your business finances, understood.</div>
          </div>
          <div className="flex flex-wrap items-center gap-5">
            <button
              type="button"
              onClick={onExploreDemo}
              className="font-medium text-emerald-700 hover:underline whitespace-nowrap"
            >
              Explore the live demo
            </button>
            {user ? (
              <button
                type="button"
                onClick={onOpenCloudWorkspace}
                className="font-medium text-[#0F294A] hover:underline whitespace-nowrap"
              >
                Open My Workspace
              </button>
            ) : (
              <button
                type="button"
                disabled={authBusy}
                onClick={onContinueWithGoogle}
                className="font-medium text-[#0F294A] hover:underline whitespace-nowrap disabled:opacity-50"
              >
                Continue with Google
              </button>
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}
