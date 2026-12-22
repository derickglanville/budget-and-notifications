import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BellRing,
  Bot,
  Car,
  CheckCircle2,
  Home,
  Image as ImageIcon,
  Plus,
  RefreshCw,
  Send,
  Trash2,
} from 'lucide-react';
import { useApp } from '../../context/AppContext.tsx';
import {
  dispatchNotifications,
  fetchAdminBillDigest,
  fetchMediaBlob,
  fetchNotifications,
  fetchSpendingData,
  sendAdminBillDigest,
  updateNotificationRule,
  uploadMediaBlob,
  type AdminBillDigestResponse,
} from '../../services/api.ts';
import type {
  AdminNoteReminder,
  InsuranceInstallment,
  MaintenanceEquipment,
  NotificationDeliveryLog,
  NotificationRuleConfig,
  YorktownTaxRecord,
} from '../../types/index.ts';
import { addMonthsISO, compareISODesc, formatDateNY, formatDateTimeNY, getTodayNY } from '../../utils/dates.ts';
import { formatUSD, round2, toNum } from '../../utils/money.ts';
import { findNewHospitalPaymentsFromTransactions } from '../../utils/spendingMath.ts';
import { ConfirmDialog } from '../layout/ConfirmDialog.tsx';
import { Modal } from '../layout/Modal.tsx';

/**
 * Helper: Resize uploaded image cleanly on client canvas before storing
 */
async function resizeImageToBase64(file: File, maxWidth = 1024): Promise<{ mime: string; base64: string }> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxWidth / bitmap.width);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
  return { mime: 'image/jpeg', base64: dataUrl.split(',')[1] };
}

/**
 * 1. Yorktown Taxes Modal (Section 6)
 */
