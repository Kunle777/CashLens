import { useEffect, type ReactNode } from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';

interface PageHeaderProps {
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

export function PageHeader({
  title,
  subtitle,
  icon,
  actions,
  className = '',
}: PageHeaderProps) {
  return (
    <div
      className={`bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 sm:gap-4 ${className}`}
    >
      <div className="space-y-1 min-w-0">
        <div className="flex items-center gap-2 text-sm sm:text-base font-semibold text-[#0F1E36]">
          {icon && <span className="shrink-0">{icon}</span>}
          <span className="truncate">{title}</span>
        </div>
        {subtitle && (
          <p className="text-xs text-slate-600 leading-relaxed max-w-2xl">{subtitle}</p>
        )}
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2 shrink-0 self-start sm:self-center w-full sm:w-auto">
          {actions}
        </div>
      )}
    </div>
  );
}

interface ResponsiveModalShellProps {
  title: string;
  subtitle?: ReactNode;
  icon?: ReactNode;
  onClose: () => void;
  closeLabel?: string;
  closeDisabled?: boolean;
  maxWidthClass?: string;
  ariaLabel?: string;
  footer?: ReactNode;
  children: ReactNode;
  bodyClassName?: string;
}

export function ResponsiveModalShell({
  title,
  subtitle,
  icon,
  onClose,
  closeLabel = 'Close dialog',
  closeDisabled = false,
  maxWidthClass = 'max-w-lg',
  ariaLabel,
  footer,
  children,
  bodyClassName = 'p-4 sm:p-5',
}: ResponsiveModalShellProps) {
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !closeDisabled) {
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, closeDisabled]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/55 backdrop-blur-[1px] sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel || title}
    >
      <div
        className={`bg-white border border-slate-200 w-full ${maxWidthClass} rounded-t-2xl sm:rounded-xl max-h-[92dvh] flex flex-col overflow-hidden shadow-xl`}
      >
        <div className="px-4 sm:px-5 py-3.5 sm:py-4 border-b border-slate-200/80 flex items-center justify-between gap-3 shrink-0 bg-white">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              {icon && <span className="shrink-0">{icon}</span>}
              <h2 className="text-base font-semibold text-[#0F1E36] truncate">{title}</h2>
            </div>
            {subtitle && (
              <div className="text-[11px] text-slate-500 mt-0.5 break-words">{subtitle}</div>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={closeDisabled}
            aria-label={closeLabel}
            className="min-h-[44px] min-w-[44px] sm:min-h-[32px] sm:min-w-[32px] inline-flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg shrink-0 disabled:opacity-50"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className={`flex-1 min-h-0 overflow-y-auto overscroll-contain ${bodyClassName}`}>
          {children}
        </div>

        {footer && (
          <div className="px-4 sm:px-5 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:pb-3 border-t border-slate-200/80 bg-slate-50/90 shrink-0">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  className = '',
}: EmptyStateProps) {
  return (
    <div
      className={`bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-6 sm:p-10 text-center space-y-3 ${className}`}
    >
      {icon && <div className="flex justify-center text-slate-400">{icon}</div>}
      <div className="text-sm font-semibold text-[#0F1E36]">{title}</div>
      <p className="text-xs text-slate-600 max-w-md mx-auto leading-relaxed">{description}</p>
      {action && <div className="pt-1 flex justify-center">{action}</div>}
    </div>
  );
}

interface StatusAlertProps {
  tone: 'error' | 'warning' | 'success' | 'info';
  title?: string;
  children: ReactNode;
  action?: ReactNode;
  className?: string;
}

export function StatusAlert({
  tone,
  title,
  children,
  action,
  className = '',
}: StatusAlertProps) {
  const toneClass =
    tone === 'error'
      ? 'bg-red-50 border-red-200 text-red-800'
      : tone === 'warning'
        ? 'bg-amber-50 border-amber-200 text-amber-900'
        : tone === 'success'
          ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
          : 'bg-slate-50 border-slate-200 text-slate-800';

  const Icon =
    tone === 'success' ? CheckCircle2 : tone === 'info' ? Info : AlertCircle;

  return (
    <div
      role={tone === 'error' ? 'alert' : undefined}
      className={`p-3 rounded-lg border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 ${toneClass} ${className}`}
    >
      <div className="flex items-start gap-2 min-w-0">
        <Icon className="w-4 h-4 shrink-0 mt-0.5" />
        <div className="space-y-0.5 min-w-0 break-words">
          {title && <div className="font-semibold">{title}</div>}
          <div>{children}</div>
        </div>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

interface ConfirmDialogProps {
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary';
  busy?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

export function ConfirmDialog({
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'primary',
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <ResponsiveModalShell
      title={title}
      onClose={onCancel}
      closeDisabled={busy}
      maxWidthClass="max-w-md"
      footer={
        <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="min-h-[44px] sm:min-h-0 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className={`min-h-[44px] sm:min-h-0 px-4 py-2 text-xs font-semibold text-white rounded-lg disabled:opacity-50 ${
              tone === 'danger'
                ? 'bg-red-700 hover:bg-red-800'
                : 'bg-[#0F294A] hover:bg-[#17365E]'
            }`}
          >
            {busy ? 'Working...' : confirmLabel}
          </button>
        </div>
      }
    >
      <p className="text-xs text-slate-700 leading-relaxed">{description}</p>
    </ResponsiveModalShell>
  );
}
