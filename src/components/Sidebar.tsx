import {
  ArrowLeftRight,
  BarChart3,
  Bot,
  FileSpreadsheet,
  FlaskConical,
  LayoutDashboard,
  Settings,
  X,
} from 'lucide-react';
import type { BusinessSettings, NavSection } from '../types/finance';

interface SidebarProps {
  activeSection: NavSection;
  onSelectSection: (section: NavSection) => void;
  isDemoMode: boolean;
  onExploreDemo: () => void;
  savedBusinesses: BusinessSettings[];
  activeBusinessId: string;
  onSelectSavedBusiness: (businessId: string) => void;
  onCreateNewBusiness: () => void;
  isAuthenticated: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const NAV_ITEMS: Array<{ id: NavSection; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'transactions', label: 'Transactions', icon: ArrowLeftRight },
  { id: 'analyst', label: 'AI Analyst', icon: Bot },
  { id: 'cashflow', label: 'Cash Flow', icon: BarChart3 },
  { id: 'scenarios', label: 'Scenarios', icon: FlaskConical },
  { id: 'reports', label: 'Reports', icon: FileSpreadsheet },
  { id: 'settings', label: 'Business Settings', icon: Settings },
];

export function Sidebar({
  activeSection,
  onSelectSection,
  isDemoMode,
  onExploreDemo,
  savedBusinesses,
  activeBusinessId,
  onSelectSavedBusiness,
  onCreateNewBusiness,
  isAuthenticated,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const navContent = (
    <div className="flex flex-col h-full bg-[#0F294A] text-slate-100 w-64 shrink-0">
      <div className="px-5 py-5 border-b border-white/10 flex items-center justify-between">
        <div>
          <div className="font-display text-lg font-bold tracking-tight text-white">
            CashLens AI
          </div>
          <p className="text-xs text-slate-300 mt-0.5">
            Your business finances, understood.
          </p>
        </div>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation"
          className="lg:hidden p-1.5 text-slate-300 hover:text-white rounded-md"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto" aria-label="Main navigation">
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
              className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                active
                  ? 'bg-emerald-600 text-white'
                  : 'text-slate-200 hover:bg-white/10 hover:text-white'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="p-4 border-t border-white/10 space-y-3">
        {isAuthenticated && savedBusinesses.length > 0 && (
          <div className="space-y-1.5">
            <label
              htmlFor="workspace-switcher"
              className="block text-xs font-medium text-slate-300"
            >
              Saved Workspaces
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
              className="w-full px-2.5 py-2 text-xs bg-slate-900/60 border border-white/15 rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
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
          <button
            type="button"
            onClick={() => {
              onExploreDemo();
              onCloseMobile();
            }}
            className={`w-full px-3 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
              isDemoMode
                ? 'bg-white/10 border-emerald-400/50 text-white'
                : 'border-white/20 text-slate-200 hover:bg-white/10'
            }`}
          >
            {isDemoMode ? 'Viewing Demo Business' : 'Explore Demo Business'}
          </button>

          <button
            type="button"
            onClick={() => {
              onCreateNewBusiness();
              onCloseMobile();
            }}
            className="w-full px-3 py-2 text-xs font-medium rounded-lg bg-white/5 hover:bg-white/10 text-slate-200 border border-white/10 transition-colors whitespace-nowrap"
          >
            New SME Workspace
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block h-screen sticky top-0 z-20">{navContent}</aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/50"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="relative z-10 h-full">{navContent}</div>
        </div>
      )}
    </>
  );
}
