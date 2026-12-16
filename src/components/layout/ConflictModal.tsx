import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { useApp } from '../../context/AppContext.tsx';
import { formatDateTimeNY } from '../../utils/dates.ts';
import { Modal } from './Modal.tsx';

export const ConflictModal: React.FC = () => {
  const { conflict, resolveConflict } = useApp();

  return (
    <Modal
      open={Boolean(conflict)}
      onClose={() => resolveConflict('keep-server')}
      title="Sync Conflict Detected"
      subtitle="Server snapshot is newer than your local snapshot. Choose how to proceed."
      size="md"
    >
      {conflict && (
        <div className="space-y-4">
          <div className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
            <div>
              <p className="font-semibold">
                {conflict.type === 'month' ? `Monthly Bills (${conflict.month})` : 'Client Workspace'} has a newer
                server save.
              </p>
              <p className="mt-1 text-xs">
                Never replacing newer server data automatically. Review timestamps before committing.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-[#e3dfd4] p-3 dark:border-slate-700">
              <div className="text-xs font-semibold uppercase tracking-wide text-[#6b675e]">Server Version</div>
              <div className="mt-1 text-sm font-medium">{formatDateTimeNY(conflict.serverUpdatedAt)}</div>
            </div>
            <div className="rounded-xl border border-[#e3dfd4] p-3 dark:border-slate-700">
              <div className="text-xs font-semibold uppercase tracking-wide text-[#6b675e]">Your Local Edit</div>
              <div className="mt-1 text-sm font-medium">{formatDateTimeNY(conflict.localUpdatedAt)}</div>
            </div>
          </div>

          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => resolveConflict('keep-server')}
              className="touch-target rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-4 py-2 text-sm font-semibold hover:bg-[#edeae2] dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
            >
              Load Newer Server Data
            </button>
            <button
              type="button"
              onClick={() => resolveConflict('overwrite-server')}
              className="touch-target rounded-xl bg-amber-600 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-500"
            >
              Keep My Edits &amp; Overwrite Server
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
};
