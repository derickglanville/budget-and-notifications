import React, { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Save, Smartphone, Tag } from 'lucide-react';
import { useApp } from '../../context/AppContext.tsx';
import { formatDateNY, formatDateTimeNY, formatMonthLabel } from '../../utils/dates.ts';
import { formatUSD, round2, toNum } from '../../utils/money.ts';
import { Modal } from '../layout/Modal.tsx';

const LINE_OWNERS: Record<string, string> = {
  '914-672-2393': 'Derick',
  '914-953-0851': 'Georgette',
  '914-409-5907': 'Theodore',
  '914-409-5940': 'Shanelle',
  '612-581-0697': 'Patrick',
  '329-333-1007': 'iPad Air (Shared)',
};

export const VerizonModal: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const { clientState, updateClientState, pushToast } = useApp();
  const [tab, setTab] = useState<'bill' | 'planning' | 'discounts' | 'att' | 'notes'>('bill');

  const analysis = clientState?.verizonBillAnalysis;
  const deviceHistory = clientState?.verizonDeviceHistory;
  const discountReminders = clientState?.verizonDiscountReminders || {};
  const attTx = clientState?.attCancellationTransactions || [];
  const attReturns = clientState?.attPhoneReturns as any;
  const [notesText, setNotesText] = useState(clientState?.verizonCellphoneNotes2 || '');

  const ownerForLine = (num: string) => {
    const clean = num.replace(/\s*\(.*?\)/g, '').trim();
    return LINE_OWNERS[clean] || 'Account Line';
  };

  // Device history sorted newest first
  const deviceMonthsDesc = useMemo(() => {
    return [...(deviceHistory?.months || [])].sort((a, b) => b.month.localeCompare(a.month));
  }, [deviceHistory]);

  const allDeviceCols = useMemo(() => {
    const map = new Map<string, { key: string; number: string; device: string }>();
    for (const m of deviceMonthsDesc) {
      for (const d of m.devices || []) {
        if (!map.has(d.key)) {
          map.set(d.key, { key: d.key, number: d.number, device: d.device });
        }
      }
    }
    return Array.from(map.values());
  }, [deviceMonthsDesc]);

  const totalIdentifiedSavings = useMemo(() => {
    if (!analysis?.discounts) return 0;
    return round2(analysis.discounts.reduce((s, d) => s + toNum(d.monthlySavings), 0));
  }, [analysis]);

  const handleSaveNotes = async () => {
    await updateClientState((prev) => ({
      ...prev,
      verizonCellphoneNotes2: notesText,
    }));
    pushToast({ tone: 'success', title: 'Saved Verizon / Cellphone notes' });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Verizon Cellphone Bill Review & Device History"
      subtitle={
        analysis
          ? `${analysis.fileName} · ${analysis.billingPeriod} · Reconciled: ${analysis.bucketReconciled ? 'Yes (within $0.01)' : 'Check'}`
          : 'Synced Verizon bill data'
      }
      size="full"
      allowPopout
    >
      <div className="space-y-4">
        {/* Spec Section 9 Tab Order: Monthly Bill, Account Planning (second), Discounts & Reminders, AT&T Cancellation, Notes */}
        <div className="flex flex-wrap gap-2 border-b border-[#e3dfd4] pb-3 dark:border-slate-800">
          {[
            { id: 'bill', label: 'Monthly Bill' },
            { id: 'planning', label: 'Account Planning' },
            { id: 'discounts', label: 'Discounts & Reminders' },
            { id: 'att', label: 'AT&T Cancellation' },
            { id: 'notes', label: 'Notes' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id as any)}
              className={`touch-target rounded-xl px-3.5 py-2 text-xs font-semibold ${
                tab === t.id
                  ? 'bg-[#1f7a4c] text-white'
                  : 'bg-[#edeae2] text-[#4a463f] hover:bg-[#e3dfd4] dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {tab === 'bill' && analysis && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-xl border border-[#e3dfd4] bg-[#efece4] p-3 dark:border-slate-800 dark:bg-slate-800/50">
                <div className="text-[11px] text-[#6b675e]">Total Due ({analysis.dueDate})</div>
                <div className="text-lg font-bold tabular-nums">{formatUSD(analysis.total)}</div>
                <div className="text-[10px] text-emerald-700 dark:text-emerald-300">
                  vs prior ({formatUSD(analysis.previousTotal)}): {formatUSD(analysis.change)}
                </div>
              </div>
              <div className="rounded-xl border border-[#e3dfd4] bg-[#efece4] p-3 dark:border-slate-800 dark:bg-slate-800/50">
                <div className="text-[11px] text-[#6b675e]">Account-Wide Credits</div>
                <div className="text-lg font-bold tabular-nums text-emerald-600">{formatUSD(analysis.accountWide)}</div>
                <div className="text-[10px] text-[#6b675e]">AutoPay: {analysis.autoPayDate}</div>
              </div>
              <div className="rounded-xl border border-[#e3dfd4] bg-[#efece4] p-3 dark:border-slate-800 dark:bg-slate-800/50">
                <div className="text-[11px] text-[#6b675e]">Monthly Discount Savings</div>
                <div className="text-lg font-bold tabular-nums text-[#1f7a4c] dark:text-teal-300">
                  {formatUSD(totalIdentifiedSavings)}
                </div>
                <div className="text-[10px] text-[#6b675e]">{analysis.discounts?.length || 0} validated credits</div>
              </div>
              <div className="rounded-xl border border-[#e3dfd4] bg-[#efece4] p-3 dark:border-slate-800 dark:bg-slate-800/50">
                <div className="text-[11px] text-[#6b675e]">PDF Reconciliation</div>
                <div className="mt-0.5 flex items-center gap-1.5 text-sm font-bold text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="h-4 w-4" />
                  {analysis.bucketReconciled ? 'Exact ($0.00 diff)' : 'Variance'}
                </div>
                <div className="text-[10px] text-[#6b675e]">Synced: {formatDateTimeNY(deviceHistory?.syncedAt)}</div>
              </div>
            </div>

            {/* Line-by-line charges */}
            <div className="overflow-x-auto rounded-xl border border-[#e3dfd4] dark:border-slate-800">
              <table className="spreadsheet-table text-left text-xs">
                <thead className="bg-[#edeae2] dark:bg-slate-800">
                  <tr>
                    <th className="p-2.5">Owner &amp; Line</th>
                    <th className="p-2.5">Device</th>
                    <th className="p-2.5">Plan</th>
                    <th className="p-2.5 text-right">Plan/Credits</th>
                    <th className="p-2.5 text-right">Net Device Pmt</th>
                    <th className="p-2.5 text-right">Surcharges/Tax</th>
                    <th className="p-2.5 text-right">Line Total</th>
                    <th className="p-2.5">Installment / Payoff</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#e3dfd4] dark:divide-slate-800 tabular-nums">
                  {analysis.lineItems.map((li) => {
                    const dp = li.devicePayments?.[0];
                    const taxSurcharge =
                      toNum(li.components?.['Surcharges']) + toNum(li.components?.['Taxes and government fees']);
                    return (
                      <tr key={li.number}>
                        <td className="p-2.5">
                          <div className="font-bold">{ownerForLine(li.number)}</div>
                          <div className="text-[11px] text-[#6b675e]">{li.number}</div>
                        </td>
                        <td className="p-2.5">{li.device}</td>
                        <td className="p-2.5">{li.plan}</td>
                        <td className="p-2.5 text-right">{formatUSD(li.components?.['Plans and account credits'])}</td>
                        <td className="p-2.5 text-right">{formatUSD(li.components?.['Net device payments'])}</td>
                        <td className="p-2.5 text-right">{formatUSD(taxSurcharge)}</td>
                        <td className="p-2.5 text-right font-bold">{formatUSD(li.amount)}</td>
                        <td className="p-2.5">
                          {dp ? (
                            <div>
                              <span className="font-semibold">
                                Pmt {dp.paymentNumber}/{dp.paymentTotal}
                              </span>{' '}
                              · Rem: <strong>{formatUSD(dp.remainingBalance)}</strong>
                            </div>
                          ) : (
                            '—'
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Descending Device Payoff History Matrix */}
            <div className="space-y-2">
              <h3 className="text-sm font-bold">Monthly Device Payoff History (Newest First)</h3>
              <p className="text-xs text-[#6b675e]">
                A dash (—) means that device had no remaining balance stated on that PDF; it does not prove payoff.
              </p>
              <div className="overflow-x-auto rounded-xl border border-[#e3dfd4] dark:border-slate-800">
                <table className="spreadsheet-table text-left text-xs">
                  <thead className="bg-[#edeae2] dark:bg-slate-800">
                    <tr>
                      <th className="p-2">Bill Month</th>
                      {allDeviceCols.map((col) => (
                        <th key={col.key} className="p-2 text-right">
                          <div>{ownerForLine(col.number)}</div>
                          <div className="text-[10px] font-normal text-[#6b675e]">{col.device}</div>
                        </th>
                      ))}
                      <th className="p-2 text-right">Total Remaining</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#e3dfd4] dark:divide-slate-800 tabular-nums">
                    {deviceMonthsDesc.map((m) => {
                      const dMap = new Map((m.devices || []).map((d) => [d.key, d]));
                      const total = round2((m.devices || []).reduce((s, d) => s + toNum(d.remainingBalance), 0));
                      return (
                        <tr key={m.month}>
                          <td className="whitespace-nowrap p-2 font-semibold">{formatMonthLabel(m.month)}</td>
                          {allDeviceCols.map((col) => {
                            const match = dMap.get(col.key);
                            return (
                              <td key={col.key} className="p-2 text-right">
                                {match ? (
                                  <div>
                                    <div className="font-semibold">{formatUSD(match.remainingBalance)}</div>
                                    <div className="text-[10px] text-[#6b675e]">
                                      {match.paymentNumber}/{match.paymentTotal}
                                    </div>
                                  </div>
                                ) : (
                                  '—'
                                )}
                              </td>
                            );
                          })}
                          <td className="p-2 text-right font-bold">{formatUSD(total)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {tab === 'planning' && analysis && (
          <div className="space-y-4">
            <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
              <strong>Fair-Contribution Note:</strong> Account Planning separates direct line/device planning costs from shared account-wide credits/perks. Georgette&apos;s iPhone 17 Pro Max has <strong>$0 trade-in credit</strong> and is never assigned an imaginary trade-in.
            </div>
            <div className="overflow-x-auto rounded-xl border border-[#e3dfd4] dark:border-slate-800">
              <table className="spreadsheet-table text-left text-xs">
                <thead className="bg-[#edeae2] dark:bg-slate-800">
                  <tr>
                    <th className="p-2.5">Owner</th>
                    <th className="p-2.5">Line</th>
                    <th className="p-2.5">Device</th>
                    <th className="p-2.5 text-right">Promo Credit</th>
                    <th className="p-2.5 text-right">Trade-In Credit</th>
                    <th className="p-2.5 text-right">Direct Line Cost</th>
                    <th className="p-2.5 text-right">Shared Perks Split</th>
                    <th className="p-2.5 text-right">Fair Share</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#e3dfd4] dark:divide-slate-800 tabular-nums">
                  {analysis.lineItems.map((li) => {
                    const sharedSplit = round2(
                      (toNum(analysis.accountWide) +
                        (analysis.perks || []).reduce((s, p) => s + toNum(p.amount), 0)) /
                        Math.max(1, analysis.lineItems.length)
                    );
                    const fair = round2(toNum(li.amount) + sharedSplit);
                    return (
                      <tr key={li.number}>
                        <td className="p-2.5 font-semibold">{ownerForLine(li.number)}</td>
                        <td className="p-2.5">{li.number}</td>
                        <td className="p-2.5">{li.device}</td>
                        <td className="p-2.5 text-right text-emerald-600">{formatUSD(li.devicePromoCredit)}</td>
                        <td className="p-2.5 text-right">{formatUSD(li.tradeInCredit)}</td>
                        <td className="p-2.5 text-right">{formatUSD(li.amount)}</td>
                        <td className="p-2.5 text-right">{formatUSD(sharedSplit)}</td>
                        <td className="p-2.5 text-right font-bold">{formatUSD(fair)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'discounts' && analysis && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 dark:border-emerald-900 dark:bg-emerald-950/30">
                <div className="text-xs text-emerald-800 dark:text-emerald-300">Validated Monthly Savings</div>
                <div className="text-lg font-bold tabular-nums">{formatUSD(totalIdentifiedSavings)}/mo</div>
              </div>
              <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3 dark:border-amber-900 dark:bg-amber-950/30">
                <div className="text-xs text-amber-800 dark:text-amber-300">Projected Bill After Known Expiry</div>
                <div className="text-lg font-bold tabular-nums">
                  {formatUSD(
                    toNum(analysis.total) +
                      (analysis.discounts || [])
                        .filter((d) => d.expires)
                        .reduce((s, d) => s + toNum(d.monthlySavings), 0)
                  )}
                </div>
              </div>
              <div className="rounded-xl border border-[#e3dfd4] bg-[#efece4] p-3 dark:border-slate-800 dark:bg-slate-800/50">
                <div className="text-xs text-[#6b675e]">Action</div>
                <div className="mt-1 text-xs font-semibold">Seek replacement loyalty/autopay discounts before expiry.</div>
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-[#e3dfd4] dark:border-slate-800">
              <table className="spreadsheet-table text-left text-xs">
                <thead className="bg-[#edeae2] dark:bg-slate-800">
                  <tr>
                    <th className="p-2.5">Discount / Credit</th>
                    <th className="p-2.5">Scope</th>
                    <th className="p-2.5 text-right">Lines</th>
                    <th className="p-2.5 text-right">Monthly Savings</th>
                    <th className="p-2.5">Stated End Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#e3dfd4] dark:divide-slate-800 tabular-nums">
                  {analysis.discounts.map((d, idx) => (
                    <tr key={idx}>
                      <td className="p-2.5 font-semibold flex items-center gap-1.5">
                        <Tag className="h-3.5 w-3.5 text-[#1f7a4c]" />
                        {d.name}
                      </td>
                      <td className="p-2.5 capitalize">{d.kind}</td>
                      <td className="p-2.5 text-right">{d.lines}</td>
                      <td className="p-2.5 text-right font-semibold text-emerald-600">{formatUSD(d.monthlySavings)}</td>
                      <td className="p-2.5">
                        {d.expires ? (
                          <span className="font-semibold text-amber-700 dark:text-amber-300">{d.expires}</span>
                        ) : (
                          <span className="text-[#6b675e]">Not stated on PDF (Review)</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'att' && (
          <div className="space-y-4">
            {attReturns && (
              <div className="rounded-xl border border-[#e3dfd4] bg-[#efece4] p-3.5 text-xs dark:border-slate-800 dark:bg-slate-800/50">
                <div className="font-bold">AT&amp;T Return Reference: {attReturns.reference}</div>
                <p className="mt-1 text-[#5c5953] dark:text-slate-300">{attReturns.callNotes}</p>
              </div>
            )}
            <div className="overflow-x-auto rounded-xl border border-[#e3dfd4] dark:border-slate-800">
              <table className="spreadsheet-table text-left text-xs">
                <thead className="bg-[#edeae2] dark:bg-slate-800">
                  <tr>
                    <th className="p-2.5">Date</th>
                    <th className="p-2.5">Type</th>
                    <th className="p-2.5">Description</th>
                    <th className="p-2.5 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#e3dfd4] dark:divide-slate-800 tabular-nums">
                  {attTx.map((t) => (
                    <tr key={t.id}>
                      <td className="p-2.5">{formatDateNY(t.date)}</td>
                      <td className="p-2.5">{t.type}</td>
                      <td className="p-2.5">{t.description}</td>
                      <td className="p-2.5 text-right font-semibold">{formatUSD(t.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'notes' && (
          <div className="space-y-3">
            <textarea
              rows={10}
              value={notesText}
              onChange={(e) => setNotesText(e.target.value)}
              className="w-full rounded-xl border border-[#dcd8ce] bg-[#faf8f4] p-3 text-sm dark:border-slate-700 dark:bg-slate-800"
            />
            <button
              type="button"
              onClick={handleSaveNotes}
              className="touch-target inline-flex items-center gap-1.5 rounded-xl bg-[#1f7a4c] px-4 py-2 text-xs font-semibold text-white hover:bg-[#17613b]"
            >
              <Save className="h-4 w-4" />
              Save Notes
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
};
