import React, { useEffect, useState } from 'react';
import { Copy, Download, Pill } from 'lucide-react';
import { useApp } from '../../context/AppContext.tsx';
import { fetchAdminArchives } from '../../services/api.ts';
import type { HistoryEntry } from '../../types/index.ts';
import { addDaysISO, diffDaysISO, formatDateNY, formatDateTimeNY, getTodayNY } from '../../utils/dates.ts';
import { escapeHTML } from '../../utils/money.ts';
import { Modal } from '../layout/Modal.tsx';

export const MomMedicationModal: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const { clientState, updateClientState, pushToast } = useApp();
  const medData = clientState?.momMedicationRefill;
  const [lastRefill, setLastRefill] = useState(medData?.lastRefillDate || '');
  const [freqDays, setFreqDays] = useState(medData?.frequencyDays || 30);

  useEffect(() => {
    if (medData) {
      setLastRefill(medData.lastRefillDate || '');
      setFreqDays(medData.frequencyDays || 30);
    }
  }, [medData]);

  const nextRefill = lastRefill ? addDaysISO(lastRefill, freqDays) : '';
  const daysLeft = nextRefill ? diffDaysISO(getTodayNY(), nextRefill) : null;

  const handleSave = async () => {
    if (!medData) return;
    await updateClientState((prev) => ({
      ...prev,
      momMedicationRefill: {
        ...prev.momMedicationRefill!,
        lastRefillDate: lastRefill,
        frequencyDays: Number(freqDays) || 30,
        updatedAt: new Date().toISOString(),
      },
    }));
    pushToast({ tone: 'success', title: 'Saved Mom Medication schedule' });
  };

  return (
    <Modal open={open} onClose={onClose} title="Mom Medication & Refill Tracker" size="lg">
      <div className="space-y-4">
        <div className="grid grid-cols-1 gap-3 rounded-xl border border-[#e3dfd4] bg-[#efece4] p-4 sm:grid-cols-3 dark:border-slate-800 dark:bg-slate-800/50">
          <div>
            <label className="mb-1 block text-xs font-semibold">Last Refill Date</label>
            <input
              type="date"
              value={lastRefill}
              onChange={(e) => setLastRefill(e.target.value)}
              className="w-full rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">Cycle (Days)</label>
            <input
              type="number"
              min={1}
              value={freqDays}
              onChange={(e) => setFreqDays(Number(e.target.value))}
              className="w-full rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
          <div className="flex flex-col justify-between">
            <div className="text-xs text-[#6b675e]">
              Next Refill: <strong>{nextRefill ? formatDateNY(nextRefill) : '—'}</strong>
              {daysLeft !== null && (
                <span className={`ml-1 font-semibold ${daysLeft <= 5 ? 'text-rose-600' : 'text-[#1f7a4c]'}`}>
                  ({daysLeft}d)
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={handleSave}
              className="touch-target mt-2 rounded-lg bg-[#1f7a4c] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#17613b]"
            >
              Save Refill Cycle
            </button>
          </div>
        </div>

        <div className="overflow-x-auto rounded-xl border border-[#e3dfd4] dark:border-slate-800">
          <table className="spreadsheet-table text-left text-xs">
            <thead className="bg-[#edeae2] dark:bg-slate-800">
              <tr>
                <th className="p-2.5">Medication</th>
                <th className="p-2.5">Dosage</th>
                <th className="p-2.5">Schedule</th>
                <th className="p-2.5">Time</th>
                <th className="p-2.5">Condition</th>
                <th className="p-2.5">Prescriber</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#e3dfd4] dark:divide-slate-800">
              {(medData?.medications || []).map((m) => (
                <tr key={m.id}>
                  <td className="p-2.5 font-semibold flex items-center gap-1.5">
                    <Pill className="h-3.5 w-3.5 text-rose-500" />
                    {m.medication}
                  </td>
                  <td className="p-2.5">{m.dosage}</td>
                  <td className="p-2.5">{m.frequency}</td>
                  <td className="p-2.5">{m.timeOfDay}</td>
                  <td className="p-2.5">{m.condition}</td>
                  <td className="p-2.5">{m.prescriber}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Modal>
  );
};

export const ReportsModal: React.FC<{
  mode: 'urgency' | 'changes' | null;
  onClose: () => void;
}> = ({ mode, onClose }) => {
  const { clientState, activeClient, pushToast } = useApp();
  const tasks = clientState?.tasks || [];
  const history = clientState?.history || [];

  const urgentTasks = tasks.filter(
    (t) => t.status !== 'Done' && (t.priority === 'Urgent' || t.priority === 'High')
  );

  const generateHtmlEmail = () => {
    const title = mode === 'urgency' ? `Urgency Report — ${activeClient}` : `Client Change Report — ${activeClient}`;
    const rows =
      mode === 'urgency'
        ? urgentTasks
            .map(
              (t) =>
                `<tr><td>${escapeHTML(t.priority)}</td><td>${escapeHTML(t.title)}</td><td>${escapeHTML(
                  t.status
                )}</td><td>${escapeHTML(t.due || '—')}</td><td>${escapeHTML(t.next)}</td></tr>`
            )
            .join('')
        : history
            .slice(0, 30)
            .map(
              (h) =>
                `<tr><td>${escapeHTML(formatDateTimeNY(h.createdAt))}</td><td>${escapeHTML(
                  h.userName || h.userEmail
                )}</td><td>${escapeHTML(h.summary)}</td></tr>`
            )
            .join('');

    const html = `<!doctype html><html><body style="font-family:sans-serif"><h2>${escapeHTML(
      title
    )}</h2><table border="1" cellpadding="6" cellspacing="0">${rows}</table></body></html>`;
    const blob = new Blob([html], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${mode}-${activeClient}.html`;
    a.click();
    URL.revokeObjectURL(url);
    pushToast({ tone: 'success', title: 'Exported HTML Report' });
  };

  return (
    <Modal
      open={Boolean(mode)}
      onClose={onClose}
      title={mode === 'urgency' ? 'Urgency & Priority Report' : 'Client Change Report'}
      subtitle={`Workspace: ${activeClient}`}
      size="lg"
      headerActions={
        <button
          type="button"
          onClick={generateHtmlEmail}
          className="touch-target inline-flex items-center gap-1.5 rounded-lg bg-[#1f7a4c] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#17613b]"
        >
          <Download className="h-3.5 w-3.5" />
          Export HTML Report
        </button>
      }
    >
      {mode === 'urgency' ? (
        <div className="space-y-2">
          {urgentTasks.length === 0 ? (
            <p className="text-sm text-[#6b675e]">No open Urgent or High priority tasks.</p>
          ) : (
            urgentTasks.map((t) => (
              <div key={t.id} className="rounded-xl border border-[#e3dfd4] p-3 text-sm dark:border-slate-800">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">{t.title}</span>
                  <span className="rounded bg-rose-100 px-2 py-0.5 text-xs font-semibold text-rose-800 dark:bg-rose-950/40 dark:text-rose-200">
                    {t.priority} · {t.status}
                  </span>
                </div>
                {t.next && <p className="mt-1 text-xs text-[#5c5953] dark:text-slate-400">Next: {t.next}</p>}
              </div>
            ))
          )}
        </div>
      ) : (
        <div className="space-y-2">
          {history.slice(0, 50).map((h) => (
            <div key={h.id} className="rounded-xl border border-[#e3dfd4] p-2.5 text-xs dark:border-slate-800">
              <div className="flex justify-between text-[#6b675e]">
                <span className="font-semibold text-[#2c2a27] dark:text-slate-200">{h.userName || h.userEmail}</span>
                <span>{formatDateTimeNY(h.createdAt)}</span>
              </div>
              <div className="mt-1">{h.summary}</div>
            </div>
          ))}
          {history.length === 0 && <p className="text-sm text-[#6b675e]">No change history logged yet.</p>}
        </div>
      )}
    </Modal>
  );
};

export const HistoryModal: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const { activeClient, clientState } = useApp();
  const [adminHist, setAdminHist] = useState<HistoryEntry[]>([]);

  useEffect(() => {
    if (open && activeClient === 'admin') {
      fetchAdminArchives<HistoryEntry>('history', 100)
        .then((res) => setAdminHist(res.items || []))
        .catch(() => setAdminHist([]));
    }
  }, [activeClient, open]);

  const entries = activeClient === 'admin' ? adminHist : clientState?.history || [];

  return (
    <Modal open={open} onClose={onClose} title="Workspace Activity History" subtitle={`Client: ${activeClient}`} size="lg">
      <div className="space-y-2">
        {entries.slice(0, 100).map((h) => (
          <div key={h.id} className="rounded-xl border border-[#e3dfd4] p-2.5 text-xs dark:border-slate-800">
            <div className="flex justify-between text-[#6b675e]">
              <span className="font-semibold text-[#4a463f] dark:text-slate-200">{h.userName || h.userEmail}</span>
              <span>{formatDateTimeNY(h.createdAt)}</span>
            </div>
            <p className="mt-1 text-[#2c2a27] dark:text-slate-200">{h.summary}</p>
          </div>
        ))}
        {entries.length === 0 && <p className="text-sm text-[#6b675e]">No history entries available.</p>}
      </div>
    </Modal>
  );
};
