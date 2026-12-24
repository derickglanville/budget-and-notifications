import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  ChevronDown,
  ChevronRight,
  CreditCard,
  Info,
  Sliders,
  Target,
  TrendingDown,
  X,
} from 'lucide-react';
import { useApp } from '../../context/AppContext.tsx';
import { fetchAdminArchives, fetchAllAdminMonths } from '../../services/api.ts';
import type { BillRecord, BillSnapshot, MonthlyBudget } from '../../types/index.ts';
import {
  analyzeBillPayoffOptions,
  buildIndexedBalanceSeries,
  buildMonthlyPayoffScenario,
  buildPayoffPathSeries,
  buildPortfolioAnalyticsSeries,
  buildTwoYearPayoffPlan,
  calculateBillRowMetrics,
  filterUpToCurrentMonth,
  formatBillTicker,
  getBillIdentityKey,
  resolveEndLabelPositions,
  type PayoffStrategyMode,
  type TwoYearBillAllocation,
  type TwoYearPayoffPlanResult,
} from '../../utils/billMath.ts';
import { formatDateNY, formatDateTimeNY, formatMonthLabel, getTodayNY } from '../../utils/dates.ts';
import { formatPercent, formatUSD, round2, toNum } from '../../utils/money.ts';
import { nextSortState, sortArrow, sortByColumn, type SortState } from '../../utils/tableSort.ts';
import { Modal } from '../layout/Modal.tsx';

const VIVID_SERIES_COLORS = [
  '#10b981', // Emerald
  '#38bdf8', // Sky
  '#f59e0b', // Amber
  '#f43f5e', // Rose
  '#a78bfa', // Violet
  '#2dd4bf', // Teal
  '#fb923c', // Orange
  '#ec4899', // Pink
];

/**
 * Formats an array of {x, y} coordinates into a smooth SVG cubic-bezier path
 * or crisp straight polyline when only 2 points exist.
 */
