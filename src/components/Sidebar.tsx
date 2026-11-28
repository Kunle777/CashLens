import {
  ArrowLeftRight,
  BarChart3,
  Bot,
  FileSpreadsheet,
  FlaskConical,
  LayoutDashboard,
  Plus,
  Settings,
  X,
} from 'lucide-react';
import type { BusinessSettings, NavSection } from '../types/finance';

interface SidebarProps {
  activeSection: NavSection;
  onSelectSection: (section: NavSection) => void;
  isDemoMode: boolean;
  workspaceMode?: 'demo' | 'cloud' | 'local_blank';
  hasSavedLocalWorkspace?: boolean;
  savedLocalBusinessName?: string;
  onResumeLocalWorkspace?: () => void;
  onExploreDemo: () => void;
  savedBusinesses: BusinessSettings[];
  activeBusinessId: string;
  onSelectSavedBusiness: (businessId: string) => void;
  onCreateNewBusiness: () => void;
  onGoToLanding?: () => void;
  isAuthenticated: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const NAV_ITEMS: Array<{ id: NavSection; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'transactions', label: 'Transactions & Recon', icon: ArrowLeftRight },
  { id: 'analyst', label: 'AI Analyst', icon: Bot },
  { id: 'cashflow', label: 'Cash Flow & Ageing', icon: BarChart3 },
  { id: 'scenarios', label: 'Scenarios', icon: FlaskConical },
  { id: 'reports', label: 'Reports', icon: FileSpreadsheet },
  { id: 'settings', label: 'Business Settings', icon: Settings },
];

export function Sidebar({
  activeSection,
  onSelectSection,
  isDemoMode,
  workspaceMode,
  hasSavedLocalWorkspace,
  savedLocalBusinessName,
  onResumeLocalWorkspace,
  onExploreDemo,
  savedBusinesses,
  activeBusinessId,
  onSelectSavedBusiness,
  onCreateNewBusiness,
  onGoToLanding,
  isAuthenticated,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const navContent = (
    <div className="flex flex-col h-full bg-[#0C1F38] text-slate-100 w-72 max-w-[85vw] lg:w-64 shrink-0 border-r border-slate-900/30">
      {/* Brand Identity */}
      <div className="px-4 sm:px-5 py-4 sm:py-5 border-b border-white/10 flex items-center justify-between gap-2">
        {onGoToLanding ? (
          <button
            type="button"
            onClick={() => {
              onGoToLanding();
              onCloseMobile();
            }}
            aria-label="Return to CashLens AI home page"
            className="flex items-center gap-2.5 min-w-0 text-left group rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-400"
          >
            <div
              aria-hidden="true"
              className="w-8 h-8 rounded-lg bg-emerald-600/20 border border-emerald-400/30 flex items-center justify-center shrink-0"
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
            </div>
            <div className="min-w-0">
              <div className="font-display text-base font-bold tracking-tight text-white leading-tight group-hover:text-emerald-300 transition-colors">
                CashLens AI
              </div>
              <p className="text-[11px] text-slate-300/90 truncate mt-0.5">
                Your business finances, understood.
              </p>
            </div>
          </button>
        ) : (
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              aria-hidden="true"
              className="w-8 h-8 rounded-lg bg-emerald-600/20 border border-emerald-400/30 flex items-center justify-center shrink-0"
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
            </div>
            <div className="min-w-0">
              <div className="font-display text-base font-bold tracking-tight text-white leading-tight">
                CashLens AI
              </div>
              <p className="text-[11px] text-slate-300/90 truncate mt-0.5">
                Your business finances, understood.
              </p>
            </div>
          </div>
        )}
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation"
          className="lg:hidden min-h-[44px] min-w-[44px] inline-flex items-center justify-center text-slate-300 hover:text-white rounded-lg hover:bg-white/10 shrink-0"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Primary Navigation */}
      <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto overscroll-contain" aria-label="Main navigation">
        <div className="px-3 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
          Financial Workspace
        </div>
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelectSection(item.id);
                onCloseMobile();
              }}
              aria-current={active ? 'page' : undefined}
              className={`w-full flex items-center gap-3 px-3 py-2.5 min-h-[44px] lg:min-h-0 text-[13px] font-medium rounded-lg transition-colors whitespace-nowrap ${
                active
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'text-slate-300 hover:bg-white/[0.07] hover:text-white'
              }`}
            >
              <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-white' : 'text-slate-400'}`} />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Workspace Switcher & Mode Controls */}
      <div className="p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] lg:pb-4 border-t border-white/10 space-y-3 bg-[#09192E]/60">
        {isAuthenticated && savedBusinesses.length > 0 && (
          <div className="space-y-1.5">
            <label
              htmlFor="workspace-switcher"
              className="block text-[11px] font-medium text-slate-300"
            >
              Active Workspace
            </label>
            <select
              id="workspace-switcher"
              value={isDemoMode ? '__demo__' : activeBusinessId}
              onChange={(e) => {
                if (e.target.value === '__demo__') {
                  onExploreDemo();
                } else {
                  onSelectSavedBusiness(e.target.value);
                }
              }}
              className="w-full px-2.5 py-2 text-xs bg-[#0F294A] border border-white/15 rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="__demo__">Demo: Zaria Wholesale Ltd.</option>
              {savedBusinesses.map((biz) => (
                <option key={biz.id} value={biz.id}>
                  {biz.name}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="space-y-2">
          {hasSavedLocalWorkspace && onResumeLocalWorkspace && (
            <button
              type="button"
              onClick={() => {
                onResumeLocalWorkspace();
                onCloseMobile();
              }}
              className={`w-full px-3 py-2 text-xs font-medium rounded-lg border transition-colors text-left truncate ${
                workspaceMode === 'local_blank'
                  ? 'bg-amber-500/20 border-amber-400/50 text-amber-100'
                  : 'border-amber-400/30 text-amber-100 hover:bg-amber-500/10'
              }`}
              title={savedLocalBusinessName || 'Local Browser Workspace'}
            >
              {workspaceMode === 'local_blank'
                ? `Local: ${savedLocalBusinessName || 'Workspace'}`
                : `Resume Local: ${savedLocalBusinessName || 'Workspace'}`}
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              onExploreDemo();
              onCloseMobile();
            }}
            className={`w-full px-3 py-2 min-h-[44px] lg:min-h-0 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
              isDemoMode
                ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-100'
                : 'border-white/15 text-slate-200 hover:bg-white/10'
            }`}
          >
            {isDemoMode ? 'Viewing Demo Dataset' : 'Explore Demo Business'}
          </button>

          <button
            type="button"
            onClick={() => {
              onCreateNewBusiness();
              onCloseMobile();
            }}
            className="w-full flex items-center justify-center gap-1.5 px-3 py-2 min-h-[44px] lg:min-h-0 text-xs font-medium rounded-lg bg-white/[0.06] hover:bg-white/12 text-slate-200 border border-white/10 transition-colors whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New SME Workspace</span>
          </button>

          {onGoToLanding && (
            <button
              type="button"
              onClick={() => {
                onGoToLanding();
                onCloseMobile();
              }}
              className="w-full px-3 py-2 min-h-[44px] lg:min-h-0 lg:py-1.5 text-[11px] font-medium text-slate-300 hover:text-white hover:underline text-center transition-colors"
            >
              Back to Home Page
            </button>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block h-[100dvh] sticky top-0 z-20">{navContent}</aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px]"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="relative z-10 h-[100dvh]">{navContent}</div>
        </div>
      )}
    </>
  );
}
