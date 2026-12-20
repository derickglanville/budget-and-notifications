import React from 'react';
import { AlertTriangle, RotateCcw, Trash2 } from 'lucide-react';
import { Modal } from './Modal.tsx';

export interface ConfirmSummaryItem {
  label: string;
  value: React.ReactNode;
}

interface ConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
  title: string;
  subtitle?: string;
  message: React.ReactNode;
  warningNote?: React.ReactNode;
  summaryItems?: ConfirmSummaryItem[];
  confirmLabel?: string;
  tone?: 'danger' | 'warning';
  busy?: boolean;
}

/**
 * Standardized in-app confirmation modal for deletions and destructive actions.
 * Avoids browser window.confirm() which can be suppressed on iOS/iPadOS PWAs.
 */
export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  open,
  onClose,
  onConfirm,
  title,
  subtitle,
  message,
  warningNote,
  summaryItems = [],
  confirmLabel = 'Delete Record',
  tone = 'danger',
  busy = false,
}) => {
  const isWarning = tone === 'warning';
  const gridColsClass =
    summaryItems.length >= 3
      ? 'grid-cols-1 sm:grid-cols-3'
      : summaryItems.length === 2
      ? 'grid-cols-2'
      : 'grid-cols-1';

  return (
    <Modal open={open} onClose={onClose} title={title} subtitle={subtitle} size="md">
      <div className="space-y-4">
        <div
          className={`flex items-start gap-3 rounded-xl border p-3.5 text-xs ${
            isWarning
              ? 'border-amber-500/35 bg-amber-500/10 text-amber-950 dark:text-amber-100'
              : 'border-rose-500/35 bg-rose-500/10 text-rose-950 dark:text-rose-100'
          }`}
        >
          <AlertTriangle
            className={`mt-0.5 h-5 w-5 shrink-0 ${
              isWarning ? 'text-amber-600 dark:text-amber-400' : 'text-rose-600 dark:text-rose-400'
            }`}
          />
          <div className="space-y-1 leading-relaxed">
            <div>{message}</div>
            {warningNote && <div className="text-[11px] opacity-90">{warningNote}</div>}
          </div>
        </div>

        {summaryItems.length > 0 && (
          <div
            className={`grid gap-2 rounded-xl border border-[#e3dfd4] bg-[#efece4] p-3 text-xs tabular-nums dark:border-slate-800 dark:bg-slate-800/50 ${gridColsClass}`}
          >
            {summaryItems.map((item, idx) => (
              <div key={idx}>
                <div className="text-[10.5px] text-[#6b675e] dark:text-slate-400">{item.label}</div>
                <div className="truncate font-bold">{item.value}</div>
              </div>
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="touch-target rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-4 py-2 text-xs font-semibold hover:bg-[#efece4] disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className={`touch-target inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white disabled:opacity-50 ${
              isWarning ? 'bg-amber-600 hover:bg-amber-500' : 'bg-rose-600 hover:bg-rose-500'
            }`}
          >
            {isWarning ? <RotateCcw className="h-3.5 w-3.5" /> : <Trash2 className="h-3.5 w-3.5" />}
            {confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  );
};
