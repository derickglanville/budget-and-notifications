import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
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
  Info,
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
import { nextSortState, sortArrow, sortByColumn, type SortState } from '../../utils/tableSort.ts';
import { ConfirmDialog } from '../layout/ConfirmDialog.tsx';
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

type BillSortKey =
  | 'name'
  | 'type'
  | 'apr'
  | 'estInterest'
  | 'estPrincipal'
  | 'previousBalance'
  | 'diff'
  | 'currentBalance'
  | 'amount'
  | 'trueMin'
  | 'due'
  | 'recommended'
  | 'proposed'
  | 'paidAmount'
  | 'paidDate'
  | 'transactionNumber'
  | 'status'
  | 'payMore'
  | 'creditLimit'
  | 'availableCredit'
  | 'utilization'
  | 'notes'
  | 'expectedPayoff'
  | 'balanceWithDue';

type DueSixSortKey = 'name' | 'type' | 'due' | 'daysUntil' | 'amount' | 'currentBalance' | 'status';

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
  const [billSort, setBillSort] = useState<SortState<BillSortKey>>({ key: 'due', dir: 'asc' });
  const [dueSixSort, setDueSixSort] = useState<SortState<DueSixSortKey>>({ key: 'due', dir: 'asc' });
  const [compactView, setCompactView] = useState(true);
  const [gridColumnsMode, setGridColumnsMode] = useState<'fit' | 'all'>('fit');
  const [showProposedCol, setShowProposedCol] = useState(false);
  const [showExtraCols, setShowExtraCols] = useState(false);
  const [payMoreTip, setPayMoreTip] = useState<{
    billName?: string;
    label: string;
    tone: string;
    summary: string;
    interest: number;
    paid: number;
    due: number;
    recommended: number;
    principal: number;
    x: number;
    yTop: number;
    yBottom: number;
  } | null>(null);
  const [hiddenExpanded, setHiddenExpanded] = useState(false);
  const [toolsBarExpanded, setToolsBarExpanded] = useState(true);
  const [viewControlsExpanded, setViewControlsExpanded] = useState(false);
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
  const [pendingDeleteBill, setPendingDeleteBill] = useState<BillRecord | null>(null);
  const [pendingUndoCopy, setPendingUndoCopy] = useState(false);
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
    if (billSort.key === 'due' && billSort.dir === 'asc') {
      return sortBillsByDueDate(filtered);
    }
    const metricsCache = new Map<string, ReturnType<typeof calculateBillRowMetrics>>();
    const getMetrics = (b: BillRecord) => {
      let m = metricsCache.get(b.id);
      if (!m) {
        m = calculateBillRowMetrics(b, 'previous');
        metricsCache.set(b.id, m);
      }
      return m;
    };
    return sortByColumn(
      filtered,
      billSort,
      (b, key) => {
        const m = getMetrics(b);
        switch (key) {
          case 'name':
            return b.name;
          case 'type':
            return b.type;
          case 'apr':
            return m.apr > 0 ? m.apr : null;
          case 'estInterest':
            return m.effectiveInterest;
          case 'estPrincipal':
            return m.effectivePrincipal;
          case 'previousBalance':
            return toNum(b.previousBalance);
          case 'diff':
            return round2(toNum(b.currentBalance) - toNum(b.previousBalance));
          case 'currentBalance':
            return toNum(b.currentBalance);
          case 'amount':
            return toNum(b.amount);
          case 'trueMin':
            return toNum(b.trueMinimum);
          case 'due':
            return b.due || '';
          case 'recommended':
            return m.recommendedAmount > 0 ? m.recommendedAmount : null;
          case 'proposed':
            return toNum(b.proposedAmount);
          case 'paidAmount':
            return toNum(b.paidAmount);
          case 'paidDate':
            return b.paidDate || '';
          case 'transactionNumber':
            return b.transactionNumber || '';
          case 'status':
            return b.status || '';
          case 'payMore':
            return m.payMoreLabel || '';
          case 'creditLimit':
            return toNum(b.creditLimit) > 0 ? toNum(b.creditLimit) : null;
          case 'availableCredit':
            return toNum(b.creditLimit) > 0 ? m.availableCredit : null;
          case 'utilization':
            return toNum(b.creditLimit) > 0 ? m.utilization : null;
          case 'notes':
            return b.notes || '';
          case 'expectedPayoff':
            return m.expectedPaidOffDate || '';
          case 'balanceWithDue':
            return m.withDueAmount;
        }
      },
      (a, b) => {
        const da = a.due && /^\d{4}-\d{2}-\d{2}$/.test(a.due) ? a.due : '9999-99-99';
        const db = b.due && /^\d{4}-\d{2}-\d{2}$/.test(b.due) ? b.due : '9999-99-99';
        return da.localeCompare(db) || a.name.localeCompare(b.name);
      }
    );
  }, [billSort, draftMonth, payWindow, typeFilter]);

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
      'type',
      'amount',
      'trueMinimum',
      'interestPaid',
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

  const handleUndoCopy = () => {
    if (!draftMonth?.copiedForwardFrom) return;
    setPendingUndoCopy(true);
  };

  const confirmUndoCopy = async () => {
    if (!draftMonth?.copiedForwardFrom) return;
    const deletedMonth = draftMonth.month;
    const prevYM = draftMonth.copiedForwardFrom;
    setPendingUndoCopy(false);
    await deleteAdminMonth(deletedMonth);
    await loadMonth(prevYM);
    pushToast({ tone: 'info', title: `Reverted copy of ${deletedMonth}`, detail: `Returned to ${prevYM}` });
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

  const confirmDeleteBill = (bill: BillRecord) => {
    if (!draftMonth) return;
    const key = getBillIdentityKey(bill);
    setDraftMonth({
      ...draftMonth,
      bills: draftMonth.bills.filter((b) => b.id !== bill.id),
      deletedBillKeys: [...(draftMonth.deletedBillKeys || []), key],
      deletedBillNames: [...(draftMonth.deletedBillNames || []), bill.name],
    });
    markDirty();
    setPendingDeleteBill(null);
    pushToast({
      tone: 'info',
      title: `Deleted "${bill.name}"`,
      detail: `Removed from ${formatMonthLabel(draftMonth.month)}. Click Save Month to commit.`,
    });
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
    const sums = visibleBills.reduce(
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
        acc.recommended += m.recommendedAmount;
        acc.estInterest += m.effectiveInterest;
        acc.estPrincipal += m.effectivePrincipal;
        acc.limit += toNum(b.creditLimit);
        acc.avail += m.availableCredit;
        return acc;
      },
      { prevBal: 0, curBal: 0, dueAmt: 0, trueMin: 0, hasAnyTrueMin: false, paidAmt: 0, proposed: 0, recommended: 0, estInterest: 0, estPrincipal: 0, limit: 0, avail: 0 }
    );
    const totalUtil = sums.limit > 0 ? round2((sums.curBal / sums.limit) * 100) : 0;
    return { ...sums, totalUtil };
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

  const renderSortableTh = (
    key: BillSortKey,
    label: string,
    opts?: { className?: string; title?: string; defaultDir?: 'asc' | 'desc' }
  ) => (
    <th
      onClick={() => setBillSort((s) => nextSortState(s, key, opts?.defaultDir ?? 'asc'))}
      aria-sort={billSort.key === key ? (billSort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
      title={opts?.title ? `${opts.title} (click to sort asc/desc)` : 'Click to sort ascending / descending'}
      className={`cursor-pointer select-none hover:text-[#1f7a4c] dark:hover:text-teal-300 ${opts?.className || ''}`}
    >
      {label}
      {sortArrow(billSort, key)}
    </th>
  );

  const renderSpreadsheetGrid = () => (
    <div className="grid-scroll overflow-x-auto rounded-xl border border-[#dcd8ce] dark:border-slate-800">
      <table className={`spreadsheet-table bills-grid-table text-left ${compactView ? 'text-[11px]' : 'text-xs'}`}>
        <thead className="sticky top-0 z-10 text-[#4a463f] dark:text-slate-200">
          <tr>
            {renderSortableTh('name', `Bill (${visibleBills.length})`, {
              className: 'sticky left-0 z-20 min-w-[104px] max-w-[122px]',
            })}
            {renderSortableTh('type', 'Type')}
            {renderSortableTh('apr', 'APR', { className: 'text-right' })}
            {renderSortableTh('estInterest', 'Interest Paid', {
              className: 'text-right',
              title: 'Monthly interest ($) — click cell to edit actual or view APR estimate (*)',
            })}
            {renderSortableTh('estPrincipal', 'Principal Paid', { className: 'text-right' })}
            {renderSortableTh('previousBalance', 'Prev Bal', { className: 'text-right' })}
            {renderSortableTh('diff', 'Diff', { className: 'text-right' })}
            {renderSortableTh('currentBalance', 'Cur Bal', { className: 'text-right' })}
            {renderSortableTh('amount', 'Due Amt', { className: 'text-right' })}
            {renderSortableTh('trueMin', 'True Min$', {
              className: 'text-right',
              title: 'Editable issuer statement minimum payment ($)',
            })}
            {renderSortableTh('due', 'Due Date', { title: 'Sort chronologically by Due Date' })}
            {renderSortableTh('recommended', 'Recomm.', {
              className: 'text-right',
              title: 'Recommended monthly payment (interest + 2% principal)',
            })}
            {showProposedCol && renderSortableTh('proposed', 'Prop.', { className: 'text-right' })}
            {renderSortableTh('paidAmount', 'Paid Amt', { className: 'text-right' })}
            {renderSortableTh('paidDate', 'Date Paid')}
            {renderSortableTh('transactionNumber', 'Tran #')}
            {renderSortableTh('status', 'Status')}
            <th
              aria-sort={billSort.key === 'payMore' ? (billSort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
            >
              <button
                type="button"
                onClick={() => setBillSort((s) => nextSortState(s, 'payMore'))}
                onMouseEnter={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setPayMoreTip({
                    label: 'Pay More Guidance',
                    tone: 'info',
                    summary:
                      'Shows whether the due or paid amount is actually paying down principal vs mostly covering monthly interest. Hover any row badge for bill-specific numbers. Click header to sort asc/desc.',
                    interest: gridTotals.estInterest,
                    paid: gridTotals.paidAmt,
                    due: gridTotals.dueAmt,
                    recommended: gridTotals.recommended,
                    principal: gridTotals.estPrincipal,
                    x: r.left + r.width / 2,
                    yTop: r.top,
                    yBottom: r.bottom,
                  });
                }}
                onMouseLeave={() => setPayMoreTip(null)}
                onFocus={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setPayMoreTip({
                    label: 'Pay More Guidance',
                    tone: 'info',
                    summary:
                      'Shows whether the due or paid amount is actually paying down principal vs mostly covering monthly interest. Hover any row badge for bill-specific numbers. Click header to sort asc/desc.',
                    interest: gridTotals.estInterest,
                    paid: gridTotals.paidAmt,
                    due: gridTotals.dueAmt,
                    recommended: gridTotals.recommended,
                    principal: gridTotals.estPrincipal,
                    x: r.left + r.width / 2,
                    yTop: r.top,
                    yBottom: r.bottom,
                  });
                }}
                onBlur={() => setPayMoreTip(null)}
                className="inline-flex cursor-pointer items-center gap-0.5 font-bold hover:text-cyan-600 dark:hover:text-cyan-300"
              >
                Pay More{sortArrow(billSort, 'payMore')}
                <Info className="h-2.5 w-2.5 opacity-80" />
              </button>
            </th>
            {renderSortableTh('creditLimit', 'Credit Line', { className: 'text-right' })}
            {renderSortableTh('availableCredit', 'Avail. Credit', { className: 'text-right' })}
            {renderSortableTh('utilization', '% Cr', { className: 'text-right' })}
            {renderSortableTh('notes', 'Notes')}
            {(showAllCols || showExtraCols) && (
              <>
                {renderSortableTh('expectedPayoff', 'Exp. Payoff')}
                {renderSortableTh('balanceWithDue', 'With Due', { className: 'text-right' })}
              </>
            )}
            <th className="text-center">Act</th>
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {/* Sticky Top Totals Summary Row */}
          <tr className="bg-[#e9e5dc] font-bold text-[#1a1917] dark:bg-slate-800/95 dark:text-slate-100">
            <td className="sticky left-0 z-10 bg-[#e9e5dc] font-extrabold dark:bg-slate-800">
              TOTALS
            </td>
            <td>
              <select
                aria-label="Filter grid by bill type"
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
                className="w-[54px] rounded border border-[#dcd8ce] bg-[#faf8f4] px-0.5 py-0 text-[10px] font-semibold text-[#1a1917] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              >
                <option value="ALL">All</option>
                {billTypes.map((t) => (
                  <option key={t} value={t}>
                    {t === 'Credit Card' ? 'Credit' : t === 'Merchant Card' ? 'Merch' : t}
                  </option>
                ))}
              </select>
            </td>
            <td className="text-right">—</td>
            <td className="text-right">{formatUSD(gridTotals.estInterest)}</td>
            <td className="text-right">
              <span className="inline-block rounded-full border border-sky-400/70 bg-sky-500/10 px-1.5 py-0 text-[10.5px] font-bold text-sky-700 dark:border-sky-500/60 dark:bg-sky-500/15 dark:text-sky-300">
                {formatUSD(gridTotals.estPrincipal)}
              </span>
            </td>
            <td className="text-right">{formatUSD(gridTotals.prevBal)}</td>
            <td
              className={`text-right ${
                round2(gridTotals.curBal - gridTotals.prevBal) < 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : round2(gridTotals.curBal - gridTotals.prevBal) > 0
                  ? 'text-rose-600 dark:text-rose-400'
                  : ''
              }`}
            >
              {formatUSD(round2(gridTotals.curBal - gridTotals.prevBal))}
            </td>
            <td className="text-right">{formatUSD(gridTotals.curBal)}</td>
            <td className="text-right">{formatUSD(gridTotals.dueAmt)}</td>
            <td className="text-right">{gridTotals.hasAnyTrueMin ? formatUSD(gridTotals.trueMin) : '—'}</td>
            <td className="text-center text-[#6b675e] dark:text-slate-400">—</td>
            <td className="text-right">
              <span className="inline-block rounded-full border border-amber-400/70 bg-amber-500/10 px-1.5 py-0 text-[10.5px] font-bold text-amber-800 dark:border-amber-500/60 dark:bg-amber-500/15 dark:text-amber-300">
                {formatUSD(gridTotals.recommended)}
              </span>
            </td>
            {showProposedCol && (
              <td className="text-right">{gridTotals.proposed > 0 ? formatUSD(gridTotals.proposed) : '—'}</td>
            )}
            <td className="text-right">
              <span className="inline-block rounded-full border border-emerald-400/70 bg-emerald-500/10 px-1.5 py-0 text-[10.5px] font-bold text-emerald-700 dark:border-emerald-500/60 dark:bg-emerald-500/15 dark:text-emerald-300">
                {formatUSD(gridTotals.paidAmt)}
              </span>
            </td>
            <td className="text-center text-[#6b675e] dark:text-slate-400">—</td>
            <td className="text-center text-[#6b675e] dark:text-slate-400">—</td>
            <td className="text-center text-[#6b675e] dark:text-slate-400">—</td>
            <td className="text-[#6b675e] dark:text-slate-400">—</td>
            <td className="text-right">{formatUSD(gridTotals.limit)}</td>
            <td className="text-right text-emerald-700 dark:text-emerald-300">{formatUSD(gridTotals.avail)}</td>
            <td className="text-right">
              <span
                className={`inline-block rounded-full px-1 py-0 text-[10.5px] font-bold ${
                  gridTotals.totalUtil >= 50
                    ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                    : gridTotals.totalUtil >= 30
                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                    : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                }`}
              >
                {gridTotals.limit > 0 ? formatPercent(gridTotals.totalUtil) : '—'}
              </span>
            </td>
            <td colSpan={(showAllCols || showExtraCols ? 3 : 1) + 1} />
          </tr>
          {visibleBills.map((bill) => {
            const m = calculateBillRowMetrics(bill, 'previous');
            const isPastDue =
              bill.status !== 'Paid' &&
              bill.status !== 'Paid Off' &&
              bill.due &&
              diffDaysISO(todayNY, bill.due) < 0;
            const isSelected = selectedBillId === bill.id;
            const paidAmtNum = toNum(bill.paidAmount);

            return (
              <tr
                key={bill.id}
                onClick={() => setSelectedBillId(bill.id)}
                onFocusCapture={() => setSelectedBillId(bill.id)}
                className={
                  isSelected
                    ? 'selected-row'
                    : bill.status === 'Paid'
                    ? 'bg-emerald-500/8 dark:bg-emerald-950/20'
                    : isPastDue
                    ? 'bg-rose-500/8 dark:bg-rose-950/20'
                    : ''
                }
              >
                {/* 1. Bill */}
                <td className="sticky-bill-cell sticky left-0 z-10 max-w-[122px] bg-[#faf8f4] font-semibold text-[#1a1917] dark:bg-slate-900 dark:text-slate-100">
                  <div className="flex items-center justify-between gap-0.5">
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
                {/* 2. Type */}
                <td className="whitespace-nowrap">
                  <select
                    aria-label={`${bill.name} Type`}
                    value={bill.type}
                    onChange={(e) => updateBillField(bill.id, { type: e.target.value })}
                    className="w-[54px] rounded border border-transparent bg-transparent px-0 py-0 text-[10.5px] font-medium text-[#4a463f] hover:border-[#dcd8ce] focus:border-[#1f7a4c] dark:text-slate-300"
                  >
                    <option value="Credit Card">Credit</option>
                    <option value="Merchant Card">Merch</option>
                    <option value="Loan">Loan</option>
                    <option value="Taxes">Taxes</option>
                    <option value="Other">Other</option>
                  </select>
                </td>
                {/* 3. APR */}
                <td className="text-right whitespace-nowrap">
                  {m.apr ? (
                    <span
                      className={`inline-block rounded-full px-1 py-0 text-[10.5px] font-bold ${
                        m.apr >= 24
                          ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                          : m.apr >= 19
                          ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                          : 'bg-green-500/35 text-green-950 border border-green-500/50 dark:bg-green-500/35 dark:text-green-100 dark:border-green-400/50'
                      }`}
                    >
                      {m.apr}%
                    </span>
                  ) : (
                    '—'
                  )}
                </td>
                {/* 4. Interest Paid (formatted like Prev Bal) */}
                <td
                  className="text-right"
                  title={
                    m.interestIsEstimate
                      ? 'Estimated monthly interest from APR — click to enter actual interest'
                      : 'Entered interest override (click × to revert to APR estimate)'
                  }
                >
                  <div className="inline-flex items-center justify-end gap-0.5">
                    <CurrencyCellInput
                      ariaLabel={`${bill.name} Interest`}
                      value={m.effectiveInterest}
                      onChange={(val) => updateBillField(bill.id, { interestPaid: val })}
                      onCommit={(val) =>
                        updateBillField(bill.id, { interestPaid: val }, { triggerAnalysisIfComplete: true })
                      }
                      className="w-[54px] rounded border border-transparent bg-transparent px-0.5 py-0 text-right text-[11px] hover:border-[#dcd8ce] focus:border-[#1f7a4c] focus:bg-[#faf8f4] dark:focus:bg-slate-800"
                    />
                    {bill.interestPaid !== undefined && bill.interestPaid !== null && (
                      <button
                        type="button"
                        onClick={() =>
                          updateBillField(bill.id, { interestPaid: undefined }, { triggerAnalysisIfComplete: true })
                        }
                        title="Revert to APR-estimated interest"
                        aria-label={`Revert ${bill.name} Interest to APR estimate`}
                        className="rounded px-0.5 text-[10px] font-bold text-[#6b675e] hover:bg-[#e3dfd4] hover:text-[#1a1917] dark:text-slate-400 dark:hover:bg-slate-700 dark:hover:text-white"
                      >
                        ×
                      </button>
                    )}
                  </div>
                </td>
                {/* 5. Principal Paid (Sky/Cyan pill) */}
                <td
                  className="text-right whitespace-nowrap"
                  title={
                    paidAmtNum > 0
                      ? `Applied to principal after ${formatUSD(m.interestAllocatedFromPayment)} interest`
                      : 'No payment entered'
                  }
                >
                  <span
                    className={`inline-block rounded-full px-1.5 py-0 text-[10.5px] font-bold ${
                      paidAmtNum > 0
                        ? 'border border-sky-400/70 bg-sky-500/12 text-sky-700 dark:border-sky-500/60 dark:text-sky-300'
                        : 'border border-dashed border-sky-400/40 bg-sky-500/5 text-sky-700/75 dark:text-sky-300/75'
                    }`}
                  >
                    {paidAmtNum > 0 ? formatUSD(m.effectivePrincipal) : '$0.00'}
                  </span>
                </td>
                {/* 6. Prev Bal */}
                <td className="text-right">
                  <CurrencyCellInput
                    ariaLabel={`${bill.name} Previous Balance`}
                    value={bill.previousBalance ?? 0}
                    onChange={(val) => updateBillField(bill.id, { previousBalance: val })}
                    className="w-[62px] rounded border border-transparent bg-transparent px-0.5 py-0 text-right text-[11px] hover:border-[#dcd8ce] focus:border-[#1f7a4c] focus:bg-[#faf8f4] dark:focus:bg-slate-800"
                  />
                </td>
                {/* 7. Diff */}
                <td className={`text-right font-semibold ${m.diff < 0 ? 'text-emerald-600 dark:text-emerald-400' : m.diff > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-[#8c877c]'}`}>
                  {m.diff !== 0 ? formatUSD(m.diff) : '$0.00'}
                </td>
                {/* 8. Current Bal */}
                <td className="text-right">
                  <CurrencyCellInput
                    ariaLabel={`${bill.name} Current Balance`}
                    value={bill.currentBalance ?? 0}
                    onChange={(val) => updateBillField(bill.id, { currentBalance: val })}
                    className="w-[62px] rounded border border-transparent bg-transparent px-0.5 py-0 text-right text-[11px] font-semibold hover:border-[#dcd8ce] focus:border-[#1f7a4c] focus:bg-[#faf8f4] dark:focus:bg-slate-800"
                  />
                </td>
                {/* 9. Due Amt */}
                <td className="text-right">
                  <CurrencyCellInput
                    ariaLabel={`${bill.name} Due Amount`}
                    value={bill.amount ?? 0}
                    onChange={(val) => updateBillField(bill.id, { amount: val })}
                    className="w-[52px] rounded border border-[#dcd8ce] bg-[#f6f4ef] px-0.5 py-0 text-right text-[11px] font-semibold dark:border-slate-700 dark:bg-slate-800"
                  />
                </td>
                {/* 10. True Min $ */}
                <td className="text-right">
                  <CurrencyCellInput
                    ariaLabel={`${bill.name} True Minimum`}
                    value={bill.trueMinimum ?? 0}
                    onChange={(val) => updateBillField(bill.id, { trueMinimum: val })}
                    className="w-[50px] rounded border border-[#dcd8ce] bg-[#f6f4ef] px-0.5 py-0 text-right text-[11px] dark:border-slate-700 dark:bg-slate-800"
                  />
                </td>
                {/* 11. Due Date */}
                <td>
                  <input
                    type="date"
                    aria-label={`${bill.name} Due Date`}
                    value={bill.due || ''}
                    onChange={(e) => updateBillField(bill.id, { due: e.target.value })}
                    className="compact-date-input w-[72px] rounded border border-transparent bg-transparent px-0 py-0 hover:border-[#dcd8ce] focus:border-[#1f7a4c]"
                  />
                </td>
                {/* 12. Recommended (Amber pill) */}
                <td className="text-right whitespace-nowrap">
                  {m.recommendedAmount > 0 ? (
                    <span className="inline-block rounded-full border border-amber-400/70 bg-amber-500/12 px-1.5 py-0 text-[10.5px] font-bold text-amber-800 dark:border-amber-500/60 dark:text-amber-300">
                      {formatUSD(m.recommendedAmount)}
                    </span>
                  ) : (
                    '—'
                  )}
                </td>
                {/* Optional Proposed */}
                {showProposedCol && (
                  <td className="text-right">
                    <CurrencyCellInput
                      ariaLabel={`${bill.name} Proposed Amount`}
                      value={bill.proposedAmount ?? 0}
                      onChange={(val) => updateBillField(bill.id, { proposedAmount: val })}
                      className="w-[52px] rounded border border-[#e3dfd4] bg-transparent px-0.5 py-0 text-right text-[11px] hover:border-[#dcd8ce] focus:border-[#1f7a4c] dark:border-slate-700"
                    />
                  </td>
                )}
                {/* 13. Paid Amt (Emerald pill) */}
                <td className="text-right">
                  <CurrencyCellInput
                    ariaLabel={`${bill.name} Paid Amount`}
                    value={bill.paidAmount ?? 0}
                    onChange={(val) => updateBillField(bill.id, { paidAmount: val })}
                    onCommit={(val) => updateBillField(bill.id, { paidAmount: val }, { triggerAnalysisIfComplete: true })}
                    className={`w-[54px] rounded-full px-1 py-0 text-right text-[10.5px] font-bold ${
                      paidAmtNum > 0
                        ? 'border border-emerald-400/80 bg-emerald-500/15 text-emerald-700 dark:border-emerald-500/70 dark:text-emerald-300'
                        : 'border border-emerald-400/40 bg-emerald-500/5 text-[#5c5953] dark:border-emerald-500/40 dark:text-slate-300'
                    }`}
                  />
                </td>
                {/* 14. Date Paid */}
                <td>
                  <input
                    type="date"
                    aria-label={`${bill.name} Paid Date`}
                    value={bill.paidDate || ''}
                    onChange={(e) =>
                      updateBillField(bill.id, { paidDate: e.target.value }, { triggerAnalysisIfComplete: true })
                    }
                    className="compact-date-input w-[72px] rounded border border-[#dcd8ce] bg-[#f6f4ef] px-0 py-0 dark:border-slate-700 dark:bg-slate-800"
                  />
                </td>
                {/* 15. Tran # */}
                <td>
                  <input
                    aria-label={`${bill.name} Transaction Number`}
                    value={bill.transactionNumber || ''}
                    onChange={(e) => updateBillField(bill.id, { transactionNumber: e.target.value })}
                    onBlur={() => checkBillAnalysisOnCommit(bill.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur();
                    }}
                    placeholder="Tran #"
                    className="w-[50px] rounded border border-[#dcd8ce] bg-[#f6f4ef] px-0.5 py-0 text-[10.5px] dark:border-slate-700 dark:bg-slate-800"
                  />
                </td>
                {/* 16. Status */}
                <td>
                  <select
                    aria-label={`${bill.name} Status`}
                    value={bill.status}
                    onChange={(e) =>
                      updateBillField(bill.id, { status: e.target.value }, { triggerAnalysisIfComplete: true })
                    }
                    className={`rounded border px-0.5 py-0 text-[10.5px] font-semibold ${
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
                </td>
                {/* 17. Pay More (with interactive tooltip) */}
                <td className="whitespace-nowrap">
                  {(() => {
                    const summary =
                      m.payMoreTone === 'paid'
                        ? bill.status === 'Paid Off'
                          ? 'Account is Paid Off with no remaining balance.'
                          : 'Paid in full / externally settled.'
                        : m.payMoreTone === 'met'
                        ? `Payment (${formatUSD(paidAmtNum)}) meets or exceeds Recommended (${formatUSD(m.recommendedAmount)}), covering interest + at least 2% principal.`
                        : m.payMoreTone === 'principal'
                        ? `Payment (${formatUSD(paidAmtNum)}) exceeds monthly interest (${formatUSD(m.effectiveInterest)}), lowering principal by ${formatUSD(m.effectivePrincipal)}.`
                        : m.payMoreTone === 'interest-heavy'
                        ? paidAmtNum > 0
                          ? `Paid (${formatUSD(paidAmtNum)}) is <= monthly interest (${formatUSD(m.effectiveInterest)}). Pay above ${formatUSD(m.effectiveInterest)} to reduce balance.`
                          : `Due (${formatUSD(toNum(bill.amount))}) is <= monthly interest (${formatUSD(m.effectiveInterest)}). Pay > ${formatUSD(m.effectiveInterest)} (or Rec ${formatUSD(m.recommendedAmount)}) to lower balance.`
                        : `Interest is ${formatUSD(m.effectiveInterest)} vs Due ${formatUSD(toNum(bill.amount))}; paying Recommended ${formatUSD(m.recommendedAmount)} trims principal faster.`;
                    const showTip = (el: HTMLElement) => {
                      const r = el.getBoundingClientRect();
                      setPayMoreTip({
                        billName: bill.name,
                        label: m.payMoreLabel,
                        tone: m.payMoreTone,
                        summary,
                        interest: m.effectiveInterest,
                        paid: paidAmtNum,
                        due: toNum(bill.amount),
                        recommended: m.recommendedAmount,
                        principal: m.effectivePrincipal,
                        x: r.left + r.width / 2,
                        yTop: r.top,
                        yBottom: r.bottom,
                      });
                    };
                    return (
                      <button
                        type="button"
                        onMouseEnter={(e) => showTip(e.currentTarget)}
                        onMouseLeave={() => setPayMoreTip(null)}
                        onFocus={(e) => showTip(e.currentTarget)}
                        onBlur={() => setPayMoreTip(null)}
                        className={`inline-block max-w-[74px] truncate cursor-help rounded px-1 py-0 text-[10px] font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
                          m.payMoreTone === 'paid'
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : m.payMoreTone === 'met' || m.payMoreTone === 'principal'
                            ? 'bg-cyan-500/15 text-cyan-800 dark:text-cyan-300'
                            : m.payMoreTone === 'interest-heavy'
                            ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                            : 'text-slate-400'
                        }`}
                      >
                        {m.payMoreLabel}
                      </button>
                    );
                  })()}
                </td>
                {/* 17. Credit Line */}
                <td className="text-right">{toNum(bill.creditLimit) > 0 ? formatUSD(bill.creditLimit) : '—'}</td>
                {/* 18. Available Credit */}
                <td className="text-right font-bold text-emerald-700 dark:text-emerald-300">
                  {toNum(bill.creditLimit) > 0 ? formatUSD(m.availableCredit) : '—'}
                </td>
                {/* 19. % Credit */}
                <td className="text-right font-bold whitespace-nowrap">
                  {toNum(bill.creditLimit) > 0 ? (
                    <span
                      className={
                        m.utilization >= 50
                          ? 'text-rose-600 dark:text-rose-400'
                          : m.utilization >= 30
                          ? 'text-amber-600 dark:text-amber-300'
                          : 'text-emerald-600 dark:text-emerald-400'
                      }
                    >
                      {formatPercent(m.utilization)}
                    </span>
                  ) : (
                    '—'
                  )}
                </td>
                {/* 22. Notes */}
                <td>
                  <div className="flex items-center gap-0.5">
                    <input
                      aria-label={`${bill.name} Notes`}
                      value={bill.notes || ''}
                      onChange={(e) => updateBillField(bill.id, { notes: e.target.value })}
                      placeholder="Notes"
                      className={`w-[58px] rounded border px-0.5 py-0 text-[10.5px] ${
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
                        className="shrink-0 rounded border border-[#dcd8ce] bg-[#efece4] px-0.5 py-0 text-[9.5px] font-semibold text-[#1f7a4c] hover:bg-[#ecfdf5] dark:border-slate-700 dark:bg-slate-800 dark:text-emerald-300"
                      >
                        Info
                      </button>
                    )}
                  </div>
                </td>
                {(showAllCols || showExtraCols) && (
                  <>
                    <td className="whitespace-nowrap">{m.expectedPaidOffDate || '—'}</td>
                    <td className="text-right">{formatUSD(m.withDueAmount)}</td>
                  </>
                )}
                {/* 23. Action */}
                <td className="whitespace-nowrap text-center">
                  <button
                    type="button"
                    onClick={() => updateBillField(bill.id, { hidden: !bill.hidden })}
                    title="Move to Hidden Bills"
                    aria-label={`Move ${bill.name} to Hidden Bills`}
                    className="rounded p-0.5 text-[#6b675e] hover:bg-[#e3dfd4] dark:hover:bg-slate-700"
                  >
                    <EyeOff className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setPendingDeleteBill(bill);
                    }}
                    title={`Delete ${bill.name} (requires confirmation)`}
                    aria-label={`Delete ${bill.name}`}
                    className="rounded p-0.5 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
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
            <button
              type="button"
              onClick={() => setViewControlsExpanded((v) => !v)}
              title={viewControlsExpanded ? 'Hide filter and view controls' : 'Restore filter, Add Bill, and column options'}
              className="rounded-lg border border-[#dcd8ce] bg-[#efece4] px-2 py-0.5 text-[11px] font-semibold text-[#4a463f] hover:bg-[#e3dfd4] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
            >
              {viewControlsExpanded ? 'Hide Filters' : '+ Filters / View'}
            </button>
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
            {/* Compact KPI Boxes (with Due within 6 days & Pop Out placed after Total Bills) */}
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4 lg:grid-cols-8">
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

              <button
                type="button"
                onClick={() => setDueSummaryOpen(true)}
                title="Click for summary of bills due within 6 days"
                className="flex flex-col justify-center rounded-lg border border-[#dcd8ce] bg-[#efece4] px-2.5 py-1.5 text-left transition hover:border-[#1f7a4c] hover:bg-[#ecfdf5]/60 dark:border-slate-700 dark:bg-slate-800/80 dark:hover:border-emerald-500"
              >
                <div className="flex items-center justify-between gap-1 text-[10px] leading-tight text-[#6b675e] dark:text-slate-400">
                  <span className="font-medium">Due within 6d</span>
                  <span
                    className={`rounded-full px-1.5 py-0 text-[9.5px] font-bold ${
                      dueWithin6Days.bills.length > 0
                        ? 'bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200'
                        : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
                    }`}
                  >
                    {dueWithin6Days.bills.length} {dueWithin6Days.bills.length === 1 ? 'bill' : 'bills'}
                  </span>
                </div>
                <div className="text-sm leading-tight font-bold tabular-nums text-[#1a1917] dark:text-slate-100">
                  {formatUSD(dueWithin6Days.totalAmount)}
                </div>
              </button>

              <button
                type="button"
                onClick={() => setPopoutGrid(true)}
                title="Open expanded full-screen spreadsheet view"
                className="flex flex-col justify-center rounded-lg border border-[#dcd8ce] bg-[#efece4] px-2.5 py-1.5 text-left transition hover:border-[#1f7a4c] hover:bg-[#e3dfd4] dark:border-slate-700 dark:bg-slate-800/80 dark:hover:border-emerald-500 dark:hover:bg-slate-700"
              >
                <span className="text-[10px] leading-tight font-medium text-[#6b675e] dark:text-slate-400">
                  Expanded View
                </span>
                <span className="inline-flex items-center gap-1 text-sm leading-tight font-bold text-[#1a1917] dark:text-slate-100">
                  <Maximize2 className="h-3.5 w-3.5 text-[#1f7a4c] dark:text-emerald-400" />
                  Pop Out
                </span>
              </button>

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
                  <span>{summary.pastDueCount}p · {summary.dueSoonCount}s</span>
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

            {/* Filter & View Controls (hidden by default; restorable from header) */}
            {viewControlsExpanded && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#e3dfd4] bg-[#efece4]/60 px-2.5 py-2 dark:border-slate-800 dark:bg-slate-800/40">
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
                    onClick={() => setShowProposedCol((s) => !s)}
                    className={`hidden sm:inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-medium ${
                      showProposedCol
                        ? 'border-cyan-500/60 bg-cyan-500/15 text-cyan-800 dark:text-cyan-200'
                        : 'border-[#dcd8ce] bg-[#faf8f4] dark:border-slate-700 dark:bg-slate-800'
                    }`}
                  >
                    {showProposedCol ? 'Hide Proposed' : '+ Proposed'}
                  </button>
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
                </div>
              </div>
            )}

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
                            <div className="flex items-center justify-between">
                              <label className="block text-[11px] font-semibold text-[#6b675e]">
                                Int. {m.interestIsEstimate && m.effectiveInterest > 0 ? '(Est.*)' : ''}
                              </label>
                              {currentMobileBill.interestPaid !== undefined && currentMobileBill.interestPaid !== null && (
                                <button
                                  type="button"
                                  onClick={() => updateBillField(currentMobileBill.id, { interestPaid: undefined })}
                                  className="text-[10px] font-semibold text-amber-700 underline dark:text-amber-300"
                                >
                                  Reset est.
                                </button>
                              )}
                            </div>
                            <CurrencyCellInput
                              ariaLabel="Mobile Interest"
                              value={m.effectiveInterest}
                              onChange={(val) => updateBillField(currentMobileBill.id, { interestPaid: val })}
                              onCommit={(val) =>
                                updateBillField(currentMobileBill.id, { interestPaid: val }, { triggerAnalysisIfComplete: true })
                              }
                              className="mt-0.5 w-full rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3 py-2 text-sm text-amber-700 tabular-nums dark:border-slate-700 dark:bg-slate-900 dark:text-amber-300"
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
              const isPaidOffBill = (hb: BillRecord) => (hb.status || '').trim().toLowerCase() === 'paid off';
              const hiddenWithBalance = hiddenBills
                .filter((hb) => !isPaidOffBill(hb) && toNum(hb.currentBalance) > 0.005)
                .sort((a, b) => toNum(b.currentBalance) - toNum(a.currentBalance));
              const hiddenZeroBalance = hiddenBills.filter(
                (hb) => !isPaidOffBill(hb) && toNum(hb.currentBalance) <= 0.005
              );
              const hiddenPaidOff = hiddenBills.filter(isPaidOffBill);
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

              const renderHiddenGroup = (
                title: string,
                items: BillRecord[],
                headerClass: string,
                emptyText: string,
                rightLabel?: string
              ) => (
                <div className="space-y-2 pt-1">
                  <div className={`flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-wide ${headerClass}`}>
                    <span>{title} ({items.length})</span>
                    {rightLabel && <span className="tabular-nums">{rightLabel}</span>}
                  </div>
                  {items.length > 0 ? (
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                      {items.map(renderHiddenCard)}
                    </div>
                  ) : (
                    <div className="rounded-lg border border-dashed border-[#dcd8ce] px-3 py-2 text-xs text-[#6b675e] dark:border-slate-700">
                      {emptyText}
                    </div>
                  )}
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
                      {renderHiddenGroup(
                        'Balance > $0.00',
                        hiddenWithBalance,
                        'text-amber-700 dark:text-amber-300',
                        'No hidden bills with balance greater than $0.00.',
                        `Combined Bal: ${formatUSD(hiddenBalTotal)}`
                      )}

                      <hr className="my-1 border-0 border-t-[3px] border-red-600 dark:border-red-500" />

                      {renderHiddenGroup(
                        'Balance = $0.00',
                        hiddenZeroBalance,
                        'text-[#5c5953] dark:text-slate-300',
                        'No active hidden bills with $0.00 balance.'
                      )}

                      <hr className="my-1 border-0 border-t-[3px] border-red-600 dark:border-red-500" />

                      {renderHiddenGroup(
                        'Paid Off',
                        hiddenPaidOff,
                        'text-emerald-700 dark:text-emerald-300',
                        'No hidden Paid Off bills.'
                      )}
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
                    {(
                      [
                        ['name', 'Bill', 'p-2.5'],
                        ['type', 'Type', 'p-2.5'],
                        ['due', 'Due Date', 'p-2.5'],
                        ['daysUntil', 'Window', 'p-2.5'],
                        ['amount', 'Amount Due', 'p-2.5 text-right'],
                        ['currentBalance', 'Current Balance', 'p-2.5 text-right'],
                        ['status', 'Status', 'p-2.5'],
                      ] as const
                    ).map(([k, lbl, cls]) => (
                      <th
                        key={k}
                        onClick={() => setDueSixSort((s) => nextSortState(s, k))}
                        aria-sort={dueSixSort.key === k ? (dueSixSort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                        title="Click to sort ascending / descending"
                        className={`${cls} cursor-pointer select-none hover:text-[#1f7a4c] dark:hover:text-teal-300`}
                      >
                        {lbl}
                        {sortArrow(dueSixSort, k)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#e3dfd4] tabular-nums dark:divide-slate-800">
                  {sortByColumn(dueWithin6Days.bills, dueSixSort, (b, k) => {
                    switch (k) {
                      case 'name':
                        return b.name;
                      case 'type':
                        return b.type;
                      case 'due':
                        return b.due;
                      case 'daysUntil':
                        return b.daysUntil;
                      case 'amount':
                        return toNum(b.amount);
                      case 'currentBalance':
                        return toNum(b.currentBalance);
                      case 'status':
                        return b.status;
                    }
                  }).map((b) => (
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

      {/* Delete Bill Confirmation Dialog */}
      <Modal
        open={Boolean(pendingDeleteBill)}
        onClose={() => setPendingDeleteBill(null)}
        title="Confirm Bill Deletion"
        subtitle={
          pendingDeleteBill && draftMonth
            ? `${pendingDeleteBill.name} · ${formatMonthLabel(draftMonth.month)}`
            : undefined
        }
        size="md"
      >
        {pendingDeleteBill && draftMonth && (
          <div className="space-y-4">
            <div className="flex items-start gap-3 rounded-xl border border-rose-500/35 bg-rose-500/10 p-3.5 text-xs text-rose-950 dark:text-rose-100">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600 dark:text-rose-400" />
              <div className="space-y-1 leading-relaxed">
                <p>
                  Are you sure you want to delete <strong>{pendingDeleteBill.name}</strong> from{' '}
                  <strong>{formatMonthLabel(draftMonth.month)}</strong>?
                </p>
                <p className="text-[11px] opacity-90">
                  Its template key will be recorded so future <strong>Copy Next</strong> operations will not resurrect it. If you only want it out of the active table, choose <strong>Hide Instead</strong>.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2 rounded-xl border border-[#e3dfd4] bg-[#efece4] p-3 text-xs tabular-nums dark:border-slate-800 dark:bg-slate-800/50">
              <div>
                <div className="text-[10.5px] text-[#6b675e] dark:text-slate-400">Due Amount</div>
                <div className="font-bold">{formatUSD(pendingDeleteBill.amount)}</div>
              </div>
              <div>
                <div className="text-[10.5px] text-[#6b675e] dark:text-slate-400">Current Balance</div>
                <div className="font-bold">{formatUSD(pendingDeleteBill.currentBalance)}</div>
              </div>
              <div>
                <div className="text-[10.5px] text-[#6b675e] dark:text-slate-400">Status / Paid</div>
                <div className="font-bold">
                  {pendingDeleteBill.status} · {formatUSD(pendingDeleteBill.paidAmount)}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingDeleteBill(null)}
                className="touch-target rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-4 py-2 text-xs font-semibold hover:bg-[#efece4] dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = pendingDeleteBill;
                  setPendingDeleteBill(null);
                  updateBillField(target.id, { hidden: true });
                }}
                className="touch-target inline-flex items-center gap-1.5 rounded-xl border border-amber-500/50 bg-amber-500/12 px-3.5 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-500/20 dark:text-amber-200"
              >
                <EyeOff className="h-3.5 w-3.5" />
                Hide Instead
              </button>
              <button
                type="button"
                onClick={() => confirmDeleteBill(pendingDeleteBill)}
                className="touch-target inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete Bill
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Undo Copy-Forward Confirmation Dialog */}
      <ConfirmDialog
        open={pendingUndoCopy && Boolean(draftMonth?.copiedForwardFrom)}
        onClose={() => setPendingUndoCopy(false)}
        onConfirm={confirmUndoCopy}
        title="Confirm Undo Copy-Forward"
        subtitle={draftMonth ? `Delete ${formatMonthLabel(draftMonth.month)} (${draftMonth.month})` : undefined}
        message={
          draftMonth ? (
            <>
              Are you sure you want to undo Copy-Forward and permanently delete{' '}
              <strong>{formatMonthLabel(draftMonth.month)}</strong>?
            </>
          ) : null
        }
        warningNote={
          draftMonth?.copiedForwardFrom
            ? `All bills in ${draftMonth.month} will be deleted and the view will return to ${draftMonth.copiedForwardFrom}.`
            : undefined
        }
        summaryItems={
          draftMonth
            ? [
                { label: 'Target Month', value: draftMonth.month },
                { label: 'Copied From', value: draftMonth.copiedForwardFrom || '—' },
                { label: 'Bills in Month', value: (draftMonth.bills || []).length },
              ]
            : []
        }
        confirmLabel="Delete Month"
      />

      {/* Floating Pay More Tooltip Popover */}
      {payMoreTip && (() => {
        const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
        const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
        const tipW = Math.min(340, vw - 24);
        const left = Math.max(12, Math.min(payMoreTip.x - tipW / 2, vw - tipW - 12));
        const showBelow = payMoreTip.yTop < 220 && vh - payMoreTip.yBottom > 180;
        return (
          <div
            role="tooltip"
            style={{
              left,
              width: tipW,
              ...(showBelow ? { top: payMoreTip.yBottom + 8 } : { bottom: vh - payMoreTip.yTop + 8 }),
            }}
            className="pointer-events-none fixed z-[120] rounded-xl border border-slate-700 bg-slate-900/95 p-3 text-left text-xs text-slate-100 shadow-2xl backdrop-blur"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-cyan-300">
                {payMoreTip.billName ? `${payMoreTip.billName} · Pay More` : payMoreTip.label}
              </span>
              <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                {payMoreTip.label}
              </span>
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-slate-200">{payMoreTip.summary}</p>
            <div className="mt-2 grid grid-cols-2 gap-1.5 text-[10.5px] tabular-nums">
              <div className="rounded-lg bg-slate-800/80 px-2 py-1">
                <div className="text-slate-400">Interest / Due</div>
                <div className="font-bold text-white">
                  {formatUSD(payMoreTip.interest)} / {formatUSD(payMoreTip.due)}
                </div>
              </div>
              <div className="rounded-lg bg-slate-800/80 px-2 py-1">
                <div className="text-slate-400">Paid / Principal</div>
                <div className="font-bold text-emerald-300">
                  {formatUSD(payMoreTip.paid)} / {formatUSD(payMoreTip.principal)}
                </div>
              </div>
            </div>
            <div className="mt-1.5 text-[10.5px] text-amber-300 tabular-nums">
              Recommended target: <strong>{formatUSD(payMoreTip.recommended)}</strong> (interest + 2% of balance)
            </div>
          </div>
        );
      })()}
    </section>
  );
};
