import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  ChevronDown,
  ChevronRight,
  CreditCard,
  Sliders,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { useApp } from '../../context/AppContext.tsx';
import { fetchAdminArchives, fetchAllAdminMonths } from '../../services/api.ts';
import type { BillRecord, BillSnapshot, MonthlyBudget } from '../../types/index.ts';
import {
  buildIndexedBalanceSeries,
  calculateBillRowMetrics,
  getBillIdentityKey,
} from '../../utils/billMath.ts';
import { formatDateNY, formatDateTimeNY, formatMonthLabel } from '../../utils/dates.ts';
import { formatPercent, formatUSD, round2, toNum } from '../../utils/money.ts';
import { Modal } from '../layout/Modal.tsx';

/**
 * Individual Bill Balance History Modal (Section 5)
 * Defaults to 1 year, with 6-month / 1-year / All navigation and Prev/Next bill controls.
 */
export const IndividualBillHistoryModal: React.FC<{
  open: boolean;
  onClose: () => void;
  bills: BillRecord[];
  initialBill: BillRecord | null;
}> = ({ open, onClose, bills, initialBill }) => {
  const [allMonths, setAllMonths] = useState<Record<string, MonthlyBudget>>({});
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [rangeMode, setRangeMode] = useState<'6m' | '1y' | 'all'>('1y');

  useEffect(() => {
    if (!open) return;
    fetchAllAdminMonths().then(setAllMonths).catch(() => {});
  }, [open]);

  useEffect(() => {
    if (initialBill && bills.length > 0) {
      const idx = bills.findIndex((b) => b.id === initialBill.id || getBillIdentityKey(b) === getBillIdentityKey(initialBill));
      if (idx >= 0) setSelectedIdx(idx);
    }
  }, [initialBill, bills]);

  const activeBill = bills[selectedIdx] || initialBill;

  const historyRows = useMemo(() => {
    if (!activeBill) return [];
    const key = getBillIdentityKey(activeBill);
    const entries: {
      month: string;
      previousBalance: number;
      currentBalance: number;
      amount: number;
      paidAmount: number;
      status: string;
      paidDate: string;
      diff: number;
    }[] = [];

    for (const ym of Object.keys(allMonths).sort()) {
      const mb = allMonths[ym];
      const match = (mb.bills || []).find(
        (b) => getBillIdentityKey(b) === key || b.name.trim().toLowerCase() === activeBill.name.trim().toLowerCase()
      );
      if (match) {
        entries.push({
          month: ym,
          previousBalance: toNum(match.previousBalance),
          currentBalance: toNum(match.currentBalance),
          amount: toNum(match.amount),
          paidAmount: toNum(match.paidAmount),
          status: match.status,
          paidDate: match.paidDate || '',
          diff: round2(toNum(match.currentBalance) - toNum(match.previousBalance)),
        });
      }
    }

    const sliced =
      rangeMode === '6m' ? entries.slice(-6) : rangeMode === '1y' ? entries.slice(-12) : entries;
    return sliced;
  }, [activeBill, allMonths, rangeMode]);

  const descRows = useMemo(() => [...historyRows].reverse(), [historyRows]);

  const maxBal = Math.max(1, ...historyRows.map((r) => r.currentBalance));

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={activeBill ? `Bill Balance History: ${activeBill.name}` : 'Bill Balance History'}
      subtitle="Descending date table & balance trend from saved Admin months"
      size="lg"
    >
      {activeBill && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={selectedIdx <= 0}
                onClick={() => setSelectedIdx((i) => Math.max(0, i - 1))}
                className="touch-target inline-flex items-center gap-1 rounded-lg border border-[#dcd8ce] px-2.5 py-1.5 text-xs font-medium disabled:opacity-40 dark:border-slate-700"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Prev Bill
              </button>
              <span className="text-xs font-semibold tabular-nums text-[#5c5953] dark:text-slate-300">
                {selectedIdx + 1} / {bills.length}
              </span>
              <button
                type="button"
                disabled={selectedIdx >= bills.length - 1}
                onClick={() => setSelectedIdx((i) => Math.min(bills.length - 1, i + 1))}
                className="touch-target inline-flex items-center gap-1 rounded-lg border border-[#dcd8ce] px-2.5 py-1.5 text-xs font-medium disabled:opacity-40 dark:border-slate-700"
              >
                Next Bill
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="flex rounded-xl bg-[#edeae2] p-1 dark:bg-slate-800">
              {(['6m', '1y', 'all'] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setRangeMode(r)}
                  className={`rounded-lg px-3 py-1 text-xs font-semibold ${
                    rangeMode === r ? 'bg-[#1f7a4c] text-white' : 'text-[#5c5953] dark:text-slate-300'
                  }`}
                >
                  {r === '6m' ? '6 Months' : r === '1y' ? '1 Year' : 'All Saved'}
                </button>
              ))}
            </div>
          </div>

          {/* SVG Line Chart */}
          <div className="rounded-xl border border-[#e3dfd4] bg-[#efece4] p-3 dark:border-slate-800 dark:bg-slate-800/40">
            {historyRows.length < 2 ? (
              <p className="py-6 text-center text-xs text-[#6b675e]">Not enough historical points in this window to draw trend.</p>
            ) : (
              <div>
                <svg viewBox="0 0 640 180" className="h-44 w-full" role="img" aria-label={`Balance history chart for ${activeBill.name}`}>
                  <line x1="40" y1="15" x2="40" y2="150" stroke="currentColor" className="text-slate-300 dark:text-slate-700" />
                  <line x1="40" y1="150" x2="620" y2="150" stroke="currentColor" className="text-slate-300 dark:text-slate-700" />
                  <text x="6" y="22" fontSize="10" fill="currentColor" className="text-[#6b675e]">
                    {formatUSD(maxBal)}
                  </text>
                  <text x="6" y="152" fontSize="10" fill="currentColor" className="text-[#6b675e]">
                    $0
                  </text>
                  <polyline
                    fill="none"
                    stroke="#0f766e"
                    strokeWidth="3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    points={historyRows
                      .map((r, i) => {
                        const x = 45 + (i / Math.max(1, historyRows.length - 1)) * 570;
                        const y = 148 - (r.currentBalance / maxBal) * 128;
                        return `${x},${y}`;
                      })
                      .join(' ')}
                  />
                  {historyRows.map((r, i) => {
                    const x = 45 + (i / Math.max(1, historyRows.length - 1)) * 570;
                    const y = 148 - (r.currentBalance / maxBal) * 128;
                    return (
                      <g key={r.month}>
                        <circle cx={x} cy={y} r="4" fill="#14b8a6">
                          <title>{`${r.month}: ${formatUSD(r.currentBalance)} (Paid: ${formatUSD(r.paidAmount)})`}</title>
                        </circle>
                        {(i === 0 || i === historyRows.length - 1 || i % Math.ceil(historyRows.length / 6) === 0) && (
                          <text x={x - 16} y="168" fontSize="10" fill="currentColor" className="text-[#6b675e]">
                            {r.month}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>
                <p className="mt-1 text-[11px] text-[#6b675e]">
                  Accessible Summary: {historyRows.length} saved months from {historyRows[0]?.month} ({formatUSD(historyRows[0]?.currentBalance)}) to {historyRows[historyRows.length - 1]?.month} ({formatUSD(historyRows[historyRows.length - 1]?.currentBalance)}).
                </p>
              </div>
            )}
          </div>

          {/* Descending Date Table */}
          <div className="overflow-x-auto rounded-xl border border-[#e3dfd4] dark:border-slate-800">
            <table className="spreadsheet-table text-left text-xs">
              <thead className="bg-[#edeae2] dark:bg-slate-800">
                <tr>
                  <th className="p-2.5">Month (Newest First)</th>
                  <th className="p-2.5 text-right">Prev Bal</th>
                  <th className="p-2.5 text-right">Cur Bal</th>
                  <th className="p-2.5 text-right">Net Diff</th>
                  <th className="p-2.5 text-right">Due Amt</th>
                  <th className="p-2.5 text-right">Paid Amt</th>
                  <th className="p-2.5">Status</th>
                  <th className="p-2.5">Paid Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#e3dfd4] dark:divide-slate-800 tabular-nums">
                {descRows.map((r) => (
                  <tr key={r.month}>
                    <td className="p-2.5 font-semibold">{formatMonthLabel(r.month)}</td>
                    <td className="p-2.5 text-right">{formatUSD(r.previousBalance)}</td>
                    <td className="p-2.5 text-right font-semibold">{formatUSD(r.currentBalance)}</td>
                    <td className={`p-2.5 text-right font-medium ${r.diff < 0 ? 'text-emerald-600' : r.diff > 0 ? 'text-rose-600' : ''}`}>
                      {r.diff > 0 ? `+${formatUSD(r.diff)}` : formatUSD(r.diff)}
                    </td>
                    <td className="p-2.5 text-right">{formatUSD(r.amount)}</td>
                    <td className="p-2.5 text-right">{formatUSD(r.paidAmount)}</td>
                    <td className="p-2.5">{r.status}</td>
                    <td className="p-2.5">{r.paidDate ? formatDateNY(r.paidDate) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Modal>
  );
};

/**
 * All Bills Balance Progress, Balance Simulation & Card Finder Modal (Section 5)
 */
export const BalanceAnalyticsModal: React.FC<{
  open: boolean;
  onClose: () => void;
  initialTab?: 'progress' | 'cards' | 'simulation' | 'records';
  currentMonth: MonthlyBudget | null;
  onApplySimulation?: (updatedBills: BillRecord[]) => Promise<void>;
}> = ({ open, onClose, initialTab = 'progress', currentMonth, onApplySimulation }) => {
  const { pushToast } = useApp();
  const [tab, setTab] = useState<'progress' | 'cards' | 'simulation' | 'records'>(initialTab);
  const [allMonths, setAllMonths] = useState<Record<string, MonthlyBudget>>({});
  const [snapshots, setSnapshots] = useState<BillSnapshot[]>([]);
  const [range, setRange] = useState<'6m' | '1y' | 'all'>('1y');
  const [progressView, setProgressView] = useState<'trends' | 'ranked' | 'interest'>('trends');
  const [excludeTF, setExcludeTF] = useState(true);
  const [excludeYorktown, setExcludeYorktown] = useState(true);
  const [latestDetailOpen, setLatestDetailOpen] = useState(false);

  // Simulation state
  const [simPayments, setSimPayments] = useState<Record<string, number>>({});

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (!open) return;
    fetchAllAdminMonths().then(setAllMonths).catch(() => {});
    fetchAdminArchives<BillSnapshot>('billSnapshots', 40).then((r) => setSnapshots(r.items || [])).catch(() => {});
  }, [open]);

  const monthsAsc = useMemo(() => {
    const keys = Object.keys(allMonths).sort();
    if (range === '6m') return keys.slice(-6);
    if (range === '1y') return keys.slice(-12);
    return keys;
  }, [allMonths, range]);

  const indexedSeries = useMemo(
    () =>
      buildIndexedBalanceSeries(allMonths, monthsAsc, {
        excludeThirdFederal: excludeTF,
        excludeYorktownTaxes: excludeYorktown,
      }),
    [allMonths, excludeTF, excludeYorktown, monthsAsc]
  );

  // Latest-month comparison (only same bill identity in both months)
  const latestComparison = useMemo(() => {
    if (monthsAsc.length < 2) return null;
    const prevYM = monthsAsc[monthsAsc.length - 2];
    const currYM = monthsAsc[monthsAsc.length - 1];
    const prevMap = new Map((allMonths[prevYM]?.bills || []).map((b) => [getBillIdentityKey(b), b]));
    const rows: { name: string; prev: number; curr: number; delta: number }[] = [];
    for (const b of allMonths[currYM]?.bills || []) {
      const nameL = b.name.toLowerCase();
      if (excludeTF && nameL.includes('third federal')) continue;
      if (excludeYorktown && (nameL.includes('yorktown') || b.type === 'Taxes')) continue;
      const p = prevMap.get(getBillIdentityKey(b));
      if (!p) continue;
      const prevBal = toNum(p.currentBalance);
      const currBal = toNum(b.currentBalance);
      rows.push({ name: b.name, prev: prevBal, curr: currBal, delta: round2(currBal - prevBal) });
    }
    const netDelta = round2(rows.reduce((s, r) => s + r.delta, 0));
    return { prevYM, currYM, rows: rows.sort((a, b) => a.delta - b.delta), netDelta };
  }, [allMonths, excludeTF, excludeYorktown, monthsAsc]);

  // Credit Cards Comparison (Card Finder - including hidden cards in overall totals)
  const cardComparison = useMemo(() => {
    const keys = Object.keys(allMonths).sort();
    if (keys.length === 0) return { prevYM: '', currYM: '', cards: [], totalPrev: 0, totalCurr: 0 };
    const currYM = currentMonth?.month && allMonths[currentMonth.month] ? currentMonth.month : keys[keys.length - 1];
    const idx = keys.indexOf(currYM);
    const prevYM = idx > 0 ? keys[idx - 1] : currYM;
    const prevMap = new Map((allMonths[prevYM]?.bills || []).map((b) => [getBillIdentityKey(b), b]));

    const cards = (allMonths[currYM]?.bills || [])
      .filter((b) => b.type === 'Credit Card' || b.type === 'Merchant Card')
      .map((b) => {
        const p = prevMap.get(getBillIdentityKey(b));
        const prevBal = p ? toNum(p.currentBalance) : toNum(b.previousBalance);
        const currBal = toNum(b.currentBalance);
        const limit = toNum(b.creditLimit);
        return {
          name: b.name,
          hidden: b.hidden,
          apr: toNum(b.apr),
          limit,
          prevBal,
          currBal,
          change: round2(currBal - prevBal),
          util: limit > 0 ? round2((currBal / limit) * 100) : 0,
          status: b.status,
        };
      });

    return {
      prevYM,
      currYM,
      cards,
      totalPrev: round2(cards.reduce((s, c) => s + c.prevBal, 0)),
      totalCurr: round2(cards.reduce((s, c) => s + c.currBal, 0)),
    };
  }, [allMonths, currentMonth?.month]);

  const COLORS = ['#0f766e', '#2563eb', '#d97706', '#dc2626', '#7c3aed', '#0891b2', '#db2777', '#4f46e5'];

  // Simulation rows
  const simRows = useMemo(() => {
    return (currentMonth?.bills || [])
      .filter((b) => toNum(b.currentBalance) > 0)
      .map((b) => {
        const extra = simPayments[b.id] ?? toNum(b.proposedAmount || b.amount);
        const metrics = calculateBillRowMetrics({ ...b, paidAmount: extra }, 'current');
        const newBal = round2(Math.max(0, toNum(b.currentBalance) - metrics.estimatedPrincipal));
        return { bill: b, simPay: extra, metrics, newBal };
      });
  }, [currentMonth?.bills, simPayments]);

  const handleApplySim = async () => {
    if (!currentMonth || !onApplySimulation) return;
    const nextBills = currentMonth.bills.map((b) => {
      if (simPayments[b.id] === undefined) return b;
      return { ...b, proposedAmount: simPayments[b.id] };
    });
    await onApplySimulation(nextBills);
    pushToast({ tone: 'success', title: 'Applied simulation proposed amounts' });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Balance Progress, Card Finder & Simulation"
      subtitle="Multi-month indexed trajectories, 15-card comparison grid, prospective payoff simulation, and snapshots"
      size="full"
      allowPopout
    >
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2 border-b border-[#e3dfd4] pb-3 dark:border-slate-800">
          {[
            { id: 'progress', label: 'All Bills Balance Progress', icon: <TrendingDown className="h-4 w-4" /> },
            { id: 'cards', label: 'Card Finder & Credit Progress', icon: <CreditCard className="h-4 w-4" /> },
            { id: 'simulation', label: 'Balance Simulation', icon: <Sliders className="h-4 w-4" /> },
            { id: 'records', label: `Bill Records & Snapshots (${snapshots.length})`, icon: <BarChart3 className="h-4 w-4" /> },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id as any)}
              className={`touch-target inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                tab === t.id
                  ? 'bg-[#1f7a4c] text-white'
                  : 'bg-[#edeae2] text-[#4a463f] hover:bg-[#e3dfd4] dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
        </div>

        {tab === 'progress' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex rounded-xl bg-[#edeae2] p-1 dark:bg-slate-800">
                  {(['6m', '1y', 'all'] as const).map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setRange(r)}
                      className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                        range === r ? 'bg-[#1f7a4c] text-white' : 'text-[#5c5953] dark:text-slate-300'
                      }`}
                    >
                      {r === '6m' ? '6 Months' : r === '1y' ? '1 Year (Default)' : 'All Saved'}
                    </button>
                  ))}
                </div>

                <div className="flex rounded-xl bg-[#edeae2] p-1 dark:bg-slate-800">
                  {([
                    { id: 'trends', label: 'Indexed Trend Lines' },
                    { id: 'ranked', label: 'Ranked Changes' },
                    { id: 'interest', label: 'Interest Impact' },
                  ] as const).map((v) => (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => setProgressView(v.id)}
                      className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                        progressView === v.id ? 'bg-[#faf8f4] text-[#1a1917] shadow-xs dark:bg-slate-700 dark:text-white' : 'text-[#5c5953] dark:text-slate-300'
                      }`}
                    >
                      {v.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs">
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={excludeTF} onChange={(e) => setExcludeTF(e.target.checked)} />
                  Exclude Third Federal
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={excludeYorktown} onChange={(e) => setExcludeYorktown(e.target.checked)} />
                  Exclude Yorktown Taxes
                </label>
              </div>
            </div>

            <div className="rounded-xl border border-[#e3dfd4] bg-[#efece4] px-3 py-2 text-xs text-[#5c5953] dark:border-slate-800 dark:bg-slate-800/40 dark:text-slate-300">
              <strong>Methodology:</strong> Per-bill index is <strong>100</strong> at the first nonzero saved balance in the selected window (index 80 = 20% lower than baseline). Exclusions active: {[excludeTF && 'Third Federal', excludeYorktown && 'Yorktown Taxes'].filter(Boolean).join(', ') || 'None'}.
            </div>

            {/* Collapsible Latest-Month Change Panel */}
            {latestComparison && (
              <div className="rounded-xl border border-[#e3dfd4] bg-[#faf8f4] dark:border-slate-800 dark:bg-slate-900">
                <button
                  type="button"
                  onClick={() => setLatestDetailOpen((o) => !o)}
                  className="flex w-full items-center justify-between px-4 py-2.5 text-left text-xs font-semibold"
                >
                  <span className="flex items-center gap-2">
                    {latestDetailOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                    Latest Month Change ({latestComparison.prevYM} → {latestComparison.currYM}): Net{' '}
                    <span className={latestComparison.netDelta <= 0 ? 'text-emerald-600' : 'text-rose-600'}>
                      {latestComparison.netDelta > 0 ? '+' : ''}
                      {formatUSD(latestComparison.netDelta)}
                    </span>{' '}
                    across {latestComparison.rows.length} matched bills
                  </span>
                  <span className="text-slate-400">{latestDetailOpen ? 'Collapse' : 'Expand details'}</span>
                </button>
                {latestDetailOpen && (
                  <div className="grid grid-cols-1 gap-1.5 border-t border-[#e3dfd4] p-3 sm:grid-cols-3 dark:border-slate-800">
                    {latestComparison.rows.map((r) => (
                      <div key={r.name} className="flex items-center justify-between rounded-lg bg-[#efece4] px-2.5 py-1.5 text-xs dark:bg-slate-800/50">
                        <span className="truncate font-medium">{r.name}</span>
                        <span className={`tabular-nums font-semibold ${r.delta < 0 ? 'text-emerald-600' : r.delta > 0 ? 'text-rose-600' : 'text-[#6b675e]'}`}>
                          {r.delta > 0 ? `+${formatUSD(r.delta)}` : formatUSD(r.delta)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {progressView === 'trends' && (
              <div className="rounded-xl border border-[#e3dfd4] bg-[#faf8f4] p-4 dark:border-slate-800 dark:bg-slate-900">
                <svg viewBox="0 0 760 250" className="h-64 w-full" role="img" aria-label="All bills indexed balance progress chart">
                  <line x1="45" y1="20" x2="45" y2="215" stroke="currentColor" className="text-slate-300 dark:text-slate-700" />
                  <line x1="45" y1="215" x2="740" y2="215" stroke="currentColor" className="text-slate-300 dark:text-slate-700" />
                  {/* Index 100 baseline dashed line */}
                  <line x1="45" y1="90" x2="740" y2="90" stroke="#94a3b8" strokeDasharray="4 4" />
                  <text x="6" y="94" fontSize="10" fill="#64748b">100</text>
                  <text x="6" y="26" fontSize="10" fill="#64748b">140</text>
                  <text x="12" y="216" fontSize="10" fill="#64748b">0</text>

                  {indexedSeries.slice(0, 8).map((ser, sIdx) => {
                    const color = COLORS[sIdx % COLORS.length];
                    const pts = ser.points
                      .filter((p) => p.index !== null)
                      .map((p) => {
                        const mIdx = monthsAsc.indexOf(p.month);
                        const x = 50 + (mIdx / Math.max(1, monthsAsc.length - 1)) * 680;
                        const clampedIdx = Math.min(140, Math.max(0, p.index || 0));
                        const y = 215 - (clampedIdx / 140) * 195;
                        return `${x},${y}`;
                      });
                    if (pts.length < 2) return null;
                    return (
                      <polyline
                        key={ser.key}
                        fill="none"
                        stroke={color}
                        strokeWidth="2.5"
                        points={pts.join(' ')}
                      >
                        <title>{`${ser.name}: Baseline ${formatUSD(ser.baselineBalance)} → Latest ${formatUSD(ser.latestBalance)} (Index ${ser.latestIndex})`}</title>
                      </polyline>
                    );
                  })}
                  {monthsAsc.map((m, i) =>
                    i === 0 || i === monthsAsc.length - 1 || i % Math.ceil(monthsAsc.length / 6) === 0 ? (
                      <text
                        key={m}
                        x={45 + (i / Math.max(1, monthsAsc.length - 1)) * 680 - 14}
                        y="236"
                        fontSize="10"
                        fill="#64748b"
                      >
                        {m}
                      </text>
                    ) : null
                  )}
                </svg>

                <div className="mt-3 flex flex-wrap gap-2">
                  {indexedSeries.slice(0, 8).map((ser, sIdx) => (
                    <div key={ser.key} className="flex items-center gap-1.5 rounded-lg border border-[#e3dfd4] px-2 py-1 text-xs dark:border-slate-800">
                      <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: COLORS[sIdx % COLORS.length] }} />
                      <span className="font-medium">{ser.name}</span>
                      <span className="tabular-nums text-[#6b675e]">Idx {ser.latestIndex ?? '—'}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {progressView === 'ranked' && (
              <div className="overflow-x-auto rounded-xl border border-[#e3dfd4] dark:border-slate-800">
                <table className="spreadsheet-table text-left text-xs">
                  <thead className="bg-[#edeae2] dark:bg-slate-800">
                    <tr>
                      <th className="p-2.5">Bill</th>
                      <th className="p-2.5">Type</th>
                      <th className="p-2.5 text-right">Baseline Bal</th>
                      <th className="p-2.5 text-right">Latest Bal</th>
                      <th className="p-2.5 text-right">Change ($)</th>
                      <th className="p-2.5 text-right">Index (100 base)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#e3dfd4] dark:divide-slate-800 tabular-nums">
                    {[...indexedSeries]
                      .sort((a, b) => a.changeDollar - b.changeDollar)
                      .map((s) => (
                        <tr key={s.key}>
                          <td className="p-2.5 font-semibold">{s.name}</td>
                          <td className="p-2.5">{s.type}</td>
                          <td className="p-2.5 text-right">{formatUSD(s.baselineBalance)}</td>
                          <td className="p-2.5 text-right font-semibold">{formatUSD(s.latestBalance)}</td>
                          <td className={`p-2.5 text-right font-semibold ${s.changeDollar <= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                            {s.changeDollar > 0 ? `+${formatUSD(s.changeDollar)}` : formatUSD(s.changeDollar)}
                          </td>
                          <td className="p-2.5 text-right">{s.latestIndex ?? '—'}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}

            {progressView === 'interest' && (
              <div className="overflow-x-auto rounded-xl border border-[#e3dfd4] dark:border-slate-800">
                <table className="spreadsheet-table text-left text-xs">
                  <thead className="bg-[#edeae2] dark:bg-slate-800">
                    <tr>
                      <th className="p-2.5">Account</th>
                      <th className="p-2.5 text-right">APR</th>
                      <th className="p-2.5 text-right">Cur Balance</th>
                      <th className="p-2.5 text-right">Est. Monthly Interest</th>
                      <th className="p-2.5 text-right">Due Amount</th>
                      <th className="p-2.5">Pay More Guidance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#e3dfd4] dark:divide-slate-800 tabular-nums">
                    {(currentMonth?.bills || [])
                      .filter((b) => toNum(b.currentBalance) > 0)
                      .map((b) => {
                        const m = calculateBillRowMetrics(b, 'current');
                        return (
                          <tr key={b.id}>
                            <td className="p-2.5 font-semibold">{b.name}</td>
                            <td className="p-2.5 text-right">{m.apr ? `${m.apr}%` : '—'}</td>
                            <td className="p-2.5 text-right">{formatUSD(b.currentBalance)}</td>
                            <td className="p-2.5 text-right text-amber-700 dark:text-amber-300">
                              {formatUSD(m.estimatedInterest)} {m.interestIsEstimate ? '(Est.)' : ''}
                            </td>
                            <td className="p-2.5 text-right">{formatUSD(b.amount)}</td>
                            <td className="p-2.5 font-medium">{m.payMoreLabel}</td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {tab === 'cards' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div>
                Comparing <strong>{cardComparison.prevYM}</strong> → <strong>{cardComparison.currYM}</strong> · Includes hidden cards in overall totals.
              </div>
              <div className="font-semibold tabular-nums">
                Total Cards: {formatUSD(cardComparison.totalPrev)} → {formatUSD(cardComparison.totalCurr)} (
                <span className={cardComparison.totalCurr - cardComparison.totalPrev <= 0 ? 'text-emerald-600' : 'text-rose-600'}>
                  {formatUSD(cardComparison.totalCurr - cardComparison.totalPrev)}
                </span>
                )
              </div>
            </div>
            <div className="overflow-x-auto rounded-xl border border-[#dcd8ce] dark:border-slate-800">
              <table className="spreadsheet-table text-left text-xs">
                <thead>
                  <tr>
                    <th>Card</th>
                    <th className="text-right">APR</th>
                    <th className="text-right">Prior Bal</th>
                    <th className="text-right">Current Bal</th>
                    <th className="text-right">Change</th>
                    <th className="text-right">Limit</th>
                    <th className="text-right">Util %</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {cardComparison.cards.map((c) => (
                    <tr key={c.name} className={c.hidden ? 'opacity-75' : ''}>
                      <td className="font-semibold">
                        {c.name} {c.hidden && <span className="ml-1 rounded bg-[#edeae2] px-1 text-[10px] dark:bg-slate-700">Hidden</span>}
                      </td>
                      <td className="text-right">{c.apr ? `${c.apr}%` : '—'}</td>
                      <td className="text-right">{formatUSD(c.prevBal)}</td>
                      <td className="text-right font-semibold">{formatUSD(c.currBal)}</td>
                      <td className={`text-right font-semibold ${c.change < 0 ? 'text-emerald-600' : c.change > 0 ? 'text-rose-600' : ''}`}>
                        {c.change > 0 ? `+${formatUSD(c.change)}` : formatUSD(c.change)}
                      </td>
                      <td className="text-right">{c.limit > 0 ? formatUSD(c.limit) : '—'}</td>
                      <td className="text-right">{c.limit > 0 ? formatPercent(c.util) : '—'}</td>
                      <td>{c.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'simulation' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-[#5c5953] dark:text-slate-400">
                Test prospective payments for <strong>{currentMonth?.month}</strong> without changing saved bills until you click Apply.
              </p>
              {onApplySimulation && (
                <button
                  type="button"
                  onClick={handleApplySim}
                  className="touch-target rounded-xl bg-[#1f7a4c] px-4 py-2 text-xs font-semibold text-white hover:bg-[#17613b]"
                >
                  Apply Proposed Amounts to Month
                </button>
              )}
            </div>
            <div className="overflow-x-auto rounded-xl border border-[#e3dfd4] dark:border-slate-800">
              <table className="spreadsheet-table text-left text-xs">
                <thead className="bg-[#edeae2] dark:bg-slate-800">
                  <tr>
                    <th className="p-2.5">Account</th>
                    <th className="p-2.5 text-right">Current Bal</th>
                    <th className="p-2.5 text-right">APR</th>
                    <th className="p-2.5 text-right">Est. Interest</th>
                    <th className="p-2.5 text-right">Prospective Payment ($)</th>
                    <th className="p-2.5 text-right">Est. Principal</th>
                    <th className="p-2.5 text-right">Projected Bal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#e3dfd4] dark:divide-slate-800 tabular-nums">
                  {simRows.map(({ bill, simPay, metrics, newBal }) => (
                    <tr key={bill.id}>
                      <td className="p-2.5 font-semibold">{bill.name}</td>
                      <td className="p-2.5 text-right">{formatUSD(bill.currentBalance)}</td>
                      <td className="p-2.5 text-right">{metrics.apr ? `${metrics.apr}%` : '—'}</td>
                      <td className="p-2.5 text-right text-amber-700 dark:text-amber-300">{formatUSD(metrics.estimatedInterest)}</td>
                      <td className="p-2.5 text-right">
                        <input
                          type="number"
                          step="0.01"
                          min={0}
                          value={simPay}
                          onChange={(e) => setSimPayments((p) => ({ ...p, [bill.id]: Number(e.target.value) }))}
                          className="w-28 rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2 py-1 text-right dark:border-slate-700 dark:bg-slate-800"
                        />
                      </td>
                      <td className="p-2.5 text-right text-emerald-600">{formatUSD(metrics.estimatedPrincipal)}</td>
                      <td className="p-2.5 text-right font-bold">{formatUSD(newBal)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'records' && (
          <div className="space-y-3">
            <p className="text-xs text-[#5c5953] dark:text-slate-400">
              Archived server bill snapshots across saved months (newest first).
            </p>
            <div className="divide-y divide-[#e3dfd4] rounded-xl border border-[#e3dfd4] dark:divide-slate-800 dark:border-slate-800">
              {snapshots.map((s) => (
                <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-xs">
                  <div>
                    <div className="font-semibold">
                      {formatMonthLabel(s.month)} — {s.reason}
                    </div>
                    <div className="text-[#6b675e]">
                      {formatDateTimeNY(s.createdAt)} · by {s.createdByName || s.createdByEmail}
                    </div>
                  </div>
                  <div className="font-semibold tabular-nums">{s.bills?.length || 0} bills</div>
                </div>
              ))}
              {snapshots.length === 0 && (
                <div className="p-6 text-center text-sm text-[#6b675e]">No bill snapshots archived yet.</div>
              )}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
};
