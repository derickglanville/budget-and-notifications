import React, { useEffect, useId, useRef, useState } from 'react';
import { Maximize2, Minimize2, X } from 'lucide-react';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  size?: 'md' | 'lg' | 'xl' | 'full';
  allowPopout?: boolean;
  closeOnBackdrop?: boolean;
  headerActions?: React.ReactNode;
  children: React.ReactNode;
}

export const Modal: React.FC<ModalProps> = ({
  open,
  onClose,
  title,
  subtitle,
  size = 'xl',
  allowPopout = false,
  closeOnBackdrop = false,
  headerActions,
  children,
}) => {
  const [poppedOut, setPoppedOut] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const launcherRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const titleId = useId();

  // Only manage focus & body scroll on open/close transitions — never on parent re-renders
  // (inline onClose callbacks change identity on every keystroke inside child forms).
  useEffect(() => {
    if (!open) return;
    launcherRef.current = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const openDialogs = document.querySelectorAll('[data-modal-dialog="true"]');
      if (openDialogs.length > 0 && openDialogs[openDialogs.length - 1] !== dialogRef.current) {
        return;
      }
      e.stopPropagation();
      onCloseRef.current();
    };
    window.addEventListener('keydown', onKeyDown);

    const focusTimer = window.setTimeout(() => {
      const dialogEl = dialogRef.current;
      if (!dialogEl) return;
      if (dialogEl.contains(document.activeElement)) return;
      dialogEl.focus();
    }, 0);

    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKeyDown);
      const remainingDialogs = document.querySelectorAll('[data-modal-dialog="true"]').length;
      if (remainingDialogs <= 1) {
        document.body.style.overflow = prevOverflow === 'hidden' ? '' : prevOverflow;
      }
      if (launcherRef.current && launcherRef.current.isConnected) {
        launcherRef.current.focus?.();
      }
    };
  }, [open]);

  if (!open) return null;

  const widthClass = poppedOut
    ? 'w-[98vw] max-w-[98vw] h-[95vh]'
    : size === 'md'
    ? 'w-full max-w-2xl max-h-[90vh]'
    : size === 'lg'
    ? 'w-full max-w-4xl max-h-[92vh]'
    : size === 'full'
    ? 'w-[96vw] max-w-[1440px] h-[92vh]'
    : 'w-full max-w-6xl max-h-[92vh]';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-2 sm:p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={(e) => {
        if (closeOnBackdrop && e.target === e.currentTarget) onCloseRef.current();
      }}
    >
      <div
        ref={dialogRef}
        data-modal-dialog="true"
        tabIndex={-1}
        className={`${widthClass} flex flex-col overflow-hidden rounded-2xl border border-[#e3dfd4] bg-[#faf8f4] text-[#1a1917] shadow-2xl outline-none dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e3dfd4] bg-[#efece4] px-4 py-3 dark:border-slate-800 dark:bg-slate-950/70">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="truncate text-base font-bold tracking-tight text-[#1a1917] sm:text-lg dark:text-slate-100">
              {title}
            </h2>
            {subtitle && (
              <p className="truncate text-xs text-[#6b675e] dark:text-slate-400">{subtitle}</p>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {headerActions}
            {allowPopout && (
              <button
                type="button"
                onClick={() => setPoppedOut((p) => !p)}
                className="touch-target inline-flex items-center justify-center rounded-full border border-[#dcd8ce] bg-[#faf8f4] p-2 text-[#4a463f] hover:bg-[#e9e5dc] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                title={poppedOut ? 'Restore dialog size' : 'Expand full viewport'}
                aria-label={poppedOut ? 'Restore dialog size' : 'Expand full viewport'}
              >
                {poppedOut ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="touch-target inline-flex items-center justify-center rounded-full border border-[#dcd8ce] bg-[#faf8f4] p-2 text-[#4a463f] hover:bg-rose-50 hover:text-[#b91c1c] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-rose-950/40 dark:hover:text-rose-300"
              aria-label="Close dialog"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
        <div className="grid-scroll flex-1 overflow-y-auto p-3 sm:p-5">{children}</div>
      </div>
    </div>
  );
};
