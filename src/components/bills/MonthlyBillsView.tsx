import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  Bot,
  Calculator,
  Car,
  ChevronDown,
  ChevronRight,
  Copy,
  CreditCard,
  Database,
  Eye,
  EyeOff,
  Flame,
  HeartPulse,
  Home,
  Landmark,
  Maximize2,
  Plus,
  RefreshCw,
  Save,
  Shield,
  Smartphone,
  Sparkles,
  StickyNote,
  Target,
  Trash2,
  Undo2,
  Wallet,
} from 'lucide-react';
import { useApp } from '../../context/AppContext.tsx';
import { deleteAdminMonth } from '../../services/api.ts';
import type { BillAuditEntry, BillRecord, MonthlyBudget } from '../../types/index.ts';
import {
  applyBillFieldPatch,
  buildPaymentAnalysis,
  calculateBillRowMetrics,
  calculateMonthSummary,
  copyMonthForward,
  DEFAULT_ADMIN_CASH_USED,
  DEFAULT_ADMIN_MBF,
  getBillIdentityKey,
  isBillPaymentComplete,
  shouldDefaultHidden,
  sortBillsByDueDate,
  type PaymentAnalysis,
} from '../../utils/billMath.ts';
import {
  addMonthsYM,
  diffDaysISO,
  formatDateNY,
  formatMonthLabel,
  getTodayNY,
} from '../../utils/dates.ts';
import { formatPercent, formatUSD, round2, toNum } from '../../utils/money.ts';
import { Modal } from '../layout/Modal.tsx';
import { BalanceAnalyticsModal, IndividualBillHistoryModal } from './BillChartsModals.tsx';

interface CurrencyCellInputProps {
  value: number | undefined | null;
  onChange: (nextValue: number) => void;
  onCommit?: (finalValue: number) => void;
  className?: string;
  ariaLabel?: string;
}

const CurrencyCellInput: React.FC<CurrencyCellInputProps> = ({ value, onChange, onCommit, className = '', ariaLabel }) => {
  const numVal = toNum(value);
  const [focused, setFocused] = useState(false);
  const [text, setText] = useState('');

  const parseText = (raw: string): number | null => {
    const cleaned = raw.replace(/[$,\s]/g, '');
    if (cleaned === '' || cleaned === '-' || cleaned === '.' || cleaned === '-.') return null;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? round2(parsed) : null;
  };

  return (
    <input
      type="text"
      inputMode="decimal"
      aria-label={ariaLabel}
      value={focused ? text : formatUSD(numVal)}
      onFocus={(e) => {
        setFocused(true);
        setText(numVal === 0 ? '0' : String(numVal));
        const el = e.currentTarget;
        requestAnimationFrame(() => el.select());
      }}
      onChange={(e) => {
        const nextText = e.target.value;
        setText(nextText);
        if (!/[.\-]$/.test(nextText.trim())) {
          const parsed = parseText(nextText);
          if (parsed !== null) {
            onChange(parsed);
          }
        }
      }}
      onBlur={() => {
        setFocused(false);
        const cleaned = text.replace(/[$,\s]/g, '').trim();
        if (cleaned === '') {
          onChange(0);
          onCommit?.(0);
          return;
        }
        const parsed = parseText(text);
        if (parsed !== null) {
          onChange(parsed);
          onCommit?.(parsed);
        } else {
          onCommit?.(numVal);
        }
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.currentTarget.blur();
        } else if (e.key === 'Escape') {
          setFocused(false);
          setText(String(numVal));
          e.currentTarget.blur();
        }
      }}
      className={className}
    />
  );
};

export type AdminToolId =
  | 'oil'
  | 'spending'
  | 'notes'
  | 'verizon'
  | 'hospital'
  | 'insurance'
  | 'yorktown'
  | 'home-maintenance'
  | 'car-service'
  | 'ask-ai';

interface MonthlyBillsViewProps {
  onOpenTool: (tool: AdminToolId) => void;
  onOpenSqliteQuery?: () => void;
}

