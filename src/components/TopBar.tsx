import { useState, useRef, useEffect } from 'react';
import { Bell, Calendar, ChevronDown, LogOut, Menu, User as UserIcon } from 'lucide-react';
import type { User } from 'firebase/auth';
import { BUSINESS_TYPE_TEMPLATES, REPORTING_PERIOD_OPTIONS } from '../data/businessTemplates';
import { isLocalPreviewBusinessId } from '../data/demoBusiness';
import { GoogleMark } from './GoogleMark';
import type {
  BusinessSettings,
  FinancialAlert,
  NavSection,
  ReportingPeriod,
} from '../types/finance';

interface TopBarProps {
  settings: BusinessSettings;
  workspaceMode?: 'demo' | 'cloud' | 'local_blank';
  period: ReportingPeriod;
  onChangePeriod: (period: ReportingPeriod) => void;
  alerts: FinancialAlert[];
  onNavigate: (section: NavSection) => void;
  user: User | null;
  authLoading: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
  onOpenMobileNav: () => void;
  onExploreDemo: () => void;
}

export function TopBar({
  settings,
  workspaceMode,
  period,
  onChangePeriod,
  alerts,
  onNavigate,
  user,
  authLoading,
  onSignIn,
  onSignOut,
  onOpenMobileNav,
  onExploreDemo,
}: TopBarProps) {
  const [notifOpen, setNotifOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const notifRef = useRef<HTMLDivElement>(null);
  const profileRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleOutside(e: MouseEvent) {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
      if (profileRef.current && !profileRef.current.contains(e.target as Node)) {
        setProfileOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const businessTypeLabel =
    BUSINESS_TYPE_TEMPLATES[settings.businessType]?.shortLabel || 'SME Business';

  return (
    <header className="sticky top-0 z-10 bg-white/95 backdrop-blur-sm border-b border-slate-200/90 px-3 sm:px-6 lg:px-8 min-h-16 py-2 sm:py-0 flex items-center justify-between gap-2 sm:gap-3">
      <div className="flex items-center gap-2 sm:gap-3 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileNav}
          aria-label="Open navigation menu"
          className="lg:hidden min-h-[44px] min-w-[44px] inline-flex items-center justify-center -ml-1.5 text-slate-600 hover:text-slate-900 rounded-lg hover:bg-slate-100 shrink-0"
        >
          <Menu className="w-5 h-5" />
        </button>

        <div className="min-w-0">
          <div className="flex items-center gap-2 text-sm sm:text-base font-display font-bold text-[#0F1E36] truncate">
            <span className="truncate">{settings.name}</span>
          </div>
          <div className="flex items-center gap-1 sm:gap-1.5 text-[11px] sm:text-xs text-slate-500 truncate">
            <span className="hidden sm:inline truncate">{businessTypeLabel}</span>
            <span className="hidden sm:inline" aria-hidden="true">
              ·
            </span>
            <span className="shrink-0">{settings.currency}</span>
            {settings.isDemo || workspaceMode === 'demo' ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-amber-700 font-medium whitespace-nowrap">
                  <span className="sm:hidden">Demo</span>
                  <span className="hidden sm:inline">Demo Data (Fictional)</span>
                </span>
              </>
            ) : workspaceMode === 'local_blank' || isLocalPreviewBusinessId(settings.id) ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-amber-800 font-medium whitespace-nowrap">
                  <span className="sm:hidden">Local Only</span>
                  <span className="hidden sm:inline">Local Browser Only (Not Backed Up)</span>
                </span>
              </>
            ) : settings.id ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-emerald-700 font-medium whitespace-nowrap">
                  <span className="sm:hidden">Cloud</span>
                  <span className="hidden sm:inline">Cloud Backed Up</span>
                </span>
              </>
            ) : null}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
        {/* Reporting Period Selector (accessible across desktop & mobile) */}
        <div className="flex items-center gap-1.5">
          <label
            htmlFor="period-select"
            className="hidden md:inline-flex items-center gap-1 text-xs font-medium text-slate-500 whitespace-nowrap"
          >
            <Calendar className="w-3.5 h-3.5 text-slate-400" />
            <span>Period</span>
          </label>
          <select
            id="period-select"
            aria-label="Reporting period"
            value={period}
            onChange={(e) => onChangePeriod(e.target.value as ReportingPeriod)}
            className="min-h-[44px] sm:min-h-0 px-2 sm:px-3 py-1.5 text-xs font-medium bg-[#F7F8F6] border border-slate-200 rounded-lg text-[#0F1E36] focus:outline-none focus:ring-2 focus:ring-emerald-600 max-w-[116px] sm:max-w-none"
          >
            {REPORTING_PERIOD_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        {/* Financial Alerts Notification Popover */}
        <div className="relative" ref={notifRef}>
          <button
            type="button"
            onClick={() => setNotifOpen((prev) => !prev)}
            aria-label={`Financial notifications (${alerts.length})`}
            className="relative min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center p-2 text-slate-600 hover:text-[#0F1E36] hover:bg-slate-100 rounded-lg border border-slate-200 bg-white transition-colors"
          >
            <Bell className="w-4 h-4" />
            {alerts.length > 0 && (
              <span className="absolute -top-1 -right-1 min-w-4 h-4 px-1 bg-amber-600 text-white text-[10px] font-semibold rounded-full flex items-center justify-center tabular-nums">
                {alerts.length}
              </span>
            )}
          </button>

          {notifOpen && (
            <div className="fixed inset-x-3 top-[4.25rem] sm:inset-auto sm:absolute sm:right-0 sm:top-full sm:mt-2 sm:w-96 bg-white border border-slate-200 rounded-xl shadow-lg p-3.5 z-30">
              <div className="flex items-center justify-between pb-2.5 mb-2 border-b border-slate-100">
                <span className="text-xs font-semibold text-[#0F1E36]">
                  Financial Alerts ({alerts.length})
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setNotifOpen(false);
                    onNavigate('cashflow');
                  }}
                  className="text-xs font-medium text-emerald-700 hover:underline whitespace-nowrap"
                >
                  Inspect Cash Flow
                </button>
              </div>
              {alerts.length === 0 ? (
                <p className="text-xs text-slate-500 py-4 text-center">
                  No urgent cash-flow alerts for this period.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
                  {alerts.map((alert) => (
                    <button
                      key={alert.id}
                      type="button"
                      onClick={() => {
                        setNotifOpen(false);
                        onNavigate(alert.targetSection);
                      }}
                      className="w-full text-left py-2.5 px-2 hover:bg-slate-50 rounded-md transition-colors"
                    >
                      <div className="text-xs font-semibold text-[#0F1E36]">
                        <span
                          className={
                            alert.severity === 'critical'
                              ? 'text-red-700'
                              : alert.severity === 'warning'
                                ? 'text-amber-700'
                                : 'text-slate-600'
                          }
                        >
                          {alert.severity === 'critical'
                            ? 'Action Required: '
                            : alert.severity === 'warning'
                              ? 'Watch: '
                              : 'Notice: '}
                        </span>
                        {alert.title}
                      </div>
                      <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">{alert.detail}</p>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* User Profile / Auth */}
        <div className="relative" ref={profileRef}>
          {user ? (
            <button
              type="button"
              onClick={() => setProfileOpen((prev) => !prev)}
              aria-label="Account menu"
              className="flex items-center gap-1.5 sm:gap-2 min-h-[44px] sm:min-h-0 px-2.5 py-1.5 text-xs font-medium text-[#0F1E36] bg-[#F7F8F6] hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <UserIcon className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <span className="hidden sm:inline max-w-24 sm:max-w-32 truncate">
                {user.displayName || user.email?.split('@')[0] || 'Account'}
              </span>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            </button>
          ) : (
            <button
              type="button"
              disabled={authLoading}
              onClick={onSignIn}
              aria-label="Continue with Google"
              className="flex items-center gap-1.5 sm:gap-2 min-h-[44px] sm:min-h-0 px-2.5 sm:px-3 py-1.5 text-xs font-semibold text-[#0F1E36] bg-white hover:bg-slate-50 border border-slate-300 rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <GoogleMark className="w-3.5 h-3.5 shrink-0" />
              <span>
                {authLoading ? (
                  'Signing in...'
                ) : (
                  <>
                    <span className="sm:hidden">Sign in</span>
                    <span className="hidden sm:inline">Continue with Google</span>
                  </>
                )}
              </span>
            </button>
          )}

          {profileOpen && user && (
            <div className="absolute right-0 mt-2 w-64 max-w-[calc(100vw-1.5rem)] bg-white border border-slate-200 rounded-xl shadow-lg p-3 z-30 space-y-1">
              <div className="pb-2 border-b border-slate-100">
                <div className="text-xs font-semibold text-[#0F1E36] truncate">
                  {user.displayName || 'Business Owner'}
                </div>
                <div className="text-xs text-slate-500 truncate">{user.email}</div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setProfileOpen(false);
                  onExploreDemo();
                }}
                className="w-full text-left min-h-[44px] sm:min-h-0 px-2.5 py-2 sm:py-1.5 text-xs text-slate-700 hover:bg-slate-50 rounded-md"
              >
                Explore Demo Business
              </button>
              <button
                type="button"
                onClick={() => {
                  setProfileOpen(false);
                  onNavigate('settings');
                }}
                className="w-full text-left min-h-[44px] sm:min-h-0 px-2.5 py-2 sm:py-1.5 text-xs text-slate-700 hover:bg-slate-50 rounded-md"
              >
                Business Settings
              </button>
              <button
                type="button"
                onClick={() => {
                  setProfileOpen(false);
                  onSignOut();
                }}
                className="w-full flex items-center gap-2 min-h-[44px] sm:min-h-0 px-2.5 py-2 sm:py-1.5 text-xs text-red-700 hover:bg-red-50 rounded-md"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sign Out</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
