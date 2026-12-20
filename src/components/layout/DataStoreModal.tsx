import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Database,
  Download,
  History,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { useApp } from '../../context/AppContext.tsx';
import {
  createBackup,
  exportAdminTransfer,
  fetchAdminArchives,
  fetchBackups,
  importAdminTransfer,
  restoreBackup,
} from '../../services/api.ts';
import type { BillAuditEntry } from '../../types/index.ts';
import { formatDateTimeNY } from '../../utils/dates.ts';
import { checkStorageEstimate } from '../../utils/idb.ts';
import { CloudAuthPanel } from './CloudAuthPanel.tsx';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { Modal } from './Modal.tsx';
import { SqliteExplorerPanel } from './SqliteExplorerPanel.tsx';

export type DataStoreTab = 'status' | 'cloud' | 'transfer' | 'backups' | 'audit' | 'sqlite';

interface DataStoreModalProps {
  open: boolean;
  onClose: () => void;
  initialTab?: DataStoreTab;
}

export const DataStoreModal: React.FC<DataStoreModalProps> = ({ open, onClose, initialTab = 'status' }) => {
  const { diagnostics, syncLatest, currentUser, pushToast, syncing } = useApp();
  const [tab, setTab] = useState<DataStoreTab>(initialTab);
  const [backups, setBackups] = useState<any[]>([]);
  const [auditLog, setAuditLog] = useState<BillAuditEntry[]>([]);
  const [storageInfo, setStorageInfo] = useState<{ usageMB: number; quotaMB: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingRestoreBackup, setPendingRestoreBackup] = useState<any | null>(null);

  // Import preview state
  const [importPreview, setImportPreview] = useState<{
    transfer: any;
    fileName: string;
    monthCount: number;
    billCount: number;
    sourceSaveTime: string;
    exportTime: string;
  } | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  const loadTabData = async () => {
    try {
      const [bRes, aRes, sEst] = await Promise.all([
        fetchBackups().catch(() => ({ backups: [] })),
        fetchAdminArchives<BillAuditEntry>('billAuditLog', 150).catch(() => ({ items: [] })),
        checkStorageEstimate(),
      ]);
      setBackups(bRes.backups || []);
      setAuditLog(aRes.items || []);
      setStorageInfo(sEst);
    } catch {
      // handled gracefully
    }
  };

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      loadTabData();
    }
  }, [open, initialTab]);

  const handleSaveBackup = async () => {
    setBusy(true);
    try {
      const res = await createBackup('manual');
      pushToast({ tone: 'success', title: 'Backup saved', detail: `Snapshot ${res.backup.id} stored securely.` });
      await loadTabData();
    } catch (err) {
      pushToast({ tone: 'error', title: 'Backup failed', detail: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleExportAdminJson = async () => {
    setBusy(true);
    try {
      const transfer = await exportAdminTransfer();
      const blob = new Blob([JSON.stringify(transfer, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `admin-transfer-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      pushToast({
        tone: 'success',
        title: 'Exported Admin JSON transfer',
        detail: `${Object.keys(transfer.state.monthlyBudgets || {}).length} months included.`,
      });
    } catch (err) {
      pushToast({ tone: 'error', title: 'Export failed', detail: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleChooseImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportError(null);
    setImportPreview(null);
    try {
      if (!file.name.toLowerCase().endsWith('.json')) {
        throw new Error('Invalid file extension. Please select a .json Admin transfer file.');
      }
      const text = await file.text();
      const parsed = JSON.parse(text);
      const mbMap = parsed?.state?.monthlyBudgets || parsed?.clients?.admin?.hydrated_state?.monthlyBudgets;
      if (!mbMap || typeof mbMap !== 'object') {
        throw new Error('Schema validation failed: missing state.monthlyBudgets object.');
      }
      const normalizedTransfer = parsed.state?.monthlyBudgets
        ? parsed
        : { format: 'imported-v1', schemaVersion: 1, state: { ...parsed.clients.admin.hydrated_state } };

      const monthKeys = Object.keys(normalizedTransfer.state.monthlyBudgets);
      const billCount = monthKeys.reduce(
        (s, ym) => s + (normalizedTransfer.state.monthlyBudgets[ym]?.bills?.length || 0),
        0
      );

      setImportPreview({
        transfer: normalizedTransfer,
        fileName: file.name,
        monthCount: monthKeys.length,
        billCount,
        sourceSaveTime: parsed.sourceSaveTime || parsed.exportedAt || 'Unknown',
        exportTime: parsed.exportTime || parsed.exportedAt || 'Unknown',
      });
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Failed to parse JSON file.');
    }
  };

  const handleConfirmImport = async () => {
    if (!importPreview) return;
    setBusy(true);
    try {
      const res = await importAdminTransfer(importPreview.transfer, currentUser);
      pushToast({
        tone: 'success',
        title: 'Admin JSON imported',
        detail: `Imported ${res.monthCount} months (${res.billCount} bills). Auto-rollback backup: ${res.rollbackBackupId}`,
      });
      setImportPreview(null);
      await syncLatest();
      await loadTabData();
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Import failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleRestoreBackup = async (backupId: string) => {
    setBusy(true);
    try {
      await restoreBackup(backupId);
      setPendingRestoreBackup(null);
      pushToast({ tone: 'success', title: 'Backup restored', detail: `Restored ${backupId}.` });
      await syncLatest();
      await loadTabData();
    } catch (err) {
      pushToast({ tone: 'error', title: 'Restore failed', detail: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Data Store, Sync Diagnostics & Backups"
      subtitle="Authoritative server sync, versioned mobile JSON transfer, audit log, SQLite query, and recoverable snapshots"
      size={tab === 'sqlite' ? 'xl' : 'lg'}
      allowPopout={tab === 'sqlite'}
    >
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2 border-b border-[#e3dfd4] pb-3 dark:border-slate-800">
          {[
            { id: 'status', label: 'Sync & Diagnostics' },
            { id: 'cloud', label: 'Cloud / Firebase' },
            { id: 'transfer', label: 'Mobile JSON Transfer' },
            { id: 'backups', label: `Backups (${backups.length})` },
            { id: 'audit', label: `Bill Audit (${auditLog.length})` },
            { id: 'sqlite', label: 'SQLite Query' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id as any)}
              className={`touch-target rounded-lg px-3.5 py-2 text-sm font-medium transition ${
                tab === t.id
                  ? 'bg-[#1f7a4c] text-white'
                  : 'bg-[#edeae2] text-[#4a463f] hover:bg-[#e3dfd4] dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {tab === 'cloud' && <CloudAuthPanel />}

        {tab === 'sqlite' && <SqliteExplorerPanel />}

        {tab === 'status' && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-[#e3dfd4] bg-[#efece4] p-3.5 dark:border-slate-800 dark:bg-slate-800/50">
                <div className="text-xs font-semibold uppercase tracking-wide text-[#6b675e]">Current Data Source</div>
                <div className="mt-1 flex items-center gap-2 text-base font-bold">
                  {diagnostics.source === 'server' ? (
                    <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                  ) : (
                    <AlertCircle className="h-5 w-5 text-amber-600" />
                  )}
                  <span className="capitalize">{diagnostics.source.replace('-', ' ')}</span>
                </div>
                {diagnostics.syncError && (
                  <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">{diagnostics.syncError}</p>
                )}
              </div>

              <div className="rounded-xl border border-[#e3dfd4] bg-[#efece4] p-3.5 dark:border-slate-800 dark:bg-slate-800/50">
                <div className="text-xs font-semibold uppercase tracking-wide text-[#6b675e]">Versions &amp; Helper</div>
                <div className="mt-1 text-sm">
                  App: <strong>v{diagnostics.appVersion}</strong> · Build: <strong>{diagnostics.siteBuildVersion}</strong>
                </div>
                <div className="mt-1 text-xs text-[#5c5953] dark:text-slate-400">
                  Home Helper: {diagnostics.helperAvailable ? 'Connected (Local/LAN)' : 'Unavailable (Offline Mode)'}
                </div>
              </div>
            </div>

            <dl className="grid grid-cols-1 gap-2 rounded-xl border border-[#e3dfd4] p-4 text-sm sm:grid-cols-2 dark:border-slate-800">
              <div>
                <dt className="text-xs text-[#6b675e]">Server Save Time</dt>
                <dd className="font-medium">{formatDateTimeNY(diagnostics.serverSaveTime)}</dd>
              </div>
              <div>
                <dt className="text-xs text-[#6b675e]">Last Successful Refresh</dt>
                <dd className="font-medium">{formatDateTimeNY(diagnostics.lastSuccessfulRefresh)}</dd>
              </div>
              <div>
                <dt className="text-xs text-[#6b675e]">Current Local Edit Time</dt>
                <dd className="font-medium">{formatDateTimeNY(diagnostics.localEditTime)}</dd>
              </div>
              <div>
                <dt className="text-xs text-[#6b675e]">Archive Manifest Version</dt>
                <dd className="truncate font-mono text-xs">{diagnostics.archiveManifestVersion || '—'}</dd>
              </div>
              <div>
                <dt className="text-xs text-[#6b675e]">Queued Offline Edits</dt>
                <dd className="font-medium">{diagnostics.pendingLocalEdits}</dd>
              </div>
              <div>
                <dt className="text-xs text-[#6b675e]">Browser IndexedDB Usage</dt>
                <dd className="font-medium">
                  {storageInfo ? `${storageInfo.usageMB} MB / ${storageInfo.quotaMB} MB` : 'Available'}
                </dd>
              </div>
            </dl>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={syncing}
                onClick={() => syncLatest()}
                className="touch-target inline-flex items-center gap-2 rounded-xl bg-[#1f7a4c] px-4 py-2 text-sm font-semibold text-white hover:bg-[#17613b] disabled:opacity-50"
              >
                <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`} />
                Pull Latest From Server
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleSaveBackup}
                className="touch-target inline-flex items-center gap-2 rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-4 py-2 text-sm font-semibold hover:bg-[#edeae2] dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
              >
                <Database className="h-4 w-4" />
                Save Backup JSON
              </button>
            </div>
          </div>
        )}

        {tab === 'transfer' && (
          <div className="space-y-4">
            <div className="rounded-xl border border-[#e3dfd4] p-4 dark:border-slate-800">
              <h3 className="font-semibold">Export Admin JSON for Mobile / Backup</h3>
              <p className="mt-1 text-xs text-[#5c5953] dark:text-slate-400">
                Includes schemaVersion, source save timestamp, and all monthly budgets. Safe against mobile quota issues.
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={handleExportAdminJson}
                className="touch-target mt-3 inline-flex items-center gap-2 rounded-xl bg-[#1f7a4c] px-4 py-2 text-sm font-semibold text-white hover:bg-[#17613b]"
              >
                <Download className="h-4 w-4" />
                Export Admin JSON
              </button>
            </div>

            <div className="rounded-xl border border-[#e3dfd4] p-4 dark:border-slate-800">
              <h3 className="font-semibold">Load &amp; Validate Admin JSON</h3>
              <p className="mt-1 text-xs text-[#5c5953] dark:text-slate-400">
                Previews month/bill counts and timestamps before replacement. Automatically creates a pre-import rollback backup.
              </p>
              <label className="touch-target mt-3 inline-flex cursor-pointer items-center gap-2 rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-4 py-2 text-sm font-semibold hover:bg-[#edeae2] dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700">
                <Upload className="h-4 w-4" />
                Choose Backup / Transfer JSON
                <input type="file" accept=".json,application/json" onChange={handleChooseImportFile} className="hidden" />
              </label>

              {importError && (
                <div className="mt-3 rounded-lg border border-rose-300 bg-rose-50 p-3 text-sm text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200">
                  {importError}
                </div>
              )}

              {importPreview && (
                <div className="mt-3 space-y-2 rounded-xl border border-[#86efac] bg-[#ecfdf5]/80 p-3.5 text-sm dark:border-teal-800 dark:bg-teal-950/30">
                  <div className="font-semibold">Import Preview: {importPreview.fileName}</div>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div>Months: <strong>{importPreview.monthCount}</strong></div>
                    <div>Total Bills: <strong>{importPreview.billCount}</strong></div>
                    <div>Source Save: <strong>{formatDateTimeNY(importPreview.sourceSaveTime)}</strong></div>
                    <div>Export Time: <strong>{formatDateTimeNY(importPreview.exportTime)}</strong></div>
                  </div>
                  <div className="flex gap-2 pt-1">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleConfirmImport}
                      className="touch-target rounded-lg bg-[#1f7a4c] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#17613b]"
                    >
                      Confirm &amp; Import (Creates Auto-Backup)
                    </button>
                    <button
                      type="button"
                      onClick={() => setImportPreview(null)}
                      className="touch-target rounded-lg border border-[#dcd8ce] px-3 py-1.5 text-xs font-medium"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'backups' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <p className="text-xs text-[#5c5953] dark:text-slate-400">
                Server snapshots stored outside public hosting in local <code>backups/</code>.
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={handleSaveBackup}
                className="touch-target rounded-lg bg-[#1f7a4c] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#17613b]"
              >
                + Create Snapshot Now
              </button>
            </div>
            {backups.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[#dcd8ce] p-6 text-center text-sm text-[#6b675e] dark:border-slate-700">
                No backups created yet. Click &ldquo;+ Create Snapshot Now&rdquo; to save a point-in-time recovery file.
              </div>
            ) : (
              <div className="divide-y divide-[#e3dfd4] rounded-xl border border-[#e3dfd4] dark:divide-slate-800 dark:border-slate-800">
                {backups.map((b) => (
                  <div key={b.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                    <div>
                      <div className="font-semibold flex items-center gap-1.5">
                        <ShieldCheck className="h-4 w-4 text-[#1f7a4c]" />
                        {b.id}
                        <span className="rounded bg-[#edeae2] px-1.5 py-0.5 text-[11px] uppercase dark:bg-slate-800">
                          {b.kind}
                        </span>
                      </div>
                      <div className="text-xs text-[#6b675e]">
                        {formatDateTimeNY(b.createdAt)} · {b.summary?.adminMonthCount} months ·{' '}
                        {b.summary?.spendingRowCount} bank rows
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setPendingRestoreBackup(b)}
                      className="touch-target inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Restore
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === 'audit' && (
          <div className="space-y-2">
            <p className="text-xs text-[#5c5953] dark:text-slate-400">
              Latest financial mutations across monthly bills (showing newest first).
            </p>
            <div className="overflow-x-auto rounded-xl border border-[#e3dfd4] dark:border-slate-800">
              <table className="spreadsheet-table text-left text-xs">
                <thead className="bg-[#edeae2] text-[#4a463f] dark:bg-slate-800 dark:text-slate-300">
                  <tr>
                    <th className="p-2.5">When (ET)</th>
                    <th className="p-2.5">Month</th>
                    <th className="p-2.5">Bill</th>
                    <th className="p-2.5">Field</th>
                    <th className="p-2.5">Before → After</th>
                    <th className="p-2.5">Actor</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#e3dfd4] dark:divide-slate-800">
                  {auditLog.slice(0, 60).map((a) => (
                    <tr key={a.id} className="hover:bg-[#efece4] dark:hover:bg-slate-800/40">
                      <td className="whitespace-nowrap p-2.5">{formatDateTimeNY(a.changedAt)}</td>
                      <td className="p-2.5 font-mono">{a.month}</td>
                      <td className="p-2.5 font-medium">{a.billName}</td>
                      <td className="p-2.5">{a.field}</td>
                      <td className="p-2.5">
                        <span className="text-[#6b675e]">{String(a.before ?? '—')}</span> →{' '}
                        <span className="font-semibold text-[#1f7a4c] dark:text-teal-300">{String(a.after ?? '—')}</span>
                      </td>
                      <td className="p-2.5">{a.changedByName || a.changedByEmail}</td>
                    </tr>
                  ))}
                  {auditLog.length === 0 && (
                    <tr>
                      <td colSpan={6} className="p-6 text-center text-[#6b675e]">
                        <History className="mx-auto mb-1 h-5 w-5 opacity-60" />
                        No audit entries recorded yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(pendingRestoreBackup)}
        onClose={() => !busy && setPendingRestoreBackup(null)}
        onConfirm={() => (pendingRestoreBackup ? handleRestoreBackup(pendingRestoreBackup.id) : undefined)}
        title="Confirm Backup Restore"
        subtitle={pendingRestoreBackup ? pendingRestoreBackup.id : undefined}
        tone="warning"
        busy={busy}
        message={
          pendingRestoreBackup ? (
            <>
              Are you sure you want to restore the database state from snapshot{' '}
              <strong>{pendingRestoreBackup.id}</strong>?
            </>
          ) : null
        }
        warningNote="Current unsaved changes and newer mutations will be replaced by this backup."
        summaryItems={
          pendingRestoreBackup
            ? [
                { label: 'Created', value: formatDateTimeNY(pendingRestoreBackup.createdAt) },
                { label: 'Admin Months', value: pendingRestoreBackup.summary?.adminMonthCount ?? '—' },
                { label: 'Bank Rows', value: pendingRestoreBackup.summary?.spendingRowCount ?? '—' },
              ]
            : []
        }
        confirmLabel={busy ? 'Restoring...' : 'Restore Backup'}
      />
    </Modal>
  );
};