export const MonthlyBillsView: React.FC<MonthlyBillsViewProps> = ({ onOpenTool, onOpenSqliteQuery }) => {
  const {
    selectedMonth,
    availableMonths,
    currentMonthData,
    loadMonth,
    saveMonth,
    syncLatest,
    currentUser,
    effectiveViewport,
    syncing,
    pushToast,
  } = useApp();

  const [draftMonth, setDraftMonth] = useState<MonthlyBudget | null>(null);
  const [dirty, setDirty] = useState(false);
  const [selectedBillId, setSelectedBillId] = useState<string | null>(null);
  const dirtyRef = useRef(false);
  const editSeqRef = useRef(0);
  const draftMonthRef = useRef<MonthlyBudget | null>(null);
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  dirtyRef.current = dirty;
  draftMonthRef.current = draftMonth;
  const [typeFilter, setTypeFilter] = useState<string>('ALL');
  const [payWindow, setPayWindow] = useState<'full' | 'early' | 'mid' | 'late'>('full');
  const [compactView, setCompactView] = useState(true);
  const [gridColumnsMode, setGridColumnsMode] = useState<'fit' | 'all'>('fit');
  const [showExtraCols, setShowExtraCols] = useState(false);
  const [hiddenExpanded, setHiddenExpanded] = useState(false);
  const [toolsBarExpanded, setToolsBarExpanded] = useState(true);
  const [sectionCollapsed, setSectionCollapsed] = useState(false);
  const [popoutGrid, setPopoutGrid] = useState(false);

  // Mobile bill browser state
  const [mobileFilter, setMobileFilter] = useState<'all' | 'dueSoon' | 'unpaid' | 'paid'>('all');
  const [mobileIdx, setMobileIdx] = useState(0);
  const [mobileShowFullGrid, setMobileShowFullGrid] = useState(false);

  // Chart & Add Bill modals
  const [historyBill, setHistoryBill] = useState<BillRecord | null>(null);
  const [paymentAnalysisModal, setPaymentAnalysisModal] = useState<PaymentAnalysis | null>(null);
  const lastAnalyzedSigRef = useRef<Record<string, string>>({});
  const [analyticsTab, setAnalyticsTab] = useState<'progress' | 'strategy' | 'scenario' | 'cards' | 'simulation' | 'records' | null>(null);
  const [dueSummaryOpen, setDueSummaryOpen] = useState(false);
  const [addBillOpen, setAddBillOpen] = useState(false);
  const [newBill, setNewBill] = useState<Partial<BillRecord>>({
    name: '',
    type: 'Other',
    amount: 0,
    due: `${selectedMonth}-15`,
    status: 'Unpaid',
    apr: '',
    currentBalance: 0,
    creditLimit: 0,
  });

  useEffect(() => {
    if (!currentMonthData) return;
    // Never clobber an active dirty edit from a background refresh; keep updatedAt synced to avoid false conflicts
    if (draftMonthRef.current && draftMonthRef.current.month === currentMonthData.month && dirtyRef.current) {
      if (currentMonthData.updatedAt && currentMonthData.updatedAt !== draftMonthRef.current.updatedAt) {
        setDraftMonth((prev) => (prev ? { ...prev, updatedAt: currentMonthData.updatedAt } : prev));
      }
      return;
    }
    const monthChanged = !draftMonthRef.current || draftMonthRef.current.month !== currentMonthData.month;
    setDraftMonth(structuredClone(currentMonthData));
    setDirty(false);
    if (monthChanged) {
      setMobileIdx(0);
      setSelectedBillId(null);
      const sigMap: Record<string, string> = {};
      for (const b of currentMonthData.bills || []) {
        if (isBillPaymentComplete(b)) {
          sigMap[b.id] = `${toNum(b.paidAmount)}|${String(b.transactionNumber || '').trim()}|${String(b.paidDate || '').trim()}|${b.status}`;
        }
      }
      lastAnalyzedSigRef.current = sigMap;
    }
  }, [currentMonthData]);

  const todayNY = getTodayNY();

  const summary = useMemo(() => {
    if (!draftMonth) return null;
    return calculateMonthSummary(draftMonth, todayNY);
  }, [draftMonth, todayNY]);

  const sortedMonthsDesc = useMemo(() => {
    const set = new Set([selectedMonth, ...availableMonths]);
    return Array.from(set).filter(Boolean).sort().reverse();
  }, [availableMonths, selectedMonth]);

  const billTypes = useMemo(() => {
    const set = new Set<string>(['Credit Card', 'Merchant Card', 'Loan', 'Taxes', 'Other']);
    (draftMonth?.bills || []).forEach((b) => {
      if (b.type) set.add(b.type);
    });
    return Array.from(set);
  }, [draftMonth?.bills]);

  const visibleBills = useMemo(() => {
    if (!draftMonth) return [];
    const filtered = (draftMonth.bills || []).filter((b) => {
      if (shouldDefaultHidden(b, draftMonth.month)) return false;
      if (typeFilter !== 'ALL' && b.type !== typeFilter) return false;
      if (payWindow !== 'full' && b.due && /^\d{4}-\d{2}-\d{2}$/.test(b.due)) {
        const day = Number(b.due.slice(8, 10));
        if (payWindow === 'early' && day > 10) return false;
        if (payWindow === 'mid' && (day < 11 || day > 20)) return false;
        if (payWindow === 'late' && day < 21) return false;
      }
      return true;
    });
    return sortBillsByDueDate(filtered);
  }, [draftMonth, payWindow, typeFilter]);

  const hiddenBills = useMemo(() => {
    if (!draftMonth) return [];
    return sortBillsByDueDate((draftMonth.bills || []).filter((b) => shouldDefaultHidden(b, draftMonth.month)));
  }, [draftMonth]);

  const dueWithin6Days = useMemo(() => {
    if (!draftMonth) return { bills: [] as (BillRecord & { daysUntil: number })[], totalAmount: 0, pastDue: [] as BillRecord[] };
    const upcoming: (BillRecord & { daysUntil: number })[] = [];
    const pastDue: BillRecord[] = [];
    for (const b of sortBillsByDueDate(draftMonth.bills || [])) {
      if (shouldDefaultHidden(b, draftMonth.month)) continue;
      if (b.status === 'Paid' || b.status === 'Paid Off') continue;
      if (!b.due || !/^\d{4}-\d{2}-\d{2}$/.test(b.due)) continue;
      const daysUntil = diffDaysISO(todayNY, b.due);
      if (daysUntil >= 0 && daysUntil <= 6) {
        upcoming.push({ ...b, daysUntil });
      } else if (daysUntil < 0 && toNum(b.amount) > 0) {
        pastDue.push(b);
      }
    }
    const totalAmount = round2(upcoming.reduce((sum, b) => sum + toNum(b.amount), 0));
    return { bills: upcoming, totalAmount, pastDue };
  }, [draftMonth, todayNY]);

  // Mobile filtered list & counts (operating on active month's non-hidden or all bills consistently)
  const mobileCounts = useMemo(() => {
    const base = sortBillsByDueDate(
      (draftMonth?.bills || []).filter((b) => typeFilter === 'ALL' || b.type === typeFilter)
    );
    const dueSoon = base.filter((b) => {
      if (b.status === 'Paid' || b.status === 'Paid Off' || !b.due) return false;
      const d = diffDaysISO(todayNY, b.due);
      return d <= 7;
    });
    const unpaid = base.filter((b) => b.status !== 'Paid' && b.status !== 'Paid Off');
    const paid = base.filter((b) => b.status === 'Paid');
    return { all: base, dueSoon, unpaid, paid };
  }, [draftMonth?.bills, todayNY, typeFilter]);

  const mobileActiveList = mobileCounts[mobileFilter];
  const clampedMobileIdx = Math.min(mobileIdx, Math.max(0, mobileActiveList.length - 1));
  const currentMobileBill = mobileActiveList[clampedMobileIdx] || null;

  const markDirty = () => {
    editSeqRef.current += 1;
    setDirty(true);
  };

  const getPaymentSig = (b: BillRecord) =>
    `${toNum(b.paidAmount)}|${String(b.transactionNumber || '').trim()}|${String(b.paidDate || '').trim()}|${b.status}`;

  const maybeOpenPaymentAnalysis = (updatedBill: BillRecord) => {
    if (!isBillPaymentComplete(updatedBill)) return;
    const sig = getPaymentSig(updatedBill);
    if (lastAnalyzedSigRef.current[updatedBill.id] === sig) return;
    lastAnalyzedSigRef.current[updatedBill.id] = sig;
    setPaymentAnalysisModal(buildPaymentAnalysis(updatedBill));
  };

  const updateBillField = (
    billId: string,
    patch: Partial<BillRecord>,
    options?: { triggerAnalysisIfComplete?: boolean }
  ) => {
    const currentBill = draftMonthRef.current?.bills.find((b) => b.id === billId);
    const precomputed = currentBill ? applyBillFieldPatch(currentBill, patch) : null;

    setDraftMonth((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        bills: prev.bills.map((b) => (b.id === billId ? applyBillFieldPatch(b, patch) : b)),
      };
    });
    markDirty();
    if (options?.triggerAnalysisIfComplete && precomputed) {
      maybeOpenPaymentAnalysis(precomputed);
    }
  };

  const checkBillAnalysisOnCommit = (billId: string) => {
    const latest = draftMonthRef.current?.bills.find((b) => b.id === billId);
    if (latest) {
      maybeOpenPaymentAnalysis(latest);
    }
  };

  const buildAuditEntries = (draft: MonthlyBudget | null = draftMonth): BillAuditEntry[] => {
    if (!currentMonthData || !draft) return [];
    const origMap = new Map((currentMonthData.bills || []).map((b) => [b.id, b]));
    const tracked: (keyof BillRecord)[] = [
      'amount',
      'previousBalance',
      'currentBalance',
      'paidAmount',
      'transactionNumber',
      'notes',
      'paidDate',
      'status',
      'hidden',
      'due',
    ];
    const entries: BillAuditEntry[] = [];
    const nowIso = new Date().toISOString();
    for (const bill of draft.bills) {
      const orig = origMap.get(bill.id);
      if (!orig) continue;
      for (const field of tracked) {
        if (orig[field] !== bill[field]) {
          entries.push({
            id: crypto.randomUUID(),
            month: draft.month,
            billId: bill.id,
            billName: bill.name,
            field,
            before: orig[field],
            after: bill[field],
            source: 'monthly-bills-grid',
            changedAt: nowIso,
            changedByEmail: currentUser,
            changedByName: currentUser,
            clientId: 'admin',
          });
        }
      }
    }
    return entries;
  };

  const handleSaveMonth = async (reason?: string, quiet = false) => {
    const draft = draftMonthRef.current;
    if (!draft) return false;
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    const seqAtStart = editSeqRef.current;
    const audits = buildAuditEntries(draft);
    const ok = await saveMonth(draft, audits, reason, false, { quiet });
    if (ok && editSeqRef.current === seqAtStart) {
      setDirty(false);
    }
    return ok;
  };

  // Auto-save edits smoothly after a short pause so amount/payment changes always persist
  useEffect(() => {
    if (!dirty || !draftMonth || syncing) return;
    if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    autoSaveTimerRef.current = setTimeout(() => {
      autoSaveTimerRef.current = null;
      void handleSaveMonth(undefined, true);
    }, 750);
    return () => {
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
    };
  }, [dirty, draftMonth, syncing]);

  const handleSwitchMonth = async (targetYM: string) => {
    if (dirtyRef.current) {
      await handleSaveMonth('Auto-save before month switch', true);
    }
    await loadMonth(targetYM);
  };

  const handleCopyToNextMonth = async () => {
    if (!draftMonth) return;
    const nextYM = addMonthsYM(draftMonth.month, 1);
    const copied = copyMonthForward(draftMonth, nextYM);
    const ok = await saveMonth(copied, [], `Copied forward from ${draftMonth.month}`);
    if (ok) {
      await loadMonth(nextYM);
      pushToast({ tone: 'success', title: `Copied ${draftMonth.month} → ${nextYM}` });
    }
  };

  const handleUndoCopy = async () => {
    if (!draftMonth?.copiedForwardFrom) return;
    const prevYM = draftMonth.copiedForwardFrom;
    if (!window.confirm(`Undo copy-forward and delete ${draftMonth.month}?`)) return;
    await deleteAdminMonth(draftMonth.month);
    await loadMonth(prevYM);
    pushToast({ tone: 'info', title: `Reverted copy of ${draftMonth.month}`, detail: `Returned to ${prevYM}` });
  };

  const handleCalculate = () => {
    if (!draftMonth) return;
    setDraftMonth({ ...draftMonth });
    pushToast({
      tone: 'info',
      title: `Calculated ${draftMonth.month}`,
      detail: `Total: ${formatUSD(summary?.totalBills)} · Cash Flow: ${formatUSD(summary?.cashFlow)}`,
    });
  };

  const handleDeleteBill = (bill: BillRecord) => {
    if (!draftMonth) return;
    if (!window.confirm(`Delete "${bill.name}" from ${draftMonth.month}? Its template key will be recorded so Copy Forward won't resurrect it.`)) {
      return;
    }
    const key = getBillIdentityKey(bill);
    setDraftMonth({
      ...draftMonth,
      bills: draftMonth.bills.filter((b) => b.id !== bill.id),
      deletedBillKeys: [...(draftMonth.deletedBillKeys || []), key],
      deletedBillNames: [...(draftMonth.deletedBillNames || []), bill.name],
    });
    markDirty();
  };

  const handleAddBillSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draftMonth || !newBill.name?.trim()) return;
    const created: BillRecord = {
      id: crypto.randomUUID(),
      templateKey: `custom:${newBill.name.trim().toLowerCase()}`,
      name: newBill.name.trim(),
      type: newBill.type || 'Other',
      apr: newBill.apr || '',
      amount: toNum(newBill.amount),
      previousBalance: toNum(newBill.currentBalance),
      currentBalance: toNum(newBill.currentBalance),
      proposedAmount: 0,
      creditLimit: toNum(newBill.creditLimit),
      paidAmount: 0,
      transactionNumber: '',
      due: newBill.due || `${draftMonth.month}-15`,
      paidDate: '',
      status: (newBill.status as any) || 'Unpaid',
      statusTracksPaidDate: true,
      notes: '',
      specialNote: '',
      observation: '',
      hidden: false,
    };
    setDraftMonth({ ...draftMonth, bills: [...draftMonth.bills, created] });
    markDirty();
    setAddBillOpen(false);
    setNewBill({ name: '', type: 'Other', amount: 0, due: `${draftMonth.month}-15`, status: 'Unpaid', apr: '', currentBalance: 0, creditLimit: 0 });
  };

  // Column totals for visible bills
  const gridTotals = useMemo(() => {
    return visibleBills.reduce(
      (acc, b) => {
        const m = calculateBillRowMetrics(b, 'previous');
        acc.prevBal += toNum(b.previousBalance);
        acc.curBal += toNum(b.currentBalance);
        acc.dueAmt += b.status === 'Paid Off' ? 0 : toNum(b.amount);
        if (m.trueMinimum !== null) {
          acc.trueMin += m.trueMinimum;
          acc.hasAnyTrueMin = true;
        }
        acc.paidAmt += toNum(b.paidAmount);
        acc.proposed += toNum(b.proposedAmount);
        acc.estInterest += m.effectiveInterest;
        acc.estPrincipal += m.effectivePrincipal;
        acc.limit += toNum(b.creditLimit);
        acc.avail += m.availableCredit;
        return acc;
      },
      { prevBal: 0, curBal: 0, dueAmt: 0, trueMin: 0, hasAnyTrueMin: false, paidAmt: 0, proposed: 0, estInterest: 0, estPrincipal: 0, limit: 0, avail: 0 }
    );
  }, [visibleBills]);

  const adminTools: { id: AdminToolId; label: string; icon: React.ReactNode }[] = [
    { id: 'spending', label: 'Spending (Wells Fargo)', icon: <Wallet className="h-4 w-4 text-emerald-600" /> },
    { id: 'verizon', label: 'Verizon Bill Review', icon: <Smartphone className="h-4 w-4 text-rose-600" /> },
    { id: 'oil', label: 'Home Heating Oil', icon: <Flame className="h-4 w-4 text-orange-600" /> },
    { id: 'yorktown', label: 'Yorktown Taxes', icon: <Landmark className="h-4 w-4 text-indigo-600" /> },
    { id: 'insurance', label: 'Insurance - Home & Auto', icon: <Shield className="h-4 w-4 text-sky-600" /> },
    { id: 'hospital', label: 'Hospital Payment Plan', icon: <HeartPulse className="h-4 w-4 text-pink-600" /> },
    { id: 'car-service', label: 'Car Service', icon: <Car className="h-4 w-4 text-amber-600" /> },
    { id: 'home-maintenance', label: 'Home Maintenance', icon: <Home className="h-4 w-4 text-[#1f7a4c]" /> },
    { id: 'notes', label: 'Notes & Reminders', icon: <StickyNote className="h-4 w-4 text-purple-600" /> },
    { id: 'ask-ai', label: 'Ask Bill AI', icon: <Bot className="h-4 w-4 text-cyan-600" /> },
  ];

  const showAllCols = gridColumnsMode === 'all';

  const renderSpreadsheetGrid = () => (
    <div className="grid-scroll overflow-x-auto rounded-xl border border-[#dcd8ce] dark:border-slate-800">
      <table className={`spreadsheet-table text-left ${compactView ? 'text-[11px]' : 'text-xs'}`}>
        <thead className="sticky top-0 z-10 text-[#4a463f] dark:text-slate-200">
          <tr>
            <th className="sticky left-0 z-20 min-w-[140px]">Bill</th>
            <th title="Sorted chronologically by Due Date ascending">Due ▴</th>
            <th className="text-right">Due $</th>
            <th className="text-right" title="Editable issuer statement minimum payment ($)">True Min $</th>
            <th className="text-right">Prev Bal</th>
            <th className="text-right">Cur Bal</th>
            <th className="text-right">Diff</th>
            <th className="text-right">APR</th>
            <th className="text-right">Int.</th>
            <th className="text-right">Prin Paid</th>
            <th className="text-right">Paid $</th>
            <th>Status</th>
            <th>Paid Dt</th>
            <th>Trans #</th>
            <th>Notes</th>
            <th className="text-right">Limit</th>
            <th className="text-right">Util%</th>
            {showAllCols && (
              <>
                <th className="text-right">Prop $</th>
                <th>Pay More</th>
                <th className="text-right">Avail</th>
                <th className="text-right">Rec $</th>
              </>
            )}
            {showExtraCols && (
              <>
                <th>Exp. Payoff</th>
                <th className="text-right">With Due</th>
              </>
            )}
            <th>Type</th>
            <th className="text-center">Act</th>
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {visibleBills.map((bill) => {
            const m = calculateBillRowMetrics(bill, 'previous');
            const isPastDue =
              bill.status !== 'Paid' &&
              bill.status !== 'Paid Off' &&
              bill.due &&
              diffDaysISO(todayNY, bill.due) < 0;
            const isSelected = selectedBillId === bill.id;

            return (
              <tr
                key={bill.id}
                onClick={() => setSelectedBillId(bill.id)}
                onFocusCapture={() => setSelectedBillId(bill.id)}
                className={
                  isSelected
                    ? 'selected-row'
                    : bill.status === 'Paid'
                    ? 'bg-emerald-500/8 dark:bg-emerald-950/15'
                    : isPastDue
                    ? 'bg-rose-500/8 dark:bg-rose-950/20'
                    : ''
                }
              >
                <td className="sticky-bill-cell sticky left-0 z-10 max-w-[175px] bg-[#faf8f4] font-semibold text-[#1a1917] dark:bg-slate-900 dark:text-slate-100">
                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate" title={bill.specialNote ? `${bill.name} — ${bill.specialNote}` : bill.name}>
                      {bill.name}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedBillId(bill.id);
                        setHistoryBill(bill);
                      }}
                      title="View bill balance history"
                      className="shrink-0 rounded p-0.5 text-[#1f7a4c] hover:bg-[#ecfdf5] dark:text-emerald-400 dark:hover:bg-emerald-950/40"
                    >
                      <BarChart3 className="h-3 w-3" />
                    </button>
                  </div>
                </td>
                <td>
                  <input
                    type="date"
                    aria-label={`${bill.name} Due Date`}
                    value={bill.due || ''}
                    onChange={(e) => updateBillField(bill.id, { due: e.target.value })}
                    className="w-[104px] rounded border border-transparent bg-transparent px-0.5 py-0 hover:border-[#dcd8ce] focus:border-[#1f7a4c]"
                  />
                </td>
                <td className="text-right">
                  <CurrencyCellInput
                    ariaLabel={`${bill.name} Due Amount`}
                    value={bill.amount ?? 0}
                    onChange={(val) => updateBillField(bill.id, { amount: val })}
                    className="w-[74px] rounded border border-[#dcd8ce] bg-[#f6f4ef] px-1 py-0 text-right font-semibold dark:border-slate-700 dark:bg-slate-800"
                  />
                </td>
                <td className="text-right">
                  <CurrencyCellInput
                    ariaLabel={`${bill.name} True Minimum`}
                    value={bill.trueMinimum ?? 0}
                    onChange={(val) => updateBillField(bill.id, { trueMinimum: val })}
                    className="w-[74px] rounded border border-[#dcd8ce] bg-[#f6f4ef] px-1 py-0 text-right dark:border-slate-700 dark:bg-slate-800"
                  />
                </td>
                <td className="text-right">
                  <CurrencyCellInput
                    ariaLabel={`${bill.name} Previous Balance`}
                    value={bill.previousBalance ?? 0}
                    onChange={(val) => updateBillField(bill.id, { previousBalance: val })}
                    className="w-[78px] rounded border border-transparent bg-transparent px-1 py-0 text-right hover:border-[#dcd8ce] focus:border-[#1f7a4c] focus:bg-[#faf8f4] dark:focus:bg-slate-800"
                  />
                </td>
                <td className="text-right">
                  <CurrencyCellInput
                    ariaLabel={`${bill.name} Current Balance`}
                    value={bill.currentBalance ?? 0}
                    onChange={(val) => updateBillField(bill.id, { currentBalance: val })}
                    className="w-[78px] rounded border border-transparent bg-transparent px-1 py-0 text-right font-semibold hover:border-[#dcd8ce] focus:border-[#1f7a4c] focus:bg-[#faf8f4] dark:focus:bg-slate-800"
                  />
                </td>
                <td className={`text-right font-medium ${m.diff < 0 ? 'text-emerald-600' : m.diff > 0 ? 'text-rose-600' : 'text-[#8c877c]'}`}>
                  {m.diff !== 0 ? formatUSD(m.diff) : '—'}
                </td>
                <td className="text-right">{m.apr ? `${m.apr}%` : '—'}</td>
                <td className="text-right text-amber-700 dark:text-amber-300" title={m.interestIsEstimate ? 'Estimated' : 'Actual'}>
                  {m.effectiveInterest > 0 ? `${formatUSD(m.effectiveInterest)}${m.interestIsEstimate ? '*' : ''}` : '—'}
                </td>
                <td
                  className="text-right text-emerald-700 dark:text-emerald-300"
                  title={
                    toNum(bill.paidAmount) > 0
                      ? `Applied to principal after ${formatUSD(m.interestAllocatedFromPayment)} interest`
                      : 'No payment entered'
                  }
                >
                  {toNum(bill.paidAmount) > 0 ? formatUSD(m.effectivePrincipal) : '—'}
                </td>
                <td className="text-right">
                  <CurrencyCellInput
                    ariaLabel={`${bill.name} Paid Amount`}
                    value={bill.paidAmount ?? 0}
                    onChange={(val) => updateBillField(bill.id, { paidAmount: val })}
                    onCommit={(val) => updateBillField(bill.id, { paidAmount: val }, { triggerAnalysisIfComplete: true })}
                    className="w-[74px] rounded border border-[#dcd8ce] bg-[#f6f4ef] px-1 py-0 text-right dark:border-slate-700 dark:bg-slate-800"
                  />
                </td>
                <td>
                  <div className="flex items-center gap-1">
                    <select
                      aria-label={`${bill.name} Status`}
                      value={bill.status}
                      onChange={(e) =>
                        updateBillField(bill.id, { status: e.target.value }, { triggerAnalysisIfComplete: true })
                      }
                      className={`rounded border px-1 py-0 text-[10.5px] font-semibold ${
                        bill.status === 'Paid'
                          ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200'
                          : bill.status === 'Paid Off'
                          ? 'border-[#dcd8ce] bg-[#edeae2] text-[#4a463f] dark:border-slate-700 dark:bg-slate-800'
                          : 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200'
                      }`}
                    >
                      <option value="Unpaid">Unpaid</option>
                      <option value="Paid">Paid</option>
                      <option value="Paid Off">Paid Off</option>
                      <option value="Draft">Draft</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => updateBillField(bill.id, { hidden: true })}
                      title="Move to Hidden Bills"
                      aria-label={`Move ${bill.name} to Hidden Bills`}
                      className="rounded p-0.5 text-[#6b675e] hover:bg-[#e3dfd4] hover:text-[#1a1917] dark:hover:bg-slate-700 dark:hover:text-white"
                    >
                      <EyeOff className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </td>
                <td>
                  <input
                    type="date"
                    aria-label={`${bill.name} Paid Date`}
                    value={bill.paidDate || ''}
                    onChange={(e) =>
                      updateBillField(bill.id, { paidDate: e.target.value }, { triggerAnalysisIfComplete: true })
                    }
                    className="w-[104px] rounded border border-[#dcd8ce] bg-[#f6f4ef] px-0.5 py-0 dark:border-slate-700 dark:bg-slate-800"
                  />
                </td>
                <td>
                  <input
                    aria-label={`${bill.name} Transaction Number`}
                    value={bill.transactionNumber || ''}
                    onChange={(e) => updateBillField(bill.id, { transactionNumber: e.target.value })}
                    onBlur={() => checkBillAnalysisOnCommit(bill.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur();
                    }}
                    placeholder="Trans #"
                    className="w-[74px] rounded border border-[#dcd8ce] bg-[#f6f4ef] px-1 py-0 dark:border-slate-700 dark:bg-slate-800"
                  />
                </td>
                <td>
                  <div className="flex items-center gap-1">
                    <input
                      aria-label={`${bill.name} Notes`}
                      value={bill.notes || ''}
                      onChange={(e) => updateBillField(bill.id, { notes: e.target.value })}
                      placeholder="Notes..."
                      className={`w-28 rounded border px-1 py-0 ${
                        bill.notes === 'Good Payment'
                          ? 'border-emerald-300 bg-emerald-50 font-semibold text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200'
                          : bill.notes === 'Pay More'
                          ? 'border-amber-300 bg-amber-50 font-semibold text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200'
                          : 'border-[#e3dfd4] bg-transparent hover:border-[#dcd8ce] focus:border-[#1f7a4c] dark:border-slate-700'
                      }`}
                    />
                    {isBillPaymentComplete(bill) && (
                      <button
                        type="button"
                        onClick={() => setPaymentAnalysisModal(buildPaymentAnalysis(bill))}
                        title="View Payment & Interest Analysis"
                        className="shrink-0 rounded border border-[#dcd8ce] bg-[#efece4] px-1 py-0 text-[10px] font-semibold text-[#1f7a4c] hover:bg-[#ecfdf5] dark:border-slate-700 dark:bg-slate-800 dark:text-emerald-300"
                      >
                        Info
                      </button>
                    )}
                  </div>
                </td>
                <td className="text-right">{toNum(bill.creditLimit) > 0 ? formatUSD(bill.creditLimit) : '—'}</td>
                <td className="text-right">{toNum(bill.creditLimit) > 0 ? formatPercent(m.utilization) : '—'}</td>
                {showAllCols && (
                  <>
                    <td className="text-right">
                      <CurrencyCellInput
                        ariaLabel={`${bill.name} Proposed Amount`}
                        value={bill.proposedAmount ?? 0}
                        onChange={(val) => updateBillField(bill.id, { proposedAmount: val })}
                        className="w-[70px] rounded border border-transparent bg-transparent px-1 py-0 text-right hover:border-[#dcd8ce] focus:border-[#1f7a4c]"
                      />
                    </td>
                    <td className="whitespace-nowrap">
                      <span
                        className={`rounded px-1 py-0.5 text-[10px] font-semibold ${
                          m.payMoreTone === 'paid'
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                            : m.payMoreTone === 'met' || m.payMoreTone === 'principal'
                            ? 'bg-teal-100 text-[#065f46] dark:bg-teal-950/40 dark:text-teal-300'
                            : m.payMoreTone === 'interest-heavy'
                            ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
                            : 'text-slate-400'
                        }`}
                      >
                        {m.payMoreLabel}
                      </span>
                    </td>
                    <td className="text-right">{toNum(bill.creditLimit) > 0 ? formatUSD(m.availableCredit) : '—'}</td>
                    <td className="text-right">{m.recommendedAmount > 0 ? formatUSD(m.recommendedAmount) : '—'}</td>
                  </>
                )}
                {showExtraCols && (
                  <>
                    <td className="whitespace-nowrap">{m.expectedPaidOffDate || '—'}</td>
                    <td className="text-right">{formatUSD(m.withDueAmount)}</td>
                  </>
                )}
                <td className="whitespace-nowrap text-[10.5px] text-[#5c5953] dark:text-slate-400">
                  {bill.type === 'Credit Card' ? 'Card' : bill.type === 'Merchant Card' ? 'Merch' : bill.type}
                </td>
                <td className="whitespace-nowrap text-center">
                  <button
                    type="button"
                    onClick={() => updateBillField(bill.id, { hidden: !bill.hidden })}
                    title="Hide bill from active view"
                    className="rounded p-0.5 text-[#6b675e] hover:bg-[#e3dfd4] dark:hover:bg-slate-700"
                  >
                    <EyeOff className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteBill(bill)}
                    title="Delete bill"
                    className="rounded p-0.5 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
        <tfoot className="bg-[#e9e5dc] font-bold tabular-nums dark:bg-slate-800">
          <tr>
            <td className="sticky left-0 bg-[#e9e5dc] dark:bg-slate-800">
              Totals ({visibleBills.length})
            </td>
            <td />
            <td className="text-right">{formatUSD(gridTotals.dueAmt)}</td>
            <td className="text-right">{gridTotals.hasAnyTrueMin ? formatUSD(gridTotals.trueMin) : '—'}</td>
            <td className="text-right">{formatUSD(gridTotals.prevBal)}</td>
            <td className="text-right">{formatUSD(gridTotals.curBal)}</td>
            <td className="text-right">{formatUSD(round2(gridTotals.curBal - gridTotals.prevBal))}</td>
            <td />
            <td className="text-right">{formatUSD(gridTotals.estInterest)}</td>
            <td className="text-right text-emerald-700 dark:text-emerald-300">{formatUSD(gridTotals.estPrincipal)}</td>
            <td className="text-right">{formatUSD(gridTotals.paidAmt)}</td>
            <td colSpan={4} />
            <td className="text-right">{formatUSD(gridTotals.limit)}</td>
            <td />
            {showAllCols && (
              <>
                <td className="text-right">{formatUSD(gridTotals.proposed)}</td>
                <td />
                <td className="text-right">{formatUSD(gridTotals.avail)}</td>
                <td />
              </>
            )}
            {showExtraCols && <td colSpan={2} />}
            <td colSpan={2} />
          </tr>
        </tfoot>
      </table>
    </div>
  );

  if (!draftMonth || !summary) {
    return (
      <div className="rounded-2xl border border-[#e3dfd4] bg-[#faf8f4] p-8 text-center text-sm text-[#6b675e] dark:border-slate-800 dark:bg-slate-900">
        Loading monthly bills...
      </div>
    );
  }

  return (
    <section className="space-y-2.5">
      {/* Collapsible Admin Tools Bar */}
      <div className="rounded-2xl border border-[#e3dfd4] bg-[#faf8f4] px-3 py-2 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => setToolsBarExpanded((e) => !e)}
            className="flex items-center gap-1.5 text-xs font-bold text-[#1a1917] dark:text-slate-100"
          >
            {toolsBarExpanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            Admin Financial &amp; Household Operations Tools
          </button>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setAnalyticsTab('cards')}
              className="touch-target inline-flex items-center gap-1 rounded-lg bg-[#edeae2] px-2 py-1 text-[11px] font-semibold hover:bg-[#e3dfd4] dark:bg-slate-800 dark:hover:bg-slate-700"
            >
              <CreditCard className="h-3.5 w-3.5 text-[#1f7a4c]" />
              Card Finder
            </button>
            <button
              type="button"
              onClick={() => setAnalyticsTab('progress')}
              className="touch-target inline-flex items-center gap-1 rounded-lg bg-[#edeae2] px-2 py-1 text-[11px] font-semibold hover:bg-[#e3dfd4] dark:bg-slate-800 dark:hover:bg-slate-700"
            >
              <BarChart3 className="h-3.5 w-3.5 text-indigo-600" />
              Balance Charts
            </button>
            <button
              type="button"
              onClick={() => setAnalyticsTab('strategy')}
              className="touch-target inline-flex items-center gap-1 rounded-lg bg-[#edeae2] px-2 py-1 text-[11px] font-semibold hover:bg-[#e3dfd4] dark:bg-slate-800 dark:hover:bg-slate-700"
            >
              <Target className="h-3.5 w-3.5 text-cyan-600 dark:text-cyan-400" />
              2-Yr Payoff Plan
            </button>
            <button
              type="button"
              onClick={() => setAnalyticsTab('scenario')}
              className="touch-target inline-flex items-center gap-1 rounded-lg bg-[#edeae2] px-2 py-1 text-[11px] font-semibold hover:bg-[#e3dfd4] dark:bg-slate-800 dark:hover:bg-slate-700"
            >
              <Calculator className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              Monthly Payoff Scenario
            </button>
            <button
              type="button"
              onClick={() => setAnalyticsTab('simulation')}
              className="touch-target inline-flex items-center gap-1 rounded-lg bg-[#edeae2] px-2 py-1 text-[11px] font-semibold hover:bg-[#e3dfd4] dark:bg-slate-800 dark:hover:bg-slate-700"
            >
              <Sparkles className="h-3.5 w-3.5 text-amber-600" />
              Simulate
            </button>
            {onOpenSqliteQuery && (
              <button
                type="button"
                onClick={onOpenSqliteQuery}
                className="touch-target inline-flex items-center gap-1 rounded-lg bg-[#edeae2] px-2 py-1 text-[11px] font-semibold hover:bg-[#e3dfd4] dark:bg-slate-800 dark:hover:bg-slate-700"
              >
                <Database className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400" />
                SQLite Query
              </button>
            )}
          </div>
        </div>

        {toolsBarExpanded && (
          <div className="mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-5 lg:grid-cols-10">
            {adminTools.map((tool) => (
              <button
                key={tool.id}
                type="button"
                onClick={() => onOpenTool(tool.id)}
                className="touch-target flex items-center gap-1.5 rounded-lg border border-[#e3dfd4] bg-[#efece4]/70 px-2 py-1 text-left text-[11px] font-semibold text-[#2c2a27] transition hover:border-[#1f7a4c] hover:bg-[#ecfdf5]/70 dark:border-slate-800 dark:bg-slate-800/50 dark:text-slate-200 dark:hover:border-[#1f7a4c]"
              >
                {tool.icon}
                <span className="truncate">{tool.label}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Monthly Bills Main Panel */}
      <div className="rounded-2xl border border-[#e3dfd4] bg-[#faf8f4] p-3 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        {/* Month Header & Primary Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setSectionCollapsed((c) => !c)}
              className="touch-target rounded-lg p-1 hover:bg-[#edeae2] dark:hover:bg-slate-800"
              aria-label="Collapse Monthly Bills"
            >
              {sectionCollapsed ? <ChevronRight className="h-5 w-5" /> : <ChevronDown className="h-5 w-5" />}
            </button>
            <h2 className="text-lg font-bold text-[#1a1917] dark:text-slate-100">
              Admin Monthly Bills — {formatMonthLabel(draftMonth.month)}
            </h2>
            {dirty && (
              <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
                Unsaved edits
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => handleSwitchMonth(addMonthsYM(draftMonth.month, -1))}
              className="touch-target inline-flex items-center gap-1 rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs font-semibold hover:bg-[#efece4] dark:border-slate-700 dark:bg-slate-800"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Prev
            </button>
            <select
              value={draftMonth.month}
              onChange={(e) => handleSwitchMonth(e.target.value)}
              aria-label="Select budget month"
              className="touch-target rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs font-semibold dark:border-slate-700 dark:bg-slate-800"
            >
              {sortedMonthsDesc.map((ym) => (
                <option key={ym} value={ym}>
                  {formatMonthLabel(ym)} ({ym})
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => handleSwitchMonth(addMonthsYM(draftMonth.month, 1))}
              className="touch-target inline-flex items-center gap-1 rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs font-semibold hover:bg-[#efece4] dark:border-slate-700 dark:bg-slate-800"
            >
              Next
              <ArrowRight className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={handleCopyToNextMonth}
              className="touch-target inline-flex items-center gap-1 rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs font-semibold hover:bg-[#efece4] dark:border-slate-700 dark:bg-slate-800"
            >
              <Copy className="h-3.5 w-3.5 text-[#1f7a4c]" />
              Copy Next
            </button>
            {draftMonth.copiedForwardFrom && (
              <button
                type="button"
                onClick={handleUndoCopy}
                className="touch-target inline-flex items-center gap-1 rounded-xl border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
              >
                <Undo2 className="h-3.5 w-3.5" />
                Undo Copy
              </button>
            )}
            <button
              type="button"
              onClick={handleCalculate}
              className="touch-target inline-flex items-center gap-1 rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs font-semibold hover:bg-[#efece4] dark:border-slate-700 dark:bg-slate-800"
            >
              <Calculator className="h-3.5 w-3.5" />
              Calculate
            </button>
            <button
              type="button"
              disabled={syncing}
              onClick={() => handleSaveMonth('Manual Save Month')}
              className="touch-target inline-flex items-center gap-1.5 rounded-xl bg-[#1f7a4c] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#17613b] disabled:opacity-60"
            >
              <Save className="h-3.5 w-3.5" />
              {syncing ? 'Saving...' : 'Save Month'}
            </button>
          </div>
        </div>

        {!sectionCollapsed && (
          <div className="mt-2.5 space-y-2.5">
            {/* Compact KPI Boxes (50% height reduction) */}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
              <div className="rounded-lg border border-[#e3dfd4] bg-[#efece4] px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-800/50">
                <label className="block text-[10px] leading-tight font-medium text-[#6b675e]">Monthly Budget Fund</label>
                <CurrencyCellInput
                  ariaLabel="Monthly Budget Fund"
                  value={draftMonth.monthlyBudgetFund ?? DEFAULT_ADMIN_MBF}
                  onChange={(val) => {
                    setDraftMonth((prev) => (prev ? { ...prev, monthlyBudgetFund: val } : prev));
                    markDirty();
                  }}
                  className="w-full rounded bg-transparent text-sm leading-tight font-bold tabular-nums outline-none focus:bg-[#faf8f4] dark:focus:bg-slate-900"
                />
              </div>

              <div className="rounded-lg border border-[#e3dfd4] bg-[#efece4] px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-800/50">
                <label className="block text-[10px] leading-tight font-medium text-[#6b675e]">Cash Used</label>
                <CurrencyCellInput
                  ariaLabel="Cash Used"
                  value={draftMonth.monthlyCashUsed ?? DEFAULT_ADMIN_CASH_USED}
                  onChange={(val) => {
                    setDraftMonth((prev) => (prev ? { ...prev, monthlyCashUsed: val } : prev));
                    markDirty();
                  }}
                  className="w-full rounded bg-transparent text-sm leading-tight font-bold tabular-nums outline-none focus:bg-[#faf8f4] dark:focus:bg-slate-900"
                />
              </div>

              <div className="rounded-lg border border-[#e3dfd4] bg-[#efece4] px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-800/50">
                <div className="flex items-center justify-between gap-1 text-[10px] leading-tight text-[#6b675e]">
                  <span className="font-medium">Total Bills ({summary.activeCount})</span>
                  <span>{summary.hiddenCount} hidden</span>
                </div>
                <div className="text-sm leading-tight font-bold tabular-nums">{formatUSD(summary.totalBills)}</div>
              </div>

              <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1.5 dark:border-emerald-900/60 dark:bg-emerald-950/30">
                <div className="flex items-center justify-between gap-1 text-[10px] leading-tight text-emerald-700 dark:text-emerald-300">
                  <span className="font-medium">Paid ({summary.paidCount})</span>
                  <span>Unpaid {formatUSD(summary.notMarkedPaid)}</span>
                </div>
                <div className="text-sm leading-tight font-bold tabular-nums text-emerald-800 dark:text-emerald-200">
                  {formatUSD(summary.paidBills)}
                </div>
              </div>

              <div
                className={`rounded-lg border px-2.5 py-1.5 ${
                  summary.covered
                    ? 'border-[#a7f3d0] bg-[#ecfdf5]/80 dark:border-teal-900/60 dark:bg-teal-950/30'
                    : 'border-rose-300 bg-rose-50/80 dark:border-rose-900 dark:bg-rose-950/30'
                }`}
              >
                <div className="flex items-center justify-between gap-1 text-[10px] leading-tight text-[#5c5953] dark:text-slate-300">
                  <span className="font-medium">{summary.covered ? 'Cash Flow' : 'Cash Flow Gap'}</span>
                  <span>{summary.covered ? 'Covered · ' : ''}{summary.pastDueCount} past · {summary.dueSoonCount} soon</span>
                </div>
                <div
                  className={`text-sm leading-tight font-bold tabular-nums ${
                    summary.covered ? 'text-[#065f46] dark:text-teal-200' : 'text-rose-700 dark:text-rose-300'
                  }`}
                >
                  {formatUSD(summary.cashFlow)}
                </div>
              </div>

              <div className="rounded-lg border border-[#e3dfd4] bg-[#efece4] px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-800/50">
                <div className="flex items-center justify-between gap-1 text-[10px] leading-tight text-[#6b675e]">
                  <span className="font-medium">Total Balances</span>
                  <span>Util {formatPercent(summary.overallUtilization)}</span>
                </div>
                <div className="text-sm leading-tight font-bold tabular-nums">{formatUSD(summary.totalCurrentBalance)}</div>
              </div>
            </div>

            {/* Filter & View Controls */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={typeFilter}
                  onChange={(e) => setTypeFilter(e.target.value)}
                  aria-label="Filter bills by type"
                  className="rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs font-medium dark:border-slate-700 dark:bg-slate-800"
                >
                  <option value="ALL">All Bill Types</option>
                  {billTypes.map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>

                <div className="flex rounded-xl bg-[#edeae2] p-1 dark:bg-slate-800">
                  {(['full', 'early', 'mid', 'late'] as const).map((w) => (
                    <button
                      key={w}
                      type="button"
                      onClick={() => setPayWindow(w)}
                      className={`rounded-lg px-2.5 py-1 text-xs font-semibold capitalize ${
                        payWindow === w ? 'bg-[#faf8f4] text-[#1a1917] shadow-xs dark:bg-slate-700 dark:text-white' : 'text-[#5c5953] dark:text-slate-400'
                      }`}
                    >
                      {w}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                onClick={() => setDueSummaryOpen(true)}
                title="Click for summary of bills due within 6 days"
                className="inline-flex min-w-[165px] flex-col justify-center rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-1 text-left shadow-2xs transition hover:border-[#1f7a4c] hover:bg-[#ecfdf5]/60 dark:border-slate-700 dark:bg-slate-800/80 dark:hover:border-emerald-500"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm leading-tight font-bold tabular-nums text-[#1a1917] dark:text-slate-100">
                    {formatUSD(dueWithin6Days.totalAmount)}
                  </span>
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] leading-none font-bold ${
                      dueWithin6Days.bills.length > 0
                        ? 'bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200'
                        : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
                    }`}
                  >
                    {dueWithin6Days.bills.length} {dueWithin6Days.bills.length === 1 ? 'bill' : 'bills'}
                  </span>
                </div>
                <span className="text-[10.5px] leading-tight font-medium text-[#6b675e] dark:text-slate-400">
                  Due within 6 days
                </span>
              </button>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setAddBillOpen(true)}
                  className="touch-target inline-flex items-center gap-1 rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs font-semibold hover:bg-[#efece4] dark:border-slate-700 dark:bg-slate-800"
                >
                  <Plus className="h-3.5 w-3.5 text-[#1f7a4c]" />
                  Add Bill
                </button>
                <div className="hidden sm:flex rounded-xl bg-[#edeae2] p-0.5 dark:bg-slate-800">
                  <button
                    type="button"
                    onClick={() => setGridColumnsMode('fit')}
                    className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                      gridColumnsMode === 'fit'
                        ? 'bg-[#1f7a4c] text-[#faf8f4] shadow-xs'
                        : 'text-[#5c5953] dark:text-slate-300'
                    }`}
                  >
                    Fit Columns
                  </button>
                  <button
                    type="button"
                    onClick={() => setGridColumnsMode('all')}
                    className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                      gridColumnsMode === 'all'
                        ? 'bg-[#1f7a4c] text-[#faf8f4] shadow-xs'
                        : 'text-[#5c5953] dark:text-slate-300'
                    }`}
                  >
                    All Columns
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setShowExtraCols((s) => !s)}
                  className="hidden sm:inline-flex items-center gap-1 rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs font-medium dark:border-slate-700 dark:bg-slate-800"
                >
                  {showExtraCols ? 'Hide Payoff' : '+ Payoff Cols'}
                </button>
                <button
                  type="button"
                  onClick={() => setCompactView((c) => !c)}
                  className="hidden sm:inline-flex items-center gap-1 rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs font-medium dark:border-slate-700 dark:bg-slate-800"
                >
                  {compactView ? 'Normal Rows' : 'Dense Rows'}
                </button>
                <button
                  type="button"
                  onClick={() => setPopoutGrid(true)}
                  className="hidden sm:inline-flex items-center gap-1 rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs font-medium dark:border-slate-700 dark:bg-slate-800"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                  Pop Out
                </button>
              </div>
            </div>

            {/* Responsive Switch: Mobile 1-Bill Browser vs Desktop/iPad Spreadsheet Grid */}
            {effectiveViewport === 'iphone' && !mobileShowFullGrid ? (
              <div className="space-y-3">
                {/* Mobile Filter Pills */}
                <div className="grid grid-cols-4 gap-1.5">
                  {([
                    { id: 'all', label: 'All', count: mobileCounts.all.length },
                    { id: 'dueSoon', label: 'Due soon', count: mobileCounts.dueSoon.length },
                    { id: 'unpaid', label: 'Unpaid', count: mobileCounts.unpaid.length },
                    { id: 'paid', label: 'Paid', count: mobileCounts.paid.length },
                  ] as const).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => {
                        setMobileFilter(f.id);
                        setMobileIdx(0);
                      }}
                      className={`touch-target flex flex-col items-center justify-center rounded-xl border py-1.5 text-xs font-semibold ${
                        mobileFilter === f.id
                          ? 'border-teal-700 bg-[#1f7a4c] text-white'
                          : 'border-[#e3dfd4] bg-[#efece4] text-[#4a463f] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                      }`}
                    >
                      <span>{f.label}</span>
                      <span className="text-[10px] opacity-85">{f.count}</span>
                    </button>
                  ))}
                </div>

                {/* Prev / Selector / Next Navigation */}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={clampedMobileIdx <= 0}
                    onClick={() => setMobileIdx((i) => Math.max(0, i - 1))}
                    className="touch-target inline-flex items-center justify-center rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 text-xs font-semibold disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800"
                    aria-label="Previous bill"
                  >
                    <ArrowLeft className="h-4 w-4" />
                  </button>
                  <select
                    value={clampedMobileIdx}
                    onChange={(e) => setMobileIdx(Number(e.target.value))}
                    aria-label="Select bill in filtered list"
                    className="touch-target min-w-0 flex-1 rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-2 text-xs font-semibold dark:border-slate-700 dark:bg-slate-800"
                  >
                    {mobileActiveList.map((b, i) => (
                      <option key={b.id} value={i}>
                        {i + 1}/{mobileActiveList.length}: {b.name} — Due {b.due ? b.due.slice(5) : '—'} ({b.status})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={clampedMobileIdx >= mobileActiveList.length - 1}
                    onClick={() => setMobileIdx((i) => Math.min(mobileActiveList.length - 1, i + 1))}
                    className="touch-target inline-flex items-center justify-center rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 text-xs font-semibold disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800"
                    aria-label="Next bill"
                  >
                    <ArrowRight className="h-4 w-4" />
                  </button>
                </div>

                {/* Single Bill Editor Card */}
                {currentMobileBill ? (
                  (() => {
                    const m = calculateBillRowMetrics(currentMobileBill, 'previous');
                    return (
                      <div className="space-y-3 rounded-2xl border border-[#e3dfd4] bg-[#efece4] p-4 dark:border-slate-700 dark:bg-slate-800/50">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="text-xs font-medium text-[#6b675e]">
                              Bill {clampedMobileIdx + 1} of {mobileActiveList.length} · {currentMobileBill.type}
                            </div>
                            <h3 className="text-base font-bold">{currentMobileBill.name}</h3>
                          </div>
                          <button
                            type="button"
                            onClick={() => setHistoryBill(currentMobileBill)}
                            className="touch-target inline-flex items-center gap-1 rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1.5 text-xs font-semibold dark:border-slate-700 dark:bg-slate-800"
                          >
                            <BarChart3 className="h-3.5 w-3.5 text-[#1f7a4c]" />
                            History
                          </button>
                        </div>

                        <div className="grid grid-cols-2 gap-2.5">
                          <div>
                            <label className="block text-[11px] font-semibold text-[#6b675e]">Due Amount</label>
                            <CurrencyCellInput
                              ariaLabel="Mobile Due Amount"
                              value={currentMobileBill.amount}
                              onChange={(val) => updateBillField(currentMobileBill.id, { amount: val })}
                              className="mt-0.5 w-full rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 text-sm font-bold tabular-nums dark:border-slate-700 dark:bg-slate-900"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-semibold text-[#6b675e]">True Min $</label>
                            <CurrencyCellInput
                              ariaLabel="Mobile True Minimum"
                              value={currentMobileBill.trueMinimum ?? 0}
                              onChange={(val) => updateBillField(currentMobileBill.id, { trueMinimum: val })}
                              className="mt-0.5 w-full rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 text-sm tabular-nums dark:border-slate-700 dark:bg-slate-900"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-semibold text-[#6b675e]">Paid Amount</label>
                            <CurrencyCellInput
                              ariaLabel="Mobile Paid Amount"
                              value={currentMobileBill.paidAmount}
                              onChange={(val) => updateBillField(currentMobileBill.id, { paidAmount: val })}
                              onCommit={(val) =>
                                updateBillField(currentMobileBill.id, { paidAmount: val }, { triggerAnalysisIfComplete: true })
                              }
                              className="mt-0.5 w-full rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 text-sm font-bold tabular-nums dark:border-slate-700 dark:bg-slate-900"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-semibold text-[#6b675e]">Current Balance</label>
                            <CurrencyCellInput
                              ariaLabel="Mobile Current Balance"
                              value={currentMobileBill.currentBalance}
                              onChange={(val) => updateBillField(currentMobileBill.id, { currentBalance: val })}
                              className="mt-0.5 w-full rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 text-sm tabular-nums dark:border-slate-700 dark:bg-slate-900"
                            />
                          </div>
                          <div>
                            <div className="flex items-center justify-between">
                              <label className="block text-[11px] font-semibold text-[#6b675e]">Status</label>
                              <button
                                type="button"
                                onClick={() => updateBillField(currentMobileBill.id, { hidden: true })}
                                title="Move to Hidden Bills"
                                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold text-[#6b675e] hover:bg-[#dcd8ce] dark:hover:bg-slate-700"
                              >
                                <EyeOff className="h-3 w-3" />
                                Hide
                              </button>
                            </div>
                            <select
                              value={currentMobileBill.status}
                              onChange={(e) =>
                                updateBillField(
                                  currentMobileBill.id,
                                  { status: e.target.value },
                                  { triggerAnalysisIfComplete: true }
                                )
                              }
                              className="mt-0.5 w-full rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 text-sm font-semibold dark:border-slate-700 dark:bg-slate-900"
                            >
                              <option value="Unpaid">Unpaid</option>
                              <option value="Paid">Paid</option>
                              <option value="Paid Off">Paid Off</option>
                              <option value="Draft">Draft</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-[11px] font-semibold text-[#6b675e]">Due Date</label>
                            <input
                              type="date"
                              value={currentMobileBill.due || ''}
                              onChange={(e) => updateBillField(currentMobileBill.id, { due: e.target.value })}
                              className="mt-0.5 w-full rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-semibold text-[#6b675e]">Date Paid</label>
                            <input
                              type="date"
                              value={currentMobileBill.paidDate || ''}
                              onChange={(e) =>
                                updateBillField(
                                  currentMobileBill.id,
                                  { paidDate: e.target.value },
                                  { triggerAnalysisIfComplete: true }
                                )
                              }
                              className="mt-0.5 w-full rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
                            />
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#faf8f4] p-2.5 text-xs dark:bg-slate-900">
                          <span>Est. Interest: <strong>{formatUSD(m.effectiveInterest)}</strong></span>
                          <span>Prin Paid: <strong className="text-emerald-700 dark:text-emerald-300">{formatUSD(m.effectivePrincipal)}</strong></span>
                          <span>Pay More: <strong>{m.payMoreLabel}</strong></span>
                        </div>

                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          <div>
                            <label className="block text-[11px] font-semibold text-[#6b675e]">Trans #</label>
                            <input
                              value={currentMobileBill.transactionNumber || ''}
                              onChange={(e) =>
                                updateBillField(currentMobileBill.id, { transactionNumber: e.target.value })
                              }
                              onBlur={() => checkBillAnalysisOnCommit(currentMobileBill.id)}
                              placeholder="Trans #"
                              className="mt-0.5 w-full rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-semibold text-[#6b675e]">Notes</label>
                            <input
                              value={currentMobileBill.notes || ''}
                              onChange={(e) => updateBillField(currentMobileBill.id, { notes: e.target.value })}
                              className="mt-0.5 w-full rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
                            />
                          </div>
                        </div>

                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              updateBillField(
                                currentMobileBill.id,
                                {
                                  status: 'Paid',
                                  paidDate: currentMobileBill.paidDate || todayNY,
                                  paidAmount: currentMobileBill.paidAmount || currentMobileBill.amount,
                                },
                                { triggerAnalysisIfComplete: true }
                              )
                            }
                            className="touch-target flex-1 rounded-xl bg-emerald-700 px-3 py-2 text-xs font-semibold text-white"
                          >
                            Mark Paid Today
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSaveMonth('Mobile edit save')}
                            className="touch-target flex-1 rounded-xl bg-[#1f7a4c] px-3 py-2 text-xs font-semibold text-white"
                          >
                            Save Month
                          </button>
                        </div>
                      </div>
                    );
                  })()
                ) : (
                  <div className="rounded-xl border border-dashed border-[#dcd8ce] p-6 text-center text-xs text-[#6b675e]">
                    No bills in this filter.
                  </div>
                )}

                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => setMobileShowFullGrid(true)}
                    className="touch-target rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-2 py-2 text-xs font-semibold dark:border-slate-700 dark:bg-slate-800"
                  >
                    All bills grid
                  </button>
                  <button
                    type="button"
                    onClick={() => setAnalyticsTab('progress')}
                    className="touch-target rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-2 py-2 text-xs font-semibold dark:border-slate-700 dark:bg-slate-800"
                  >
                    Balance charts
                  </button>
                  <button
                    type="button"
                    onClick={syncLatest}
                    className="touch-target inline-flex items-center justify-center gap-1 rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-2 py-2 text-xs font-semibold dark:border-slate-700 dark:bg-slate-800"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Sync latest
                  </button>
                </div>
              </div>
            ) : (
              <>
                {effectiveViewport === 'iphone' && mobileShowFullGrid && (
                  <button
                    type="button"
                    onClick={() => setMobileShowFullGrid(false)}
                    className="touch-target mb-2 rounded-xl border border-[#1f7a4c] px-3 py-1.5 text-xs font-semibold text-[#1f7a4c] dark:text-teal-300"
                  >
                    ← Back to Mobile Single-Bill Browser
                  </button>
                )}
                {renderSpreadsheetGrid()}
              </>
            )}

            {/* Hidden Bills Recovery Panel */}
            {hiddenBills.length > 0 && (() => {
              const hiddenWithBalance = hiddenBills
                .filter((hb) => toNum(hb.currentBalance) > 0.005)
                .sort((a, b) => toNum(b.currentBalance) - toNum(a.currentBalance));
              const hiddenZeroBalance = hiddenBills.filter((hb) => toNum(hb.currentBalance) <= 0.005);
              const hiddenBalTotal = round2(hiddenWithBalance.reduce((s, hb) => s + toNum(hb.currentBalance), 0));

              const renderHiddenCard = (hb: BillRecord) => (
                <div
                  key={hb.id}
                  className="flex items-center justify-between rounded-lg border border-[#e3dfd4] bg-[#faf8f4] px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
                >
                  <div>
                    <div className="font-semibold">{hb.name}</div>
                    <div className="text-[#6b675e]">
                      {formatUSD(hb.amount)} · {hb.status} · Bal {formatUSD(hb.currentBalance)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => updateBillField(hb.id, { hidden: false })}
                    className="touch-target inline-flex items-center gap-1 rounded-lg border border-[#86efac] bg-[#ecfdf5] px-2 py-1 text-[11px] font-semibold text-[#065f46] dark:border-teal-800 dark:bg-teal-950/40 dark:text-teal-200"
                  >
                    <Eye className="h-3 w-3" />
                    Restore
                  </button>
                </div>
              );

              return (
                <div className="rounded-xl border border-[#e3dfd4] bg-[#efece4] dark:border-slate-800 dark:bg-slate-800/40">
                  <button
                    type="button"
                    onClick={() => setHiddenExpanded((e) => !e)}
                    className="flex w-full items-center justify-between px-4 py-2.5 text-left text-xs font-semibold"
                  >
                    <span>
                      Hidden Bills ({hiddenBills.length}) — still included in overall month totals &amp; Card Finder
                    </span>
                    <span>{hiddenExpanded ? 'Hide' : 'Show & Restore'}</span>
                  </button>
                  {hiddenExpanded && (
                    <div className="space-y-4 border-t border-[#e3dfd4] p-3 dark:border-slate-800">
                      {/* Group 1: Balance > $0.00 */}
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-wide text-amber-700 dark:text-amber-300">
                          <span>Balance &gt; $0.00 ({hiddenWithBalance.length})</span>
                          <span className="tabular-nums">Combined Bal: {formatUSD(hiddenBalTotal)}</span>
                        </div>
                        {hiddenWithBalance.length > 0 ? (
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                            {hiddenWithBalance.map(renderHiddenCard)}
                          </div>
                        ) : (
                          <div className="rounded-lg border border-dashed border-[#dcd8ce] px-3 py-2 text-xs text-[#6b675e] dark:border-slate-700">
                            No hidden bills with balance greater than $0.00.
                          </div>
                        )}
                      </div>

                      {/* Group 2: Balance = $0.00 */}
                      <div className="space-y-2 border-t border-[#e3dfd4] pt-3 dark:border-slate-800">
                        <div className="text-[11px] font-bold uppercase tracking-wide text-[#5c5953] dark:text-slate-300">
                          Balance = $0.00 ({hiddenZeroBalance.length})
                        </div>
                        {hiddenZeroBalance.length > 0 ? (
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                            {hiddenZeroBalance.map(renderHiddenCard)}
                          </div>
                        ) : (
                          <div className="rounded-lg border border-dashed border-[#dcd8ce] px-3 py-2 text-xs text-[#6b675e] dark:border-slate-700">
                            No hidden bills with $0.00 balance.
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        )}
      </div>

      {/* Pop-out Full Grid Modal */}
      <Modal
        open={popoutGrid}
        onClose={() => setPopoutGrid(false)}
        title={`Pop-Out Monthly Grid — ${formatMonthLabel(draftMonth.month)}`}
        size="full"
        headerActions={
          <button
            type="button"
            onClick={() => handleSaveMonth('Pop-out grid save')}
            className="rounded-lg bg-[#1f7a4c] px-3 py-1.5 text-xs font-semibold text-white"
          >
            Save Month
          </button>
        }
      >
        {renderSpreadsheetGrid()}
      </Modal>

      {/* Add Bill Modal */}
      <Modal open={addBillOpen} onClose={() => setAddBillOpen(false)} title="Add Monthly Bill" size="md">
        <form onSubmit={handleAddBillSubmit} className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-semibold">Bill Name</label>
            <input
              required
              value={newBill.name || ''}
              onChange={(e) => setNewBill({ ...newBill, name: e.target.value })}
              className="w-full rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-semibold">Type</label>
              <select
                value={newBill.type || 'Other'}
                onChange={(e) => setNewBill({ ...newBill, type: e.target.value })}
                className="w-full rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
              >
                {billTypes.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold">Monthly Amount ($)</label>
              <input
                type="number"
                step="0.01"
                value={newBill.amount ?? 0}
                onChange={(e) => setNewBill({ ...newBill, amount: Number(e.target.value) })}
                className="w-full rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold">Due Date</label>
              <input
                type="date"
                value={newBill.due || ''}
                onChange={(e) => setNewBill({ ...newBill, due: e.target.value })}
                className="w-full rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold">Current Balance ($)</label>
              <input
                type="number"
                step="0.01"
                value={newBill.currentBalance ?? 0}
                onChange={(e) => setNewBill({ ...newBill, currentBalance: Number(e.target.value) })}
                className="w-full rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setAddBillOpen(false)} className="rounded-xl border border-[#dcd8ce] px-4 py-2 text-xs font-semibold">
              Cancel
            </button>
            <button type="submit" className="rounded-xl bg-[#1f7a4c] px-4 py-2 text-xs font-semibold text-white">
              Add Bill
            </button>
          </div>
        </form>
      </Modal>

      <IndividualBillHistoryModal
        open={Boolean(historyBill)}
        onClose={() => setHistoryBill(null)}
        bills={draftMonth.bills}
        initialBill={historyBill}
        currentMonth={draftMonth.month}
        onOpenStrategyPlanner={() => setAnalyticsTab('strategy')}
      />

      <Modal
        open={dueSummaryOpen}
        onClose={() => setDueSummaryOpen(false)}
        title="Bills Due Within 6 Days"
        subtitle={`${dueWithin6Days.bills.length} unpaid ${dueWithin6Days.bills.length === 1 ? 'bill' : 'bills'} totaling ${formatUSD(dueWithin6Days.totalAmount)} (as of ${formatDateNY(todayNY)})`}
        size="lg"
      >
        <div className="space-y-4">
          {dueWithin6Days.bills.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#dcd8ce] p-6 text-center text-sm text-[#6b675e] dark:border-slate-700">
              No unpaid bills due within the next 6 days.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-[#e3dfd4] dark:border-slate-800">
              <table className="spreadsheet-table text-left text-xs">
                <thead className="bg-[#edeae2] text-[#4a463f] dark:bg-slate-800 dark:text-slate-300">
                  <tr>
                    <th className="p-2.5">Bill</th>
                    <th className="p-2.5">Type</th>
                    <th className="p-2.5">Due Date</th>
                    <th className="p-2.5">Window</th>
                    <th className="p-2.5 text-right">Amount Due</th>
                    <th className="p-2.5 text-right">Current Balance</th>
                    <th className="p-2.5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#e3dfd4] tabular-nums dark:divide-slate-800">
                  {dueWithin6Days.bills.map((b) => (
                    <tr
                      key={b.id}
                      onClick={() => {
                        setSelectedBillId(b.id);
                        setDueSummaryOpen(false);
                      }}
                      className="cursor-pointer hover:bg-[#efece4] dark:hover:bg-slate-800/40"
                      title="Click to highlight this bill in the table"
                    >
                      <td className="p-2.5 font-semibold">{b.name}</td>
                      <td className="p-2.5 text-[#6b675e] dark:text-slate-400">{b.type}</td>
                      <td className="p-2.5 whitespace-nowrap">{formatDateNY(b.due)}</td>
                      <td className="p-2.5 whitespace-nowrap">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            b.daysUntil === 0
                              ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-200'
                              : b.daysUntil <= 2
                              ? 'bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200'
                              : 'bg-teal-100 text-teal-900 dark:bg-teal-950/60 dark:text-teal-200'
                          }`}
                        >
                          {b.daysUntil === 0 ? 'Due Today' : b.daysUntil === 1 ? 'Tomorrow' : `In ${b.daysUntil} days`}
                        </span>
                      </td>
                      <td className="p-2.5 text-right font-bold">{formatUSD(b.amount)}</td>
                      <td className="p-2.5 text-right">{formatUSD(b.currentBalance)}</td>
                      <td className="p-2.5">{b.status}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="bg-[#e9e5dc] font-bold tabular-nums dark:bg-slate-800">
                  <tr>
                    <td colSpan={4} className="p-2.5">
                      Total Due Within 6 Days ({dueWithin6Days.bills.length})
                    </td>
                    <td className="p-2.5 text-right">{formatUSD(dueWithin6Days.totalAmount)}</td>
                    <td className="p-2.5 text-right">
                      {formatUSD(round2(dueWithin6Days.bills.reduce((s, b) => s + toNum(b.currentBalance), 0)))}
                    </td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
          )}

          {dueWithin6Days.pastDue.length > 0 && (
            <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-3 text-xs text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-200">
              <strong>Past Due Unpaid ({dueWithin6Days.pastDue.length}):</strong>{' '}
              {dueWithin6Days.pastDue.map((b) => `${b.name} (${formatUSD(b.amount)}, due ${formatDateNY(b.due)})`).join(' · ')}
            </div>
          )}
        </div>
      </Modal>

      <BalanceAnalyticsModal
        open={Boolean(analyticsTab)}
        onClose={() => setAnalyticsTab(null)}
        initialTab={analyticsTab || 'progress'}
        currentMonth={draftMonth}
        onApplySimulation={async (updatedBills) => {
          const next = { ...draftMonth, bills: updatedBills };
          setDraftMonth(next);
          await saveMonth(next, [], 'Applied balance simulation');
        }}
      />

      {/* Payment Analysis Dialog (shown automatically once Paid $, Trans #, Paid Dt, and Paid status are complete) */}
      <Modal
        open={Boolean(paymentAnalysisModal)}
        onClose={() => setPaymentAnalysisModal(null)}
        title={paymentAnalysisModal?.title || 'Payment Recorded'}
        subtitle="Post-payment balance & interest impact analysis"
        size="md"
      >
        {paymentAnalysisModal && (
          <div className="space-y-4">
            <div className="rounded-xl border border-[#e3dfd4] bg-[#efece4] p-4 text-sm leading-relaxed text-[#1a1917] dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-100">
              {paymentAnalysisModal.narrative}
            </div>

            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 text-xs">
              <div className="rounded-xl border border-[#e3dfd4] bg-[#faf8f4] p-2.5 dark:border-slate-700 dark:bg-slate-900">
                <div className="text-[10.5px] text-[#6b675e]">Payment Made</div>
                <div className="text-sm font-bold tabular-nums">{formatUSD(paymentAnalysisModal.paidAmount)}</div>
              </div>
              <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-2.5 dark:border-amber-900/60 dark:bg-amber-950/30">
                <div className="text-[10.5px] text-amber-800 dark:text-amber-300">
                  Est. Interest ({paymentAnalysisModal.interestPercentOfPayment}%)
                </div>
                <div className="text-sm font-bold tabular-nums text-amber-900 dark:text-amber-200">
                  {formatUSD(paymentAnalysisModal.interestAmount)}
                </div>
              </div>
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-2.5 dark:border-emerald-900/60 dark:bg-emerald-950/30">
                <div className="text-[10.5px] text-emerald-700 dark:text-emerald-300">
                  Principal ({paymentAnalysisModal.principalPercentOfPayment}%)
                </div>
                <div className="text-sm font-bold tabular-nums text-emerald-800 dark:text-emerald-200">
                  {formatUSD(paymentAnalysisModal.principalAmount)}
                </div>
              </div>
              <div className="rounded-xl border border-[#e3dfd4] bg-[#faf8f4] p-2.5 dark:border-slate-700 dark:bg-slate-900">
                <div className="text-[10.5px] text-[#6b675e]">New Balance</div>
                <div className="text-sm font-bold tabular-nums">{formatUSD(paymentAnalysisModal.newBalance)}</div>
              </div>
            </div>

            {paymentAnalysisModal.paidAmount > 0 && (
              <div className="space-y-1">
                <div className="flex justify-between text-[11px] font-medium text-[#6b675e]">
                  <span>Principal Reduction ({paymentAnalysisModal.principalPercentOfPayment}%)</span>
                  <span>Interest ({paymentAnalysisModal.interestPercentOfPayment}%)</span>
                </div>
                <div className="flex h-3 w-full overflow-hidden rounded-full bg-amber-200 dark:bg-amber-900/40">
                  <div
                    className="bg-[#1f7a4c] transition-all"
                    style={{ width: `${paymentAnalysisModal.principalPercentOfPayment}%` }}
                  />
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  updateBillField(paymentAnalysisModal.billId, { notes: paymentAnalysisModal.narrative });
                  setPaymentAnalysisModal(null);
                }}
                className="touch-target rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3.5 py-2 text-xs font-semibold hover:bg-[#efece4] dark:border-slate-700 dark:bg-slate-800"
              >
                Save Full Analysis to Notes
              </button>
              <button
                type="button"
                onClick={() => setPaymentAnalysisModal(null)}
                className="touch-target rounded-xl bg-[#1f7a4c] px-5 py-2 text-xs font-semibold text-white hover:bg-[#17613b]"
              >
                Done
              </button>
            </div>
          </div>
        )}
      </Modal>
    </section>
  );
};