export const YorktownTaxesModal: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const { clientState, updateClientState, currentUser, pushToast } = useApp();
  const [tab, setTab] = useState<'school' | 'property'>('school');
  const [newRow, setNewRow] = useState({ description: '', amount: 4275.12, dueDate: '2027-01-31', paidDate: '' });
  const [pendingDelete, setPendingDelete] = useState<YorktownTaxRecord | null>(null);

  const allTaxes = clientState?.yorktownTaxes || [];
  const filtered = useMemo(
    () => allTaxes.filter((t) => t.type === tab).sort((a, b) => compareISODesc(a.dueDate, b.dueDate)),
    [allTaxes, tab]
  );
  const unpaidTotal = useMemo(
    () => round2(filtered.filter((t) => !t.paidDate).reduce((s, t) => s + toNum(t.amount), 0)),
    [filtered]
  );

  const handleUpdateRow = async (id: string, patch: Partial<YorktownTaxRecord>) => {
    await updateClientState((prev) => ({
      ...prev,
      yorktownTaxes: (prev.yorktownTaxes || []).map((t) =>
        t.id === id ? { ...t, ...patch, updatedAt: new Date().toISOString(), updatedBy: currentUser } : t
      ),
    }));
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRow.description.trim() || newRow.amount < 0) return;
    const item: YorktownTaxRecord = {
      id: `${tab}-${newRow.dueDate}-${crypto.randomUUID().slice(0, 6)}`,
      type: tab,
      description: newRow.description.trim(),
      amount: Number(newRow.amount),
      dueDate: newRow.dueDate,
      paidDate: newRow.paidDate,
      updatedAt: new Date().toISOString(),
      updatedBy: currentUser,
    };
    await updateClientState((prev) => ({
      ...prev,
      yorktownTaxes: [item, ...(prev.yorktownTaxes || [])],
    }));
    setNewRow({ description: '', amount: tab === 'school' ? 4275.12 : 5032.19, dueDate: '2027-01-31', paidDate: '' });
    pushToast({ tone: 'success', title: 'Added Yorktown tax record' });
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    const row = pendingDelete;
    await updateClientState((prev) => ({
      ...prev,
      yorktownTaxes: (prev.yorktownTaxes || []).filter((t) => t.id !== row.id),
    }));
    setPendingDelete(null);
    pushToast({ tone: 'info', title: 'Deleted tax record', detail: `${row.description} (${row.dueDate})` });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Yorktown Taxes — School & Property Ledger"
      subtitle="Sorted newest due date first · Notifications sent 7 days before unpaid due date"
      size="lg"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex gap-2">
            {(['school', 'property'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTab(t)}
                className={`touch-target rounded-xl px-4 py-2 text-xs font-semibold ${
                  tab === t ? 'bg-[#1f7a4c] text-white' : 'bg-[#edeae2] text-[#4a463f] dark:bg-slate-800 dark:text-slate-300'
                }`}
              >
                {t === 'school' ? 'School Tax' : 'Property Tax'}
              </button>
            ))}
          </div>
          <div className="text-xs font-semibold">
            Unpaid Future Amount: <span className="text-amber-700 dark:text-amber-300">{formatUSD(unpaidTotal)}</span>
          </div>
        </div>

        <form onSubmit={handleAdd} className="grid grid-cols-2 gap-2 rounded-xl border border-[#e3dfd4] bg-[#efece4] p-3 sm:grid-cols-5 dark:border-slate-800 dark:bg-slate-800/50">
          <input
            required
            value={newRow.description}
            onChange={(e) => setNewRow({ ...newRow, description: e.target.value })}
            placeholder="Description..."
            className="col-span-2 rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs sm:col-span-1 dark:border-slate-700 dark:bg-slate-900"
          />
          <input
            type="number"
            step="0.01"
            min={0}
            required
            value={newRow.amount}
            onChange={(e) => setNewRow({ ...newRow, amount: Number(e.target.value) })}
            className="rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
          />
          <input
            type="date"
            required
            value={newRow.dueDate}
            onChange={(e) => setNewRow({ ...newRow, dueDate: e.target.value })}
            className="rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
          />
          <input
            type="date"
            value={newRow.paidDate}
            onChange={(e) => setNewRow({ ...newRow, paidDate: e.target.value })}
            aria-label="Paid date (optional)"
            className="rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
          />
          <button type="submit" className="touch-target rounded-lg bg-[#1f7a4c] px-3 py-1.5 text-xs font-semibold text-white">
            + Add Tax
          </button>
        </form>

        <div className="overflow-x-auto rounded-xl border border-[#e3dfd4] dark:border-slate-800">
          <table className="spreadsheet-table text-left text-xs">
            <thead className="bg-[#edeae2] dark:bg-slate-800">
              <tr>
                <th className="p-2.5">Description</th>
                <th className="p-2.5 text-right">Amount</th>
                <th className="p-2.5">Due Date (Newest First)</th>
                <th className="p-2.5">Paid Date (Blank = Unpaid)</th>
                <th className="p-2.5">State</th>
                <th className="p-2.5 text-center">Del</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#e3dfd4] dark:divide-slate-800 tabular-nums">
              {filtered.map((r) => (
                <tr key={r.id}>
                  <td className="p-2 font-semibold">
                    <input
                      value={r.description}
                      onChange={(e) => handleUpdateRow(r.id, { description: e.target.value })}
                      className="w-full rounded bg-transparent px-1 py-0.5 hover:bg-[#efece4] dark:hover:bg-slate-800"
                    />
                  </td>
                  <td className="p-2 text-right">
                    <input
                      type="number"
                      step="0.01"
                      value={r.amount}
                      onChange={(e) => handleUpdateRow(r.id, { amount: Number(e.target.value) })}
                      className="w-24 rounded border border-[#e3dfd4] bg-[#faf8f4] px-1.5 py-0.5 text-right dark:border-slate-700 dark:bg-slate-800"
                    />
                  </td>
                  <td className="p-2">
                    <input
                      type="date"
                      value={r.dueDate}
                      onChange={(e) => handleUpdateRow(r.id, { dueDate: e.target.value })}
                      className="rounded border border-[#e3dfd4] bg-[#faf8f4] px-1.5 py-0.5 dark:border-slate-700 dark:bg-slate-800"
                    />
                  </td>
                  <td className="p-2">
                    <input
                      type="date"
                      value={r.paidDate || ''}
                      onChange={(e) => handleUpdateRow(r.id, { paidDate: e.target.value })}
                      className="rounded border border-[#e3dfd4] bg-[#faf8f4] px-1.5 py-0.5 dark:border-slate-700 dark:bg-slate-800"
                    />
                  </td>
                  <td className="p-2">
                    <span
                      className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                        r.paidDate
                          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200'
                          : 'bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200'
                      }`}
                    >
                      {r.paidDate ? 'Paid' : 'Unpaid'}
                    </span>
                  </td>
                  <td className="p-2 text-center">
                    <button
                      type="button"
                      onClick={() => setPendingDelete(r)}
                      title={`Delete ${r.description}`}
                      aria-label={`Delete ${r.description}`}
                      className="rounded p-1 text-rose-600 hover:bg-rose-500/10"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        onClose={() => setPendingDelete(null)}
        onConfirm={confirmDelete}
        title="Confirm Tax Record Deletion"
        subtitle={pendingDelete ? `${pendingDelete.description} · ${formatDateNY(pendingDelete.dueDate)}` : undefined}
        message={
          pendingDelete ? (
            <>
              Are you sure you want to delete <strong>{pendingDelete.description}</strong> (due{' '}
              <strong>{formatDateNY(pendingDelete.dueDate)}</strong>)?
            </>
          ) : null
        }
        summaryItems={
          pendingDelete
            ? [
                { label: 'Tax Type', value: pendingDelete.type === 'school' ? 'School Tax' : 'Property Tax' },
                { label: 'Amount', value: formatUSD(pendingDelete.amount) },
                { label: 'State', value: pendingDelete.paidDate ? `Paid ${formatDateNY(pendingDelete.paidDate)}` : 'Unpaid' },
              ]
            : []
        }
        confirmLabel="Delete Tax Record"
      />
    </Modal>
  );
};

/**
 * 2. Insurance - Home & Auto (GEICO parent -> Homesite & GEICO) (Section 7)
 */
export const InsurancePlansModal: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const { clientState, updateClientState, pushToast } = useApp();
  const [planKey, setPlanKey] = useState<'homesite' | 'geico'>('homesite');
  const plans = clientState?.insurancePlans;
  const activePlan = plans?.[planKey];

  const updateInstallment = async (id: string, patch: Partial<InsuranceInstallment>) => {
    if (!plans) return;
    await updateClientState((prev) => ({
      ...prev,
      insurancePlans: {
        ...prev.insurancePlans!,
        [planKey]: {
          ...prev.insurancePlans![planKey],
          records: prev.insurancePlans![planKey].records.map((r) => (r.id === id ? { ...r, ...patch } : r)),
        },
      },
    }));
  };

  const addInstallment = async () => {
    if (!plans || !activePlan) return;
    const item: InsuranceInstallment = {
      id: `${planKey}-${crypto.randomUUID().slice(0, 6)}`,
      date: getTodayNY(),
      amount: planKey === 'homesite' ? 311.08 : 237,
      paidDate: '',
      status: 'Planned',
      note: 'Monthly installment',
    };
    await updateClientState((prev) => ({
      ...prev,
      insurancePlans: {
        ...prev.insurancePlans!,
        [planKey]: { ...prev.insurancePlans![planKey], records: [...prev.insurancePlans![planKey].records, item] },
      },
    }));
    pushToast({ tone: 'success', title: 'Added installment' });
  };

  const totalScheduled = round2((activePlan?.records || []).reduce((s, r) => s + toNum(r.amount), 0));
  const totalPaid = round2(
    (activePlan?.records || []).filter((r) => r.status === 'Paid' || r.paidDate).reduce((s, r) => s + toNum(r.amount), 0)
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Insurance — Home & Auto (GEICO Parent)"
      subtitle="Homesite payment plan is separate from annual Yorktown/Admin Home Insurance · 3-day advance reminder"
      size="lg"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setPlanKey('homesite')}
              className={`touch-target rounded-xl px-3.5 py-2 text-xs font-semibold ${
                planKey === 'homesite' ? 'bg-[#1f7a4c] text-white' : 'bg-[#edeae2] dark:bg-slate-800'
              }`}
            >
              Homesite Home Insurance
            </button>
            <button
              type="button"
              onClick={() => setPlanKey('geico')}
              className={`touch-target rounded-xl px-3.5 py-2 text-xs font-semibold ${
                planKey === 'geico' ? 'bg-[#1f7a4c] text-white' : 'bg-[#edeae2] dark:bg-slate-800'
              }`}
            >
              GEICO Auto Insurance
            </button>
          </div>
          <button
            type="button"
            onClick={addInstallment}
            className="touch-target inline-flex items-center gap-1 rounded-xl bg-[#1f7a4c] px-3 py-1.5 text-xs font-semibold text-white"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Installment
          </button>
        </div>

        {activePlan && (
          <>
            <div className="grid grid-cols-3 gap-2 rounded-xl border border-[#e3dfd4] bg-[#efece4] p-3 text-xs dark:border-slate-800 dark:bg-slate-800/50">
              <div>Provider: <strong>{activePlan.provider}</strong></div>
              <div>Scheduled Total: <strong>{formatUSD(totalScheduled)}</strong></div>
              <div>Paid Total: <strong className="text-emerald-700 dark:text-emerald-300">{formatUSD(totalPaid)}</strong></div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-[#e3dfd4] dark:border-slate-800">
              <table className="spreadsheet-table text-left text-xs">
                <thead className="bg-[#edeae2] dark:bg-slate-800">
                  <tr>
                    <th className="p-2">Due Date</th>
                    <th className="p-2 text-right">Amount</th>
                    <th className="p-2">Paid Date</th>
                    <th className="p-2">Status</th>
                    <th className="p-2">Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#e3dfd4] dark:divide-slate-800 tabular-nums">
                  {activePlan.records.map((r) => (
                    <tr key={r.id}>
                      <td className="p-2">
                        <input
                          type="date"
                          value={r.date}
                          onChange={(e) => updateInstallment(r.id, { date: e.target.value })}
                          className="rounded border border-[#e3dfd4] bg-[#faf8f4] px-1.5 py-0.5 dark:border-slate-700 dark:bg-slate-800"
                        />
                      </td>
                      <td className="p-2 text-right">
                        <input
                          type="number"
                          step="0.01"
                          value={r.amount}
                          onChange={(e) => updateInstallment(r.id, { amount: Number(e.target.value) })}
                          className="w-24 rounded border border-[#e3dfd4] bg-[#faf8f4] px-1.5 py-0.5 text-right dark:border-slate-700 dark:bg-slate-800"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="date"
                          value={r.paidDate || ''}
                          onChange={(e) =>
                            updateInstallment(r.id, { paidDate: e.target.value, status: e.target.value ? 'Paid' : 'Planned' })
                          }
                          className="rounded border border-[#e3dfd4] bg-[#faf8f4] px-1.5 py-0.5 dark:border-slate-700 dark:bg-slate-800"
                        />
                      </td>
                      <td className="p-2">
                        <select
                          value={r.status}
                          onChange={(e) => updateInstallment(r.id, { status: e.target.value })}
                          className="rounded border border-[#e3dfd4] bg-[#faf8f4] px-1.5 py-0.5 dark:border-slate-700 dark:bg-slate-800"
                        >
                          <option value="Planned">Planned</option>
                          <option value="Paid">Paid</option>
                          <option value="Unpaid">Unpaid</option>
                          <option value="Cancelled">Cancelled</option>
                        </select>
                      </td>
                      <td className="p-2">
                        <input
                          value={r.note || ''}
                          onChange={(e) => updateInstallment(r.id, { note: e.target.value })}
                          className="w-full rounded bg-transparent px-1 py-0.5"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
};

/**
 * 3. White Plains Hospital Payment Plan (Section 7)
 */
export const HospitalPlanModal: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const { clientState, updateClientState, pushToast } = useApp();
  const hosp = clientState?.hospitalBill;
  const [payDate, setPayDate] = useState(getTodayNY());
  const [payAmount, setPayAmount] = useState(hosp?.expectedPayment || 77);
  const [payDesc, setPayDesc] = useState('Monthly automatic MyChart payment');
  const [syncingWf, setSyncingWf] = useState(false);

  if (!hosp) return null;

  const totalPayments = round2(
    (hosp.records || [])
      .filter((r) => r.type === 'payment' || r.affectsBalance)
      .reduce((s, r) => s + toNum(r.amount), 0)
  );
  const remaining = round2(Math.max(0, toNum(hosp.openingBalance) - totalPayments));
  const sortedRecords = [...(hosp.records || [])].sort((a, b) => compareISODesc(a.date, b.date));

  const handleSyncFromWellsFargo = async () => {
    setSyncingWf(true);
    try {
      const data = await fetchSpendingData('', '12m');
      const { newRecords, latestMatchedTx } = findNewHospitalPaymentsFromTransactions(
        data.transactions || [],
        hosp.records || [],
        hosp.paymentMethod || 'Checking x9616'
      );
      if (newRecords.length > 0) {
        await updateClientState((prev) => ({
          ...prev,
          hospitalBill: {
            ...prev.hospitalBill!,
            records: [...newRecords, ...(prev.hospitalBill?.records || [])],
          },
        }));
        const totalAdded = round2(newRecords.reduce((s, r) => s + toNum(r.amount), 0));
        pushToast({
          tone: 'success',
          title: `Synced ${newRecords.length} Wells Fargo payment${newRecords.length > 1 ? 's' : ''}`,
          detail: `Added ${formatUSD(totalAdded)} (${newRecords.map((r) => formatDateNY(r.date)).join(', ')}).`,
        });
      } else if (latestMatchedTx) {
        pushToast({
          tone: 'info',
          title: 'Hospital payments already up to date',
          detail: `Latest Wells Fargo match is ${formatDateNY(latestMatchedTx.date)} (${formatUSD(Math.abs(toNum(latestMatchedTx.deduct)))}).`,
        });
      } else {
        pushToast({
          tone: 'info',
          title: 'No matching Wells Fargo payments found',
          detail: 'No WPHospital / White Plains Hospital outflows were found in the last 12 months.',
        });
      }
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Wells Fargo sync failed',
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSyncingWf(false);
    }
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (payAmount <= 0) return;
    await updateClientState((prev) => ({
      ...prev,
      hospitalBill: {
        ...prev.hospitalBill!,
        records: [
          {
            id: `hosp-pmt-${crypto.randomUUID().slice(0, 6)}`,
            date: payDate,
            type: 'payment',
            amount: Number(payAmount),
            method: hosp.paymentMethod,
            description: payDesc,
            affectsBalance: true,
            paidDate: payDate,
          },
          ...prev.hospitalBill!.records,
        ],
      },
    }));
    pushToast({ tone: 'success', title: 'Recorded hospital payment', detail: formatUSD(payAmount) });
  };

  return (
    <Modal open={open} onClose={onClose} title="White Plains Hospital Payment Plan" subtitle={`${hosp.provider} · Account ${hosp.account}`} size="lg">
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl bg-[#efece4] p-3 dark:bg-slate-800/50">
            <div className="text-[11px] text-[#6b675e]">Opening Plan Balance</div>
            <div className="text-base font-bold tabular-nums">{formatUSD(hosp.openingBalance)}</div>
          </div>
          <div className="rounded-xl bg-emerald-50 p-3 dark:bg-emerald-950/30">
            <div className="text-[11px] text-emerald-700 dark:text-emerald-300">Recorded Payments</div>
            <div className="text-base font-bold tabular-nums">{formatUSD(totalPayments)}</div>
          </div>
          <div className="rounded-xl bg-[#ecfdf5] p-3 dark:bg-teal-950/30">
            <div className="text-[11px] text-[#1f7a4c] dark:text-teal-300">Remaining Plan Balance</div>
            <div className="text-base font-bold tabular-nums">{formatUSD(remaining)}</div>
          </div>
          <div className="rounded-xl bg-amber-50 p-3 dark:bg-amber-950/30">
            <div className="text-[11px] text-amber-800 dark:text-amber-300">Outside Plan Balance</div>
            <div className="text-base font-bold tabular-nums">{formatUSD(hosp.outsidePlanBalance)}</div>
          </div>
        </div>

        <p className="rounded-xl border border-[#e3dfd4] bg-[#efece4] p-3 text-xs text-[#5c5953] dark:border-slate-800 dark:bg-slate-800/40 dark:text-slate-300">
          {hosp.notes}
        </p>

        <form onSubmit={handleRecordPayment} className="grid grid-cols-1 gap-2 rounded-xl border border-[#e3dfd4] p-3 sm:grid-cols-5 dark:border-slate-800">
          <input type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} className="rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800" />
          <input type="number" step="0.01" min={0} value={payAmount} onChange={(e) => setPayAmount(Number(e.target.value))} className="rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800" />
          <input value={payDesc} onChange={(e) => setPayDesc(e.target.value)} className="rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800" />
          <button type="submit" className="touch-target rounded-lg bg-[#1f7a4c] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#17613b]">
            + Record Payment
          </button>
          <button
            type="button"
            disabled={syncingWf}
            onClick={handleSyncFromWellsFargo}
            className="touch-target inline-flex items-center justify-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/12 px-3 py-1.5 text-xs font-semibold text-sky-800 hover:bg-sky-500/20 disabled:opacity-50 dark:text-sky-300"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncingWf ? 'animate-spin' : ''}`} />
            {syncingWf ? 'Checking...' : 'Get Latest from Wells Fargo'}
          </button>
        </form>

        <div className="overflow-x-auto rounded-xl border border-[#e3dfd4] dark:border-slate-800">
          <table className="spreadsheet-table text-left text-xs">
            <thead className="bg-[#edeae2] dark:bg-slate-800">
              <tr>
                <th className="p-2.5" title="Sorted newest date first">Date ▾</th>
                <th className="p-2.5">Type</th>
                <th className="p-2.5">Method</th>
                <th className="p-2.5 text-right">Amount</th>
                <th className="p-2.5">Description</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#e3dfd4] dark:divide-slate-800 tabular-nums">
              {sortedRecords.map((r) => (
                <tr key={r.id}>
                  <td className="whitespace-nowrap p-2.5">{formatDateNY(r.date)}</td>
                  <td className="p-2.5 capitalize">{r.type}</td>
                  <td className="p-2.5">{r.method}</td>
                  <td className="p-2.5 text-right font-semibold">{formatUSD(r.amount)}</td>
                  <td className="p-2.5">{r.description}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Modal>
  );
};

/**
 * 4. Car Service & Maintenance (Section 7)
 */
export const CarServiceModal: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const { clientState, updateClientState, pushToast } = useApp();
  const vehicles = clientState?.carService?.vehicles || [];
  const [vIdx, setVIdx] = useState(0);
  const [invoicePreview, setInvoicePreview] = useState<{ name: string; dataUrl: string } | null>(null);
  const [newSvc, setNewSvc] = useState({ date: getTodayNY(), work: '', provider: '', mileage: '', cost: '', notes: '' });

  const activeVehicle = vehicles[vIdx];

  const handleOpenInvoice = async (invoiceId: string) => {
    try {
      const res = await fetchMediaBlob(invoiceId);
      setInvoicePreview({ name: res.name, dataUrl: res.dataUrl });
    } catch {
      pushToast({ tone: 'error', title: 'Invoice image not found' });
    }
  };

  const handleAddRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeVehicle || !newSvc.work.trim()) return;
    const costVal = newSvc.cost === '' ? null : Math.max(0, Number(newSvc.cost));
    const mileageVal = newSvc.mileage === '' ? null : Math.max(0, Number(newSvc.mileage));
    const rec = {
      id: `svc-${crypto.randomUUID().slice(0, 8)}`,
      date: newSvc.date,
      work: newSvc.work.trim(),
      provider: newSvc.provider.trim(),
      mileage: mileageVal,
      cost: costVal,
      notes: newSvc.notes.trim(),
    };
    await updateClientState((prev) => ({
      ...prev,
      carService: {
        vehicles: prev.carService!.vehicles.map((v, i) => (i === vIdx ? { ...v, records: [rec, ...v.records] } : v)),
      },
    }));
    setNewSvc({ date: getTodayNY(), work: '', provider: '', mileage: '', cost: '', notes: '' });
    pushToast({ tone: 'success', title: 'Added car service record' });
  };

  const handleUploadInvoice = async (recordId: string, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !activeVehicle) return;
    const { mime, base64 } = await resizeImageToBase64(file);
    const up = await uploadMediaBlob({
      kind: 'car-service-invoice',
      vehicleId: activeVehicle.plate,
      recordId,
      name: file.name,
      mime,
      dataBase64: base64,
    });
    await updateClientState((prev) => ({
      ...prev,
      carService: {
        vehicles: prev.carService!.vehicles.map((v, i) =>
          i === vIdx
            ? {
                ...v,
                records: v.records.map((r) => (r.id === recordId ? { ...r, invoiceId: up.id, photoAttached: true } : r)),
              }
            : v
        ),
      },
    }));
    pushToast({ tone: 'success', title: 'Attached resized invoice image' });
  };

  return (
    <Modal open={open} onClose={onClose} title="Car Service & Maintenance" size="lg">
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2">
          {vehicles.map((v, idx) => (
            <button
              key={v.plate || idx}
              type="button"
              onClick={() => setVIdx(idx)}
              className={`touch-target inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold ${
                vIdx === idx ? 'bg-[#1f7a4c] text-white' : 'bg-[#edeae2] dark:bg-slate-800'
              }`}
            >
              <Car className="h-4 w-4" />
              {v.year ? `${v.year} ${v.make} ${v.model}` : v.name || v.plate} ({v.plate})
            </button>
          ))}
        </div>

        {activeVehicle && (
          <>
            {activeVehicle.notes && (
              <div className="rounded-xl border border-[#e3dfd4] bg-[#efece4] p-3 text-xs dark:border-slate-800 dark:bg-slate-800/50">
                {activeVehicle.notes}
              </div>
            )}

            <form onSubmit={handleAddRecord} className="grid grid-cols-2 gap-2 rounded-xl border border-[#e3dfd4] p-3 sm:grid-cols-6 dark:border-slate-800">
              <input type="date" required value={newSvc.date} onChange={(e) => setNewSvc({ ...newSvc, date: e.target.value })} className="rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800" />
              <input required value={newSvc.work} onChange={(e) => setNewSvc({ ...newSvc, work: e.target.value })} placeholder="Work performed..." className="col-span-2 rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800" />
              <input value={newSvc.provider} onChange={(e) => setNewSvc({ ...newSvc, provider: e.target.value })} placeholder="Shop" className="rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800" />
              <input type="number" min={0} step="0.01" value={newSvc.cost} onChange={(e) => setNewSvc({ ...newSvc, cost: e.target.value })} placeholder="Cost $" className="rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800" />
              <button type="submit" className="touch-target rounded-lg bg-[#1f7a4c] px-3 py-1.5 text-xs font-semibold text-white">+ Add</button>
            </form>

            <div className="space-y-2">
              {activeVehicle.records.map((r) => (
                <div key={r.id} className="flex flex-wrap items-start justify-between gap-2 rounded-xl border border-[#e3dfd4] p-3 text-xs dark:border-slate-800">
                  <div className="space-y-0.5">
                    <div className="font-bold">
                      {formatDateNY(r.date)} — {r.work}
                    </div>
                    <div className="text-[#6b675e]">
                      {r.provider || '—'} · {r.mileage ? `${r.mileage.toLocaleString()} mi` : 'Mileage N/A'} ·{' '}
                      <strong>{r.cost !== null ? formatUSD(r.cost) : '—'}</strong>
                    </div>
                    {r.notes && <p className="text-[#5c5953] dark:text-slate-300">{r.notes}</p>}
                  </div>
                  <div className="flex items-center gap-1.5">
                    {r.invoiceId && (
                      <button
                        type="button"
                        onClick={() => handleOpenInvoice(r.invoiceId!)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#86efac] bg-[#ecfdf5] px-2.5 py-1 text-[11px] font-semibold text-[#065f46] dark:border-teal-800 dark:bg-teal-950/40 dark:text-teal-200"
                      >
                        <ImageIcon className="h-3.5 w-3.5" />
                        View Invoice
                      </button>
                    )}
                    <label className="cursor-pointer rounded-lg border border-[#dcd8ce] px-2 py-1 text-[11px] font-medium dark:border-slate-700">
                      Attach Photo
                      <input type="file" accept="image/*" onChange={(e) => handleUploadInvoice(r.id, e)} className="hidden" />
                    </label>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        {invoicePreview && (
          <div className="rounded-xl border border-[#dcd8ce] bg-[#efece4] p-3 dark:border-slate-700 dark:bg-slate-800">
            <div className="mb-2 flex justify-between text-xs font-semibold">
              <span>{invoicePreview.name}</span>
              <button type="button" onClick={() => setInvoicePreview(null)} className="underline">Close Preview</button>
            </div>
            <img src={invoicePreview.dataUrl} alt={invoicePreview.name} className="max-h-96 rounded-lg object-contain" />
          </div>
        )}
      </div>
    </Modal>
  );
};

/**
 * 5. Home Maintenance Equipment & Service (Section 7)
 */
export const HomeMaintenanceModal: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const { clientState, updateClientState, pushToast } = useApp();
  const eqList: MaintenanceEquipment[] = (clientState as any)?.homeMaintenance?.equipment || [];
  const [selectedId, setSelectedId] = useState(eqList[0]?.id || '');
  const activeEq = eqList.find((e) => e.id === selectedId) || eqList[0];

  const [newRec, setNewRec] = useState({ date: getTodayNY(), work: '', provider: '', cost: '', notes: '' });

  const handleAddService = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeEq || !newRec.work.trim()) return;
    const item = {
      id: crypto.randomUUID(),
      date: newRec.date,
      work: newRec.work.trim(),
      provider: newRec.provider.trim(),
      cost: newRec.cost ? Math.max(0, Number(newRec.cost)) : null,
      notes: newRec.notes.trim(),
      updatedAt: new Date().toISOString(),
    };
    await updateClientState((prev: any) => ({
      ...prev,
      homeMaintenance: {
        ...prev.homeMaintenance,
        updated_at: new Date().toISOString(),
        equipment: (prev.homeMaintenance?.equipment || []).map((eq: MaintenanceEquipment) =>
          eq.id === activeEq.id ? { ...eq, records: [item, ...(eq.records || [])] } : eq
        ),
      },
    }));
    setNewRec({ date: getTodayNY(), work: '', provider: '', cost: '', notes: '' });
    pushToast({ tone: 'success', title: 'Added maintenance record' });
  };

  return (
    <Modal open={open} onClose={onClose} title="Home Maintenance & Equipment" size="lg">
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2">
          {eqList.map((eq) => (
            <button
              key={eq.id}
              type="button"
              onClick={() => setSelectedId(eq.id)}
              className={`touch-target inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold ${
                activeEq?.id === eq.id ? 'bg-[#1f7a4c] text-white' : 'bg-[#edeae2] dark:bg-slate-800'
              }`}
            >
              <Home className="h-3.5 w-3.5" />
              {eq.name}
            </button>
          ))}
        </div>

        {activeEq && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2 rounded-xl border border-[#e3dfd4] bg-[#efece4] p-3 text-xs sm:grid-cols-4 dark:border-slate-800 dark:bg-slate-800/50">
              <div>Make/Model: <strong>{activeEq.make} {activeEq.model || '—'}</strong></div>
              <div>Fuel / Oil: <strong>{activeEq.fuel || '—'} / {activeEq.oil || '—'}</strong></div>
              <div>Location: <strong>{activeEq.location || '—'}</strong></div>
              <div>Next Service Due: <strong>{activeEq.nextServiceDue ? formatDateNY(activeEq.nextServiceDue) : '—'}</strong></div>
            </div>

            <form onSubmit={handleAddService} className="grid grid-cols-2 gap-2 rounded-xl border border-[#e3dfd4] p-3 sm:grid-cols-5 dark:border-slate-800">
              <input type="date" required value={newRec.date} onChange={(e) => setNewRec({ ...newRec, date: e.target.value })} className="rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800" />
              <input required value={newRec.work} onChange={(e) => setNewRec({ ...newRec, work: e.target.value })} placeholder="Service / repair..." className="col-span-2 rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800" />
              <input type="number" min={0} step="0.01" value={newRec.cost} onChange={(e) => setNewRec({ ...newRec, cost: e.target.value })} placeholder="Cost $" className="rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800" />
              <button type="submit" className="touch-target rounded-lg bg-[#1f7a4c] px-3 py-1.5 text-xs font-semibold text-white">+ Add</button>
            </form>

            <div className="space-y-2">
              {(activeEq.records || []).map((r) => (
                <div key={r.id} className="rounded-xl border border-[#e3dfd4] p-3 text-xs dark:border-slate-800">
                  <div className="flex justify-between font-bold">
                    <span>{formatDateNY(r.date)} — {r.work}</span>
                    <span>{r.cost !== null ? formatUSD(r.cost) : '—'}</span>
                  </div>
                  <div className="text-[#6b675e]">{r.provider} {r.notes ? `· ${r.notes}` : ''}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
};

/**
 * 6. Notes & Reminders Journal (Section 11)
 */
export const NotesRemindersModal: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const { clientState, updateClientState, pushToast } = useApp();
  const [view, setView] = useState<'dueSoon' | 'overview' | 'all' | 'completed'>('dueSoon');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<AdminNoteReminder | null>(null);

  const records = clientState?.adminNotesReminders || [];
  const today = getTodayNY();

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return records.filter((r) => {
      if (view === 'completed' && r.status !== 'Closed' && r.status !== 'Completed') return false;
      if (view === 'dueSoon' && (r.status === 'Closed' || r.status === 'Completed')) return false;
      if (q && !`${r.title} ${r.category} ${r.objective} ${r.representative}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [records, search, view]);

  const handleSaveRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    const nowIso = new Date().toISOString();
    const updated = { ...selected, updatedAt: nowIso };
    await updateClientState((prev) => {
      const exists = (prev.adminNotesReminders || []).some((r) => r.id === updated.id);
      return {
        ...prev,
        adminNotesReminders: exists
          ? (prev.adminNotesReminders || []).map((r) => (r.id === updated.id ? updated : r))
          : [updated, ...(prev.adminNotesReminders || [])],
      };
    });
    pushToast({ tone: 'success', title: 'Saved Note / Reminder' });
  };

  const handleCompleteAndAdvanceRecurring = async (rec: AdminNoteReminder) => {
    const nowIso = new Date().toISOString();
    const completedCopy: AdminNoteReminder = { ...rec, status: 'Completed', completedAt: nowIso, updatedAt: nowIso };
    const nextDue = addMonthsISO(rec.dueDate || today, 1);
    const nextOccurrence: AdminNoteReminder = {
      ...rec,
      id: crypto.randomUUID(),
      dueDate: nextDue,
      status: 'Open',
      completedAt: '',
      updatedAt: nowIso,
    };
    await updateClientState((prev) => ({
      ...prev,
      adminNotesReminders: [
        nextOccurrence,
        ...(prev.adminNotesReminders || []).map((r) => (r.id === rec.id ? completedCopy : r)),
      ],
    }));
    pushToast({ tone: 'success', title: 'Completed & advanced recurring occurrence', detail: `Next due ${nextDue}` });
  };

  return (
    <Modal open={open} onClose={onClose} title="Notes & Reminders Journal" size="full" allowPopout>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {([
              { id: 'dueSoon', label: 'Due soon / Active' },
              { id: 'overview', label: 'Overview' },
              { id: 'all', label: `All (${records.length})` },
              { id: 'completed', label: 'Completed' },
            ] as const).map((v) => (
              <button
                key={v.id}
                type="button"
                onClick={() => setView(v.id)}
                className={`touch-target rounded-xl px-3 py-1.5 text-xs font-semibold ${
                  view === v.id ? 'bg-[#1f7a4c] text-white' : 'bg-[#edeae2] dark:bg-slate-800'
                }`}
              >
                {v.label}
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Quick filter..."
              className="rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
            />
            <button
              type="button"
              onClick={() =>
                setSelected({
                  id: crypto.randomUUID(),
                  title: '',
                  category: 'General',
                  representative: '',
                  date: today,
                  dueDate: today,
                  status: 'Open',
                  priority: 'Medium',
                  objective: '',
                  updatedAt: new Date().toISOString(),
                })
              }
              className="touch-target rounded-xl bg-[#1f7a4c] px-3 py-1.5 text-xs font-semibold text-white"
            >
              + Add New
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="max-h-[460px] space-y-2 overflow-y-auto pr-1">
            {filtered.map((r) => (
              <div
                key={r.id}
                onClick={() => setSelected(r)}
                className={`cursor-pointer rounded-xl border p-3 text-xs transition ${
                  selected?.id === r.id
                    ? 'border-[#1f7a4c] bg-[#ecfdf5]/70 dark:bg-teal-950/30'
                    : 'border-[#e3dfd4] hover:bg-[#efece4] dark:border-slate-800 dark:hover:bg-slate-800/40'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold">{r.title}</span>
                  <span className="rounded bg-[#edeae2] px-2 py-0.5 text-[10px] font-semibold dark:bg-slate-800">
                    {r.status} · {r.priority}
                  </span>
                </div>
                <div className="mt-1 text-[#6b675e]">
                  Due: {r.dueDate ? formatDateNY(r.dueDate) : '—'} · {r.category}
                </div>
              </div>
            ))}
          </div>

          {selected ? (
            <form onSubmit={handleSaveRecord} className="space-y-3 rounded-xl border border-[#e3dfd4] bg-[#efece4] p-4 dark:border-slate-800 dark:bg-slate-800/40">
              <input
                required
                value={selected.title}
                onChange={(e) => setSelected({ ...selected, title: e.target.value })}
                placeholder="Record title"
                className="w-full rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 text-sm font-semibold dark:border-slate-700 dark:bg-slate-900"
              />
              <div className="grid grid-cols-2 gap-2">
                <input type="date" value={selected.dueDate || ''} onChange={(e) => setSelected({ ...selected, dueDate: e.target.value })} className="rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900" />
                <select value={selected.status} onChange={(e) => setSelected({ ...selected, status: e.target.value })} className="rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900">
                  <option value="Open">Open</option>
                  <option value="Waiting">Waiting</option>
                  <option value="Closed">Closed</option>
                  <option value="Completed">Completed</option>
                </select>
              </div>
              <textarea
                rows={6}
                value={selected.objective || ''}
                onChange={(e) => setSelected({ ...selected, objective: e.target.value })}
                placeholder="Objective, notes, next action..."
                className="w-full rounded-lg border border-[#dcd8ce] bg-[#faf8f4] p-2.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
              <div className="flex flex-wrap gap-2">
                <button type="submit" className="touch-target rounded-lg bg-[#1f7a4c] px-4 py-2 text-xs font-semibold text-white">
                  Save Record
                </button>
                <button
                  type="button"
                  onClick={() => handleCompleteAndAdvanceRecurring(selected)}
                  className="touch-target rounded-lg border border-[#1f7a4c] px-3 py-2 text-xs font-semibold text-[#1f7a4c] dark:text-teal-300"
                >
                  Complete &amp; Advance Next Month
                </button>
              </div>
            </form>
          ) : (
            <div className="flex items-center justify-center rounded-xl border border-dashed border-[#dcd8ce] p-8 text-xs text-[#6b675e] dark:border-slate-700">
              Select a note/reminder on the left or click &ldquo;+ Add New&rdquo;.
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
};

/**
 * 7. Notifications & Email Automation Center (Sections 6, 7, 11)
 */
export const NotificationsCenterModal: React.FC<{
  open: boolean;
  onClose: () => void;
  onCountChange?: (pendingCount: number) => void;
}> = ({ open, onClose, onCountChange }) => {
  const { pushToast } = useApp();
  const [rules, setRules] = useState<NotificationRuleConfig[]>([]);
  const [candidates, setCandidates] = useState<any[]>([]);
  const [logs, setLogs] = useState<NotificationDeliveryLog[]>([]);
  const [digest, setDigest] = useState<AdminBillDigestResponse | null>(null);
  const [recipientInput, setRecipientInput] = useState('dglanville@gmail.com');
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      const [res, dig] = await Promise.all([
        fetchNotifications(),
        fetchAdminBillDigest().catch(() => null),
      ]);
      setRules(res.rules || []);
      setCandidates(res.candidates || []);
      setLogs(res.logs || []);
      if (dig) {
        setDigest(dig);
        setRecipientInput(dig.recipient);
      }
      onCountChange?.((res.candidates || []).filter((c) => !c.alreadySent).length);
    } catch {
      // offline fallback handled silently
    }
  };

  useEffect(() => {
    if (open) load();
  }, [open]);

  const handleDispatch = async (dryRun = false, simulateFailure = false) => {
    setBusy(true);
    try {
      const res = await dispatchNotifications({ dryRun, simulateFailure });
      pushToast({
        tone: res.failedCount > 0 ? 'warning' : 'success',
        title: res.failedCount > 0 ? `${res.failedCount} delivery failed (retryable)` : `Dispatched ${res.dispatchedCount} alert(s)`,
        detail: `Evaluated ${res.totalCandidates} rules for ${res.todayNY}`,
      });
      await load();
    } catch (err) {
      pushToast({ tone: 'error', title: 'Dispatch error', detail: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleSendDailyDigest = async (dryRun = false) => {
    setBusy(true);
    try {
      const res = await sendAdminBillDigest({ dryRun });
      pushToast({
        tone: res.status === 'failed' ? 'error' : res.status === 'no_bills_due' ? 'info' : 'success',
        title: res.status === 'failed' ? 'Email send failed (retryable)' : res.status === 'sent' ? 'Admin bill reminder emailed' : 'Daily 6:30 PM Digest',
        detail: res.error || res.message || '',
      });
      await load();
    } catch (err) {
      pushToast({ tone: 'error', title: 'Failed to send reminder email', detail: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveRecipient = async () => {
    const billRule = rules.find((r) => r.id === 'rule-admin-bill-due');
    if (!billRule || !recipientInput.trim()) return;
    await updateNotificationRule({ ...billRule, recipient: recipientInput.trim() });
    pushToast({ tone: 'success', title: 'Updated reminder recipient', detail: recipientInput.trim() });
    await load();
  };

  const toggleRule = async (r: NotificationRuleConfig) => {
    const next = { ...r, enabled: !r.enabled };
    await updateNotificationRule(next);
    await load();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Notifications & Deduplicated Alert Center"
      subtitle="Daily 6:30 PM ET bill reminder + deduplicated alerts · Failed sends remain retryable"
      size="xl"
    >
      <div className="space-y-4">
        {/* Daily 6:30 PM Admin Bill Due Email Digest Card */}
        {digest && (
          <div className="space-y-2.5 rounded-xl border border-[#dcd8ce] bg-[#efece4] p-3.5 text-xs dark:border-slate-700 dark:bg-slate-800/60">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-sm font-bold text-[#1a1917] dark:text-slate-100">
                  Daily 6:30 PM Admin Bill Due Email (Balance &gt; $0)
                </div>
                <div className="text-[11px] text-[#6b675e] dark:text-slate-400">
                  Checks unpaid bills due on {digest.todayUS} with balance &gt; $0.00 · Status:{' '}
                  <strong>{digest.alreadySent ? `Sent at ${formatDateTimeNY(digest.sentAt)}` : digest.dueBills.length > 0 ? 'Pending' : 'None due today'}</strong>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <input
                  type="email"
                  aria-label="Admin bill reminder recipient email"
                  value={recipientInput}
                  onChange={(e) => setRecipientInput(e.target.value)}
                  className="w-48 rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
                <button
                  type="button"
                  onClick={handleSaveRecipient}
                  className="rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs font-semibold hover:bg-[#e3dfd4] dark:border-slate-700 dark:bg-slate-900"
                >
                  Save Email
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleSendDailyDigest(false)}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#1f7a4c] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#17613b] disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  Send Email Now
                </button>
              </div>
            </div>
            <div className="rounded-lg border border-[#dcd8ce] bg-[#faf8f4] p-2.5 font-mono text-[11px] dark:border-slate-700 dark:bg-slate-900">
              <div className="text-[#6b675e]">
                <strong>Subject:</strong> {digest.subject} · <strong>To:</strong> {digest.recipient}
              </div>
              <pre className="mt-1 whitespace-pre-wrap font-mono text-[#1a1917] dark:text-slate-200">{digest.body}</pre>
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-[#5c5953] dark:text-slate-400">
            Pending unsent alerts: <strong>{candidates.filter((c) => !c.alreadySent).length}</strong> / {candidates.length} evaluated
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => handleDispatch(false, false)}
              className="touch-target inline-flex items-center gap-1.5 rounded-xl bg-[#1f7a4c] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#17613b]"
            >
              <Send className="h-3.5 w-3.5" />
              Dispatch Pending Alerts
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => handleDispatch(true, false)}
              className="touch-target rounded-xl border border-[#dcd8ce] px-3 py-2 text-xs font-semibold dark:border-slate-700"
            >
              Dry Run
            </button>
          </div>
        </div>

        {/* Due Candidates */}
        <div className="space-y-2">
          <h3 className="text-xs font-bold uppercase tracking-wide text-[#6b675e]">Evaluated Due Alerts</h3>
          {candidates.map((c) => (
            <div key={c.dedupKey} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#e3dfd4] p-3 text-xs dark:border-slate-800">
              <div>
                <div className="font-bold flex items-center gap-1.5">
                  <BellRing className="h-3.5 w-3.5 text-amber-600" />
                  {c.recordTitle}
                </div>
                <div className="text-[#5c5953] dark:text-slate-400">{c.details} → {c.recipient}</div>
              </div>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                  c.alreadySent
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200'
                    : 'bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200'
                }`}
              >
                {c.alreadySent ? 'Already Sent (Deduped)' : 'Pending Send'}
              </span>
            </div>
          ))}
          {candidates.length === 0 && (
            <p className="rounded-xl border border-dashed border-[#dcd8ce] p-4 text-center text-xs text-[#6b675e]">
              No due alerts within configured notification windows today.
            </p>
          )}
        </div>

        {/* Rule Configuration */}
        <div className="space-y-2">
          <h3 className="text-xs font-bold uppercase tracking-wide text-[#6b675e]">Notification Rules</h3>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {rules.map((r) => (
              <div key={r.id} className="flex items-start justify-between gap-2 rounded-xl border border-[#e3dfd4] p-3 text-xs dark:border-slate-800">
                <div>
                  <div className="font-bold">{r.name}</div>
                  <div className="text-[#6b675e]">{r.description}</div>
                  <div className="mt-1 text-[11px]">
                    Window: <strong>{r.daysBefore}d before</strong> · Run: <strong>{r.runTimeLocal}</strong> · {r.recipient}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => toggleRule(r)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold ${
                    r.enabled ? 'bg-emerald-600 text-white' : 'bg-slate-200 text-[#4a463f] dark:bg-slate-700 dark:text-slate-300'
                  }`}
                >
                  {r.enabled ? 'Enabled' : 'Paused'}
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* Delivery Log */}
        <div className="space-y-2">
          <h3 className="text-xs font-bold uppercase tracking-wide text-[#6b675e]">Sent &amp; Retryable Log ({logs.length})</h3>
          <div className="max-h-48 overflow-y-auto rounded-xl border border-[#e3dfd4] dark:border-slate-800">
            <table className="spreadsheet-table text-left text-xs">
              <thead className="bg-[#edeae2] dark:bg-slate-800">
                <tr>
                  <th className="p-2">Time</th>
                  <th className="p-2">Alert</th>
                  <th className="p-2">Recipient</th>
                  <th className="p-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#e3dfd4] dark:divide-slate-800">
                {logs.map((l) => (
                  <tr key={l.id}>
                    <td className="p-2">{formatDateTimeNY(l.sentAt)}</td>
                    <td className="p-2 font-medium">{l.recordTitle}</td>
                    <td className="p-2">{l.recipient}</td>
                    <td className="p-2">
                      {l.status === 'failed' ? (
                        <span className="inline-flex items-center gap-1 text-rose-600">
                          <AlertTriangle className="h-3 w-3" /> Failed (Retryable)
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-emerald-600">
                          <CheckCircle2 className="h-3 w-3" /> {l.status}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </Modal>
  );
};

/**
 * 8. Ask Bill AI — Interactive Financial Assistant over Live State
 */
export const AskBillAIModal: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const { currentMonthData, clientState } = useApp();
  const [question, setQuestion] = useState('');
  const [answers, setAnswers] = useState<{ q: string; a: string }[]>([]);

  const ask = (qText: string) => {
    const q = qText.trim();
    if (!q) return;
    const bills = currentMonthData?.bills || [];
    const ql = q.toLowerCase();
    let reply = '';

    if (ql.includes('interest') || ql.includes('apr') || ql.includes('highest')) {
      const sorted = [...bills]
        .filter((b) => toNum(b.currentBalance) > 0 && toNum(b.apr) > 0)
        .sort((a, b) => toNum(b.currentBalance) * toNum(b.apr) - toNum(a.currentBalance) * toNum(a.apr));
      const top3 = sorted.slice(0, 3).map((b) => {
        const monthlyInt = round2((toNum(b.currentBalance) * toNum(b.apr)) / 100 / 12);
        return `• ${b.name}: ${formatUSD(b.currentBalance)} @ ${b.apr}% APR (~${formatUSD(monthlyInt)}/mo interest)`;
      });
      reply = top3.length ? `Top monthly interest drivers in ${currentMonthData?.month}:\n${top3.join('\n')}` : 'No revolving interest balances found.';
    } else if (ql.includes('unpaid') || ql.includes('due')) {
      const unpaid = bills.filter((b) => b.status !== 'Paid' && b.status !== 'Paid Off');
      const total = round2(unpaid.reduce((s, b) => s + toNum(b.amount), 0));
      reply = `${unpaid.length} unpaid bills in ${currentMonthData?.month} totaling ${formatUSD(total)}:\n${unpaid
        .slice(0, 8)
        .map((b) => `• ${b.name}: ${formatUSD(b.amount)} (Due ${b.due || '—'})`)
        .join('\n')}`;
    } else if (ql.includes('oil')) {
      const readings = clientState?.homeHeatingOil?.readings || [];
      const latest = [...readings].sort((a, b) => b.date.localeCompare(a.date))[0];
      reply = latest
        ? `Latest physical gauge reading (${latest.date}): ${latest.percent}% (~${round2((275 * latest.percent) / 100)} gal). ${latest.note}`
        : 'No heating oil readings recorded.';
    } else if (ql.includes('tax') || ql.includes('yorktown')) {
      const unpaidTax = (clientState?.yorktownTaxes || []).filter((t) => !t.paidDate);
      reply = unpaidTax.length
        ? `Upcoming unpaid Yorktown taxes:\n${unpaidTax.map((t) => `• ${t.description}: ${formatUSD(t.amount)} due ${t.dueDate}`).join('\n')}`
        : 'All recorded Yorktown taxes are marked paid.';
    } else {
      const totalDebt = round2(bills.reduce((s, b) => s + Math.max(0, toNum(b.currentBalance)), 0));
      const mbf = currentMonthData?.monthlyBudgetFund ?? 5000;
      const totalBills = round2(bills.filter((b) => b.status !== 'Paid Off').reduce((s, b) => s + toNum(b.amount), 0));
      reply = `Month ${currentMonthData?.month}: MBF is ${formatUSD(mbf)}, active bills total ${formatUSD(totalBills)}, and total tracked debt balance is ${formatUSD(totalDebt)}. Try asking about "highest interest", "unpaid bills", "heating oil", or "Yorktown taxes".`;
    }

    setAnswers((prev) => [{ q, a: reply }, ...prev]);
    setQuestion('');
  };

  return (
    <Modal open={open} onClose={onClose} title="Ask Bill AI — Financial Query Assistant" size="md">
      <div className="space-y-4">
        <div className="flex flex-wrap gap-1.5">
          {['Highest interest cards?', 'What bills are unpaid?', 'Heating oil status?', 'Upcoming Yorktown taxes?'].map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => ask(preset)}
              className="rounded-lg border border-[#e3dfd4] bg-[#efece4] px-2.5 py-1 text-xs font-medium hover:bg-[#ecfdf5] dark:border-slate-700 dark:bg-slate-800"
            >
              {preset}
            </button>
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            ask(question);
          }}
          className="flex gap-2"
        >
          <input
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask about bills, APR interest, oil, or taxes..."
            className="flex-1 rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
          />
          <button type="submit" className="touch-target inline-flex items-center gap-1 rounded-xl bg-[#1f7a4c] px-4 py-2 text-xs font-semibold text-white">
            <Bot className="h-4 w-4" />
            Ask
          </button>
        </form>

        <div className="max-h-72 space-y-2.5 overflow-y-auto">
          {answers.map((item, idx) => (
            <div key={idx} className="rounded-xl border border-[#e3dfd4] bg-[#efece4] p-3 text-xs dark:border-slate-800 dark:bg-slate-800/40">
              <div className="font-bold text-[#065f46] dark:text-teal-300">Q: {item.q}</div>
              <pre className="mt-1 whitespace-pre-wrap font-sans text-[#4a463f] dark:text-slate-200">{item.a}</pre>
            </div>
          ))}
        </div>
      </div>
    </Modal>
  );
};