function buildSmoothSvgPath(pts: { x: number; y: number }[]): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  if (pts.length === 2) {
    return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)} L ${pts[1].x.toFixed(1)} ${pts[1].y.toFixed(1)}`;
  }

  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

/**
 * Individual Bill Balance History Modal (Section 5)
 * Displays vivid saved balance history, APR (%) trend line, and <= 24-month Path to $0 when applicable.
 */
export const IndividualBillHistoryModal: React.FC<{
  open: boolean;
  onClose: () => void;
  bills: BillRecord[];
  initialBill: BillRecord | null;
  currentMonth?: string;
  onOpenStrategyPlanner?: () => void;
}> = ({ open, onClose, bills, initialBill, currentMonth, onOpenStrategyPlanner }) => {
  const [allMonths, setAllMonths] = useState<Record<string, MonthlyBudget>>({});
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [rangeMode, setRangeMode] = useState<'6m' | '1y' | 'all'>('1y');
  const [hoverMonth, setHoverMonth] = useState<string | null>(null);
  const [whatIfMonthlyPay, setWhatIfMonthlyPay] = useState<number | null>(null);
  const [histSort, setHistSort] = useState<
    SortState<'month' | 'apr' | 'previousBalance' | 'currentBalance' | 'diff' | 'amount' | 'paidAmount' | 'status' | 'paidDate'>
  >({ key: 'month', dir: 'desc' });

  useEffect(() => {
    if (!open) return;
    setHoverMonth(null);
    setWhatIfMonthlyPay(null);
    fetchAllAdminMonths().then(setAllMonths).catch(() => {});
  }, [open]);

  useEffect(() => {
    if (initialBill && bills.length > 0) {
      const idx = bills.findIndex(
        (b) => b.id === initialBill.id || getBillIdentityKey(b) === getBillIdentityKey(initialBill)
      );
      if (idx >= 0) setSelectedIdx(idx);
    }
    setWhatIfMonthlyPay(null);
  }, [initialBill, bills]);

  const activeBill = bills[selectedIdx] || initialBill;

  const todayYM = getTodayNY().slice(0, 7);

  const historyRows = useMemo(() => {
    if (!activeBill) return [];
    const key = getBillIdentityKey(activeBill);
    const entries: {
      month: string;
      previousBalance: number;
      currentBalance: number;
      amount: number;
      paidAmount: number;
      apr: number;
      status: string;
      paidDate: string;
      diff: number;
    }[] = [];

    for (const ym of filterUpToCurrentMonth(Object.keys(allMonths), todayYM)) {
      const mb = allMonths[ym];
      const match = (mb.bills || []).find(
        (b) => getBillIdentityKey(b) === key || b.name.trim().toLowerCase() === activeBill.name.trim().toLowerCase()
      );
      if (match) {
        const useLive = currentMonth === ym && activeBill;
        const curBal = toNum(useLive ? activeBill.currentBalance : match.currentBalance);
        const prevBal = toNum(useLive ? activeBill.previousBalance : match.previousBalance);
        entries.push({
          month: ym,
          previousBalance: prevBal,
          currentBalance: curBal,
          amount: toNum(useLive ? activeBill.amount : match.amount),
          paidAmount: toNum(useLive ? activeBill.paidAmount : match.paidAmount),
          apr: toNum(useLive ? activeBill.apr : match.apr),
          status: useLive ? activeBill.status : match.status,
          paidDate: (useLive ? activeBill.paidDate : match.paidDate) || '',
          diff: round2(curBal - prevBal),
        });
      }
    }

    return rangeMode === '6m' ? entries.slice(-6) : rangeMode === '1y' ? entries.slice(-12) : entries;
  }, [activeBill, allMonths, currentMonth, rangeMode]);

  const descRows = useMemo(() => [...historyRows].reverse(), [historyRows]);

  const anchorMonth = useMemo(() => {
    if (currentMonth && currentMonth <= todayYM) return currentMonth;
    if (historyRows.length > 0) return historyRows[historyRows.length - 1].month;
    return todayYM;
  }, [currentMonth, historyRows, todayYM]);

  const payoffOptions = useMemo(() => {
    if (!activeBill) return null;
    return analyzeBillPayoffOptions(activeBill, anchorMonth);
  }, [activeBill, anchorMonth]);

  const payoffPath = useMemo(() => {
    if (!activeBill) return null;
    const previewBill =
      whatIfMonthlyPay !== null ? { ...activeBill, proposedAmount: whatIfMonthlyPay } : activeBill;
    return buildPayoffPathSeries(previewBill, anchorMonth, 24);
  }, [activeBill, anchorMonth, whatIfMonthlyPay]);

  const rowMetrics = useMemo(
    () => (activeBill ? calculateBillRowMetrics(activeBill, 'current') : null),
    [activeBill]
  );

  // Unified chronological timeline combining saved window & applicable <= 2-year Path to Zero
  const chartData = useMemo(() => {
    const monthSet = new Set<string>(historyRows.map((r) => r.month));
    if (payoffPath?.applicable) {
      for (const pt of payoffPath.points) monthSet.add(pt.month);
    }
    const timeline = Array.from(monthSet).sort();
    const histMap = new Map(historyRows.map((r) => [r.month, r]));
    const payMap = new Map((payoffPath?.applicable ? payoffPath.points : []).map((p) => [p.month, p]));

    const allBalances = [
      ...historyRows.map((r) => r.currentBalance),
      ...(payoffPath?.applicable ? payoffPath.points.map((p) => p.balance) : []),
    ];
    const maxBalRaw = Math.max(100, ...allBalances);
    const maxBal = Math.ceil((maxBalRaw * 1.1) / 50) * 50;

    const allAprs = [
      ...historyRows.map((r) => r.apr),
      payoffPath?.apr || 0,
      toNum(activeBill?.apr),
    ].filter((v) => v > 0);
    const hasApr = allAprs.length > 0;
    const maxAprRaw = hasApr ? Math.max(...allAprs) : 0;
    const maxApr = hasApr ? Math.max(10, Math.ceil((maxAprRaw + 4) / 5) * 5) : 35;

    return { timeline, histMap, payMap, maxBal, hasApr, maxApr };
  }, [activeBill?.apr, historyRows, payoffPath]);

  const inspectedMonth = hoverMonth || (historyRows.length > 0 ? historyRows[historyRows.length - 1].month : null);
  const inspectedHist = inspectedMonth ? chartData.histMap.get(inspectedMonth) : undefined;
  const inspectedPayoff = inspectedMonth ? chartData.payMap.get(inspectedMonth) : undefined;

  const minHistBal = historyRows.length > 0 ? Math.min(...historyRows.map((r) => r.currentBalance)) : 0;
  const maxHistBal = historyRows.length > 0 ? Math.max(...historyRows.map((r) => r.currentBalance)) : 0;
  const windowDelta =
    historyRows.length >= 2
      ? round2(historyRows[historyRows.length - 1].currentBalance - historyRows[0].currentBalance)
      : 0;

  // Chart coordinates (extra right gutter for end-of-line ticker badges)
  const W = 840;
  const H = 250;
  const PAD_L = 64;
  const PAD_R = 136;
  const PAD_T = 20;
  const PAD_B = 34;
  const PLOT_W = W - PAD_L - PAD_R;
  const PLOT_H = H - PAD_T - PAD_B;

  const xForIdx = (idx: number, total: number) =>
    PAD_L + (idx / Math.max(1, total - 1)) * PLOT_W;
  const yForBal = (val: number) =>
    PAD_T + PLOT_H - (Math.max(0, val) / Math.max(1, chartData.maxBal)) * PLOT_H;
  const yForApr = (apr: number) =>
    PAD_T + PLOT_H - (Math.max(0, apr) / Math.max(1, chartData.maxApr)) * PLOT_H;

  const histPoints = chartData.timeline
    .map((m, idx) => {
      const r = chartData.histMap.get(m);
      if (!r) return null;
      return { month: m, x: xForIdx(idx, chartData.timeline.length), y: yForBal(r.currentBalance), row: r };
    })
    .filter((v): v is NonNullable<typeof v> => v !== null);

  const payoffCurvePoints = chartData.timeline
    .map((m, idx) => {
      const p = chartData.payMap.get(m);
      if (!p) return null;
      return { month: m, x: xForIdx(idx, chartData.timeline.length), y: yForBal(p.balance), point: p };
    })
    .filter((v): v is NonNullable<typeof v> => v !== null);

  const aprPoints = chartData.hasApr
    ? chartData.timeline
        .map((m, idx) => {
          const h = chartData.histMap.get(m);
          const p = chartData.payMap.get(m);
          const apr = h && h.apr > 0 ? h.apr : p ? p.apr : 0;
          if (apr <= 0) return null;
          return { month: m, x: xForIdx(idx, chartData.timeline.length), y: yForApr(apr), apr };
        })
        .filter((v): v is NonNullable<typeof v> => v !== null)
    : [];

  const histPathD = buildSmoothSvgPath(histPoints);
  const histAreaD =
    histPoints.length >= 2
      ? `${histPathD} L ${histPoints[histPoints.length - 1].x.toFixed(1)} ${(PAD_T + PLOT_H).toFixed(1)} L ${histPoints[0].x.toFixed(1)} ${(PAD_T + PLOT_H).toFixed(1)} Z`
      : '';
  const payoffPathD = buildSmoothSvgPath(payoffCurvePoints);
  const payoffAreaD =
    payoffCurvePoints.length >= 2
      ? `${payoffPathD} L ${payoffCurvePoints[payoffCurvePoints.length - 1].x.toFixed(1)} ${(PAD_T + PLOT_H).toFixed(1)} L ${payoffCurvePoints[0].x.toFixed(1)} ${(PAD_T + PLOT_H).toFixed(1)} Z`
      : '';
  const aprPathD = buildSmoothSvgPath(aprPoints);
  const anchorIdx = chartData.timeline.indexOf(anchorMonth);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={activeBill ? `Bill Balance History: ${activeBill.name}` : 'Bill Balance History'}
      subtitle="Saved balance history, interest rate (APR), and <= 2-year path to $0 projection"
      size="lg"
    >
      {activeBill && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={selectedIdx <= 0}
                onClick={() => {
                  setHoverMonth(null);
                  setWhatIfMonthlyPay(null);
                  setSelectedIdx((i) => Math.max(0, i - 1));
                }}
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
                onClick={() => {
                  setHoverMonth(null);
                  setWhatIfMonthlyPay(null);
                  setSelectedIdx((i) => Math.min(bills.length - 1, i + 1));
                }}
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
                  onClick={() => {
                    setHoverMonth(null);
                    setRangeMode(r);
                  }}
                  className={`rounded-lg px-3 py-1 text-xs font-semibold transition ${
                    rangeMode === r ? 'bg-[#1f7a4c] text-white shadow-xs' : 'text-[#5c5953] dark:text-slate-300'
                  }`}
                >
                  {r === '6m' ? '6 Months' : r === '1y' ? '1 Year' : 'All Saved'}
                </button>
              ))}
            </div>
          </div>

          {/* Vivid KPI Strip */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3 py-2">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-300">
                Current Balance
              </div>
              <div className="text-base font-bold tabular-nums">{formatUSD(activeBill.currentBalance)}</div>
              <div className={`text-[10px] font-medium tabular-nums ${windowDelta <= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-500'}`}>
                Window {windowDelta > 0 ? `+${formatUSD(windowDelta)}` : formatUSD(windowDelta)}
              </div>
            </div>

            <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-300">
                Interest Rate (APR)
              </div>
              <div className="text-base font-bold tabular-nums">
                {toNum(activeBill.apr) > 0 ? `${toNum(activeBill.apr).toFixed(2)}%` : '0.00%'}
              </div>
              <div className="text-[10px] text-[#6b675e] dark:text-slate-400 tabular-nums">
                {rowMetrics && rowMetrics.estimatedInterest > 0
                  ? `Est. ${formatUSD(rowMetrics.estimatedInterest)}/mo interest`
                  : 'No interest charge'}
              </div>
            </div>

            <div className="rounded-xl border border-slate-500/20 bg-[#efece4] px-3 py-2 dark:border-slate-700 dark:bg-slate-800/60">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-[#5c5953] dark:text-slate-400">
                Window Range
              </div>
              <div className="text-xs font-bold tabular-nums">
                Low {formatUSD(minHistBal)}
              </div>
              <div className="text-xs font-bold tabular-nums text-[#5c5953] dark:text-slate-300">
                High {formatUSD(maxHistBal)}
              </div>
            </div>

            <div
              className={`rounded-xl border px-3 py-2 ${
                payoffPath?.applicable
                  ? 'border-cyan-500/30 bg-cyan-500/10'
                  : 'border-slate-500/20 bg-[#efece4] dark:border-slate-700 dark:bg-slate-800/60'
              }`}
            >
              <div className="text-[10px] font-semibold uppercase tracking-wide text-cyan-700 dark:text-cyan-300">
                Path to Zero (≤ 2 Yr)
              </div>
              {payoffPath?.applicable ? (
                <>
                  <div className="text-base font-bold tabular-nums text-cyan-700 dark:text-cyan-300">
                    {payoffPath.payoffMonths} mo → {payoffPath.payoffMonth ? formatMonthLabel(payoffPath.payoffMonth) : ''}
                  </div>
                  <div className="text-[10px] text-[#5c5953] dark:text-slate-300 tabular-nums">
                    At {formatUSD(payoffPath.monthlyPayment)}/mo
                  </div>
                </>
              ) : (
                <>
                  <div className="text-xs font-bold">
                    {payoffPath?.reason === 'zero-balance'
                      ? 'Already $0 Balance'
                      : payoffPath?.reason === 'interest-exceeds-payment'
                      ? 'Payment <= Monthly Int.'
                      : payoffPath?.reason === 'no-payment'
                      ? 'No Monthly Payment'
                      : 'Exceeds 24 Months'}
                  </div>
                  <div className="text-[10px] text-[#6b675e] dark:text-slate-400 tabular-nums">
                    {payoffPath && payoffPath.required24MonthPayment > 0 && payoffOptions
                      ? payoffOptions.currentPayment > 0 && payoffPath.required24MonthPayment > payoffOptions.currentPayment
                        ? `+${formatUSD(round2(payoffPath.required24MonthPayment - payoffOptions.currentPayment))}/mo needed (${formatUSD(payoffPath.required24MonthPayment)}/mo)`
                        : `Needs ${formatUSD(payoffPath.required24MonthPayment)}/mo for 24-mo $0`
                      : 'No projection required'}
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Interactive 2-Year or Less Payoff Decision Guide */}
          {payoffOptions && payoffOptions.balance > 0 && (
            <div className="rounded-xl border border-cyan-500/25 bg-[#efece4] p-3.5 dark:border-cyan-500/20 dark:bg-slate-800/50">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="flex items-center gap-1.5 text-xs font-bold text-[#1a1917] dark:text-white">
                    <Target className="h-3.5 w-3.5 text-cyan-500" />
                    How to Pay Off {activeBill.name} in 2 Years or Less
                  </h4>
                  <p className="text-[11px] text-[#5c5953] dark:text-slate-400 tabular-nums">
                    Minimum Due: <strong>{formatUSD(payoffOptions.minimumDue)}/mo</strong> (
                    {payoffOptions.minimumSchedule.payoffMonths
                      ? `${payoffOptions.minimumSchedule.payoffMonths} mo · ${formatUSD(payoffOptions.minimumSchedule.totalInterest ?? 0)} int.`
                      : 'exceeds 360 mo / interest-heavy'}
                    ) · Current Payment: <strong>{formatUSD(payoffOptions.currentPayment)}/mo</strong> (
                    {payoffOptions.currentSchedule.payoffMonths
                      ? `${payoffOptions.currentSchedule.payoffMonths} mo · ${formatUSD(payoffOptions.currentSchedule.totalInterest ?? 0)} int.`
                      : 'interest-heavy'}
                    )
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {whatIfMonthlyPay !== null && (
                    <button
                      type="button"
                      onClick={() => setWhatIfMonthlyPay(null)}
                      className="rounded-lg border border-[#dcd8ce] px-2.5 py-1 text-[11px] font-semibold hover:bg-[#e3dfd4] dark:border-slate-600 dark:hover:bg-slate-700"
                    >
                      Reset Chart Line
                    </button>
                  )}
                  {onOpenStrategyPlanner && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenStrategyPlanner();
                      }}
                      className="rounded-lg bg-cyan-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-cyan-700"
                    >
                      Compare All Bills (2-Yr Strategy) →
                    </button>
                  )}
                </div>
              </div>

              <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-3">
                {payoffOptions.targets.map((tgt) => {
                  const isPlotted =
                    whatIfMonthlyPay !== null && Math.abs(whatIfMonthlyPay - tgt.requiredMonthlyPayment) < 0.05;
                  return (
                    <div
                      key={tgt.months}
                      className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs transition ${
                        isPlotted
                          ? 'border-cyan-500 bg-cyan-500/15'
                          : 'border-[#dcd8ce] bg-[#faf8f4] dark:border-slate-700 dark:bg-slate-900/70'
                      }`}
                    >
                      <div className="min-w-0 tabular-nums">
                        <div className="font-bold">
                          {tgt.months} Months ({formatMonthLabel(tgt.payoffMonth)})
                        </div>
                        <div className="text-[11px] text-[#5c5953] dark:text-slate-300">
                          Pay <strong>{formatUSD(tgt.requiredMonthlyPayment)}/mo</strong>{' '}
                          {tgt.extraOverCurrent > 0 ? (
                            <span className="text-amber-600 dark:text-amber-300">
                              (+{formatUSD(tgt.extraOverCurrent)}/mo)
                            </span>
                          ) : (
                            <span className="text-emerald-600 dark:text-emerald-400">(Already on pace)</span>
                          )}
                        </div>
                        <div className="text-[10px] text-[#6b675e] dark:text-slate-400">
                          Total Int: {formatUSD(tgt.totalInterest)}
                          {tgt.interestSavedVsCurrent !== null && tgt.interestSavedVsCurrent > 0
                            ? ` · Saves ${formatUSD(tgt.interestSavedVsCurrent)}`
                            : tgt.interestSavedVsMinimum !== null && tgt.interestSavedVsMinimum > 0
                            ? ` · Saves ${formatUSD(tgt.interestSavedVsMinimum)} vs min`
                            : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setWhatIfMonthlyPay(isPlotted ? null : tgt.requiredMonthlyPayment)
                        }
                        className={`shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-semibold ${
                          isPlotted
                            ? 'bg-cyan-600 text-white'
                            : 'bg-[#edeae2] text-[#1a1917] hover:bg-cyan-600 hover:text-white dark:bg-slate-800 dark:text-slate-200'
                        }`}
                      >
                        {isPlotted ? 'Plotted' : 'Plot Path'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Vivid Dual-Axis SVG Chart */}
          <div className="rounded-xl border border-[#dcd8ce] bg-gradient-to-b from-[#faf8f4] to-[#f1ede3] p-3.5 shadow-sm dark:border-slate-700/80 dark:from-slate-900 dark:to-slate-950">
            {chartData.timeline.length < 2 ? (
              <p className="py-8 text-center text-xs text-[#6b675e]">Not enough historical points in this window to draw trend.</p>
            ) : (
              <div>
                {/* Legend & Active Point Inspector */}
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-300">
                      <span className="h-2.5 w-2.5 rounded-full bg-emerald-500 shadow-[0_0_8px_#10b981]" />
                      Saved Balance ($)
                    </span>
                    {payoffPath?.applicable && (
                      <span className="inline-flex items-center gap-1.5 font-semibold text-cyan-700 dark:text-cyan-300">
                        <span className="inline-block h-0.5 w-4 border-t-2 border-dashed border-cyan-400" />
                        Path to $0 ({payoffPath.payoffMonths} mo)
                      </span>
                    )}
                    {chartData.hasApr && (
                      <span className="inline-flex items-center gap-1.5 font-semibold text-amber-700 dark:text-amber-300">
                        <span className="h-2.5 w-2.5 rotate-45 rounded-[2px] bg-amber-400 shadow-[0_0_8px_#f59e0b]" />
                        Interest Rate (APR %)
                      </span>
                    )}
                  </div>

                  {inspectedMonth && (
                    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#dcd8ce] bg-[#faf8f4]/90 px-2.5 py-1 text-[11px] font-medium tabular-nums dark:border-slate-700 dark:bg-slate-800/80">
                      <span className="font-bold text-[#1a1917] dark:text-white">{formatMonthLabel(inspectedMonth)}</span>
                      {inspectedHist && (
                        <span>
                          Saved: <strong className="text-emerald-600 dark:text-emerald-400">{formatUSD(inspectedHist.currentBalance)}</strong>
                        </span>
                      )}
                      {inspectedPayoff && (
                        <span>
                          Path to $0: <strong className="text-cyan-600 dark:text-cyan-300">{formatUSD(inspectedPayoff.balance)}</strong>
                        </span>
                      )}
                      {(inspectedHist?.apr || inspectedPayoff?.apr) ? (
                        <span>
                          APR: <strong className="text-amber-600 dark:text-amber-300">{(inspectedHist?.apr || inspectedPayoff?.apr || 0).toFixed(2)}%</strong>
                        </span>
                      ) : null}
                      {inspectedHist && (
                        <span className="text-[#6b675e] dark:text-slate-400">Paid {formatUSD(inspectedHist.paidAmount)}</span>
                      )}
                    </div>
                  )}
                </div>

                <svg
                  viewBox={`0 0 ${W} ${H}`}
                  className="h-56 w-full select-none"
                  role="img"
                  aria-label={`Balance, interest rate, and payoff chart for ${activeBill.name}`}
                  onMouseLeave={() => setHoverMonth(null)}
                >
                  <defs>
                    <linearGradient id="billBalAreaGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#10b981" stopOpacity="0.35" />
                      <stop offset="65%" stopColor="#06b6d4" stopOpacity="0.1" />
                      <stop offset="100%" stopColor="#06b6d4" stopOpacity="0.01" />
                    </linearGradient>
                    <linearGradient id="billPayoffAreaGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.22" />
                      <stop offset="100%" stopColor="#22d3ee" stopOpacity="0.0" />
                    </linearGradient>
                    <filter id="vividLineGlow" x="-10%" y="-20%" width="120%" height="140%">
                      <feDropShadow dx="0" dy="2" stdDeviation="2.5" floodColor="#10b981" floodOpacity="0.35" />
                    </filter>
                  </defs>

                  {/* Horizontal Gridlines & Left/Right Axis Ticks */}
                  {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                    const y = PAD_T + PLOT_H * (1 - frac);
                    const balTick = round2(chartData.maxBal * frac);
                    const aprTick = round2(chartData.maxApr * frac);
                    return (
                      <g key={frac}>
                        <line
                          x1={PAD_L}
                          y1={y}
                          x2={W - PAD_R}
                          y2={y}
                          stroke="currentColor"
                          strokeDasharray={frac === 0 ? undefined : '3 4'}
                          className={frac === 0 ? 'text-slate-400/70 dark:text-slate-600' : 'text-slate-300/60 dark:text-slate-700/70'}
                        />
                        <text
                          x={PAD_L - 8}
                          y={y + 3.5}
                          textAnchor="end"
                          fontSize="10"
                          fontWeight="600"
                          fill="currentColor"
                          className="text-[#5c5953] dark:text-slate-400 tabular-nums"
                        >
                          {balTick >= 1000 ? `$${(balTick / 1000).toFixed(1)}k` : `$${balTick.toFixed(0)}`}
                        </text>
                        {chartData.hasApr && (
                          <text
                            x={W - PAD_R + 8}
                            y={y + 3.5}
                            textAnchor="start"
                            fontSize="10"
                            fontWeight="600"
                            fill="#f59e0b"
                            className="tabular-nums"
                          >
                            {aprTick.toFixed(0)}%
                          </text>
                        )}
                      </g>
                    );
                  })}

                  {/* Anchor vertical divider when payoff forecast extends forward */}
                  {payoffPath?.applicable && anchorIdx >= 0 && (
                    <g>
                      <line
                        x1={xForIdx(anchorIdx, chartData.timeline.length)}
                        y1={PAD_T}
                        x2={xForIdx(anchorIdx, chartData.timeline.length)}
                        y2={PAD_T + PLOT_H}
                        stroke="#22d3ee"
                        strokeOpacity="0.45"
                        strokeDasharray="2 3"
                      />
                      <text
                        x={xForIdx(anchorIdx, chartData.timeline.length) + 4}
                        y={PAD_T + 11}
                        fontSize="9"
                        fontWeight="700"
                        fill="#22d3ee"
                      >
                        PAYOFF FORECAST →
                      </text>
                    </g>
                  )}

                  {/* Area fills */}
                  {histAreaD && <path d={histAreaD} fill="url(#billBalAreaGrad)" />}
                  {payoffAreaD && <path d={payoffAreaD} fill="url(#billPayoffAreaGrad)" />}

                  {/* Hover crosshair */}
                  {inspectedMonth && chartData.timeline.includes(inspectedMonth) && (
                    <line
                      x1={xForIdx(chartData.timeline.indexOf(inspectedMonth), chartData.timeline.length)}
                      y1={PAD_T}
                      x2={xForIdx(chartData.timeline.indexOf(inspectedMonth), chartData.timeline.length)}
                      y2={PAD_T + PLOT_H}
                      stroke="#94a3b8"
                      strokeOpacity="0.6"
                      strokeWidth="1.2"
                    />
                  )}

                  {/* Series 2: Path to Zero Balance (dashed vivid cyan) */}
                  {payoffPathD && (
                    <path
                      d={payoffPathD}
                      fill="none"
                      stroke="#22d3ee"
                      strokeWidth="2.8"
                      strokeDasharray="7 4"
                      strokeLinecap="round"
                    />
                  )}

                  {/* Series 1: Saved Balance (vivid emerald with glow) */}
                  {histPathD && (
                    <path
                      d={histPathD}
                      fill="none"
                      stroke="#10b981"
                      strokeWidth="3.2"
                      strokeLinecap="round"
                      filter="url(#vividLineGlow)"
                    />
                  )}

                  {/* Series 3: Interest Rate (APR %) line */}
                  {aprPathD && (
                    <path
                      d={aprPathD}
                      fill="none"
                      stroke="#f59e0b"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                    />
                  )}

                  {/* Data markers */}
                  {aprPoints.map((pt, i) => {
                    const isActive = inspectedMonth === pt.month;
                    if (
                      !isActive &&
                      aprPoints.length > 14 &&
                      i !== 0 &&
                      i !== aprPoints.length - 1 &&
                      i % Math.ceil(aprPoints.length / 8) !== 0
                    ) {
                      return null;
                    }
                    return (
                      <rect
                        key={`apr-${pt.month}`}
                        x={pt.x - (isActive ? 4 : 2.8)}
                        y={pt.y - (isActive ? 4 : 2.8)}
                        width={isActive ? 8 : 5.6}
                        height={isActive ? 8 : 5.6}
                        rx="1.5"
                        transform={`rotate(45 ${pt.x} ${pt.y})`}
                        fill="#fbbf24"
                        stroke="#0f172a"
                        strokeWidth="1.2"
                      />
                    );
                  })}

                  {payoffCurvePoints.map((pt, i) => {
                    const isLast = i === payoffCurvePoints.length - 1;
                    const isActive = inspectedMonth === pt.month;
                    if (!isLast && !isActive && i % Math.max(1, Math.ceil(payoffCurvePoints.length / 6)) !== 0) {
                      return null;
                    }
                    return (
                      <g key={`pay-${pt.month}`}>
                        {isLast && (
                          <circle cx={pt.x} cy={pt.y} r="9" fill="#22d3ee" fillOpacity="0.24" />
                        )}
                        <circle
                          cx={pt.x}
                          cy={pt.y}
                          r={isLast || isActive ? 5 : 3.2}
                          fill="#22d3ee"
                          stroke="#0f172a"
                          strokeWidth="1.4"
                        />
                        {isLast && (
                          <text
                            x={pt.x - 6}
                            y={pt.y - 11}
                            textAnchor="end"
                            fontSize="9.5"
                            fontWeight="700"
                            fill="#22d3ee"
                          >
                            $0 ({pt.month})
                          </text>
                        )}
                      </g>
                    );
                  })}

                  {histPoints.map((pt) => {
                    const isActive = inspectedMonth === pt.month;
                    const fillColor = pt.row.diff > 0 ? '#f43f5e' : '#10b981';
                    return (
                      <g key={`bal-${pt.month}`}>
                        {isActive && <circle cx={pt.x} cy={pt.y} r="8" fill={fillColor} fillOpacity="0.25" />}
                        <circle
                          cx={pt.x}
                          cy={pt.y}
                          r={isActive ? 5 : 3.8}
                          fill={fillColor}
                          stroke="#0f172a"
                          strokeWidth="1.4"
                        >
                          <title>{`${pt.month}: ${formatUSD(pt.row.currentBalance)} · APR ${pt.row.apr}% · Paid ${formatUSD(pt.row.paidAmount)}`}</title>
                        </circle>
                      </g>
                    );
                  })}

                  {/* X-axis Month Ticks + Full-Height Interactive Hover Hit Targets */}
                  {chartData.timeline.map((m, idx) => {
                    const x = xForIdx(idx, chartData.timeline.length);
                    const total = chartData.timeline.length;
                    const step = Math.max(1, Math.ceil(total / 7));
                    const showTick = idx === 0 || idx === total - 1 || idx % step === 0;
                    const sliceW = PLOT_W / Math.max(1, total - 1);
                    return (
                      <g key={`tick-${m}`}>
                        {showTick && (
                          <text
                            x={x}
                            y={H - 10}
                            textAnchor={idx === 0 ? 'start' : idx === total - 1 ? 'end' : 'middle'}
                            fontSize="10"
                            fontWeight="500"
                            fill="currentColor"
                            className="text-[#6b675e] dark:text-slate-400 tabular-nums"
                          >
                            {m}
                          </text>
                        )}
                        <rect
                          x={x - sliceW / 2}
                          y={PAD_T}
                          width={Math.max(10, sliceW)}
                          height={PLOT_H}
                          fill="transparent"
                          className="cursor-crosshair"
                          onMouseEnter={() => setHoverMonth(m)}
                          onClick={() => setHoverMonth(m)}
                        />
                      </g>
                    );
                  })}

                  {/* End-of-series stock-style ticker tags */}
                  {(() => {
                    const tickerBase = formatBillTicker(activeBill.name);
                    const lastHist = histPoints[histPoints.length - 1];
                    const lastPay = payoffCurvePoints[payoffCurvePoints.length - 1];
                    const lastApr = aprPoints[aprPoints.length - 1];
                    const endItems: {
                      id: string;
                      idealY: number;
                      endX: number;
                      endY: number;
                      ticker: string;
                      valText: string;
                      color: string;
                    }[] = [];

                    if (lastHist) {
                      endItems.push({
                        id: 'bal',
                        idealY: lastHist.y,
                        endX: lastHist.x,
                        endY: lastHist.y,
                        ticker: tickerBase,
                        valText: lastHist.row.currentBalance >= 1000
                          ? `$${(lastHist.row.currentBalance / 1000).toFixed(1)}k`
                          : `$${lastHist.row.currentBalance.toFixed(0)}`,
                        color: '#10b981',
                      });
                    }
                    if (lastPay) {
                      endItems.push({
                        id: 'path',
                        idealY: lastPay.y,
                        endX: lastPay.x,
                        endY: lastPay.y,
                        ticker: 'PATH',
                        valText: `$0 (${payoffPath?.payoffMonths ?? 0}m)`,
                        color: '#22d3ee',
                      });
                    }
                    if (lastApr) {
                      endItems.push({
                        id: 'apr',
                        idealY: lastApr.y,
                        endX: lastApr.x,
                        endY: lastApr.y,
                        ticker: 'APR',
                        valText: `${lastApr.apr.toFixed(1)}%`,
                        color: '#f59e0b',
                      });
                    }

                    const resolved = resolveEndLabelPositions(endItems, 21, PAD_T + 8, PAD_T + PLOT_H - 8);
                    const pillX = W - 98;
                    return endItems.map((item) => {
                      const labelY = resolved.get(item.id) ?? item.idealY;
                      return (
                        <g key={`end-${item.id}`}>
                          <polyline
                            fill="none"
                            stroke={item.color}
                            strokeOpacity="0.65"
                            strokeWidth="1"
                            strokeDasharray="2 2"
                            points={`${item.endX},${item.endY} ${pillX - 6},${labelY}`}
                          />
                          <rect
                            x={pillX}
                            y={labelY - 9}
                            width="94"
                            height="18"
                            rx="5"
                            fill="#0f172a"
                            fillOpacity="0.92"
                            stroke={item.color}
                            strokeWidth="1.2"
                          />
                          <text x={pillX + 6} y={labelY + 3.5} fontSize="9.5" fontWeight="800" fill={item.color}>
                            {item.ticker}
                          </text>
                          <text
                            x={pillX + 88}
                            y={labelY + 3.5}
                            textAnchor="end"
                            fontSize="9.5"
                            fontWeight="700"
                            fill="#f8fafc"
                            className="tabular-nums"
                          >
                            {item.valText}
                          </text>
                        </g>
                      );
                    });
                  })()}
                </svg>

                <p className="mt-1 text-[11px] text-[#6b675e] dark:text-slate-400">
                  Accessible Summary: {historyRows.length} saved months from {historyRows[0]?.month} ({formatUSD(historyRows[0]?.currentBalance)}) to {historyRows[historyRows.length - 1]?.month} ({formatUSD(historyRows[historyRows.length - 1]?.currentBalance)})
                  {chartData.hasApr ? ` · Current APR ${toNum(activeBill.apr).toFixed(2)}%` : ''}
                  {payoffPath?.applicable ? ` · Projected $0 in ${payoffPath.payoffMonths} months (${payoffPath.payoffMonth})` : ''}.
                </p>
              </div>
            )}
          </div>

          {/* Descending Date Table */}
          <div className="overflow-x-auto rounded-xl border border-[#e3dfd4] dark:border-slate-800">
            <table className="spreadsheet-table text-left text-xs">
              <thead className="bg-[#edeae2] dark:bg-slate-800">
                <tr>
                  {(
                    [
                      ['month', 'Month', 'p-2.5'],
                      ['apr', 'APR', 'p-2.5 text-right'],
                      ['previousBalance', 'Prev Bal', 'p-2.5 text-right'],
                      ['currentBalance', 'Cur Bal', 'p-2.5 text-right'],
                      ['diff', 'Net Diff', 'p-2.5 text-right'],
                      ['amount', 'Due Amt', 'p-2.5 text-right'],
                      ['paidAmount', 'Paid Amt', 'p-2.5 text-right'],
                      ['status', 'Status', 'p-2.5'],
                      ['paidDate', 'Paid Date', 'p-2.5'],
                    ] as const
                  ).map(([k, lbl, cls]) => (
                    <th
                      key={k}
                      onClick={() => setHistSort((s) => nextSortState(s, k, k === 'month' ? 'desc' : 'asc'))}
                      aria-sort={histSort.key === k ? (histSort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                      title="Click to sort ascending / descending"
                      className={`${cls} cursor-pointer select-none hover:text-[#1f7a4c] dark:hover:text-teal-300`}
                    >
                      {lbl}
                      {sortArrow(histSort, k)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#e3dfd4] tabular-nums dark:divide-slate-800">
                {sortByColumn(descRows, histSort, (r, k) => {
                  switch (k) {
                    case 'apr':
                      return r.apr > 0 ? r.apr : null;
                    case 'paidDate':
                      return r.paidDate || '';
                    default:
                      return r[k];
                  }
                }).map((r) => (
                  <tr
                    key={r.month}
                    onMouseEnter={() => setHoverMonth(r.month)}
                    className={hoverMonth === r.month ? 'bg-emerald-500/10' : ''}
                  >
                    <td className="p-2.5 font-semibold">{formatMonthLabel(r.month)}</td>
                    <td className="p-2.5 text-right text-amber-600 dark:text-amber-300">
                      {r.apr > 0 ? `${r.apr.toFixed(2)}%` : '—'}
                    </td>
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
  initialTab?: 'progress' | 'strategy' | 'scenario' | 'cards' | 'simulation' | 'records';
  currentMonth: MonthlyBudget | null;
  onApplySimulation?: (updatedBills: BillRecord[]) => Promise<void>;
}> = ({ open, onClose, initialTab = 'progress', currentMonth, onApplySimulation }) => {
  const { pushToast } = useApp();
  const [tab, setTab] = useState<'progress' | 'strategy' | 'scenario' | 'cards' | 'simulation' | 'records'>(initialTab);
  const [allMonths, setAllMonths] = useState<Record<string, MonthlyBudget>>({});
  const [snapshots, setSnapshots] = useState<BillSnapshot[]>([]);
  const [range, setRange] = useState<'6m' | '1y' | 'all'>('1y');
  const [progressView, setProgressView] = useState<'trends' | 'ranked' | 'interest'>('trends');
  const [excludeTF, setExcludeTF] = useState(true);
  const [excludeYorktown, setExcludeYorktown] = useState(true);
  const [latestDetailOpen, setLatestDetailOpen] = useState(false);
  const [hoverMonth, setHoverMonth] = useState<string | null>(null);
  const [focusedSeriesKey, setFocusedSeriesKey] = useState<string | null>(null);
  const [seriesGroup, setSeriesGroup] = useState<'top8' | 'next8' | 'all'>('top8');

  // 2-Year / 1-Year Payoff Strategy Planner state
  const [strategyMode, setStrategyMode] = useState<PayoffStrategyMode>('avalanche');
  const [strategyHorizon, setStrategyHorizon] = useState<12 | 24>(24);
  const [extraBudgetInput, setExtraBudgetInput] = useState<number | null>(null);
  const [rollFreedMinimums, setRollFreedMinimums] = useState(true);
  const [excludeLowAprLoans, setExcludeLowAprLoans] = useState(true);
  const [hoverStrategyMonth, setHoverStrategyMonth] = useState<string | null>(null);

  // Monthly Payoff Scenario state
  const [scenarioCardId, setScenarioCardId] = useState<string>('');
  const [includeCashFlowReserve, setIncludeCashFlowReserve] = useState(false);
  const [includeCashUsedReserve, setIncludeCashUsedReserve] = useState(false);
  const [unexpectedHoldback, setUnexpectedHoldback] = useState(0);

  // Simulation state
  const [simPayments, setSimPayments] = useState<Record<string, number>>({});
  const [selectedRowKey, setSelectedRowKey] = useState<string | null>(null);
  const [indexedSort, setIndexedSort] = useState<
    SortState<'name' | 'type' | 'baselineBalance' | 'latestBalance' | 'changeDollar' | 'latestIndex'>
  >({ key: 'changeDollar', dir: 'asc' });
  const [interestTableSort, setInterestTableSort] = useState<
    SortState<'name' | 'apr' | 'currentBalance' | 'estimatedInterest' | 'amount' | 'payMoreLabel' | 'payoffMonths'>
  >({ key: 'currentBalance', dir: 'desc' });
  const [strategySort, setStrategySort] = useState<
    SortState<
      | 'priorityRank'
      | 'name'
      | 'apr'
      | 'startingBalance'
      | 'minimumDue'
      | 'extra24MoOverMin'
      | 'payoffMonths'
      | 'freedMinimumCash'
      | 'interestSaved24'
      | 'verdict'
    >
  >({ key: 'priorityRank', dir: 'asc' });
  const [scenarioSort, setScenarioSort] = useState<
    SortState<'name' | 'status' | 'apr' | 'currentBalance' | 'dueAmount' | 'trueMinimum' | 'freedAmount' | 'paidAmount' | 'remainingMinToPay'>
  >({ key: 'apr', dir: 'desc' });
  const [cardsSort, setCardsSort] = useState<
    SortState<'name' | 'apr' | 'prevBal' | 'currBal' | 'change' | 'limit' | 'util' | 'status'>
  >({ key: 'currBal', dir: 'desc' });
  const [simSort, setSimSort] = useState<
    SortState<'name' | 'currentBalance' | 'apr' | 'estimatedInterest' | 'simPay' | 'estimatedPrincipal' | 'newBal' | 'payoffMonths'>
  >({ key: 'currentBalance', dir: 'desc' });
  const [decisionTip, setDecisionTip] = useState<{
    allocation: TwoYearBillAllocation;
    plan: TwoYearPayoffPlanResult;
    rect: { left: number; right: number; top: number; bottom: number };
  } | null>(null);

  useEffect(() => {
    setDecisionTip(null);
  }, [open, tab, strategyMode, strategyHorizon, rollFreedMinimums, excludeLowAprLoans, extraBudgetInput]);

  useEffect(() => {
    if (!decisionTip) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setDecisionTip(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [decisionTip]);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (!open) return;
    setHoverMonth(null);
    fetchAllAdminMonths().then(setAllMonths).catch(() => {});
    fetchAdminArchives<BillSnapshot>('billSnapshots', 40).then((r) => setSnapshots(r.items || [])).catch(() => {});
  }, [open]);

  const todayYM = getTodayNY().slice(0, 7);

  const mergedMonths = useMemo(() => {
    if (!currentMonth || currentMonth.month > todayYM) return allMonths;
    return { ...allMonths, [currentMonth.month]: currentMonth };
  }, [allMonths, currentMonth, todayYM]);

  const monthsAsc = useMemo(() => {
    const keys = filterUpToCurrentMonth(Object.keys(mergedMonths), todayYM);
    if (range === '6m') return keys.slice(-6);
    if (range === '1y') return keys.slice(-12);
    return keys;
  }, [mergedMonths, range, todayYM]);

  const indexedSeries = useMemo(
    () =>
      buildIndexedBalanceSeries(mergedMonths, monthsAsc, {
        excludeThirdFederal: excludeTF,
        excludeYorktownTaxes: excludeYorktown,
      }),
    [mergedMonths, excludeTF, excludeYorktown, monthsAsc]
  );

  const portfolioAnalytics = useMemo(
    () =>
      buildPortfolioAnalyticsSeries(
        mergedMonths,
        monthsAsc,
        {
          excludeThirdFederal: excludeTF,
          excludeYorktownTaxes: excludeYorktown,
        },
        currentMonth?.month
      ),
    [currentMonth?.month, excludeTF, excludeYorktown, mergedMonths, monthsAsc]
  );

  // Latest-month comparison (only same bill identity in both months)
  const latestComparison = useMemo(() => {
    if (monthsAsc.length < 2) return null;
    const prevYM = monthsAsc[monthsAsc.length - 2];
    const currYM = monthsAsc[monthsAsc.length - 1];
    const prevMap = new Map((mergedMonths[prevYM]?.bills || []).map((b) => [getBillIdentityKey(b), b]));
    const rows: { name: string; prev: number; curr: number; delta: number }[] = [];
    for (const b of mergedMonths[currYM]?.bills || []) {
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
  }, [mergedMonths, excludeTF, excludeYorktown, monthsAsc]);

  const plottedSeries = useMemo(() => {
    if (seriesGroup === 'next8') return indexedSeries.slice(8, 16);
    if (seriesGroup === 'all') return indexedSeries;
    return indexedSeries.slice(0, 8);
  }, [indexedSeries, seriesGroup]);

  const billCoverageSummary = useMemo(() => {
    const plottedKeys = new Set(plottedSeries.map((s) => s.key));
    const indexedKeys = new Set(indexedSeries.map((s) => s.key));
    const otherActive = indexedSeries.filter((s) => !plottedKeys.has(s.key));
    const excludedMap = new Map<string, { name: string; reason: string }>();
    const zeroMap = new Map<string, { name: string; type: string }>();

    for (const ym of monthsAsc) {
      for (const bill of mergedMonths[ym]?.bills || []) {
        const key = getBillIdentityKey(bill);
        if (indexedKeys.has(key)) continue;
        const nameL = bill.name.trim().toLowerCase();
        if (excludeTF && nameL.includes('third federal')) {
          excludedMap.set(key, { name: bill.name, reason: 'Excluded by "Exclude Third Federal" toggle' });
        } else if (excludeYorktown && (nameL.includes('yorktown') || bill.type === 'Taxes')) {
          excludedMap.set(key, { name: bill.name, reason: 'Excluded by "Exclude Yorktown Taxes" toggle' });
        } else if (!zeroMap.has(key)) {
          zeroMap.set(key, { name: bill.name, type: bill.type });
        }
      }
    }

    return {
      otherActive,
      excludedBills: Array.from(excludedMap.values()),
      zeroBalanceBills: Array.from(zeroMap.values()),
    };
  }, [excludeTF, excludeYorktown, indexedSeries, mergedMonths, monthsAsc, plottedSeries]);

  const focusedBillSeries = useMemo(
    () => (focusedSeriesKey ? indexedSeries.find((s) => s.key === focusedSeriesKey) || null : null),
    [focusedSeriesKey, indexedSeries]
  );

  // Credit Cards Comparison (Card Finder - including hidden cards in overall totals)
  const cardComparison = useMemo(() => {
    const keys = Object.keys(mergedMonths).sort();
    if (keys.length === 0) return { prevYM: '', currYM: '', cards: [], totalPrev: 0, totalCurr: 0 };
    const currYM = currentMonth?.month && mergedMonths[currentMonth.month] ? currentMonth.month : keys[keys.length - 1];
    const idx = keys.indexOf(currYM);
    const prevYM = idx > 0 ? keys[idx - 1] : currYM;
    const prevMap = new Map((mergedMonths[prevYM]?.bills || []).map((b) => [getBillIdentityKey(b), b]));

    const cards = (mergedMonths[currYM]?.bills || [])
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
  }, [mergedMonths, currentMonth?.month]);

  // Simulation rows
  const simRows = useMemo(() => {
    return (currentMonth?.bills || [])
      .filter((b) => toNum(b.currentBalance) > 0)
      .map((b) => {
        const extra = simPayments[b.id] ?? toNum(b.proposedAmount || b.amount);
        const metrics = calculateBillRowMetrics({ ...b, paidAmount: extra }, 'current');
        const newBal = round2(Math.max(0, toNum(b.currentBalance) - metrics.estimatedPrincipal));
        const payoff = buildPayoffPathSeries({ ...b, proposedAmount: extra }, currentMonth?.month || getTodayNY().slice(0, 7), 24);
        return { bill: b, simPay: extra, metrics, newBal, payoff };
      });
  }, [currentMonth?.bills, currentMonth?.month, simPayments]);

  const handleApplySim = async () => {
    if (!currentMonth || !onApplySimulation) return;
    const nextBills = currentMonth.bills.map((b) => {
      if (simPayments[b.id] === undefined) return b;
      return { ...b, proposedAmount: simPayments[b.id] };
    });
    await onApplySimulation(nextBills);
    pushToast({ tone: 'success', title: 'Applied simulation proposed amounts' });
  };

  // Multi-series chart coordinates (combines saved months & applicable <= 2-year portfolio path to zero)
  const trendsTimeline = useMemo(() => {
    const monthSet = new Set<string>(monthsAsc);
    if (portfolioAnalytics.portfolioZeroPath.applicable) {
      for (const pt of portfolioAnalytics.portfolioZeroPath.points) {
        monthSet.add(pt.month);
      }
    }
    return Array.from(monthSet).sort();
  }, [monthsAsc, portfolioAnalytics]);

  const W = 940;
  const H = 290;
  const PAD_L = 44;
  const PAD_R = 192;
  const PAD_T = 22;
  const PAD_B = 34;
  const PLOT_W = W - PAD_L - PAD_R;
  const PLOT_H = H - PAD_T - PAD_B;
  const maxAprScale = Math.max(
    15,
    Math.ceil((Math.max(0, ...portfolioAnalytics.weightedAprByMonth.map((w) => w.weightedApr || 0)) + 5) / 5) * 5
  );

  const xPos = (m: string) => {
    const idx = trendsTimeline.indexOf(m);
    if (idx < 0) return PAD_L;
    return PAD_L + (idx / Math.max(1, trendsTimeline.length - 1)) * PLOT_W;
  };
  const yIdx = (idxVal: number) => {
    const clamped = Math.min(140, Math.max(0, idxVal));
    return PAD_T + PLOT_H - (clamped / 140) * PLOT_H;
  };
  const yApr = (aprVal: number) => {
    const clamped = Math.min(maxAprScale, Math.max(0, aprVal));
    return PAD_T + PLOT_H - (clamped / maxAprScale) * PLOT_H;
  };

  const activeHoverMonth = hoverMonth || (monthsAsc.length > 0 ? monthsAsc[monthsAsc.length - 1] : null);
  const activeHoverApr = activeHoverMonth
    ? portfolioAnalytics.weightedAprByMonth.find((w) => w.month === activeHoverMonth)?.weightedApr ??
      portfolioAnalytics.portfolioZeroPath.points.find((p) => p.month === activeHoverMonth)?.weightedApr ??
      null
    : null;
  const activeHoverPayoff = activeHoverMonth
    ? portfolioAnalytics.portfolioZeroPath.points.find((p) => p.month === activeHoverMonth)
    : undefined;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Balance Progress, Card Finder & Simulation"
      subtitle="Vivid multi-month indexed trajectories, weighted APR %, <= 2-year payoff paths, and card comparison"
      size="full"
      allowPopout
    >
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2 border-b border-[#e3dfd4] pb-3 dark:border-slate-800">
          {[
            { id: 'progress', label: 'All Bills Balance Progress', icon: <TrendingDown className="h-4 w-4" /> },
            { id: 'strategy', label: `${strategyHorizon === 12 ? '1-Year' : '2-Year'} Payoff Strategy (Min Others)`, icon: <Target className="h-4 w-4" /> },
            { id: 'cards', label: 'Card Finder & Credit Progress', icon: <CreditCard className="h-4 w-4" /> },
            { id: 'simulation', label: 'Balance Simulation', icon: <Sliders className="h-4 w-4" /> },
            { id: 'records', label: `Bill Records & Snapshots (${snapshots.length})`, icon: <BarChart3 className="h-4 w-4" /> },
            { id: 'scenario', label: 'Monthly Payoff Scenario', icon: <Target className="h-4 w-4 text-emerald-400" /> },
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
                    { id: 'interest', label: 'Interest & 2-Yr Payoff' },
                  ] as const).map((v) => (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => setProgressView(v.id)}
                      className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                        progressView === v.id
                          ? 'bg-[#faf8f4] text-[#1a1917] shadow-xs dark:bg-slate-700 dark:text-white'
                          : 'text-[#5c5953] dark:text-slate-300'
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

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#e3dfd4] bg-[#efece4] px-3 py-2 text-xs text-[#5c5953] dark:border-slate-800 dark:bg-slate-800/40 dark:text-slate-300">
              <div>
                <strong>Methodology:</strong> Per-bill index is <strong>100</strong> at the first nonzero saved balance in the selected window (index 80 = 20% lower than baseline). Exclusions:{' '}
                {[excludeTF && 'Third Federal', excludeYorktown && 'Yorktown Taxes'].filter(Boolean).join(', ') || 'None'}.
              </div>
              <div className="flex flex-wrap items-center gap-2 font-semibold tabular-nums">
                {portfolioAnalytics.latestWeightedApr !== null && (
                  <span className="rounded-lg bg-amber-500/15 px-2 py-0.5 text-amber-700 dark:text-amber-300">
                    Weighted APR: {portfolioAnalytics.latestWeightedApr.toFixed(2)}%
                  </span>
                )}
                <span className="rounded-lg bg-cyan-500/15 px-2 py-0.5 text-cyan-700 dark:text-cyan-300">
                  {portfolioAnalytics.shortTermPayoffCount}/{portfolioAnalytics.eligiblePayoffBillsCount} accounts reach $0 in ≤ 24 mo
                </span>
              </div>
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
              <div className="rounded-xl border border-[#dcd8ce] bg-gradient-to-b from-[#faf8f4] to-[#f1ede3] p-4 shadow-sm dark:border-slate-700/80 dark:from-slate-900 dark:to-slate-950">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="font-semibold text-[#4a463f] dark:text-slate-200">
                      Showing {plottedSeries.length} of {indexedSeries.length} Indexed Bills (100 = Start)
                    </span>
                    <div className="flex rounded-lg bg-[#edeae2] p-0.5 text-[10px] dark:bg-slate-800">
                      {([
                        { id: 'top8', label: `Bills 1–${Math.min(8, indexedSeries.length)}` },
                        ...(indexedSeries.length > 8
                          ? [{ id: 'next8' as const, label: `Bills 9–${Math.min(16, indexedSeries.length)}` }]
                          : []),
                        ...(indexedSeries.length > 8
                          ? [{ id: 'all' as const, label: `All ${indexedSeries.length}` }]
                          : []),
                      ] as const).map((g) => (
                        <button
                          key={g.id}
                          type="button"
                          onClick={() => {
                            setFocusedSeriesKey(null);
                            setSeriesGroup(g.id);
                          }}
                          className={`rounded-md px-2 py-0.5 font-semibold transition ${
                            seriesGroup === g.id
                              ? 'bg-[#1f7a4c] text-white'
                              : 'text-[#5c5953] hover:text-[#1a1917] dark:text-slate-300 dark:hover:text-white'
                          }`}
                        >
                          {g.label}
                        </button>
                      ))}
                    </div>
                    {portfolioAnalytics.latestWeightedApr !== null && (
                      <span className="inline-flex items-center gap-1.5 font-semibold text-amber-700 dark:text-amber-300">
                        <span className="inline-block h-0.5 w-4 bg-amber-400" />
                        Portfolio Avg APR (%)
                      </span>
                    )}
                    {portfolioAnalytics.portfolioZeroPath.applicable ? (
                      <span className="inline-flex items-center gap-1.5 font-semibold text-cyan-700 dark:text-cyan-300">
                        <span className="inline-block h-0.5 w-4 border-t-2 border-dashed border-cyan-400" />
                        Combined Path to $0 ({portfolioAnalytics.portfolioZeroPath.payoffMonths} mo)
                      </span>
                    ) : (
                      <span className="text-[10px] text-[#6b675e] dark:text-slate-400">
                        Combined payoff &gt; 24 mo ({portfolioAnalytics.shortTermPayoffCount} individual bills ≤ 24 mo — open any bill chart for its path to $0)
                      </span>
                    )}
                  </div>

                  {activeHoverMonth && (
                    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#dcd8ce] bg-[#faf8f4]/90 px-2.5 py-1 text-[11px] font-medium tabular-nums dark:border-slate-700 dark:bg-slate-800/80">
                      <span className="font-bold">{formatMonthLabel(activeHoverMonth)}</span>
                      {activeHoverApr !== null && (
                        <span>
                          Weighted APR: <strong className="text-amber-600 dark:text-amber-300">{activeHoverApr.toFixed(2)}%</strong>
                        </span>
                      )}
                      {activeHoverPayoff && (
                        <span>
                          Projected Portfolio: <strong className="text-cyan-600 dark:text-cyan-300">{formatUSD(activeHoverPayoff.balance)} (Idx {activeHoverPayoff.index})</strong>
                        </span>
                      )}
                    </div>
                  )}
                </div>

                <svg
                  viewBox={`0 0 ${W} ${H}`}
                  className="h-64 w-full select-none"
                  role="img"
                  aria-label="All bills indexed balance progress and APR chart"
                  onMouseLeave={() => setHoverMonth(null)}
                >
                  <defs>
                    <filter id="multiSeriesGlow" x="-5%" y="-10%" width="110%" height="120%">
                      <feDropShadow dx="0" dy="1.5" stdDeviation="2" floodColor="#0ea5e9" floodOpacity="0.28" />
                    </filter>
                  </defs>

                  {/* Horizontal gridlines */}
                  {[0, 35, 70, 100, 140].map((tick) => {
                    const y = yIdx(tick);
                    const isBase = tick === 100;
                    const aprTick = round2((tick / 140) * maxAprScale);
                    return (
                      <g key={tick}>
                        <line
                          x1={PAD_L}
                          y1={y}
                          x2={W - PAD_R}
                          y2={y}
                          stroke={isBase ? '#94a3b8' : 'currentColor'}
                          strokeDasharray={isBase ? '5 4' : tick === 0 ? undefined : '3 4'}
                          className={isBase ? '' : tick === 0 ? 'text-slate-400/70 dark:text-slate-600' : 'text-slate-300/60 dark:text-slate-700/60'}
                        />
                        <text
                          x={PAD_L - 8}
                          y={y + 3.5}
                          textAnchor="end"
                          fontSize="10"
                          fontWeight={isBase ? '700' : '500'}
                          fill="currentColor"
                          className={isBase ? 'text-slate-600 dark:text-slate-300' : 'text-[#6b675e] dark:text-slate-400'}
                        >
                          {tick}
                        </text>
                        {portfolioAnalytics.latestWeightedApr !== null && (
                          <text
                            x={W - PAD_R + 8}
                            y={y + 3.5}
                            textAnchor="start"
                            fontSize="10"
                            fontWeight="600"
                            fill="#f59e0b"
                            className="tabular-nums"
                          >
                            {aprTick.toFixed(0)}%
                          </text>
                        )}
                      </g>
                    );
                  })}

                  {/* Hover crosshair */}
                  {activeHoverMonth && trendsTimeline.includes(activeHoverMonth) && (
                    <line
                      x1={xPos(activeHoverMonth)}
                      y1={PAD_T}
                      x2={xPos(activeHoverMonth)}
                      y2={PAD_T + PLOT_H}
                      stroke="#94a3b8"
                      strokeOpacity="0.55"
                      strokeWidth="1.2"
                    />
                  )}

                  {/* Active plotted bill index curves */}
                  {plottedSeries.map((ser, sIdx) => {
                    const color = VIVID_SERIES_COLORS[sIdx % VIVID_SERIES_COLORS.length];
                    const coords = ser.points
                      .filter((p) => p.index !== null)
                      .map((p) => ({
                        month: p.month,
                        x: xPos(p.month),
                        y: yIdx(p.index || 0),
                        point: p,
                      }));
                    if (coords.length < 2) return null;
                    const d = buildSmoothSvgPath(coords);
                    const last = coords[coords.length - 1];
                    const hovered = activeHoverMonth ? coords.find((c) => c.month === activeHoverMonth) : null;
                    const isDimmed = focusedSeriesKey !== null && focusedSeriesKey !== ser.key;
                    const isFocused = focusedSeriesKey === ser.key;
                    return (
                      <g key={ser.key} opacity={isDimmed ? 0.2 : 1}>
                        <path
                          d={d}
                          fill="none"
                          stroke={color}
                          strokeWidth={isFocused ? 3.6 : 2.4}
                          strokeLinecap="round"
                          opacity="0.95"
                        >
                          <title>{`${ser.name} (${formatBillTicker(ser.name)}): Baseline ${formatUSD(ser.baselineBalance)} → Latest ${formatUSD(ser.latestBalance)} (Idx ${ser.latestIndex})`}</title>
                        </path>
                        <circle cx={last.x} cy={last.y} r={isFocused ? 4.8 : 3.4} fill={color} stroke="#0f172a" strokeWidth="1.2" />
                        {hovered && (
                          <circle cx={hovered.x} cy={hovered.y} r="4.5" fill={color} stroke="#ffffff" strokeWidth="1.5" />
                        )}
                      </g>
                    );
                  })}

                  {/* Combined <= 2-year Path to Zero Balance curve when applicable */}
                  {portfolioAnalytics.portfolioZeroPath.applicable && (() => {
                    const pCoords = portfolioAnalytics.portfolioZeroPath.points.map((p) => ({
                      month: p.month,
                      x: xPos(p.month),
                      y: yIdx(p.index),
                    }));
                    const d = buildSmoothSvgPath(pCoords);
                    const last = pCoords[pCoords.length - 1];
                    return (
                      <g filter="url(#multiSeriesGlow)" opacity={focusedSeriesKey && focusedSeriesKey !== '__path__' ? 0.3 : 1}>
                        <path d={d} fill="none" stroke="#22d3ee" strokeWidth="3.2" strokeDasharray="7 4" strokeLinecap="round" />
                        {last && (
                          <circle cx={last.x} cy={last.y} r="5" fill="#22d3ee" stroke="#0f172a" strokeWidth="1.4" />
                        )}
                      </g>
                    );
                  })()}

                  {/* Portfolio Weighted Interest Rate (APR %) overlay line */}
                  {(() => {
                    const aprCoords = portfolioAnalytics.weightedAprByMonth
                      .filter((w) => w.weightedApr !== null && w.weightedApr > 0)
                      .map((w) => ({
                        month: w.month,
                        x: xPos(w.month),
                        y: yApr(w.weightedApr || 0),
                        apr: w.weightedApr || 0,
                      }));
                    if (aprCoords.length < 2) return null;
                    const d = buildSmoothSvgPath(aprCoords);
                    const hovered = activeHoverMonth ? aprCoords.find((c) => c.month === activeHoverMonth) : null;
                    return (
                      <g opacity={focusedSeriesKey && focusedSeriesKey !== '__apr__' ? 0.25 : 1}>
                        <path d={d} fill="none" stroke="#fbbf24" strokeWidth={focusedSeriesKey === '__apr__' ? 3.4 : 2.4} strokeLinecap="round" />
                        {aprCoords.map((c, idx) =>
                          idx === 0 || idx === aprCoords.length - 1 || (hovered && c.month === hovered.month) ? (
                            <rect
                              key={c.month}
                              x={c.x - 3}
                              y={c.y - 3}
                              width="6"
                              height="6"
                              rx="1"
                              transform={`rotate(45 ${c.x} ${c.y})`}
                              fill="#fbbf24"
                              stroke="#0f172a"
                              strokeWidth="1"
                            />
                          ) : null
                        )}
                      </g>
                    );
                  })()}

                  {/* X-axis ticks + hit areas */}
                  {trendsTimeline.map((m, i) => {
                    const x = xPos(m);
                    const step = Math.max(1, Math.ceil(trendsTimeline.length / 7));
                    const sliceW = PLOT_W / Math.max(1, trendsTimeline.length - 1);
                    return (
                      <g key={m}>
                        {(i === 0 || i === trendsTimeline.length - 1 || i % step === 0) && (
                          <text
                            x={x}
                            y={H - 10}
                            textAnchor={i === 0 ? 'start' : i === trendsTimeline.length - 1 ? 'end' : 'middle'}
                            fontSize="10"
                            fill="currentColor"
                            className="text-[#6b675e] dark:text-slate-400 tabular-nums"
                          >
                            {m}
                          </text>
                        )}
                        <rect
                          x={x - sliceW / 2}
                          y={PAD_T}
                          width={Math.max(10, sliceW)}
                          height={PLOT_H}
                          fill="transparent"
                          className="cursor-crosshair"
                          onMouseEnter={() => setHoverMonth(m)}
                          onClick={() => setHoverMonth(m)}
                        />
                      </g>
                    );
                  })}

                  {/* Right-side de-overlapped stock-ticker badges at end of every series */}
                  {(() => {
                    const endLabels: {
                      id: string;
                      focusKey: string;
                      idealY: number;
                      endX: number;
                      endY: number;
                      ticker: string;
                      valText: string;
                      fullName: string;
                      color: string;
                    }[] = [];

                    plottedSeries.forEach((ser, sIdx) => {
                      const valid = ser.points.filter((p) => p.index !== null);
                      if (valid.length < 2) return;
                      const lastPt = valid[valid.length - 1];
                      const endX = xPos(lastPt.month);
                      const endY = yIdx(lastPt.index || 0);
                      const color = VIVID_SERIES_COLORS[sIdx % VIVID_SERIES_COLORS.length];
                      endLabels.push({
                        id: ser.key,
                        focusKey: ser.key,
                        idealY: endY,
                        endX,
                        endY,
                        ticker: formatBillTicker(ser.name),
                        valText: `${Math.round(ser.latestIndex ?? lastPt.index ?? 0)}`,
                        fullName: `${ser.name} (${formatUSD(ser.latestBalance)} · Idx ${ser.latestIndex})`,
                        color,
                      });
                    });

                    if (portfolioAnalytics.portfolioZeroPath.applicable) {
                      const pts = portfolioAnalytics.portfolioZeroPath.points;
                      const lastP = pts[pts.length - 1];
                      if (lastP) {
                        const endX = xPos(lastP.month);
                        const endY = yIdx(lastP.index);
                        endLabels.push({
                          id: '__path__',
                          focusKey: '__path__',
                          idealY: endY,
                          endX,
                          endY,
                          ticker: 'ZERO',
                          valText: `${portfolioAnalytics.portfolioZeroPath.payoffMonths}m`,
                          fullName: `Combined Path to $0 (${portfolioAnalytics.portfolioZeroPath.payoffMonths} mo)`,
                          color: '#22d3ee',
                        });
                      }
                    }

                    const validAprs = portfolioAnalytics.weightedAprByMonth.filter(
                      (w) => w.weightedApr !== null && w.weightedApr > 0
                    );
                    if (validAprs.length >= 2) {
                      const lastApr = validAprs[validAprs.length - 1];
                      const endX = xPos(lastApr.month);
                      const endY = yApr(lastApr.weightedApr || 0);
                      endLabels.push({
                        id: '__apr__',
                        focusKey: '__apr__',
                        idealY: endY,
                        endX,
                        endY,
                        ticker: 'APR',
                        valText: `${(lastApr.weightedApr || 0).toFixed(1)}%`,
                        fullName: `Portfolio Weighted APR ${(lastApr.weightedApr || 0).toFixed(2)}%`,
                        color: '#fbbf24',
                      });
                    }

                    const isDense = endLabels.length > 11;
                    const pillH = isDense ? 13 : 17;
                    const gap = isDense ? Math.max(12, Math.floor((PLOT_H + 14) / endLabels.length)) : 20;
                    const resolved = resolveEndLabelPositions(endLabels, gap, PAD_T - 4, PAD_T + PLOT_H + 8);
                    const badgeX = W - 134;
                    return endLabels.map((item) => {
                      const labelY = resolved.get(item.id) ?? item.idealY;
                      const isActive = focusedSeriesKey === item.focusKey;
                      const isDimmed = focusedSeriesKey !== null && !isActive;
                      return (
                        <g
                          key={`ticker-${item.id}`}
                          opacity={isDimmed ? 0.3 : 1}
                          className="cursor-pointer"
                          onMouseEnter={() => setFocusedSeriesKey(item.focusKey)}
                          onMouseLeave={() => setFocusedSeriesKey(null)}
                          onClick={() =>
                            setFocusedSeriesKey((cur) => (cur === item.focusKey ? null : item.focusKey))
                          }
                        >
                          <title>{item.fullName}</title>
                          <polyline
                            fill="none"
                            stroke={item.color}
                            strokeOpacity={isActive ? 0.95 : 0.65}
                            strokeWidth={isActive ? 1.6 : 1}
                            strokeDasharray="2 2"
                            points={`${item.endX},${item.endY} ${badgeX - 18},${item.endY} ${badgeX - 4},${labelY}`}
                          />
                          <rect
                            x={badgeX}
                            y={labelY - pillH / 2}
                            width="126"
                            height={pillH}
                            rx={isDense ? 3.5 : 5}
                            fill="#0f172a"
                            fillOpacity="0.94"
                            stroke={item.color}
                            strokeWidth={isActive ? 1.8 : 1.1}
                          />
                          <circle cx={badgeX + 9} cy={labelY} r={isDense ? 2.4 : 3} fill={item.color} />
                          <text
                            x={badgeX + 16}
                            y={labelY + (isDense ? 2.8 : 3.2)}
                            fontSize={isDense ? '8.5' : '9.5'}
                            fontWeight="800"
                            fill={item.color}
                          >
                            {item.ticker}
                          </text>
                          <text
                            x={badgeX + 120}
                            y={labelY + (isDense ? 2.8 : 3.2)}
                            textAnchor="end"
                            fontSize={isDense ? '8.5' : '9.5'}
                            fontWeight="700"
                            fill="#f8fafc"
                            className="tabular-nums"
                          >
                            {item.valText}
                          </text>
                        </g>
                      );
                    });
                  })()}
                </svg>

                <div className="mt-3 flex flex-wrap gap-2">
                  {plottedSeries.map((ser, sIdx) => {
                    const color = VIVID_SERIES_COLORS[sIdx % VIVID_SERIES_COLORS.length];
                    const hoverPt = activeHoverMonth ? ser.points.find((p) => p.month === activeHoverMonth) : null;
                    const isFocused = focusedSeriesKey === ser.key;
                    return (
                      <button
                        type="button"
                        key={ser.key}
                        onMouseEnter={() => setFocusedSeriesKey(ser.key)}
                        onMouseLeave={() => setFocusedSeriesKey(null)}
                        onClick={() => setFocusedSeriesKey((cur) => (cur === ser.key ? null : ser.key))}
                        className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition ${
                          isFocused
                            ? 'border-emerald-400 bg-emerald-500/15'
                            : 'border-[#e3dfd4] bg-[#faf8f4]/80 dark:border-slate-700 dark:bg-slate-800/70'
                        }`}
                      >
                        <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: color, boxShadow: `0 0 6px ${color}` }} />
                        <span className="font-bold" style={{ color }}>{formatBillTicker(ser.name)}</span>
                        <span className="font-semibold">{ser.name}</span>
                        <span className="tabular-nums text-[#6b675e] dark:text-slate-400">
                          Idx {hoverPt?.index ?? ser.latestIndex ?? '—'}
                        </span>
                      </button>
                    );
                  })}
                  {portfolioAnalytics.latestWeightedApr !== null && (
                    <button
                      type="button"
                      onMouseEnter={() => setFocusedSeriesKey('__apr__')}
                      onMouseLeave={() => setFocusedSeriesKey(null)}
                      onClick={() => setFocusedSeriesKey((cur) => (cur === '__apr__' ? null : '__apr__'))}
                      className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition ${
                        focusedSeriesKey === '__apr__'
                          ? 'border-amber-400 bg-amber-500/15'
                          : 'border-[#e3dfd4] bg-[#faf8f4]/80 dark:border-slate-700 dark:bg-slate-800/70'
                      }`}
                    >
                      <span className="h-2.5 w-2.5 rounded-full bg-amber-400 shadow-[0_0_6px_#fbbf24]" />
                      <span className="font-bold text-amber-400">APR</span>
                      <span className="font-semibold">Weighted Avg APR</span>
                      <span className="tabular-nums text-[#6b675e] dark:text-slate-400">
                        {(activeHoverApr ?? portfolioAnalytics.latestWeightedApr).toFixed(2)}%
                      </span>
                    </button>
                  )}
                </div>

                {/* Rich Interactive Hover Meaning Explainer */}
                <div className="mt-3 rounded-xl border border-[#dcd8ce] bg-[#faf8f4]/90 p-3 text-xs dark:border-slate-700 dark:bg-slate-900/80">
                  {focusedBillSeries ? (() => {
                    const firstPt = focusedBillSeries.points.find((p) => p.balance > 0) || focusedBillSeries.points[0];
                    const activePt =
                      (activeHoverMonth && focusedBillSeries.points.find((p) => p.month === activeHoverMonth)) ||
                      focusedBillSeries.points[focusedBillSeries.points.length - 1];
                    const activeIdx = activePt?.index ?? focusedBillSeries.latestIndex ?? 100;
                    const activeBal = activePt?.balance ?? focusedBillSeries.latestBalance;
                    const deltaBal = round2(activeBal - focusedBillSeries.baselineBalance);
                    const deltaPct = round2(activeIdx - 100);
                    return (
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="font-bold text-[#1a1917] dark:text-white">
                            {formatBillTicker(focusedBillSeries.name)} · {focusedBillSeries.name}{' '}
                            <span className="ml-1 font-normal text-[#6b675e] dark:text-slate-400">
                              ({focusedBillSeries.type})
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 font-semibold tabular-nums">
                            <span className="rounded bg-[#edeae2] px-2 py-0.5 dark:bg-slate-800">
                              Start ({firstPt?.month}): {formatUSD(focusedBillSeries.baselineBalance)} = Idx 100
                            </span>
                            <span
                              className={`rounded px-2 py-0.5 ${
                                deltaPct <= 0
                                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                  : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                              }`}
                            >
                              {activePt?.month}: {formatUSD(activeBal)} · Idx {activeIdx.toFixed(2)} (
                              {deltaPct > 0 ? `+${deltaPct.toFixed(2)}%` : `${deltaPct.toFixed(2)}%`} /{' '}
                              {deltaBal > 0 ? `+${formatUSD(deltaBal)}` : formatUSD(deltaBal)})
                            </span>
                          </div>
                        </div>
                        <p className="text-[11px] leading-relaxed text-[#5c5953] dark:text-slate-300">
                          <strong>What {formatBillTicker(focusedBillSeries.name)} Idx {activeIdx.toFixed(2)} means:</strong>{' '}
                          This bill started the window at <strong>{formatUSD(focusedBillSeries.baselineBalance)}</strong> (normalized to <strong>Index 100</strong>).{' '}
                          {deltaPct < 0
                            ? `At ${activePt?.month}, your balance is ${formatUSD(activeBal)} — meaning you have reduced this balance by ${Math.abs(deltaPct).toFixed(2)}% (${formatUSD(Math.abs(deltaBal))}).`
                            : deltaPct > 0
                            ? `At ${activePt?.month}, your balance is ${formatUSD(activeBal)} — meaning it is ${deltaPct.toFixed(2)}% (${formatUSD(deltaBal)}) higher than its ${firstPt?.month} starting balance.`
                            : `At ${activePt?.month}, the balance is unchanged at ${formatUSD(activeBal)}.`}
                          {activeIdx > 140
                            ? ' (Note: The plotted line visually caps at the 140 ceiling so downward payoff curves stay readable; the true index is shown in the pill.)'
                            : ''}
                        </p>
                      </div>
                    );
                  })() : focusedSeriesKey === '__apr__' ? (
                    <div className="space-y-1">
                      <div className="font-bold text-amber-600 dark:text-amber-300">
                        APR · Portfolio Balance-Weighted Average Interest Rate ({(activeHoverApr ?? portfolioAnalytics.latestWeightedApr ?? 0).toFixed(2)}%)
                      </div>
                      <p className="text-[11px] leading-relaxed text-[#5c5953] dark:text-slate-300">
                        Weighted by each included bill&apos;s dollar balance (<code>sum(Balance × APR) / sum(Balance)</code>), plotted on the right yellow <strong>%</strong> axis. Paying down higher-APR cards faster bends this curve downward over time.
                      </p>
                    </div>
                  ) : focusedSeriesKey === '__path__' ? (
                    <div className="space-y-1">
                      <div className="font-bold text-cyan-600 dark:text-cyan-300">
                        ZERO · Combined ≤ 2-Year Path to $0 ({portfolioAnalytics.portfolioZeroPath.payoffMonths} months)
                      </div>
                      <p className="text-[11px] leading-relaxed text-[#5c5953] dark:text-slate-300">
                        Projects when all included debt accounts reach <strong>Index 0 ($0.00 balance)</strong> together at current payments. Open the <strong>2-Year Payoff Strategy</strong> tab to prioritize targets while keeping others on minimums.
                      </p>
                    </div>
                  ) : (
                    <p className="text-[11px] text-[#6b675e] dark:text-slate-400">
                      <strong>Tip:</strong> Hover or click any stock ticker pill on the right (<code>BOA</code>, <code>GSKY</code>, <code>APR</code>) or any chip above to highlight its curve and see a plain-English explanation of its baseline <code>$</code>, index value, and change.
                    </p>
                  )}
                </div>

                {/* Why only these bills are shown & what happens to the rest */}
                <div className="mt-3 rounded-xl border border-[#e3dfd4] bg-[#efece4]/70 p-3 text-[11px] leading-relaxed text-[#5c5953] dark:border-slate-800 dark:bg-slate-800/40 dark:text-slate-300">
                  <div className="font-bold text-[#1a1917] dark:text-white">
                    Why only these {plottedSeries.length} bills are plotted &amp; what happens to the other bills:
                  </div>
                  <ul className="mt-1.5 list-disc space-y-1 pl-4">
                    <li>
                      <strong>Why these {plottedSeries.length}:</strong> To keep the chart readable without 18 overlapping lines, <em>Bills 1–8</em> plots the first 8 active debt accounts that have a positive starting balance in this window. Use the selector above (<em>Bills 9–16</em> or <em>All {indexedSeries.length}</em>) to graph the rest.
                    </li>
                    {billCoverageSummary.otherActive.length > 0 && (
                      <li>
                        <strong>Other {billCoverageSummary.otherActive.length} active bills not plotted in this slice:</strong>{' '}
                        {billCoverageSummary.otherActive.map((s) => `${s.name} (Idx ${s.latestIndex ?? '—'})`).join(', ')}.{' '}
                        <em>What happens to them:</em> They are <strong>still fully counted</strong> in{' '}
                        <strong>Weighted APR ({portfolioAnalytics.latestWeightedApr?.toFixed(2) ?? '—'}%)</strong>,{' '}
                        <strong>Ranked Changes</strong>, <strong>Card Finder</strong>, and the{' '}
                        <strong>2-Year Payoff Strategy</strong> tab.
                      </li>
                    )}
                    {billCoverageSummary.excludedBills.length > 0 && (
                      <li>
                        <strong>Excluded by checkboxes ({billCoverageSummary.excludedBills.length}):</strong>{' '}
                        {billCoverageSummary.excludedBills.map((b) => `${b.name} (${b.reason})`).join('; ')}. Uncheck the boxes at the top right to include them in the chart and totals.
                      </li>
                    )}
                    {billCoverageSummary.zeroBalanceBills.length > 0 && (
                      <li>
                        <strong>$0 balance across this window ({billCoverageSummary.zeroBalanceBills.length}):</strong>{' '}
                        {billCoverageSummary.zeroBalanceBills.map((b) => b.name).join(', ')}. Utilities and already paid-off accounts remain in Monthly Bills &amp; cash flow calculations, but cannot normalize an Index 100 starting debt curve because their balance is $0.
                      </li>
                    )}
                  </ul>
                </div>
              </div>
            )}

            {progressView === 'ranked' && (
              <div className="overflow-x-auto rounded-xl border border-[#e3dfd4] dark:border-slate-800">
                <table className="spreadsheet-table text-left text-xs">
                  <thead className="bg-[#edeae2] dark:bg-slate-800">
                    <tr>
                      {(
                        [
                          ['name', 'Bill', 'p-2.5'],
                          ['type', 'Type', 'p-2.5'],
                          ['baselineBalance', 'Baseline Bal', 'p-2.5 text-right'],
                          ['latestBalance', 'Latest Bal', 'p-2.5 text-right'],
                          ['changeDollar', 'Change ($)', 'p-2.5 text-right'],
                          ['latestIndex', 'Index (100 base)', 'p-2.5 text-right'],
                        ] as const
                      ).map(([k, lbl, cls]) => (
                        <th
                          key={k}
                          onClick={() => setIndexedSort((s) => nextSortState(s, k))}
                          aria-sort={indexedSort.key === k ? (indexedSort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                          title="Click to sort ascending / descending"
                          className={`${cls} cursor-pointer select-none hover:text-[#1f7a4c] dark:hover:text-teal-300`}
                        >
                          {lbl}
                          {sortArrow(indexedSort, k)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#e3dfd4] tabular-nums dark:divide-slate-800">
                    {sortByColumn(indexedSeries, indexedSort, (s, k) => s[k]).map((s) => (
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
                      {(
                        [
                          ['name', 'Account', 'p-2.5'],
                          ['apr', 'APR', 'p-2.5 text-right'],
                          ['currentBalance', 'Cur Balance', 'p-2.5 text-right'],
                          ['estimatedInterest', 'Est. Monthly Interest', 'p-2.5 text-right'],
                          ['amount', 'Due Amount', 'p-2.5 text-right'],
                          ['payMoreLabel', 'Pay More Guidance', 'p-2.5'],
                          ['payoffMonths', 'Path to $0 (≤ 2 Yr)', 'p-2.5'],
                        ] as const
                      ).map(([k, lbl, cls]) => (
                        <th
                          key={k}
                          onClick={() => setInterestTableSort((s) => nextSortState(s, k))}
                          aria-sort={interestTableSort.key === k ? (interestTableSort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                          title="Click to sort ascending / descending"
                          className={`${cls} cursor-pointer select-none hover:text-[#1f7a4c] dark:hover:text-teal-300`}
                        >
                          {lbl}
                          {sortArrow(interestTableSort, k)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#e3dfd4] tabular-nums dark:divide-slate-800">
                    {sortByColumn(
                      (currentMonth?.bills || [])
                        .filter((b) => toNum(b.currentBalance) > 0)
                        .map((b) => ({
                          b,
                          m: calculateBillRowMetrics(b, 'current'),
                          payoff: buildPayoffPathSeries(b, currentMonth?.month || getTodayNY().slice(0, 7), 24),
                        })),
                      interestTableSort,
                      (row, k) => {
                        switch (k) {
                          case 'name':
                            return row.b.name;
                          case 'apr':
                            return row.m.apr > 0 ? row.m.apr : null;
                          case 'currentBalance':
                            return toNum(row.b.currentBalance);
                          case 'estimatedInterest':
                            return row.m.estimatedInterest;
                          case 'amount':
                            return toNum(row.b.amount);
                          case 'payMoreLabel':
                            return row.m.payMoreLabel;
                          case 'payoffMonths':
                            return row.payoff.applicable ? row.payoff.payoffMonths : null;
                        }
                      }
                    ).map(({ b, m, payoff }) => {
                        return (
                          <tr key={b.id}>
                            <td className="p-2.5 font-semibold">{b.name}</td>
                            <td className="p-2.5 text-right text-amber-600 dark:text-amber-300">
                              {m.apr ? `${m.apr}%` : '—'}
                            </td>
                            <td className="p-2.5 text-right">{formatUSD(b.currentBalance)}</td>
                            <td className="p-2.5 text-right text-amber-700 dark:text-amber-300">
                              {formatUSD(m.estimatedInterest)} {m.interestIsEstimate ? '(Est.)' : ''}
                            </td>
                            <td className="p-2.5 text-right">{formatUSD(b.amount)}</td>
                            <td className="p-2.5 font-medium">{m.payMoreLabel}</td>
                            <td className="p-2.5">
                              {payoff.applicable ? (
                                <span className="rounded-full bg-cyan-500/15 px-2 py-0.5 text-[11px] font-semibold text-cyan-700 dark:text-cyan-300">
                                  {payoff.payoffMonths} mo ({payoff.payoffMonth})
                                </span>
                              ) : (
                                <span className="text-[11px] text-[#6b675e] dark:text-slate-400">
                                  {payoff.reason === 'exceeds-24-months'
                                    ? `> 24 mo (Needs ${formatUSD(payoff.required24MonthPayment)}/mo)`
                                    : payoff.reason === 'interest-exceeds-payment'
                                    ? 'Payment <= Interest'
                                    : '—'}
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {tab === 'strategy' && currentMonth && (() => {
          const plan = buildTwoYearPayoffPlan(currentMonth, {
            strategy: strategyMode,
            extraMonthlyBudget: extraBudgetInput ?? undefined,
            rollFreedMinimums,
            excludeLowAprLoans,
            horizonMonths: strategyHorizon,
          });
          const horizonYearsLabel = strategyHorizon === 12 ? '1 Yr' : '2 Yrs';
          const traj = plan.trajectory;
          const maxDebt = Math.max(100, ...traj.map((t) => Math.max(t.baselineTotalDebt, t.strategyTotalDebt)));
          const sW = 860;
          const sH = 235;
          const sPadL = 62;
          const sPadR = 132;
          const sPadT = 20;
          const sPadB = 32;
          const sPlotW = sW - sPadL - sPadR;
          const sPlotH = sH - sPadT - sPadB;
          const sX = (idx: number) => sPadL + (idx / Math.max(1, traj.length - 1)) * sPlotW;
          const sY = (val: number) => sPadT + sPlotH - (Math.max(0, val) / maxDebt) * sPlotH;
          const basePts = traj.map((t, i) => ({ x: sX(i), y: sY(t.baselineTotalDebt), pt: t }));
          const stratPts = traj.map((t, i) => ({ x: sX(i), y: sY(t.strategyTotalDebt), pt: t }));
          const baseD = buildSmoothSvgPath(basePts);
          const stratD = buildSmoothSvgPath(stratPts);
          const stratAreaD =
            stratPts.length >= 2
              ? `${stratD} L ${stratPts[stratPts.length - 1].x.toFixed(1)} ${(sPadT + sPlotH).toFixed(1)} L ${stratPts[0].x.toFixed(1)} ${(sPadT + sPlotH).toFixed(1)} Z`
              : '';
          const inspected =
            traj.find((t) => t.month === hoverStrategyMonth) || traj[traj.length - 1];
          const topRecommended = plan.allocations.slice(0, 3);

          return (
            <div className="space-y-4">
              {/* Controls */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#e3dfd4] bg-[#efece4] p-3 text-xs dark:border-slate-800 dark:bg-slate-800/50">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold">Payoff Priority:</span>
                  {([
                    { id: 'avalanche', label: 'Highest APR First (Saves Most Interest)' },
                    { id: 'snowball', label: 'Smallest Balance First (Quick Wins)' },
                    { id: 'hybrid', label: 'Hybrid (<= $1k Wins First, Then APR)' },
                  ] as const).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setStrategyMode(m.id)}
                      className={`rounded-lg px-2.5 py-1.5 font-semibold transition ${
                        strategyMode === m.id
                          ? 'bg-[#1f7a4c] text-white'
                          : 'bg-[#faf8f4] text-[#4a463f] hover:bg-[#e3dfd4] dark:bg-slate-900 dark:text-slate-300'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}

                  <div className="ml-1 flex items-center gap-1 rounded-lg border border-[#dcd8ce] bg-[#faf8f4] p-0.5 dark:border-slate-700 dark:bg-slate-900">
                    {([
                      { months: 24 as const, label: '2-Year (24 Mo)' },
                      { months: 12 as const, label: '1-Year (12 Mo)' },
                    ]).map((h) => (
                      <button
                        key={h.months}
                        type="button"
                        onClick={() => {
                          setStrategyHorizon(h.months);
                          setHoverStrategyMonth(null);
                        }}
                        className={`rounded-md px-2.5 py-1 text-[11px] font-bold transition ${
                          strategyHorizon === h.months
                            ? 'bg-sky-600 text-white shadow-xs'
                            : 'text-[#4a463f] hover:bg-[#e3dfd4] dark:text-slate-300 dark:hover:bg-slate-800'
                        }`}
                      >
                        {h.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <label className="flex items-center gap-1.5 font-semibold">
                    Extra $/mo above minimums:
                    <input
                      type="number"
                      min={0}
                      step="25"
                      value={extraBudgetInput ?? plan.cashFlowAvailable}
                      onChange={(e) => setExtraBudgetInput(Math.max(0, Number(e.target.value)))}
                      className="w-24 rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2 py-1 text-right font-bold tabular-nums dark:border-slate-700 dark:bg-slate-900"
                    />
                  </label>
                  <div className="flex flex-wrap gap-1">
                    {[
                      { label: '$0', val: 0 },
                      { label: '$250', val: 250 },
                      { label: '$500', val: 500 },
                      { label: `Surplus (${formatUSD(plan.cashFlowAvailable)})`, val: plan.cashFlowAvailable },
                      { label: '$1,000', val: 1000 },
                    ].map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => setExtraBudgetInput(preset.val)}
                        className="rounded-md border border-[#dcd8ce] bg-[#faf8f4] px-2 py-0.5 text-[11px] font-medium hover:bg-[#e3dfd4] dark:border-slate-700 dark:bg-slate-900"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-4">
                  <label className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={rollFreedMinimums}
                      onChange={(e) => setRollFreedMinimums(e.target.checked)}
                    />
                    Roll freed minimum payments into the next target bill
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={excludeLowAprLoans}
                      onChange={(e) => setExcludeLowAprLoans(e.target.checked)}
                    />
                    Keep low-APR loans (&lt;= 12% like Third Federal / Green Sky) on minimums only
                  </label>
                </div>
              </div>

              {/* 4 Strategy Impact Cards */}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-300">
                    Paid Off to $0 in ≤ {horizonYearsLabel}
                  </div>
                  <div className="text-lg font-bold tabular-nums">
                    {plan.billsPaidOffCount} / {plan.totalTargetBillsCount} Bills
                  </div>
                  <div className="text-[10px] text-[#5c5953] dark:text-slate-300">
                    While paying min on others
                  </div>
                </div>

                <div className="rounded-xl border border-cyan-500/30 bg-cyan-500/10 px-3 py-2">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-cyan-700 dark:text-cyan-300">
                    Monthly Minimums Freed
                  </div>
                  <div className="text-lg font-bold tabular-nums text-cyan-700 dark:text-cyan-300">
                    +{formatUSD(plan.freedMonthlyCashAt24)}/mo
                  </div>
                  <div className="text-[10px] text-[#5c5953] dark:text-slate-300">
                    Unlocked cash flow by Month {strategyHorizon}
                  </div>
                </div>

                <div className="rounded-xl border border-violet-500/30 bg-violet-500/10 px-3 py-2">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-violet-700 dark:text-violet-300">
                    {strategyHorizon}-Mo Debt Eliminated
                  </div>
                  <div className="text-lg font-bold tabular-nums">
                    {formatUSD(plan.debtEliminated24)}
                  </div>
                  <div className="text-[10px] text-[#5c5953] dark:text-slate-300 tabular-nums">
                    {formatUSD(plan.startingTargetDebt)} → {formatUSD(plan.endingStrategyDebt24)}
                  </div>
                </div>

                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-300">
                    {strategyHorizon}-Mo Interest Saved
                  </div>
                  <div className="text-lg font-bold tabular-nums text-amber-700 dark:text-amber-300">
                    {formatUSD(plan.interestSaved24)}
                  </div>
                  <div className="text-[10px] text-[#5c5953] dark:text-slate-300">
                    Saved vs minimums-only pace
                  </div>
                </div>
              </div>

              {/* Recommended Next Action Banner */}
              {topRecommended.length > 0 && (
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs">
                  <span className="font-bold text-emerald-700 dark:text-emerald-300">Recommended Next Action: </span>
                  Put your <strong>{formatUSD(plan.extraMonthlyBudget)}/mo</strong> extra cash onto{' '}
                  <strong>#{topRecommended[0].priorityRank} {topRecommended[0].name}</strong> (
                  {topRecommended[0].apr}% APR, {formatUSD(topRecommended[0].startingBalance)} bal → clears to{' '}
                  <strong>$0</strong>{' '}
                  {topRecommended[0].payoffMonth
                    ? `in ${topRecommended[0].payoffMonths} mo (${formatMonthLabel(topRecommended[0].payoffMonth)})`
                    : 'fastest'}{' '}
                  and frees <strong>{formatUSD(topRecommended[0].minimumDue)}/mo</strong>). Keep all other bills at minimum due!
                </div>
              )}

              {/* Vivid 24-Month Strategy Chart */}
              <div className="rounded-xl border border-[#dcd8ce] bg-gradient-to-b from-[#faf8f4] to-[#f1ede3] p-4 shadow-sm dark:border-slate-700/80 dark:from-slate-900 dark:to-slate-950">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-600 dark:text-emerald-300">
                      <span className="h-2.5 w-2.5 rounded-full bg-emerald-500 shadow-[0_0_8px_#10b981]" />
                      Focus Strategy Debt ($)
                    </span>
                    <span className="inline-flex items-center gap-1.5 font-semibold text-rose-500 dark:text-rose-400">
                      <span className="inline-block h-0.5 w-4 border-t-2 border-dashed border-rose-500" />
                      Minimum Payments Only ($)
                    </span>
                  </div>
                  {inspected && (
                    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#dcd8ce] bg-[#faf8f4]/90 px-2.5 py-1 font-medium tabular-nums dark:border-slate-700 dark:bg-slate-800/80">
                      <span className="font-bold">{formatMonthLabel(inspected.month)} (Mo {inspected.monthOffset})</span>
                      <span>
                        Strategy: <strong className="text-emerald-600 dark:text-emerald-400">{formatUSD(inspected.strategyTotalDebt)}</strong>
                      </span>
                      <span>
                        Min Only: <strong className="text-rose-500">{formatUSD(inspected.baselineTotalDebt)}</strong>
                      </span>
                      <span>
                        Freed Min: <strong className="text-cyan-600 dark:text-cyan-300">+{formatUSD(inspected.freedMinimums)}/mo</strong>
                      </span>
                      <span className="text-[#6b675e] dark:text-slate-400">Focus: {inspected.activeFocusName}</span>
                    </div>
                  )}
                </div>

                <svg
                  viewBox={`0 0 ${sW} ${sH}`}
                  className="h-52 w-full select-none"
                  role="img"
                  aria-label="24-month debt payoff strategy comparison chart"
                  onMouseLeave={() => setHoverStrategyMonth(null)}
                >
                  <defs>
                    <linearGradient id="strategyDebtGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#10b981" stopOpacity="0.35" />
                      <stop offset="100%" stopColor="#10b981" stopOpacity="0.02" />
                    </linearGradient>
                  </defs>
                  {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                    const y = sPadT + sPlotH * (1 - frac);
                    const tick = round2(maxDebt * frac);
                    return (
                      <g key={frac}>
                        <line
                          x1={sPadL}
                          y1={y}
                          x2={sW - sPadR}
                          y2={y}
                          stroke="currentColor"
                          strokeDasharray={frac === 0 ? undefined : '3 4'}
                          className={frac === 0 ? 'text-slate-400/70 dark:text-slate-600' : 'text-slate-300/60 dark:text-slate-700/70'}
                        />
                        <text x={sPadL - 8} y={y + 3.5} textAnchor="end" fontSize="10" fill="currentColor" className="text-[#6b675e] dark:text-slate-400 tabular-nums">
                          {tick >= 1000 ? `$${(tick / 1000).toFixed(1)}k` : `$${tick.toFixed(0)}`}
                        </text>
                      </g>
                    );
                  })}
                  {stratAreaD && <path d={stratAreaD} fill="url(#strategyDebtGrad)" />}
                  {baseD && <path d={baseD} fill="none" stroke="#f43f5e" strokeWidth="2.4" strokeDasharray="6 4" />}
                  {stratD && <path d={stratD} fill="none" stroke="#10b981" strokeWidth="3.2" />}
                  {traj.map((t, i) => {
                    const x = sX(i);
                    const sliceW = sPlotW / Math.max(1, traj.length - 1);
                    const isHover = inspected?.month === t.month;
                    return (
                      <g key={t.month}>
                        {isHover && (
                          <>
                            <line x1={x} y1={sPadT} x2={x} y2={sPadT + sPlotH} stroke="#94a3b8" strokeOpacity="0.6" />
                            <circle cx={x} cy={sY(t.strategyTotalDebt)} r="5" fill="#10b981" stroke="#0f172a" strokeWidth="1.4" />
                            <circle cx={x} cy={sY(t.baselineTotalDebt)} r="4" fill="#f43f5e" stroke="#0f172a" strokeWidth="1.2" />
                          </>
                        )}
                        {(i === 0 || i === traj.length - 1 || i % (strategyHorizon === 12 ? 3 : 4) === 0) && (
                          <text
                            x={x}
                            y={sH - 8}
                            textAnchor={i === 0 ? 'start' : i === traj.length - 1 ? 'end' : 'middle'}
                            fontSize="10"
                            fill="currentColor"
                            className="text-[#6b675e] dark:text-slate-400 tabular-nums"
                          >
                            Mo {t.monthOffset}
                          </text>
                        )}
                        <rect
                          x={x - sliceW / 2}
                          y={sPadT}
                          width={Math.max(10, sliceW)}
                          height={sPlotH}
                          fill="transparent"
                          className="cursor-crosshair"
                          onMouseEnter={() => setHoverStrategyMonth(t.month)}
                          onClick={() => setHoverStrategyMonth(t.month)}
                        />
                      </g>
                    );
                  })}

                  {/* End-of-series stock-style labels for Minimums Only vs Strategy */}
                  {basePts.length > 0 && stratPts.length > 0 && (() => {
                    const bLast = basePts[basePts.length - 1];
                    const sLast = stratPts[stratPts.length - 1];
                    const endItems = [
                      {
                        id: 'min',
                        idealY: bLast.y,
                        endX: bLast.x,
                        endY: bLast.y,
                        ticker: 'MIN',
                        valText: bLast.pt.baselineTotalDebt >= 1000
                          ? `$${(bLast.pt.baselineTotalDebt / 1000).toFixed(1)}k`
                          : `$${bLast.pt.baselineTotalDebt.toFixed(0)}`,
                        color: '#f43f5e',
                      },
                      {
                        id: 'plan',
                        idealY: sLast.y,
                        endX: sLast.x,
                        endY: sLast.y,
                        ticker: 'PLAN',
                        valText: sLast.pt.strategyTotalDebt >= 1000
                          ? `$${(sLast.pt.strategyTotalDebt / 1000).toFixed(1)}k`
                          : `$${sLast.pt.strategyTotalDebt.toFixed(0)}`,
                        color: '#10b981',
                      },
                    ];
                    const resolved = resolveEndLabelPositions(endItems, 21, sPadT + 8, sPadT + sPlotH - 8);
                    const badgeX = sW - 116;
                    return endItems.map((item) => {
                      const labelY = resolved.get(item.id) ?? item.idealY;
                      return (
                        <g key={item.id}>
                          <polyline
                            fill="none"
                            stroke={item.color}
                            strokeOpacity="0.65"
                            strokeWidth="1"
                            strokeDasharray="2 2"
                            points={`${item.endX},${item.endY} ${badgeX - 4},${labelY}`}
                          />
                          <rect
                            x={badgeX}
                            y={labelY - 8.5}
                            width="110"
                            height="17"
                            rx="5"
                            fill="#0f172a"
                            fillOpacity="0.94"
                            stroke={item.color}
                            strokeWidth="1.2"
                          />
                          <text x={badgeX + 7} y={labelY + 3.2} fontSize="9.5" fontWeight="800" fill={item.color}>
                            {item.ticker}
                          </text>
                          <text
                            x={badgeX + 104}
                            y={labelY + 3.2}
                            textAnchor="end"
                            fontSize="9.5"
                            fontWeight="700"
                            fill="#f8fafc"
                            className="tabular-nums"
                          >
                            {item.valText}
                          </text>
                        </g>
                      );
                    });
                  })()}
                </svg>
              </div>

              {/* Prioritized Decision Table */}
              <div className="overflow-x-auto rounded-xl border border-[#e3dfd4] dark:border-slate-800">
                <table className="spreadsheet-table text-left text-xs">
                  <thead className="bg-[#edeae2] dark:bg-slate-800">
                    <tr>
                      {(
                        [
                          ['priorityRank', 'Rank', 'p-2.5'],
                          ['name', 'Bill', 'p-2.5'],
                          ['apr', 'APR', 'p-2.5 text-right'],
                          ['startingBalance', 'Current Bal', 'p-2.5 text-right'],
                          ['minimumDue', 'Min Due', 'p-2.5 text-right'],
                          ['extra24MoOverMin', `${strategyHorizon}-Mo Alone Extra`, 'p-2.5 text-right'],
                          ['payoffMonths', 'Strategy Payoff', 'p-2.5'],
                          ['freedMinimumCash', 'Freed Min/mo', 'p-2.5 text-right'],
                          ['interestSaved24', `${strategyHorizon}-Mo Int. Saved`, 'p-2.5 text-right'],
                          ['verdict', 'Decision', 'p-2.5'],
                        ] as const
                      ).map(([k, lbl, cls]) => (
                        <th
                          key={k}
                          onClick={() => setStrategySort((s) => nextSortState(s, k))}
                          aria-sort={strategySort.key === k ? (strategySort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                          title="Click to sort ascending / descending"
                          className={`${cls} cursor-pointer select-none hover:text-[#1f7a4c] dark:hover:text-teal-300`}
                        >
                          {lbl}
                          {sortArrow(strategySort, k)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#e3dfd4] tabular-nums dark:divide-slate-800">
                    {sortByColumn(plan.allocations, strategySort, (a, k) => {
                      switch (k) {
                        case 'apr':
                          return a.apr > 0 ? a.apr : null;
                        case 'payoffMonths':
                          return a.paidOffIn24Months ? a.payoffMonths : null;
                        default:
                          return a[k];
                      }
                    }).map((a) => {
                      const rowKey = `strategy:${a.id}`;
                      const isSelected = selectedRowKey === rowKey;
                      return (
                      <tr
                        key={a.id}
                        onClick={() => setSelectedRowKey((prev) => (prev === rowKey ? null : rowKey))}
                        aria-selected={isSelected}
                        className={`cursor-pointer transition-colors ${
                          isSelected ? 'row-purple-selected' : a.priorityRank === 1 ? 'bg-emerald-500/10' : ''
                        }`}
                      >
                        <td className="p-2.5 font-bold">#{a.priorityRank}</td>
                        <td className="p-2.5 font-semibold">{a.name}</td>
                        <td className="p-2.5 text-right text-amber-600 dark:text-amber-300">
                          {a.apr > 0 ? `${a.apr.toFixed(2)}%` : '—'}
                        </td>
                        <td className="p-2.5 text-right">{formatUSD(a.startingBalance)}</td>
                        <td className="p-2.5 text-right">{formatUSD(a.minimumDue)}</td>
                        <td className="p-2.5 text-right text-[#5c5953] dark:text-slate-300">
                          {a.extra24MoOverMin > 0 ? `+${formatUSD(a.extra24MoOverMin)}/mo` : 'Min suffices'}
                        </td>
                        <td className="p-2.5 font-semibold">
                          {a.paidOffIn24Months ? (
                            <span className="text-emerald-600 dark:text-emerald-400">
                              Mo {a.payoffMonths} ({a.payoffMonth ? formatMonthLabel(a.payoffMonth) : ''})
                            </span>
                          ) : (
                            <span className="text-[#6b675e] dark:text-slate-400">
                              Rem {formatUSD(a.endingBalance24)} @ Mo {strategyHorizon}
                            </span>
                          )}
                        </td>
                        <td className="p-2.5 text-right font-semibold text-cyan-600 dark:text-cyan-300">
                          {a.freedMinimumCash > 0 ? `+${formatUSD(a.freedMinimumCash)}` : '—'}
                        </td>
                        <td className="p-2.5 text-right text-amber-600 dark:text-amber-300">
                          {a.interestSaved24 > 0 ? formatUSD(a.interestSaved24) : '—'}
                        </td>
                        <td className="p-2.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              const r = e.currentTarget.getBoundingClientRect();
                              setDecisionTip((prev) =>
                                prev?.allocation.id === a.id
                                  ? null
                                  : {
                                      allocation: a,
                                      plan,
                                      rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom },
                                    }
                              );
                            }}
                            title="Click for detailed explanation"
                            aria-expanded={decisionTip?.allocation.id === a.id}
                            className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold transition hover:brightness-110 ${
                              decisionTip?.allocation.id === a.id ? 'ring-2 ring-white/50' : ''
                            } ${
                              a.verdict === 'Quick Win (<= 3 mo)'
                                ? 'bg-cyan-500/20 text-cyan-700 dark:text-cyan-300'
                                : a.verdict === '2-Yr Payoff Target' || a.verdict === '1-Yr Payoff Target'
                                ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                                : a.verdict === 'Partial Paydown'
                                ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
                                : 'bg-slate-500/15 text-[#5c5953] dark:text-slate-400'
                            }`}
                          >
                            <span>{a.verdict}</span>
                            <Info className="h-3 w-3 shrink-0 opacity-80" />
                          </button>
                        </td>
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })()}

        {tab === 'scenario' && currentMonth && (() => {
          const scenario = buildMonthlyPayoffScenario(currentMonth, scenarioCardId, {
            includeCashFlowReserve,
            includeCashUsedReserve,
            unexpectedHoldback,
          });
          const sc = scenario.selectedCard;

          return (
            <div className="space-y-4">
              {/* Card Selector & Unexpected-Bills Buffer Controls */}
              <div className="space-y-3 rounded-xl border border-[#e3dfd4] bg-[#efece4] p-3.5 text-xs dark:border-slate-800 dark:bg-slate-800/50">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="flex flex-wrap items-center gap-2 font-bold">
                    <span>Select Credit Card to Pay Off Each Month:</span>
                    <select
                      aria-label="Select credit card for Monthly Payoff Scenario"
                      value={sc?.id || ''}
                      onChange={(e) => setScenarioCardId(e.target.value)}
                      className="rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-1.5 text-xs font-semibold dark:border-slate-700 dark:bg-slate-900"
                    >
                      {scenario.allCards.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} — Bal {formatUSD(c.currentBalance)} · {toNum(c.apr)}% APR · True Min {formatUSD(toNum(c.trueMinimum) > 0 ? c.trueMinimum : c.amount)}
                        </option>
                      ))}
                    </select>
                  </label>

                  <div className="text-[11px] font-medium text-[#5c5953] dark:text-slate-300">
                    Active Month: <strong>{formatMonthLabel(scenario.month)}</strong>
                  </div>
                </div>

                {/* Unexpected Bills Buffer Disclaimer & Checkboxes */}
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[11px]">
                  <div className="font-medium text-amber-800 dark:text-amber-200">
                    <strong>Unexpected Bills Protection:</strong> <strong>Cash Used ({formatUSD(scenario.cashUsedReserve)})</strong> and{' '}
                    <strong>Cash Flow ({formatUSD(scenario.cashFlowReserve)})</strong> are intended for unexpected bills and left untouched unless you check below.
                  </div>
                  <div className="flex flex-wrap items-center gap-3 font-semibold">
                    <label className="inline-flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={includeCashFlowReserve}
                        onChange={(e) => setIncludeCashFlowReserve(e.target.checked)}
                      />
                      Add Cash Flow (+{formatUSD(scenario.cashFlowReserve)})
                    </label>
                    <label className="inline-flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={includeCashUsedReserve}
                        onChange={(e) => setIncludeCashUsedReserve(e.target.checked)}
                      />
                      Add Cash Used (+{formatUSD(scenario.cashUsedReserve)})
                    </label>
                    {(includeCashFlowReserve || includeCashUsedReserve) && (
                      <label className="inline-flex items-center gap-1.5">
                        Hold back for surprises ($):
                        <input
                          type="number"
                          min={0}
                          step="25"
                          value={unexpectedHoldback}
                          onChange={(e) => setUnexpectedHoldback(Math.max(0, Number(e.target.value)))}
                          className="w-24 rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2 py-0.5 text-right tabular-nums dark:border-slate-700 dark:bg-slate-900"
                        />
                      </label>
                    )}
                  </div>
                </div>
              </div>

              {sc ? (
                <>
                  {/* 4 Key Result Cards */}
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                    <div className="rounded-xl border border-slate-500/20 bg-[#efece4] px-3 py-2.5 dark:border-slate-700 dark:bg-slate-800/60">
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-[#5c5953] dark:text-slate-400">
                        Selected Card ({formatBillTicker(sc.name)})
                      </div>
                      <div className="text-lg font-bold tabular-nums">{formatUSD(sc.currentBalance)}</div>
                      <div className="text-[10px] text-amber-600 dark:text-amber-300 tabular-nums">
                        {sc.apr.toFixed(2)}% APR · Est. {formatUSD(sc.monthlyInterest)}/mo int.
                      </div>
                    </div>

                    <div className="rounded-xl border border-cyan-500/30 bg-cyan-500/10 px-3 py-2.5">
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-cyan-700 dark:text-cyan-300">
                        Safe Card-Budget Payment
                      </div>
                      <div className="text-lg font-bold tabular-nums text-cyan-700 dark:text-cyan-300">
                        {formatUSD(scenario.basePayableForSelectedCard)}
                      </div>
                      <div className="text-[10px] text-[#5c5953] dark:text-slate-300 tabular-nums">
                        Due {formatUSD(sc.dueAmount)} + Freed Min {formatUSD(scenario.freedFromOtherCards)}
                      </div>
                    </div>

                    <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/15 px-3 py-2.5">
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-300">
                        Total Payoff Payment Available
                      </div>
                      <div className="text-lg font-bold tabular-nums text-emerald-700 dark:text-emerald-300">
                        {formatUSD(scenario.maxPayableForSelectedCard)}
                      </div>
                      <div className="text-[10px] text-[#5c5953] dark:text-slate-300 tabular-nums">
                        {scenario.extraBufferAdded > 0
                          ? `Incl. +${formatUSD(scenario.extraBufferAdded)} reserve · Unpaid rem: ${formatUSD(scenario.remainingMonthPayable)}`
                          : `Keeps Cash Used & Cash Flow 100% intact`}
                      </div>
                    </div>

                    <div className="rounded-xl border border-violet-500/30 bg-violet-500/10 px-3 py-2.5">
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-violet-700 dark:text-violet-300">
                        Payoff Outcome
                      </div>
                      {scenario.canPayOffInFullThisMonth ? (
                        <>
                          <div className="text-lg font-bold text-emerald-600 dark:text-emerald-300">
                            Paid Off in 1 Mo!
                          </div>
                          <div className="text-[10px] text-[#5c5953] dark:text-slate-300 tabular-nums">
                            Balance → $0.00 (Extra left: {formatUSD(scenario.unusedSurplusAfterPayoff)})
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="text-lg font-bold tabular-nums">
                            {scenario.payoffMonthsAtScenarioPace
                              ? `${scenario.payoffMonthsAtScenarioPace} mo → ${formatMonthLabel(scenario.payoffMonthAtScenarioPace || '')}`
                              : '> 24 mo'}
                          </div>
                          <div className="text-[10px] text-[#5c5953] dark:text-slate-300 tabular-nums">
                            After 1 payment: {formatUSD(scenario.projectedBalanceAfterPayment)} (-{formatUSD(scenario.principalApplied)} prin.)
                          </div>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Quick 3-Tier Comparison Banner */}
                  <div className="grid grid-cols-1 gap-2 rounded-xl border border-[#e3dfd4] bg-[#faf8f4] p-3 text-xs sm:grid-cols-3 dark:border-slate-800 dark:bg-slate-900">
                    <div>
                      <div className="text-[10px] font-semibold text-[#6b675e]">1. Card Budget Only (Reserves Kept Safe)</div>
                      <div className="font-bold tabular-nums text-cyan-700 dark:text-cyan-300">
                        {formatUSD(scenario.basePayableForSelectedCard)}/mo →{' '}
                        {scenario.basePayableForSelectedCard >= sc.currentBalance + sc.monthlyInterest
                          ? 'Paid off in 1 mo'
                          : 'Reduces balance'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] font-semibold text-[#6b675e]">2. If Adding Cash Flow ({formatUSD(scenario.cashFlowReserve)})</div>
                      <div className="font-bold tabular-nums">
                        {formatUSD(round2(scenario.basePayableForSelectedCard + scenario.cashFlowReserve))}/mo available
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] font-semibold text-[#6b675e]">3. If Adding Cash Flow + Cash Used ({formatUSD(round2(scenario.cashFlowReserve + scenario.cashUsedReserve))})</div>
                      <div className="font-bold tabular-nums text-amber-600 dark:text-amber-300">
                        {formatUSD(round2(scenario.basePayableForSelectedCard + scenario.cashFlowReserve + scenario.cashUsedReserve))}/mo max
                      </div>
                    </div>
                  </div>

                  {/* Other Credit Cards True Min Breakdown Table */}
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-bold">
                        Other Credit Cards Held at True Min $ ({scenario.otherCards.length} cards)
                      </span>
                      <span className="text-[11px] text-[#5c5953] dark:text-slate-400 tabular-nums">
                        Budgeted Due Total: <strong>{formatUSD(scenario.otherCardsDueTotal)}</strong> → True Min Total:{' '}
                        <strong>{formatUSD(scenario.otherCardsTrueMinTotal)}</strong> · Net Freed for {sc.name}:{' '}
                        <strong className={scenario.freedFromOtherCards >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600'}>
                          {scenario.freedFromOtherCards >= 0 ? `+${formatUSD(scenario.freedFromOtherCards)}` : formatUSD(scenario.freedFromOtherCards)}
                        </strong>
                      </span>
                    </div>

                    <div className="overflow-x-auto rounded-xl border border-[#e3dfd4] dark:border-slate-800">
                      <table className="spreadsheet-table text-left text-xs">
                        <thead className="bg-[#edeae2] dark:bg-slate-800">
                          <tr>
                            {(
                              [
                                ['name', 'Other Credit Card', 'p-2.5'],
                                ['status', 'Status', 'p-2.5'],
                                ['apr', 'APR', 'p-2.5 text-right'],
                                ['currentBalance', 'Cur Balance', 'p-2.5 text-right'],
                                ['dueAmount', 'Budgeted Due $', 'p-2.5 text-right'],
                                ['trueMinimum', 'True Min $ (Pay Min)', 'p-2.5 text-right'],
                                ['freedAmount', `Freed for ${formatBillTicker(sc.name)}`, 'p-2.5 text-right'],
                                ['paidAmount', 'Paid So Far', 'p-2.5 text-right'],
                                ['remainingMinToPay', 'Rem. Min Due', 'p-2.5 text-right'],
                              ] as const
                            ).map(([k, lbl, cls]) => (
                              <th
                                key={k}
                                onClick={() => setScenarioSort((s) => nextSortState(s, k))}
                                aria-sort={scenarioSort.key === k ? (scenarioSort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                                title="Click to sort ascending / descending"
                                className={`${cls} cursor-pointer select-none hover:text-[#1f7a4c] dark:hover:text-teal-300`}
                              >
                                {lbl}
                                {sortArrow(scenarioSort, k)}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#e3dfd4] tabular-nums dark:divide-slate-800">
                          {sortByColumn(scenario.otherCards, scenarioSort, (c, k) => {
                            if (k === 'apr') return c.apr > 0 ? c.apr : null;
                            return c[k];
                          }).map((c) => {
                            const rowKey = `scenario:${c.id}`;
                            const isSelected = selectedRowKey === rowKey;
                            return (
                            <tr
                              key={c.id}
                              onClick={() => setSelectedRowKey((prev) => (prev === rowKey ? null : rowKey))}
                              aria-selected={isSelected}
                              className={`cursor-pointer transition-colors ${
                                isSelected ? 'row-purple-selected' : ''
                              } ${c.hidden ? 'opacity-75' : ''}`}
                            >
                              <td className="p-2.5 font-semibold">
                                {c.name}{' '}
                                {c.hidden && <span className="ml-1 rounded bg-[#edeae2] px-1 text-[10px] dark:bg-slate-700">Hidden</span>}
                              </td>
                              <td className="p-2.5">{c.status}</td>
                              <td className="p-2.5 text-right">{c.apr > 0 ? `${c.apr.toFixed(2)}%` : '—'}</td>
                              <td className="p-2.5 text-right">{formatUSD(c.currentBalance)}</td>
                              <td className="p-2.5 text-right">{formatUSD(c.dueAmount)}</td>
                              <td className="p-2.5 text-right font-semibold">
                                {formatUSD(c.trueMinimum)}
                                {!c.hasTrueMinEntry && (
                                  <span className="ml-1 text-[10px] text-[#6b675e]" title="No True Min $ entered — using Due $">(Due)</span>
                                )}
                              </td>
                              <td
                                className={`p-2.5 text-right font-semibold ${
                                  c.freedAmount > 0
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : c.freedAmount < 0
                                    ? 'text-rose-600 dark:text-rose-400'
                                    : 'text-[#6b675e]'
                                }`}
                              >
                                {c.freedAmount > 0 ? `+${formatUSD(c.freedAmount)}` : formatUSD(c.freedAmount)}
                              </td>
                              <td className="p-2.5 text-right">{formatUSD(c.paidAmount)}</td>
                              <td className="p-2.5 text-right font-semibold">{formatUSD(c.remainingMinToPay)}</td>
                            </tr>
                            );
                          })}
                        </tbody>
                        <tfoot className="bg-[#e9e5dc] font-bold tabular-nums dark:bg-slate-800">
                          <tr>
                            <td colSpan={4} className="p-2.5">
                              Other Cards Totals ({scenario.otherCards.length})
                            </td>
                            <td className="p-2.5 text-right">{formatUSD(scenario.otherCardsDueTotal)}</td>
                            <td className="p-2.5 text-right">{formatUSD(scenario.otherCardsTrueMinTotal)}</td>
                            <td
                              className={`p-2.5 text-right ${
                                scenario.freedFromOtherCards >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600'
                              }`}
                            >
                              {scenario.freedFromOtherCards >= 0
                                ? `+${formatUSD(scenario.freedFromOtherCards)}`
                                : formatUSD(scenario.freedFromOtherCards)}
                            </td>
                            <td colSpan={2} />
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  </div>
                </>
              ) : (
                <div className="rounded-xl border border-dashed border-[#dcd8ce] p-8 text-center text-sm text-[#6b675e]">
                  No credit cards with a positive balance in {currentMonth.month}.
                </div>
              )}
            </div>
          );
        })()}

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
                    {(
                      [
                        ['name', 'Card', ''],
                        ['apr', 'APR', 'text-right'],
                        ['prevBal', 'Prior Bal', 'text-right'],
                        ['currBal', 'Current Bal', 'text-right'],
                        ['change', 'Change', 'text-right'],
                        ['limit', 'Limit', 'text-right'],
                        ['util', 'Util %', 'text-right'],
                        ['status', 'Status', ''],
                      ] as const
                    ).map(([k, lbl, cls]) => (
                      <th
                        key={k}
                        onClick={() => setCardsSort((s) => nextSortState(s, k))}
                        aria-sort={cardsSort.key === k ? (cardsSort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                        title="Click to sort ascending / descending"
                        className={`${cls} cursor-pointer select-none hover:text-[#1f7a4c] dark:hover:text-teal-300`}
                      >
                        {lbl}
                        {sortArrow(cardsSort, k)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {sortByColumn(cardComparison.cards, cardsSort, (c, k) => {
                    if (k === 'apr') return c.apr > 0 ? c.apr : null;
                    if (k === 'limit' || k === 'util') return c.limit > 0 ? c[k] : null;
                    return c[k];
                  }).map((c) => {
                    const rowKey = `cards:${c.name}`;
                    const isSelected = selectedRowKey === rowKey;
                    return (
                    <tr
                      key={c.name}
                      onClick={() => setSelectedRowKey((prev) => (prev === rowKey ? null : rowKey))}
                      aria-selected={isSelected}
                      className={`cursor-pointer transition-colors ${
                        isSelected ? 'row-purple-selected' : ''
                      } ${c.hidden ? 'opacity-75' : ''}`}
                    >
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
                    );
                  })}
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
                    {(
                      [
                        ['name', 'Account', 'p-2.5'],
                        ['currentBalance', 'Current Bal', 'p-2.5 text-right'],
                        ['apr', 'APR', 'p-2.5 text-right'],
                        ['estimatedInterest', 'Est. Interest', 'p-2.5 text-right'],
                        ['simPay', 'Prospective Payment ($)', 'p-2.5 text-right'],
                        ['estimatedPrincipal', 'Est. Principal', 'p-2.5 text-right'],
                        ['newBal', 'Projected Bal', 'p-2.5 text-right'],
                        ['payoffMonths', 'Path to $0 (≤ 2 Yr)', 'p-2.5'],
                      ] as const
                    ).map(([k, lbl, cls]) => (
                      <th
                        key={k}
                        onClick={() => setSimSort((s) => nextSortState(s, k))}
                        aria-sort={simSort.key === k ? (simSort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                        title="Click to sort ascending / descending"
                        className={`${cls} cursor-pointer select-none hover:text-[#1f7a4c] dark:hover:text-teal-300`}
                      >
                        {lbl}
                        {sortArrow(simSort, k)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#e3dfd4] tabular-nums dark:divide-slate-800">
                  {sortByColumn(simRows, simSort, (row, k) => {
                    switch (k) {
                      case 'name':
                        return row.bill.name;
                      case 'currentBalance':
                        return toNum(row.bill.currentBalance);
                      case 'apr':
                        return row.metrics.apr > 0 ? row.metrics.apr : null;
                      case 'estimatedInterest':
                        return row.metrics.estimatedInterest;
                      case 'simPay':
                        return row.simPay;
                      case 'estimatedPrincipal':
                        return row.metrics.estimatedPrincipal;
                      case 'newBal':
                        return row.newBal;
                      case 'payoffMonths':
                        return row.payoff.applicable ? row.payoff.payoffMonths : null;
                    }
                  }).map(({ bill, simPay, metrics, newBal, payoff }) => {
                    const rowKey = `sim:${bill.id}`;
                    const isSelected = selectedRowKey === rowKey;
                    return (
                    <tr
                      key={bill.id}
                      onClick={(e) => {
                        if ((e.target as HTMLElement).closest('input,button,select,a')) return;
                        setSelectedRowKey((prev) => (prev === rowKey ? null : rowKey));
                      }}
                      aria-selected={isSelected}
                      className={`cursor-pointer transition-colors ${isSelected ? 'row-purple-selected' : ''}`}
                    >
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
                      <td className="p-2.5">
                        {payoff.applicable ? (
                          <span className="rounded-full bg-cyan-500/15 px-2 py-0.5 text-[11px] font-semibold text-cyan-700 dark:text-cyan-300">
                            {payoff.payoffMonths} mo ({payoff.payoffMonth})
                          </span>
                        ) : (
                          <span className="text-[11px] text-[#6b675e]">
                            {payoff.reason === 'exceeds-24-months' ? '> 24 mo' : '—'}
                          </span>
                        )}
                      </td>
                    </tr>
                    );
                  })}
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

      {decisionTip && (() => {
        const { allocation: a, plan, rect } = decisionTip;
        const winW = typeof window !== 'undefined' ? window.innerWidth : 1200;
        const winH = typeof window !== 'undefined' ? window.innerHeight : 800;
        const tipW = Math.min(390, winW - 24);
        const left = Math.max(12, Math.min(rect.right - tipW, winW - tipW - 12));
        const showAbove = rect.bottom + 330 > winH && rect.top > 280;
        const top = showAbove ? Math.max(12, rect.top - 10) : Math.min(winH - 24, rect.bottom + 8);
        const strategyName =
          plan.strategy === 'avalanche'
            ? 'Highest APR First (Avalanche)'
            : plan.strategy === 'snowball'
            ? 'Smallest Balance First (Snowball)'
            : 'Hybrid (<= $1k Wins First, Then APR)';
        const rankReason =
          plan.strategy === 'avalanche'
            ? `Ranked #${a.priorityRank} because its ${a.apr.toFixed(2)}% APR generates ~${formatUSD(a.monthlyInterest)}/mo in interest; tackling higher-APR balances first eliminates the most interest per extra dollar.`
            : plan.strategy === 'snowball'
            ? `Ranked #${a.priorityRank} by balance size (${formatUSD(a.startingBalance)}), freeing up ${formatUSD(a.minimumDue)}/mo in minimum payments sooner to accelerate remaining bills.`
            : `Ranked #${a.priorityRank} under Hybrid order: balances <= $1,000 go first (${
                a.startingBalance <= 1000
                  ? 'this bill qualifies as a <= $1,000 quick win'
                  : 'over $1,000, so ordered by highest APR after quick wins'
              }), then remaining bills sort highest APR first.`;
        const monthText = a.payoffMonth ? formatMonthLabel(a.payoffMonth) : '';
        const verdictReason =
          a.verdict === 'Quick Win (<= 3 mo)'
            ? `Clears to $0 in Month ${a.payoffMonths} (${monthText}) — within 3 months — permanently unlocking +${formatUSD(a.freedMinimumCash)}/mo${plan.rollFreedMinimums ? ' to roll onto the next target bill' : ''}. ${
                a.soloMinPayoffMonths !== null && a.soloMinPayoffMonths <= 3
                  ? `Its ${formatUSD(a.minimumDue)}/mo minimum alone finishes it in ${a.soloMinPayoffMonths} mo.`
                  : `Strategy focus finishes it in ${a.payoffMonths} mo instead of ${
                      a.soloMinPayoffMonths ?? `>${plan.horizonMonths}`
                    } mo on minimums alone.`
              }`
            : a.verdict === '2-Yr Payoff Target' || a.verdict === '1-Yr Payoff Target'
            ? `Reaches $0 in Month ${a.payoffMonths} (${monthText}), within your ${plan.horizonMonths}-month horizon. ${
                a.priorityRank === 1
                  ? `Your ${formatUSD(plan.extraMonthlyBudget)}/mo extra cash targets this bill immediately.`
                  : `Ranks #1–#${a.priorityRank - 1} clear first and cascade freed minimums${
                      plan.rollFreedMinimums ? '' : ' (rollover paused)'
                    } + your ${formatUSD(plan.extraMonthlyBudget)}/mo extra here.`
              } Compared to minimums only (${
                a.soloMinPayoffMonths ? `${a.soloMinPayoffMonths} mo solo` : `still carries a balance after ${plan.horizonMonths} mo`
              }), this saves ${formatUSD(a.interestSaved24)} in interest and frees +${formatUSD(a.freedMinimumCash)}/mo.`
            : a.verdict === 'Partial Paydown'
            ? `Receives leftover rollover cash after earlier targets clear, dropping its Month-${plan.horizonMonths} balance to ${formatUSD(a.endingBalance24)} and saving ${formatUSD(a.interestSaved24)} vs minimums only, though full payoff within ${plan.horizonMonths} months requires more surplus.`
            : `Stays at its ${formatUSD(a.minimumDue)}/mo minimum during this ${plan.horizonMonths}-month window while Ranks #1–#${Math.max(1, a.priorityRank - 1)} use your ${formatUSD(plan.extraMonthlyBudget)}/mo extra cash first; projected Month-${plan.horizonMonths} balance on minimums is ${formatUSD(a.endingBalance24)}.`;
        const actionNote =
          a.priorityRank === 1
            ? `Active Priority #1 Now: Pay ${formatUSD(a.minimumDue + plan.extraMonthlyBudget)}/mo (${formatUSD(a.minimumDue)} min + ${formatUSD(plan.extraMonthlyBudget)} extra). Alone, a ${plan.horizonMonths}-mo payoff takes ${formatUSD(a.required24MoAlone)}/mo (${
                a.extra24MoOverMin > 0.01 ? `+${formatUSD(a.extra24MoOverMin)}/mo above min` : 'min suffices'
              }).`
            : a.paidOffIn24Months
            ? `Pay Minimum (${formatUSD(a.minimumDue)}/mo) Now: Hold until Ranks #1–#${a.priorityRank - 1} hit $0, then cascade freed cash + ${formatUSD(plan.extraMonthlyBudget)}/mo here to finish in Mo ${a.payoffMonths} (${monthText}). Standalone ${plan.horizonMonths}-mo target: ${formatUSD(a.required24MoAlone)}/mo (${
                a.extra24MoOverMin > 0.01 ? `+${formatUSD(a.extra24MoOverMin)}/mo over min` : 'min suffices'
              }).`
            : `Keep at Minimum (${formatUSD(a.minimumDue)}/mo): Focus surplus on higher-ranked targets first. Clearing this alone in ${plan.horizonMonths} months would take ${formatUSD(a.required24MoAlone)}/mo (+${formatUSD(a.extra24MoOverMin)}/mo over min).`;
        const badgeClass =
          a.verdict === 'Quick Win (<= 3 mo)'
            ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40'
            : a.verdict === '2-Yr Payoff Target' || a.verdict === '1-Yr Payoff Target'
            ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
            : a.verdict === 'Partial Paydown'
            ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
            : 'bg-slate-500/20 text-slate-300 border-slate-500/40';

        return (
          <>
            <div
              className="fixed inset-0 z-[115]"
              onClick={(e) => {
                e.stopPropagation();
                setDecisionTip(null);
              }}
            />
            <div
              role="dialog"
              aria-label={`Decision explanation for ${a.name}`}
              onClick={(e) => e.stopPropagation()}
              style={{
                left,
                top,
                width: tipW,
                transform: showAbove ? 'translateY(-100%)' : undefined,
              }}
              className="fixed z-[120] rounded-xl border border-slate-600/80 bg-[#0f172a] p-3.5 text-xs text-slate-200 shadow-2xl"
            >
              <div className="mb-2.5 flex items-start justify-between gap-2 border-b border-slate-700/80 pb-2">
                <div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-[11px] font-bold text-slate-400">#{a.priorityRank}</span>
                    <span className="text-sm font-bold text-white">{a.name}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    <span className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-bold ${badgeClass}`}>
                      {a.verdict}
                    </span>
                    <span className="text-[10px] text-slate-400">{strategyName}</span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setDecisionTip(null)}
                  aria-label="Close decision explanation"
                  className="rounded-lg p-1 text-slate-400 transition hover:bg-slate-800 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="mb-2.5 grid grid-cols-2 gap-1.5 rounded-lg border border-slate-700/70 bg-slate-900/80 p-2 text-[11px] tabular-nums">
                <div>
                  <span className="text-slate-400">Balance: </span>
                  <span className="font-semibold text-white">{formatUSD(a.startingBalance)}</span>
                </div>
                <div>
                  <span className="text-slate-400">APR / Int: </span>
                  <span className="font-semibold text-amber-300">
                    {a.apr > 0 ? `${a.apr.toFixed(2)}%` : '0%'} ({formatUSD(a.monthlyInterest)}/mo)
                  </span>
                </div>
                <div>
                  <span className="text-slate-400">Min Due: </span>
                  <span className="font-semibold text-white">{formatUSD(a.minimumDue)}/mo</span>
                </div>
                <div>
                  <span className="text-slate-400">Solo Pace: </span>
                  <span className="font-semibold text-slate-200">
                    {a.soloMinPayoffMonths ? `${a.soloMinPayoffMonths} mo (min only)` : `>${plan.horizonMonths} mo`}
                  </span>
                </div>
              </div>

              <div className="space-y-2 text-[11px] leading-relaxed">
                <div>
                  <div className="font-bold text-cyan-300">Why Rank #{a.priorityRank}</div>
                  <p className="text-slate-300">{rankReason}</p>
                </div>
                <div>
                  <div className="font-bold text-emerald-300">Why &ldquo;{a.verdict}&rdquo;</div>
                  <p className="text-slate-300">{verdictReason}</p>
                </div>
                <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/30 p-2">
                  <div className="font-bold text-emerald-300">Action Plan</div>
                  <p className="text-emerald-100/90">{actionNote}</p>
                </div>
              </div>
            </div>
          </>
        );
      })()}
    </Modal>
  );
};
